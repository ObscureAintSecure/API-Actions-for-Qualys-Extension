// Scan group flow. Two ways in:
// - Pick IPs (page selection or typed) and a group for each (or one for all).
// - Find hosts whose IP is in no scan group; each gets a suggested group the user can change.
// Both go: preview -> confirm -> run -> verify -> undo. Each row has its own target group.
// All writes go through QaaGroups.editGroup, which sends only the group id and add_ips /
// remove_ips (never set_ips). An IP may be in any number of groups, so nothing is blocked for
// being in another group; the preview just shows where each IP already is.
const $ = (id) => document.getElementById(id);
const { el } = QaaShell;
const msg = QaaShell.msg;
const AR = AuthRecords;
const G = QaaGroups;

const state = {
  items: new Map(), // text -> { item, from: Set<string>, hosts: [{ dns, netbios }], pick: groupId | '' }
  groups: [],
  pending: {},
  rows: [],
  from: 'edit', // where the preview came from: 'edit' | 'find'
  runRows: [],
  undoRows: null,
  undoArmed: false,
  running: false,
  found: [], // find results: [{ host, entry, pick: groupId, checked }]
  stopFind: false,
};

const STATUS = {
  queued: ['○ Queued', 'muted'],
  sending: ['⟳ Sending…', ''],
  sent: ['✓ Sent, checking…', 'muted'],
  failed: ['✗ Failed', 'status-bad'],
  unknown: ['? Outcome unknown', 'status-warn'],
  skipped: ['– Not sent', 'muted'],
  blocked: ['– Blocked', 'status-bad'],
  already: ['✓ Already done', 'status-ok'],
  verified: ['✓ Done', 'status-ok'],
  undone: ['↺ Undone', 'muted'],
  'not-changed': ["✗ Didn't take effect", 'status-bad'],
  unverified: ['? Not checked', 'status-warn'],
};

