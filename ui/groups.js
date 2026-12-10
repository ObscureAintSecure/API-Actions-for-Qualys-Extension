// Scan group flow: pick IPs + asset group -> preview -> confirm -> run -> verify -> undo.
// All writes go through QaaGroups.editGroup, which sends only the group id and add_ips /
// remove_ips (never set_ips). An IP may be in any number of groups, so nothing is blocked
// for being in another group; the preview just shows where each IP already is.
const $ = (id) => document.getElementById(id);
const { el } = QaaShell;
const msg = QaaShell.msg;
const AR = AuthRecords;
const G = QaaGroups;

const state = {
  items: new Map(), // text -> { item, from: Set<string> }
  groups: [],
  pending: {},
  rows: [],
  target: null, // { id, title }
  runRows: [],
  undoRows: null,
  undoArmed: false,
  running: false,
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
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit');
};
const groupName = (g) => `${g.title} (${g.id})`;
const coverageText = (item) => {
  const cov = G.coverageOf(item, state.groups);
  return cov.length ? cov.map((c) => groupName(c.group) + (c.full ? '' : ' (part)')).join('; ') : 'None';
};

// ---------- setup ----------

async function loadAccount() {
  state.items.clear();
  state.groups = [];
  msg('Reading scan groups…');
  try {
    state.groups = await G.listGroups();
    msg('');
  } catch (e) {
    msg(`Couldn't read scan groups: ${e.message}`, 'bad');
  }
  $('group').replaceChildren(...state.groups.map((g) => el('option', { value: g.id, textContent: groupName(g) })));
  $('group-note').textContent = state.groups.length ? '' : 'No scan groups found for this account.';
  if (state.pending.items?.length) await addPageItems(state.pending.items);
  else if (!QaaShell.standalone) msg(qaaEmptySelectionText(state.pending.page, 'Enter IPs below.'), '');
  renderItems();
}

// Page items are hosts: resolve each to its IP via host ID / Asset ID (as auth records do).
async function addPageItems(items) {
  msg('Looking up hosts…');
  try {
    const assetIds = [...new Set(items.filter((i) => !i.hostId && i.assetId).map((i) => String(i.assetId)))];
    const byAsset = assetIds.length ? await QualysApi.hostIdsForAssets(assetIds) : new Map();
    items = items.map((i) => (!i.hostId && byAsset.has(String(i.assetId)) ? { ...i, hostId: byAsset.get(String(i.assetId)) } : i));
    const ids = [...new Set(items.filter((i) => i.hostId).map((i) => String(i.hostId)))];
    const ips = [...new Set(items.filter((i) => !i.hostId && i.ip).map((i) => i.ip))];
    const found = await QualysApi.hosts({ ids, ips });
    const missing = new Set();
    for (const i of items) {
      const hosts = i.hostId ? found.filter((h) => h.id === String(i.hostId)) : i.ip ? found.filter((h) => h.ip === i.ip) : [];
      if (!hosts.length) missing.add(i.hostId ? `host ${i.hostId}` : i.ip || (i.assetId ? `asset ${i.assetId}` : 'an asset (enter its IP)'));
      for (const h of hosts) {
        const e = AR.parseEntry(h.ip);
        if (!e) { missing.add(`${h.dns || h.id} (no IPv4 address)`); continue; }
        addItem(e, h.dns || h.netbios || `host ${h.id}`);
      }
    }
    msg(missing.size ? `Not found in Qualys, skipped: ${[...missing].join(', ')}` : '', missing.size ? 'warn' : '');
  } catch (e) {
    msg(e.message, 'bad');
  }
}

function addItem(item, from) {
  const cur = state.items.get(item.text) || { item, from: new Set() };
  cur.from.add(from);
  state.items.set(item.text, cur);
}

// ---------- step 1: edit ----------

function renderItems() {
  const rows = [...state.items.values()].sort((a, b) => a.item.lo - b.item.lo);
  $('items').replaceChildren(...rows.map((r) => {
    const del = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
    del.addEventListener('click', () => { state.items.delete(r.item.text); renderItems(); });
    return el('tr', {},
      el('td', { textContent: r.item.text }),
      el('td', { className: 'small', textContent: [...r.from].join(', ') }),
      el('td', { className: 'small', textContent: coverageText(r.item) }),
      el('td', {}, del));
  }));
  $('no-items').classList.toggle('hidden', rows.length > 0);
  $('item-count').textContent = rows.length ? `(${rows.length})` : '';
  validate();
}