const show = (step) => {
  for (const s of ['edit', 'find', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit' && step !== 'find');
};
const groupName = (g) => `${g.title} (${g.id})`;
const groupById = (id) => state.groups.find((g) => g.id === id);
const coverageText = (item, hosts) => {
  const cov = G.coverageOf(item, state.groups, hosts);
  return cov.length ? cov.map((c) => groupName(c.group) + (c.byName ? ` (by ${c.byName})` : c.full ? '' : ' (part)')).join('; ') : 'None';
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Tags cell: "3 tags", with every asset tag name in the hover text. Only for host records
// (page picks and Find); typed IPs have none, so the cell is empty.
function tagsCell(hosts) {
  if (!hosts?.length) return el('td');
  const names = [...new Set(hosts.flatMap((h) => h.tags || []))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  if (!names.length) return el('td', { className: 'small muted', textContent: 'None' });
  const count = el('span', { className: 'tags', textContent: plural(names.length, 'tag'), tabIndex: 0,
    ariaLabel: `${plural(names.length, 'tag')}: ${names.join(', ')}` });
  const open = () => { clearTimeout(tipTimer); showTagTip(count, names); };
  count.addEventListener('mouseenter', open);
  count.addEventListener('focus', open);
  count.addEventListener('mouseleave', hideTagTipSoon);
  count.addEventListener('blur', hideTagTipSoon);
  return el('td', { className: 'small' }, count);
}

// Tag list popup (not the browser's title tooltip, which sits under the pointer). Placed to the
// right of the count with a gap the pointer can't reach, else to its left; kept on screen. It stays
// open while the pointer is over it, so a long list can be scrolled.
const tagTip = el('div', { className: 'tag-tip hidden', role: 'tooltip' });
document.body.append(tagTip);
let tipTimer = 0;
function showTagTip(anchor, names) {
  tagTip.textContent = names.join('\n');
  tagTip.scrollTop = 0;
  tagTip.classList.remove('hidden');
  const a = anchor.getBoundingClientRect();
  const t = tagTip.getBoundingClientRect();
  const GAP = 16;
  const right = a.right + GAP;
  tagTip.style.left = `${right + t.width <= innerWidth - 8 ? right : Math.max(8, a.left - GAP - t.width)}px`;
  tagTip.style.top = `${Math.max(8, Math.min(a.top - 6, innerHeight - t.height - 8))}px`;
}
const hideTagTip = () => { clearTimeout(tipTimer); tagTip.classList.add('hidden'); };
function hideTagTipSoon() { clearTimeout(tipTimer); tipTimer = setTimeout(hideTagTip, 200); }
tagTip.addEventListener('mouseenter', () => clearTimeout(tipTimer));
tagTip.addEventListener('mouseleave', hideTagTipSoon);
addEventListener('scroll', (e) => { if (e.target !== tagTip) hideTagTip(); }, true);

// Group picker: "Pick a group…" first, so nothing is preselected (an unpicked list would
// otherwise preselect whichever group sorts first). Built once per account and cloned per row.
let groupSelectTpl = el('select');
function buildGroupSelectTpl() {
  groupSelectTpl = el('select', { style: 'width:auto; max-width:260px' },
    el('option', { value: '', textContent: 'Pick a group…', defaultSelected: true }),
    ...state.groups.map((g) => el('option', { value: g.id, textContent: groupName(g) })));
}
function groupSelect(value, label) {
  const sel = groupSelectTpl.cloneNode(true);
  sel.value = value || '';
  sel.ariaLabel = label;
  return sel;
}

// ---------- setup ----------

async function loadAccount() {
  state.items.clear();
  state.groups = [];
  state.found = [];
  msg('Reading scan groups…', 'busy');
  try {
    state.groups = await G.listGroups();
    msg('');
  } catch (e) {
    msg(`Couldn't read scan groups: ${e.message}`, 'bad');
  }
  buildGroupSelectTpl();
  $('all-group').replaceChildren(...[...groupSelectTpl.cloneNode(true).options]);
  $('all-group').value = ''; // moved options don't keep the placeholder selected
  $('group-note').textContent = state.groups.length ? '' : 'No scan groups found for this account.';
  renderFindGroups();
  if (state.pending.items?.length) await addPageItems(state.pending.items);
  else if (!QaaShell.standalone) msg(qaaEmptySelectionText(state.pending.page, 'Use "Add IPs manually", or find hosts in no scan group.'), '');
  renderItems();
}

// Page items are hosts: resolve each to its IP via host ID / Asset ID (as auth records do).
async function addPageItems(items) {
  msg('Looking up hosts…', 'busy');
  try {
    const assetIds = [...new Set(items.filter((i) => !i.hostId && i.assetId).map((i) => String(i.assetId)))];
    const byAsset = assetIds.length ? await QualysApi.hostIdsForAssets(assetIds) : new Map();
    items = items.map((i) => (!i.hostId && byAsset.has(String(i.assetId)) ? { ...i, hostId: byAsset.get(String(i.assetId)) } : i));
    const ids = [...new Set(items.filter((i) => i.hostId).map((i) => String(i.hostId)))];
    const ips = [...new Set(items.filter((i) => !i.hostId && i.ip).map((i) => i.ip))];
    const found = await QualysApi.hosts({ ids, ips, tags: true });
    const missing = new Set();
    for (const i of items) {
      const hosts = i.hostId ? found.filter((h) => h.id === String(i.hostId)) : i.ip ? found.filter((h) => h.ip === i.ip) : [];
      if (!hosts.length) missing.add(i.hostId ? `host ${i.hostId}` : i.ip || (i.assetId ? `asset ${i.assetId}` : 'an asset (enter its IP)'));
      for (const h of hosts) {
        const e = AR.parseEntry(h.ip);
        if (!e) { missing.add(`${h.dns || h.id} (no IPv4 address)`); continue; }
        addItem(e, h.dns || h.netbios || `host ${h.id}`, h);
      }
    }
    msg(missing.size ? `Not found in Qualys, skipped: ${[...missing].join(', ')}` : '', missing.size ? 'warn' : '');
  } catch (e) {
    msg(e.message, 'bad');
  }
}

function addItem(item, from, host = null) {
  const cur = state.items.get(item.text) || { item, from: new Set(), hosts: [], pick: '' };
  cur.from.add(from);
  if (host) cur.hosts.push({ dns: host.dns, netbios: host.netbios, tags: host.tags || [] });
  state.items.set(item.text, cur);
}

// ---------- step 1: edit ----------

function renderItems() {
  const rows = [...state.items.values()].sort((a, b) => a.item.lo - b.item.lo);
  $('items').replaceChildren(...rows.map((r) => {
    const del = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
    del.addEventListener('click', () => { state.items.delete(r.item.text); renderItems(); });
    const sel = groupSelect(r.pick, `Group for ${r.item.text}`);
    sel.addEventListener('change', () => { r.pick = sel.value; validate(); });
    return el('tr', {},
      el('td', { textContent: r.item.text }),
      el('td', { className: 'small', textContent: [...r.from].join(', ') }),
      tagsCell(r.hosts),
      el('td', { className: 'small', textContent: coverageText(r.item, r.hosts) }),
      el('td', {}, sel),
      el('td', {}, del));
  }));
  $('no-items').classList.toggle('hidden', rows.length > 0);
  $('item-count').textContent = rows.length ? `(${rows.length})` : '';
  validate();
}

// Review needs a group on every row: an unpicked row is never skipped silently.
function validate() {
  const unpicked = [...state.items.values()].filter((r) => !r.pick).length;
  $('unpicked').textContent = state.items.size && unpicked ? `${plural(unpicked, 'IP')} ${unpicked === 1 ? 'has' : 'have'} no group yet` : '';
  $('review').disabled = !state.items.size || unpicked > 0;
  $('all-apply').disabled = !state.items.size || !$('all-group').value;
}

QaaShell.revealManual('in-ips');
$('all-group').addEventListener('change', validate);
$('all-apply').addEventListener('click', () => {
  const pick = $('all-group').value;
  if (!pick) return;
  for (const r of state.items.values()) r.pick = pick;
  renderItems();
});
$('add').addEventListener('click', () => {
  const p = AR.parseItems($('in-ips').value);
  if (p.bad.length) return msg(`Can't read: ${p.bad.join(', ')}. Use IPv4 addresses or ranges like 10.0.0.1-10.0.0.20.`, 'bad');
  if (!p.items.length) return msg('Enter at least one IP or range.', 'bad');
  msg('');
  p.items.forEach((i) => addItem(i, 'Entered'));
  $('in-ips').value = '';
  renderItems();
});

$('review').addEventListener('click', () => {
  state.from = 'edit';
  buildPreview([...state.items.values()].map((r) => {
    const g = groupById(r.pick);
    return { item: r.item, target: { id: r.pick, title: g?.title || r.pick }, hosts: r.hosts };
  }));
});

// ---------- find hosts in no scan group ----------

const scanTicked = new Set(); // group ids counted as scan groups

function renderFindGroups() {
  if (!scanTicked.size) state.groups.forEach((g) => scanTicked.add(g.id));
  $('f-groups').replaceChildren(...state.groups.map((g) => {
    const box = el('input', { type: 'checkbox', checked: scanTicked.has(g.id) });
    box.addEventListener('change', () => { if (box.checked) scanTicked.add(g.id); else scanTicked.delete(g.id); findCount(); });
    return el('label', { className: 'inline small', style: 'display:block' }, box, ` ${groupName(g)} (${plural(g.entries.length, 'entry')})`);
  }));
  const agentGuess = state.groups.find((g) => /agent/i.test(g.title));
  $('f-agent').replaceChildren(el('option', { value: '', textContent: 'None: suggest by subnet like other hosts' }),
    ...state.groups.map((g) => el('option', { value: g.id, textContent: groupName(g), selected: g === agentGuess })));
  findCount();
}
const findCount = () => {
  $('f-count').textContent = `${scanTicked.size} of ${state.groups.length} groups count as scan groups`;
  $('f-go').disabled = !scanTicked.size;
};

$('find-open').addEventListener('click', () => { msg(''); show('find'); });
$('f-back').addEventListener('click', () => { if (!state.running) show('edit'); });
$('f-all').addEventListener('click', () => { state.groups.forEach((g) => scanTicked.add(g.id)); renderFindGroups(); });
$('f-none').addEventListener('click', () => { scanTicked.clear(); $('f-groups').querySelectorAll('input').forEach((b) => { b.checked = false; }); findCount(); });
$('f-apply').addEventListener('click', () => {
  const t = $('f-filter').value.trim().toLowerCase();
  scanTicked.clear();
  state.groups.forEach((g) => { if (!t || g.title.toLowerCase().includes(t)) scanTicked.add(g.id); });
  if (!scanTicked.size) { $('f-count').textContent = 'No group names match.'; $('f-groups').querySelectorAll('input').forEach((b) => { b.checked = false; }); $('f-go').disabled = true; return; }
  renderFindGroups();
});
$('f-stop').addEventListener('click', () => { state.stopFind = true; $('f-stop').disabled = true; $('f-progress').textContent = 'Stopping after the current call…'; });

$('f-go').addEventListener('click', async () => {
  if (state.running) return;
  state.running = true;
  state.stopFind = false;
  $('f-go').disabled = true;
  $('f-stop').disabled = false;
  $('f-run').classList.remove('hidden');
  $('f-results').classList.add('hidden');
  QaaShell.setBusy(true);
  try {
    state.groups = await G.listGroups(); // fresh, so coverage is current
    const scanGroups = state.groups.filter((g) => scanTicked.has(g.id));
    const agentGroup = groupById($('f-agent').value) || null;
    const res = await G.findUnassigned({
      scanGroups, agentGroup,
      onProgress: (t) => { $('f-progress').textContent = t; },
      shouldStop: () => state.stopFind,
    });
    state.found = res.hosts.map((h) => ({ host: h, entry: h.entry, pick: h.suggestion?.group.id || '', checked: false }));
    renderFound(res, scanGroups, agentGroup);
  } catch (e) {
    msg(e.message, 'bad');
  } finally {
    $('f-run').classList.add('hidden');
    findCount();
    QaaShell.setBusy(false);
    state.running = false;
  }
});

function renderFound(res, scanGroups, agentGroup) {
  const review = res.hosts.filter((h) => h.suggestion?.review).length;
  $('f-summary').textContent = `${plural(res.hosts.length, 'host')} of ${res.total} ${res.hosts.length === 1 ? 'is' : 'are'} in none of the ${plural(scanGroups.length, 'scan group')}.`
    + (review ? ` ${review} suggestion${review === 1 ? ' needs' : 's need'} a check (no scan group covers that subnet).` : '')
    + (res.noIp ? ` ${plural(res.noIp, 'host')} with no IPv4 address ${res.noIp === 1 ? 'was' : 'were'} skipped.` : '')
    + (res.stopped ? ' Stopped early: only part of the host list was read.' : '');
  const options = [...new Map([...scanGroups, ...(agentGroup ? [agentGroup] : [])].map((g) => [g.id, g])).values()];
  $('f-rows').replaceChildren(...state.found.map((f) => {
    const h = f.host;
    const box = el('input', { type: 'checkbox', checked: f.checked, name: `pick-${h.id}`, ariaLabel: `Select ${h.ip}` });
    box.addEventListener('change', () => { f.checked = box.checked; foundPicked(); });
    const sel = el('select', { style: 'width:auto; max-width:220px', name: `group-${h.id}`, ariaLabel: `Group for ${h.ip}` },
      ...options.map((g) => el('option', { value: g.id, textContent: groupName(g), selected: g.id === f.pick })));
    if (!f.pick) sel.prepend(el('option', { value: '', textContent: 'Pick a group', selected: true }));
    sel.addEventListener('change', () => { f.pick = sel.value; foundPicked(); });
    return el('tr', {},
      el('td', {}, box),
      el('td', { textContent: h.ip }),
      el('td', { className: 'small', textContent: [h.dns, h.netbios].filter(Boolean).join(' / ') }),
      tagsCell([h]),
      el('td', { className: 'small', textContent: h.os }),
      el('td', { className: 'small', textContent: h.tracking }),
      el('td', {}, sel),
      el('td', { className: `small ${h.suggestion?.review ? 'status-warn' : ''}`, textContent: h.suggestion?.reason || 'No scan group has any addresses to compare with.' }));
  }));
  $('f-selall').checked = false;
  $('f-results').classList.remove('hidden');
  foundPicked();
}

function foundPicked() {
  const sel = state.found.filter((f) => f.checked);
  const noGroup = sel.filter((f) => !f.pick).length;
  $('f-picked').textContent = sel.length ? `${sel.length} selected${noGroup ? `, ${noGroup} without a group` : ''}` : '';
  $('f-review').disabled = !sel.length || noGroup > 0;
}

$('f-selall').addEventListener('change', () => {
  for (const f of state.found) f.checked = $('f-selall').checked;
  $('f-rows').querySelectorAll('input[type="checkbox"]').forEach((b) => { b.checked = $('f-selall').checked; });
  foundPicked();
});

$('f-review').addEventListener('click', () => {
  state.from = 'find';
  const items = state.found.filter((f) => f.checked && f.pick).map((f) => {
    const g = groupById(f.pick);
    return { item: f.entry, target: { id: f.pick, title: g?.title || f.pick }, hosts: [f.host] };
  });
  buildPreview(items);
});

// ---------- step 2: preview ----------

async function buildPreview(items) {
  const btn = state.from === 'find' ? $('f-review') : $('review');
  btn.disabled = true;
  try {
    msg('Re-reading scan groups…', 'busy');
    state.groups = await G.listGroups();
    msg("Checking the subscription's IP list…", 'busy');
    const subEntries = (await QualysApi.ipsInSubscription(items.map((i) => i.item.text))).map(AR.parseEntry).filter(Boolean);
    msg('');
    state.rows = G.plan({ items, groups: state.groups, subEntries });
    renderPreview();
    show('preview');
  } catch (e) {
    msg(e.message, 'bad');
  } finally {
    if (state.from === 'find') foundPicked(); else validate();
  }
}

function renderPreview() {
  const change = state.rows.filter((r) => r.status === 'change');
  const blocked = state.rows.filter((r) => r.status === 'blocked');
  const already = state.rows.filter((r) => r.status === 'already');
  const targets = new Set(change.map((r) => r.target.id));
  $('p-account').textContent = QaaAccounts.describe(QaaShell.account());
  $('summary').textContent = `Add ${plural(change.length, 'IP')} to ${targets.size === 1 ? `scan group ${groupName(change[0].target)}` : plural(targets.size, 'scan group')}.`
    + (already.length ? ` ${already.length} already in ${already.length === 1 ? 'its' : 'their'} group.` : '') + (blocked.length ? ` ${blocked.length} blocked.` : '');
  $('blocked-list').replaceChildren(...blocked.map((r) => el('li', { textContent: `${r.item.text}: ${r.reason}` })));
  $('blocked').classList.toggle('hidden', !blocked.length);
  $('p-rows').replaceChildren(...state.rows.map((r) => el('tr', {},
    el('td', { textContent: r.item.text }),
    el('td', { className: 'small', textContent: groupName(r.target) }),
    el('td', { className: 'small', textContent: coverageText(r.item, r.hosts) }),
    el('td', { className: `small ${r.status === 'blocked' ? 'status-bad' : r.status === 'already' ? 'status-ok' : ''}`,
      textContent: r.status === 'change' ? (r.partial ? 'Will be added (part is already in the group)'
        : r.byName ? `Will be added (already in the group by ${r.byName})` : 'Will be added')
        : r.status === 'already' ? 'Already in the group' : 'Blocked' }))));
  const calls = G.batches(state.rows).length;
  $('order-note').textContent = `Sent in ${plural(calls, 'call')} (one group per call, up to ${G.BATCH_ITEMS} IPs each), adding to each group's list (nothing already in it is removed). Qualys may merge adjacent IPs into ranges.`;
  $('confirm').textContent = `Add ${plural(change.length, 'IP')}`;
  $('confirm').disabled = !change.length;
}

$('back').addEventListener('click', () => show(state.from));

// ---------- step 3: run, verify, undo ----------

function setStatus(row, key, detail) {
  const [label, cls] = STATUS[key];
  row.key = key;
  row.st.className = `st ${cls}`;
  row.st.textContent = label;
  if (detail !== undefined) row.detail.textContent = detail;
}

function buildRunTable(rows, undo) {
  state.runRows = rows.map((r) => {
    const st = el('td', { className: 'st' });
    const detail = el('td', { className: 'small' });
    const row = { row: r, st, detail, tr: el('tr', {}, st, el('td', { textContent: r.item.text }), el('td', { className: 'small', textContent: groupName(r.target) }), detail) };
    if (r.status === 'change') setStatus(row, 'queued', undo ? 'Undo: remove from the group' : 'Add to the group');
    else if (r.status === 'already') setStatus(row, 'already', r.reason);
    else setStatus(row, 'blocked', r.reason);
    return row;
  });
  $('run-rows').replaceChildren(...state.runRows.map((x) => x.tr));
}

function updateCounts() {
  const c = (k) => state.runRows.filter((x) => x.key === k).length;
  $('counts').textContent = `Done ${c('verified') + c('undone')}, already ${c('already')}, failed ${c('failed')}, unknown ${c('unknown')}, not changed ${c('not-changed')}, blocked/not sent ${c('blocked') + c('skipped')}.`;
  $('bar').value = state.runRows.filter((x) => !['queued', 'sending', 'sent'].includes(x.key)).length;
}

// One call per batch (one group each), in order. Stops at the first failure. undo: remove.
async function execute(batches, undo) {
  const rowOf = new Map(state.runRows.map((x) => [x.row, x]));
  let stop = '';
  for (const b of batches) {
    const rr = b.rows.map((r) => rowOf.get(r));
    if (stop) { rr.forEach((x) => setStatus(x, 'skipped', `Not sent: ${stop}`)); continue; }
    rr.forEach((x) => setStatus(x, 'sending', ''));
    $('progress').textContent = `${undo ? 'Removing from' : 'Adding to'} ${groupName(b.target)}…`;
    try {
      const texts = b.rows.map((r) => r.item.text);
      await G.editGroup(b.target.id, undo ? { remove: texts } : { add: texts },
        { onWait: (s) => { $('progress').textContent = `Qualys asked us to wait ${s}s…`; } });
      rr.forEach((x) => setStatus(x, 'sent', 'Sent, checking…'));
    } catch (e) {
      if (e.kind === 'network') {
        rr.forEach((x) => setStatus(x, 'unknown', `The connection failed, so Qualys may or may not have applied it: ${e.message}. See the re-check.`));
      } else {
        rr.forEach((x) => setStatus(x, 'failed', `${e.message}. Nothing was changed for this IP.`));
      }
      stop = 'an earlier call failed.';
    }
    updateCounts();
  }
}

async function verifyAndLog(rowsTried, undo) {
  $('progress').textContent = 'Re-reading the scan groups to check…';
  let fresh = null;
  try { fresh = await G.listGroups(); state.groups = fresh; } catch { /* leave unverified */ }
  const rowOf = new Map(state.runRows.map((x) => [x.row, x]));
  for (const r of rowsTried) {
    const x = rowOf.get(r);
    if (x.key !== 'sent' && x.key !== 'unknown') continue;
    const outcome = fresh ? G.verifyRow(r, fresh, undo) : 'unverified';
    if (x.key === 'unknown' && outcome !== 'verified') { setStatus(x, 'unknown', `${undo ? 'Still in' : 'Not in'} the group after the re-check. Check it in Qualys.`); continue; }
    setStatus(x, outcome === 'verified' ? (undo ? 'undone' : 'verified') : outcome,
      outcome === 'verified' ? (undo ? 'Removed from the group.' : 'In the group.')
        : outcome === 'unverified' ? 'Sent, but the groups could not be re-read to check.'
          : "Qualys accepted the call but the group doesn't show the change.");
  }
  updateCounts();
  const results = state.runRows.map((x) => ({
    ip: x.row.item.text, target: `scan group ${groupName(x.row.target)}`, detail: x.detail.textContent,
    outcome: x.key === 'blocked' ? 'skipped' : x.key,
  }));
  try {
    await QaaLog.add(QaaShell.logBase('group-add', { comment: undo ? 'Undo' : state.from === 'find' ? 'Hosts in no scan group' : '', results }));
  } catch { /* the log is best effort */ }
}

// Undo removes only rows fully added by this run. A row that was partly in its group before is
// left out: removing it would also remove the part that was already there.
function setUndo() {
  const done = state.runRows.filter((x) => x.key === 'verified').map((x) => x.row);
  state.undoRows = done.filter((r) => !r.partial);
  state.undoArmed = false;
  const skipped = done.length - state.undoRows.length;
  $('undo').classList.toggle('hidden', !state.undoRows.length);
  $('undo').textContent = `Undo ${plural(state.undoRows.length, 'IP')}`;
  $('undo-note').textContent = skipped ? `${plural(skipped, 'IP')} ${skipped === 1 ? 'was' : 'were'} partly in the group before, so undo leaves ${skipped === 1 ? 'it' : 'them'} alone.` : '';
  $('undo-note').classList.toggle('hidden', !skipped);
}

$('undo').addEventListener('click', async () => {
  if (state.running || !state.undoRows?.length) return;
  const rows = state.undoRows;
  if (!state.undoArmed) {
    state.undoArmed = true;
    $('undo').textContent = `Confirm undo of ${plural(rows.length, 'IP')}`;
    $('undo-note').textContent = `Removes ${rows.slice(0, 5).map((r) => `${r.item.text} from ${r.target.title}`).join(', ')}${rows.length > 5 ? ', …' : ''}.`;
    $('undo-note').classList.remove('hidden');
    return;
  }
  state.running = true;
  QaaShell.setBusy(true);
  try {
    $('undo').disabled = true;
    $('done').classList.add('hidden');
    const undoRows = rows.map((r) => ({ ...r, status: 'change' }));
    buildRunTable(undoRows, true);
    $('bar').max = Math.max(1, undoRows.length);
    await execute(G.batches(undoRows), true);
    await verifyAndLog(undoRows, true);
    $('progress').textContent = 'Undo finished.';
    $('undo').classList.add('hidden');
    $('undo-note').classList.add('hidden');
  } catch (e) {
    $('progress').textContent = `Undo stopped: ${e.message}`;
  } finally {
    $('undo').disabled = false;
    $('done').classList.remove('hidden');
    state.running = false;
    QaaShell.setBusy(false);
  }
});

$('confirm').addEventListener('click', async () => {
  if (state.running) return;
  state.running = true;
  QaaShell.setBusy(true);
  try {
    show('run');
    $('done').classList.add('hidden');
    $('undo').classList.add('hidden');
    buildRunTable(state.rows, false);
    $('bar').max = Math.max(1, state.rows.length);
    updateCounts();
    await execute(G.batches(state.rows), false);
    await verifyAndLog(state.rows, false);
    $('progress').textContent = 'Finished.';
    setUndo();
  } catch (e) {
    $('progress').textContent = `Stopped: ${e.message}. Check the scan groups in Qualys.`;
  } finally {
    $('done').classList.remove('hidden');
    state.running = false;
    QaaShell.setBusy(false);
  }
});

$('done').addEventListener('click', () => QaaShell.close());

// ---------- start ----------

(async () => {
  // onAccount runs before start() returns: the first call is the real load.
  const ctx = await QaaShell.start({
    onAccount: async (_acct, pending) => {
      state.pending = pending || {};
      scanTicked.clear();
      await loadAccount();
    },
  });
  if (!ctx) $('step-edit').classList.add('hidden');
})();