function validate() {
  $('review').disabled = !(state.items.size && $('group').value);
}

$('group').addEventListener('change', validate);
$('add').addEventListener('click', () => {
  const p = AR.parseItems($('in-ips').value);
  if (p.bad.length) return msg(`Can't read: ${p.bad.join(', ')}. Use IPv4 addresses or ranges like 10.0.0.1-10.0.0.20.`, 'bad');
  if (!p.items.length) return msg('Enter at least one IP or range.', 'bad');
  msg('');
  p.items.forEach((i) => addItem(i, 'Entered'));
  $('in-ips').value = '';
  renderItems();
});

// ---------- step 2: preview ----------

$('review').addEventListener('click', async () => {
  $('review').disabled = true;
  try {
    const id = $('group').value;
    msg('Re-reading scan groups…');
    state.groups = await G.listGroups();
    const g = state.groups.find((x) => x.id === id);
    state.target = { id, title: g?.title || id };
    const items = [...state.items.values()].map((r) => r.item);
    msg("Checking the subscription's IP list…");
    const subEntries = (await QualysApi.ipsInSubscription(items.map((i) => i.text))).map(AR.parseEntry).filter(Boolean);
    msg('');
    state.rows = G.plan({ items, target: state.target, groups: state.groups, subEntries });
    renderPreview();
    show('preview');
  } catch (e) {
    msg(e.message, 'bad');
  } finally {
    validate();
  }
});

function renderPreview() {
  const change = state.rows.filter((r) => r.status === 'change');
  const blocked = state.rows.filter((r) => r.status === 'blocked');
  const already = state.rows.filter((r) => r.status === 'already');
  $('p-account').textContent = QaaAccounts.describe(QaaShell.account());
  $('summary').textContent = `Add ${change.length} IP${change.length === 1 ? '' : 's'} to scan group ${groupName(state.target)}.`
    + (already.length ? ` ${already.length} already in it.` : '') + (blocked.length ? ` ${blocked.length} blocked.` : '');
  $('blocked-list').replaceChildren(...blocked.map((r) => el('li', { textContent: `${r.item.text}: ${r.reason}` })));
  $('blocked').classList.toggle('hidden', !blocked.length);
  $('p-rows').replaceChildren(...state.rows.map((r) => el('tr', {},
    el('td', { textContent: r.item.text }),
    el('td', { className: 'small', textContent: coverageText(r.item) }),
    el('td', { className: `small ${r.status === 'blocked' ? 'status-bad' : r.status === 'already' ? 'status-ok' : ''}`,
      textContent: r.status === 'change' ? (r.partial ? 'Will be added (part is already in the group)' : 'Will be added')
        : r.status === 'already' ? 'Already in the group' : 'Blocked' }))));
  const calls = G.batches(state.rows).length;
  $('order-note').textContent = `Sent in ${calls} call${calls === 1 ? '' : 's'} of up to ${G.BATCH_ITEMS} IPs, adding to the group's list (nothing already in it is removed). Qualys may merge adjacent IPs into ranges.`;
  $('confirm').textContent = `Add ${change.length} IP${change.length === 1 ? '' : 's'}`;
  $('confirm').disabled = !change.length;
}

$('back').addEventListener('click', () => show('edit'));

// ---------- step 3: run, verify, undo ----------

function setStatus(row, key, detail) {
  const [label, cls] = STATUS[key];
  row.key = key;
  row.st.className = `st ${cls}`;
  row.st.textContent = label;
  if (detail !== undefined) row.detail.textContent = detail;
}

function buildRunTable(rows, note) {
  state.runRows = rows.map((r) => {
    const st = el('td', { className: 'st' });
    const detail = el('td', { className: 'small' });
    const row = { row: r, st, detail, tr: el('tr', {}, st, el('td', { textContent: r.item.text }), detail) };
    if (r.status === 'change') setStatus(row, 'queued', note);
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

// One call per batch, in order. Stops at the first failure. undo: remove instead of add.
async function execute(batches, undo) {
  const rowOf = new Map(state.runRows.map((x) => [x.row, x]));
  let stop = '';
  for (const b of batches) {
    const rr = b.map((r) => rowOf.get(r));
    if (stop) { rr.forEach((x) => setStatus(x, 'skipped', `Not sent: ${stop}`)); continue; }
    rr.forEach((x) => setStatus(x, 'sending', ''));
    $('progress').textContent = `${undo ? 'Removing from' : 'Adding to'} ${groupName(state.target)}…`;
    try {
      const texts = b.map((r) => r.item.text);
      await G.editGroup(state.target.id, undo ? { remove: texts } : { add: texts },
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
  $('progress').textContent = 'Re-reading the scan group to check…';
  let fresh = null;
  try { fresh = await G.listGroups(); state.groups = fresh; } catch { /* leave unverified */ }
  const rowOf = new Map(state.runRows.map((x) => [x.row, x]));
  for (const r of rowsTried) {
    const x = rowOf.get(r);
    if (x.key !== 'sent' && x.key !== 'unknown') continue;
    const outcome = fresh ? G.verifyRow(r, state.target, fresh, undo) : 'unverified';
    if (x.key === 'unknown' && outcome !== 'verified') { setStatus(x, 'unknown', `${undo ? 'Still in' : 'Not in'} the group after the re-check. Check it in Qualys.`); continue; }
    const ok = undo ? 'undone' : 'verified';
    setStatus(x, outcome === 'verified' ? ok : outcome,
      outcome === 'verified' ? (undo ? `Removed from ${groupName(state.target)}.` : `In ${groupName(state.target)}.`)
        : outcome === 'unverified' ? 'Sent, but the group could not be re-read to check.'
          : "Qualys accepted the call but the group doesn't show the change.");
  }
  updateCounts();
  const target = `scan group ${groupName(state.target)}`;
  const results = state.runRows.map((x) => ({
    ip: x.row.item.text, target, detail: x.detail.textContent,
    outcome: x.key === 'blocked' ? 'skipped' : x.key,
  }));
  try {
    await QaaLog.add(QaaShell.logBase('group-add', { comment: undo ? 'Undo' : '', results }));
  } catch { /* the log is best effort */ }
}

// Undo removes only rows that were fully added by this run. A row that was partly in the group
// before is left out: removing it would also remove the part that was already there.
function setUndo() {
  const done = state.runRows.filter((x) => x.key === 'verified').map((x) => x.row);
  state.undoRows = done.filter((r) => !r.partial);
  state.undoArmed = false;
  const skipped = done.length - state.undoRows.length;
  $('undo').classList.toggle('hidden', !state.undoRows.length);
  $('undo').textContent = `Undo ${state.undoRows.length} IP${state.undoRows.length === 1 ? '' : 's'}`;
  $('undo-note').textContent = skipped ? `${skipped} IP${skipped === 1 ? ' was' : 's were'} partly in the group before, so undo leaves ${skipped === 1 ? 'it' : 'them'} alone.` : '';
  $('undo-note').classList.toggle('hidden', !skipped);
}

$('undo').addEventListener('click', async () => {
  if (state.running || !state.undoRows?.length) return;
  const rows = state.undoRows;
  if (!state.undoArmed) {
    state.undoArmed = true;
    $('undo').textContent = `Confirm undo of ${rows.length} IP${rows.length === 1 ? '' : 's'}`;
    $('undo-note').textContent = `Removes ${rows.map((r) => r.item.text).slice(0, 5).join(', ')}${rows.length > 5 ? ', …' : ''} from ${groupName(state.target)}.`;
    $('undo-note').classList.remove('hidden');
    return;
  }
  state.running = true;
  QaaShell.setBusy(true);
  try {
    $('undo').disabled = true;
    $('done').classList.add('hidden');
    const undoRows = rows.map((r) => ({ ...r, status: 'change' }));
    buildRunTable(undoRows, `Undo: remove from ${groupName(state.target)}`);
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
    buildRunTable(state.rows, `Add to ${groupName(state.target)}`);
    $('bar').max = Math.max(1, state.rows.length);
    updateCounts();
    await execute(G.batches(state.rows), false);
    await verifyAndLog(state.rows, false);
    $('progress').textContent = 'Finished.';
    setUndo();
  } catch (e) {
    $('progress').textContent = `Stopped: ${e.message}. Check the scan group in Qualys.`;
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
      await loadAccount();
    },
  });
  if (!ctx) $('step-edit').classList.add('hidden');
})();
