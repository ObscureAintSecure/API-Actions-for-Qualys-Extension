// Ignore/restore flow: pick pairs -> preview exact changes -> confirm -> run -> verify.
const $ = (id) => document.getElementById(id);
const STANDALONE = new URLSearchParams(location.search).has('standalone');
const STANDALONE_KEY = 'qaaPending:standalone';

const state = {
  mode: 'ignore',
  pairs: new Map(), // "hostId:qid" -> { hostId, qid }
  hostById: new Map(),
  calls: [],
  ipCalls: [],
  dnsCalls: [], // for selected pairs whose IP Qualys won't accept
  noDns: [], // refused pairs with no full DNS name: skipped
  extras: [], // hosts Qualys changed by DNS-name match that weren't picked
  noEffect: [], // same-IP records without the detection: Qualys won't touch them
  already: [], // selected pairs already in the wanted state: not sent

  running: false,
};

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
// kind 'busy' shows a spinner (ui.css) and is announced to screen readers, as in lib/shell.js.
const msg = (text, kind = '') => $('msg').replaceChildren(text
  ? el('div', { className: `box ${kind}`, textContent: text, ...(kind === 'busy' ? { role: 'status' } : {}) }) : '');
// "Add hosts and QIDs manually" link: shows the hidden panel, as QaaShell.revealManual does.
$('manual-open').addEventListener('click', () => {
  $('manual').classList.remove('hidden');
  $('manual-open').classList.add('hidden');
  $('in-hosts').focus();
});
const show = (step) => {
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  // The account can only change while picking pairs.
  $('account').disabled = step !== 'edit' || (state.candidates || []).length < 2;
};
const hostName = (h) => h?.dns || h?.netbios || '';
const verb = () => (state.mode === 'ignore' ? 'Ignore' : 'Restore');

// ---------- setup ----------

async function init() {
  document.body.classList.toggle('overlay', !STANDALONE);
  let pending;
  if (STANDALONE) {
    pending = (await chrome.storage.session.get(STANDALONE_KEY))[STANDALONE_KEY];
    await chrome.storage.session.remove(STANDALONE_KEY);
  } else {
    pending = await chrome.runtime.sendMessage({ cmd: 'get-selection' });
  }
  state.pending = pending || {};
  setMode(pending?.mode === 'restore' ? 'restore' : 'ignore');

  // Pick the account: the popup names one; on a Qualys page, match the page's
  // platform and signed-in Qualys username (or the last one seen for that host).
  const { accounts, activeId } = await QaaAccounts.load();
  let page = pending?.page || null;
  if (page?.host && !page.user) {
    const key = `qaaPageUser:${page.host}`;
    page = { ...page, user: (await chrome.storage.session.get(key))[key] || null };
  }
  state.page = page;
  const named = accounts.find((a) => a.id === pending?.accountId);
  const pick = named
    ? { candidates: accounts, account: named, matched: true, note: '' }
    : QaaAccounts.pick(accounts, activeId, page);
  if (!pick.account) {
    msg(pick.note, 'bad');
    $('step-edit').classList.add('hidden');
    return;
  }
  state.candidates = pick.candidates;
  $('account').replaceChildren(...pick.candidates.map((a) => el('option', { value: a.id, textContent: QaaAccounts.describe(a) })));
  $('account').disabled = pick.candidates.length < 2;
  setAccountNote(pick.note, !pick.matched && !!pick.note);
  $('account-bar').classList.remove('hidden');
  await useAccount(pick.account.id);
}

// The reason sits behind the "?" button. A warning (page user doesn't match,
// platform unknown) is shown open, so it can't be missed.
function setAccountNote(text, warn) {
  $('account-note').textContent = text;
  $('account-note').classList.toggle('warn', warn);
  $('account-note').classList.toggle('hidden', !warn || !text);
  $('account-why').title = text;
  $('account-why').classList.toggle('hidden', !text);
}
$('account-why').addEventListener('click', () => $('account-note').classList.toggle('hidden'));

// Switching accounts reloads the page selection, since host IDs belong to one subscription.
async function useAccount(id) {
  state.account = state.candidates.find((a) => a.id === id);
  $('tickets-link').href = qaaTicketsUrl(state.account.platformId);
  QualysApi.useAccount(id);
  $('account').value = id;
  state.pairs.clear();
  state.hostById.clear();
  msg('');
  if (state.pending.items?.length) await addItems(state.pending.items);
  else if (!STANDALONE) msg(qaaEmptySelectionText(state.pending.page, 'Use "Add hosts and QIDs manually".'));
  render();
}

$('account').addEventListener('change', async () => {
  const a = state.candidates.find((x) => x.id === $('account').value);
  const user = state.page?.user;
  const mismatch = user && a.username.toLowerCase() !== user.toLowerCase();
  setAccountNote(mismatch ? `This Qualys page is signed in as ${user}. You picked a different account.` : '', !!mismatch);
  await useAccount(a.id);
});

function setMode(mode) {
  state.mode = mode;
  document.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
  $('reopen-wrap').classList.toggle('hidden', mode !== 'ignore');
  $('title').textContent = mode === 'ignore' ? 'Ignore vulnerabilities' : 'Restore ignored vulnerabilities';
  // Per the ignore_vuln docs: Qualys keeps the ignore on the host's remediation ticket.
  $('mode-note').textContent = mode === 'ignore'
    ? 'Qualys records an ignore on the remediation ticket for that host and QID: the ticket is set to Closed/Ignored, and created first if the host has none.'
    : 'Restore reopens the ignored ticket (Open/Reopened). Pairs that aren\'t ignored now are shown in the preview and skipped.';
}

// items: [{ hostId?, assetId?, assetUuid?, ip?, qid }]. Page items carry an Asset ID
// (looked up to a host ID) or a host ID. IPs can match more than one host record; each gets the QID.
async function addItems(items) {
  msg('Looking up hosts…', 'busy');
  let found;
  try {
    const assetIds = [...new Set(items.filter((i) => !i.hostId && i.assetId).map((i) => String(i.assetId)))];
    const byAsset = assetIds.length ? await QualysApi.hostIdsForAssets(assetIds) : new Map();
    items = items.map((i) => (!i.hostId && byAsset.has(String(i.assetId)) ? { ...i, hostId: byAsset.get(String(i.assetId)) } : i));
    const ids = [...new Set(items.filter((i) => i.hostId).map((i) => String(i.hostId)))];
    const ips = [...new Set(items.filter((i) => !i.hostId && i.ip).map((i) => i.ip))];
    found = await QualysApi.hosts({ ids, ips });
  } catch (e) {
    return msg(e.message, 'bad');
  }
  for (const h of found) state.hostById.set(h.id, h);

  const missing = new Set();
  for (const i of items) {
    const hosts = i.hostId ? found.filter((h) => h.id === String(i.hostId))
      : i.ip ? found.filter((h) => h.ip === i.ip) : [];
    if (!hosts.length) {
      missing.add(i.hostId ? `host ${i.hostId}` : i.ip ? i.ip
        : i.assetId ? `asset ${i.assetId}` : 'an asset (open its Asset Details page first, or enter its host ID)');
    }
    for (const h of hosts) state.pairs.set(`${h.id}:${i.qid}`, { hostId: h.id, qid: String(i.qid) });
  }
  const notes = [];
  if (missing.size) notes.push(`Not found in Qualys, skipped: ${[...missing].join(', ')}`);
  // The page reader scrolls long lists to collect every ticked row; say so if it still fell short.
  const read = state.pending.items?.length || 0;
  if (items === state.pending.items && state.pending.expected > read) notes.push(`The page shows ${state.pending.expected} rows selected but only ${read} could be read. Add the rest with "Add hosts and QIDs manually", or use a smaller page size.`);
  msg(notes.join(' '), notes.length ? 'warn' : '');
}

// ---------- step 1: edit ----------

function render() {
  const rows = [...state.pairs.values()].sort((a, b) => a.hostId - b.hostId || a.qid - b.qid);
  const ipCount = new Map();
  for (const h of state.hostById.values()) ipCount.set(h.ip, (ipCount.get(h.ip) || 0) + 1);

  $('pairs').replaceChildren(...rows.map((p) => {
    const h = state.hostById.get(p.hostId);
    const flags = QaaPlan.hostFlags(h, ipCount.get(h.ip) || 1);
    const del = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
    del.addEventListener('click', () => {
      state.pairs.delete(`${p.hostId}:${p.qid}`);
      render();
    });
    return el('tr', {},
      el('td', { textContent: p.hostId }),
      el('td', { textContent: h.ip }),
      el('td', { textContent: hostName(h) }),
      el('td', { textContent: p.qid }),
      el('td', { className: 'flag', textContent: flags.join(' ') }),
      el('td', {}, del),
    );
  }));
  $('no-pairs').classList.toggle('hidden', rows.length > 0);
  $('pair-count').textContent = rows.length ? `(${rows.length})` : '';
  validate();
}

function validate() {
  const comment = $('comment').value.trim();
  $('comment-count').textContent = `${$('comment').value.length}/255`;
  const days = $('reopen').value;
  const daysOk = state.mode !== 'ignore' || !days || (Number.isInteger(+days) && +days >= 1 && +days <= 730);
  $('review').disabled = !(state.pairs.size && comment && daysOk);
  // Say why Review is greyed out, first missing thing only.
  $('review-why').textContent = !state.pairs.size ? 'Add at least one host and QID pair to continue.'
    : !comment ? 'Enter a comment to continue. Qualys requires one.'
      : !daysOk ? 'Reopen days must be a whole number from 1 to 730.' : '';
}

document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => {
  setMode(r.value);
  validate();
}));
$('comment').addEventListener('input', validate);
$('reopen').addEventListener('input', validate);

$('add').addEventListener('click', async () => {
  const t = QaaPlan.parseTargets($('in-hosts').value);
  const q = QaaPlan.parseQids($('in-qids').value);
  const bad = [...t.bad, ...q.bad];
  if (bad.length) return msg(`Can't read: ${bad.join(', ')}. Use host IDs, IPv4 addresses and numeric QIDs.`, 'bad');
  if (!(t.hostIds.length || t.ips.length) || !q.qids.length) return msg('Enter at least one host and one QID.', 'bad');
  const items = [];
  for (const qid of q.qids) {
    for (const hostId of t.hostIds) items.push({ hostId, qid });
    for (const ip of t.ips) items.push({ ip, qid });
  }
  $('add').disabled = true;
  await addItems(items);
  $('add').disabled = false;
  $('in-hosts').value = '';
  $('in-qids').value = '';
  render();
});

// ---------- step 2: preview ----------

$('review').addEventListener('click', async () => {
  $('review').disabled = true;
  msg('Checking the current state in Qualys…', 'busy');
  try {
    // Pairs already in the wanted state (ignored, or active for a restore) aren't sent again.
    const all = [...state.pairs.values()];
    const now = await QualysApi.detections([...new Set(all.map((p) => p.hostId))], [...new Set(all.map((p) => p.qid))]);
    const done = (p) => {
      const d = now.get(p.hostId)?.get(p.qid);
      return !!d && d.ignored === (state.mode === 'ignore');
    };
    state.already = all.filter(done);
    const todo = all.filter((p) => !done(p));

    msg('Checking which host records share these IPs…', 'busy');
    const selected = [...new Set(todo.map((p) => state.hostById.get(p.hostId).ip))];
    const onIps = await QualysApi.hosts({ ips: selected });
    for (const h of onIps) if (!state.hostById.has(h.id)) state.hostById.set(h.id, h);
    const hostsByIp = new Map();
    for (const h of onIps) {
      const key = `${h.ip}|${h.networkId || ''}`;
      hostsByIp.set(key, [...(hostsByIp.get(key) || []), h]);
    }
    const calls = QaaPlan.buildCalls(todo, state.hostById, hostsByIp);
    // Qualys refuses IPs outside the subscription's VM IP list (typical for
    // agent-only hosts). Those pairs go by DNS name instead, if the host has one.
    msg('Checking which IPs Qualys will accept…', 'busy');
    const inSub = await QualysApi.ipsInSubscription([...new Set(calls.map((c) => c.ip))]);
    state.ipCalls = calls.filter((c) => QaaPlan.ipInSet(c.ip, inSub));
    const refused = calls.filter((c) => !QaaPlan.ipInSet(c.ip, inSub)).flatMap((c) => c.affects.filter((a) => a.selected));
    const { calls: dnsCalls, noDns } = QaaPlan.buildDnsCalls(refused, state.hostById);
    state.dnsCalls = dnsCalls;
    state.noDns = noDns;

    // Other host records on an IP only matter if Qualys would actually change them:
    // it only ignores (or restores) where the record has that detection (seen live:
    // a same-IP duplicate with no detection got no ticket). Typical case: duplicate
    // asset records not merged yet, with no vulnerabilities of their own.
    state.noEffect = [];
    const extras = state.ipCalls.flatMap((c) => c.affects.filter((a) => !a.selected));
    if (extras.length) {
      msg('Checking whether other host records on these IPs have these QIDs…', 'busy');
      const det = await QualysApi.detections([...new Set(extras.map((a) => a.hostId))], [...new Set(extras.map((a) => a.qid))]);
      const wouldChange = (a) => {
        const d = det.get(a.hostId)?.get(a.qid);
        return !!d && (state.mode === 'ignore' ? !d.ignored : d.ignored);
      };
      for (const c of state.ipCalls) {
        const keep = [];
        for (const a of c.affects) (a.selected || wouldChange(a) ? keep : state.noEffect).push(a);
        c.affects = keep;
      }
    }
  } catch (e) {
    validate();
    return msg(e.message, 'bad');
  }
  msg('');
  $('dns-ok').checked = false;
  $('extra-ok').checked = false;
  renderPreview();
  show('preview');
});

// Calls that will be sent, given the two opt-ins. An IP call that would also change
// unselected records is held back unless "Change them too" is ticked.
const changesOthers = (c) => c.affects.some((a) => !a.selected);
const heldCalls = () => ($('extra-ok').checked ? [] : state.ipCalls.filter(changesOthers));
const activeCalls = () => [
  ...state.ipCalls.filter((c) => $('extra-ok').checked || !changesOthers(c)),
  ...($('dns-ok').checked ? state.dnsCalls : []),
];
const targetLabel = (c) => (c.target === 'dns' ? `DNS name ${c.dns}` : `IP ${c.ip}`) + (c.networkId ? ` (network ${c.networkId})` : '');

function renderPreview() {
  const calls = activeCalls();
  const affects = calls.flatMap((c) => c.affects);
  const hostCount = new Set(affects.map((a) => a.hostId)).size;
  const extra = state.ipCalls.flatMap((c) => c.affects.filter((a) => !a.selected));
  $('summary').textContent =
    `${verb()} ${affects.length} host and QID pair(s) on ${hostCount} host record(s), using ${calls.length} API call(s).`;
  // What Qualys does to the remediation tickets (ignore_vuln docs: closes the ticket as
  // Closed/Ignored, creating one if none; restore reopens it as Open/Reopened).
  const days = $('reopen').value;
  $('ticket-effect').classList.toggle('hidden', !affects.length);
  $('ticket-effect').replaceChildren(...(state.mode === 'ignore'
    ? [el('strong', { textContent: 'What happens in Qualys: ' }),
      `for each of these ${affects.length} pair(s), the remediation ticket for that host and QID is set to `,
      el('strong', { textContent: 'Closed/Ignored' }),
      ". If there's no ticket yet, Qualys opens one and sets it to Closed/Ignored straight away." +
        (days ? ` Qualys reopens it automatically after ${days} day(s).` : '')]
    : [el('strong', { textContent: 'What happens in Qualys: ' }),
      `for each of these ${affects.length} pair(s), the ignored remediation ticket is reopened (`,
      el('strong', { textContent: 'Open/Reopened' }), ').']));

  $('calls').replaceChildren(...calls.map((c) => {
    const hosts = [...new Set(c.affects.map((a) => a.hostId))].map((id) => {
      const h = state.hostById.get(id);
      return `${id}${hostName(h) ? ` (${hostName(h)})` : ''}`;
    });
    return el('tr', {},
      el('td', { textContent: targetLabel(c) }),
      el('td', { textContent: c.qids.join(', ') }),
      el('td', { textContent: hosts.join(', ') }),
    );
  }));

  const label = (a) => {
    const h = state.hostById.get(a.hostId);
    return `Host ${a.hostId}${hostName(h) ? ` (${hostName(h)})` : ''}, IP ${h.ip}, QID ${a.qid}${h.tracking ? `, tracked by ${h.tracking}` : ''}`;
  };
  $('dns').classList.toggle('hidden', !state.dnsCalls.length);
  $('dns-list').replaceChildren(...state.dnsCalls.map((c) =>
    el('li', { textContent: `${c.dns}: QID ${c.qids.join(', ')} (host ${[...new Set(c.affects.map((a) => a.hostId))].join(', ')}, IP ${c.ip})` })));
  $('blocked').classList.toggle('hidden', !state.noDns.length);
  $('blocked-list').replaceChildren(...state.noDns.map((a) => el('li', { textContent: label(a) })));

  $('extra').classList.toggle('hidden', !extra.length);
  $('extra-list').replaceChildren(...extra.map((a) => el('li', { textContent: label(a) })));
  const held = heldCalls().flatMap((c) => c.affects.filter((a) => a.selected));
  $('extra-held').textContent = held.length
    ? `Not ticked: the ${held.length} selected pair(s) on these IPs will be skipped; the rest go ahead.`
    : '';
  $('already').classList.toggle('hidden', !state.already.length);
  $('already-head').textContent = state.mode === 'ignore'
    ? `${state.already.length} pair(s) are already ignored in Qualys and won't be sent again:`
    : `${state.already.length} pair(s) aren't ignored in Qualys, so there's nothing to restore. They won't be sent:`;
  $('already-list').replaceChildren(...state.already.map((a) => el('li', { textContent: label(a) })));
  const quiet = new Set(state.noEffect.map((a) => a.hostId)).size;
  $('noeffect').textContent = quiet
    ? `${quiet} other host record(s) share these IPs but don't have these QIDs ${state.mode === 'ignore' ? 'active' : 'ignored'}, so Qualys won't change them.`
    : '';
  $('noeffect').classList.toggle('hidden', !quiet);
  $('p-comment').textContent = $('comment').value.trim();
  $('p-account').textContent = QaaAccounts.describe(state.account);
  $('confirm').textContent = !affects.length ? 'Nothing to send'
    : state.mode === 'ignore' ? `Ignore ${affects.length} pair(s): set tickets to Closed/Ignored`
      : `Restore ${affects.length} pair(s): reopen tickets`;
  $('confirm').disabled = !affects.length;
}

$('extra-ok').addEventListener('change', renderPreview);
$('dns-ok').addEventListener('change', renderPreview);
$('back').addEventListener('click', () => {
  show('edit');
  validate();
});

// ---------- step 3: run and verify ----------

// One row per host + QID pair, updated in place as its API call and the check progress.
const STATUS = {
  queued: ['○ Queued', 'muted'],
  sending: ['⟳ Sending…', ''],
  waiting: ['⏸ Waiting', 'status-warn'],
  sent: ['✓ Sent, checking…', 'muted'],
  failed: ['✗ Failed', 'status-bad'],
  refused: ['✗ IP not in subscription', 'status-bad'],
  skipped: ['– Not sent', 'muted'],
  verified: ['✓ Done', 'status-ok'],
  already: ['✓ Already done', 'status-ok'],
  'not-changed': ["✗ Didn't take effect", 'status-bad'],
  'no-detection': ['? No detection', 'status-warn'],
  unverified: ['? Not checked', 'status-warn'],
  extra: ['⚠ Also changed', 'status-warn'],
  undone: ['↺ Undone', 'muted'],
};
let runRows = [];

function setStatus(row, key, detail = '') {
  const [label, cls] = STATUS[key];
  row.key = key;
  row.st.className = `st ${cls}`;
  row.st.textContent = label;
  row.detail.textContent = detail;
}

// cells: { hostId, name, ip, qid }
function addRow(cells, fields) {
  const st = el('td', { className: 'st' });
  const detail = el('td', { className: 'small' });
  const tr = el('tr', {},
    st,
    el('td', { textContent: cells.hostId || '' }),
    el('td', { textContent: cells.name || '' }),
    el('td', { textContent: cells.ip || '' }),
    el('td', { textContent: cells.qid }),
    detail,
  );
  const row = { ...fields, ip: cells.ip, qid: cells.qid, tr, st, detail };
  runRows.push(row);
  return row;
}

function buildRunTable() {
  runRows = [];
  const pairRow = (a, c) => {
    const h = state.hostById.get(a.hostId);
    return addRow({ hostId: a.hostId, name: hostName(h), ip: h.ip, qid: a.qid }, { ...a, call: c });
  };
  for (const c of state.calls) {
    c.rows = c.affects.map((a) => pairRow(a, c));
    const note = c.target === 'dns' ? `By DNS name ${c.dns}` : '';
    c.rows.forEach((r) => setStatus(r, 'queued', r.selected ? note : 'Not selected; shares this IP'));
  }
  // Pairs not sent stay visible so the list matches what was picked.
  const notSent = { ok: false };
  for (const a of state.already) {
    setStatus(pairRow(a, notSent), 'already',
      `Already ${state.mode === 'ignore' ? 'ignored' : 'active'} before this run, so it wasn't sent again.`);
  }
  for (const a of heldCalls().flatMap((c) => c.affects.filter((x) => x.selected))) {
    setStatus(pairRow(a, notSent), 'skipped', 'Skipped: other host records on this IP have this QID, and you chose not to change them.');
  }
  for (const a of state.noDns) {
    setStatus(pairRow(a, notSent), 'refused', 'Skipped: IP not in the subscription\'s VM IP list and the host has no full DNS name to use instead.');
  }
  if (!$('dns-ok').checked) {
    for (const a of state.dnsCalls.flatMap((c) => c.affects)) {
      setStatus(pairRow(a, notSent), 'skipped', 'Skipped: IP not in the subscription, and DNS-name targeting was not chosen.');
    }
  }
  $('run-rows').replaceChildren(...runRows.map((r) => r.tr));
}

function updateCounts(phase) {
  const sent = state.calls.filter((c) => c.ok).length;
  const failed = state.calls.filter((c) => c.ok === false).length;
  const n = (k) => runRows.filter((r) => r.key === k).length;
  $('bar').max = state.calls.length || 1;
  $('bar').value = phase === 'done' ? $('bar').max : sent + failed;
  $('counts').textContent = phase === 'done'
    ? [
      `${n('verified')} done`,
      n('already') ? `${n('already')} already done` : '',
      `${n('not-changed')} didn't take effect`,
      `${n('no-detection') + n('unverified')} unclear`,
      `${n('refused')} IP not in subscription`,
      `${n('failed') + n('skipped')} failed or not sent`,
      n('extra') ? `${n('extra')} other host(s) also changed` : '',
      `${runRows.filter((r) => r.hostId).length} pairs total`,
    ].filter(Boolean).join(' · ')
    : `API calls: ${sent + failed} of ${state.calls.length} (${failed} failed) · ${runRows.length} host and QID pairs`;
}

$('confirm').addEventListener('click', run);

async function run() {
  state.running = true;
  state.calls = activeCalls();
  state.extras = [];
  show('run');
  buildRunTable();
  const comment = $('comment').value.trim();
  const reopenDays = state.mode === 'ignore' ? $('reopen').value : '';
  const raw = [];
  let stop = '';

  for (const [i, c] of state.calls.entries()) {
    if (stop) {
      c.rows.forEach((r) => setStatus(r, 'skipped', stop));
      continue;
    }
    $('progress').textContent = `${verb()}: sending API call ${i + 1} of ${state.calls.length} (${targetLabel(c)})…`;
    c.rows.forEach((r) => { setStatus(r, 'sending'); r.tr.classList.add('active'); });
    c.rows[0]?.tr.scrollIntoView({ block: 'nearest' });
    updateCounts();
    try {
      const { text, tickets } = await QualysApi.ignoreVuln({
        action: state.mode,
        qids: c.qids,
        ip: c.target === 'ip' ? c.ip : undefined,
        dns: c.target === 'dns' ? c.dns : undefined,
        networkId: c.networkId,
        comments: comment,
        reopenDays,
        onWait: (s) => c.rows.forEach((r) => setStatus(r, 'waiting', `Qualys API limit reached. Retrying in ${s}s.`)),
      });
      c.ok = true;
      const expected = (t) => (c.target === 'dns' ? t.dns.toLowerCase() === c.dns.toLowerCase() : true);
      for (const r of c.rows) {
        r.ticket = tickets.find((t) => t.qid === r.qid && expected(t))?.ticket || '';
        setStatus(r, 'sent', r.ticket ? `Ticket #${r.ticket}` : '');
      }
      // dns_contains is a substring match: anything else Qualys changed wasn't picked.
      for (const t of tickets.filter((t) => !expected(t))) {
        const row = addRow({ name: t.dns, ip: t.ip, qid: t.qid }, { call: { ok: false }, extra: t });
        setStatus(row, 'extra', `Not picked. Its DNS name contains "${c.dns}", so Qualys changed it too.${t.ticket ? ` Ticket #${t.ticket}` : ''}`);
        $('run-rows').append(row.tr);
        state.extras.push(row);
      }
      raw.push(`--- ${targetLabel(c)} QIDs ${c.qids.join(',')}\n${text}`);
    } catch (e) {
      c.ok = false;
      c.error = e.message;
      c.rows.forEach((r) => setStatus(r, e.kind === 'not-in-subscription' ? 'refused' : 'failed', e.message));
      raw.push(`--- ${targetLabel(c)} QIDs ${c.qids.join(',')}\nERROR: ${e.message}`);
      if (e.kind === 'auth' || e.kind === 'permission') stop = `Stopped after a login error: ${e.message}`;
    }
    c.rows.forEach((r) => r.tr.classList.remove('active'));
    updateCounts();
  }
  $('raw').textContent = raw.join('\n\n');
  $('raw-wrap').classList.remove('hidden');

  const results = await verify();
  await QaaLog.add({
    at: new Date().toISOString(),
    account: state.account.label,
    company: state.account.company || null,
    user: state.account.username,
    platform: state.account.platformId,
    action: state.mode,
    comment,
    reopenDays: reopenDays || null,
    calls: state.calls.map((c) => ({
      target: c.target, ip: c.ip, dns: c.dns || null, networkId: c.networkId, qids: c.qids, ok: !!c.ok, error: c.error || null,
    })),
    results,
  });
  state.running = false;
  $('done').classList.remove('hidden');
  $('recheck').classList.remove('hidden');
  showIgnoredLink();
  if (state.extras.length) {
    $('undo-extra').textContent = `${state.mode === 'ignore' ? 'Restore' : 'Ignore again'} the ${state.extras.length} pair(s) changed by name match`;
    $('undo-extra').classList.remove('hidden');
  }
}

// Asks Qualys for the detection state of every pair that was sent, and updates its row.
async function verify() {
  const sent = runRows.filter((r) => r.call.ok && r.hostId);
  $('progress').textContent = 'Checking results with Qualys…';
  let det = null;
  let verifyError = '';
  if (sent.length) {
    try {
      det = await QualysApi.detections([...new Set(sent.map((r) => r.hostId))], [...new Set(sent.map((r) => r.qid))]);
    } catch (e) {
      verifyError = e.message;
    }
  }

  const want = state.mode === 'ignore';
  for (const r of sent) {
    if (!det) { setStatus(r, 'unverified', `Couldn't check: ${verifyError}`); continue; }
    const d = det.get(r.hostId)?.get(r.qid);
    if (!d) setStatus(r, 'no-detection', 'Qualys has no detection of this QID on this host.');
    else if (d.ignored === want) setStatus(r, 'verified', (want ? 'Ignored' : 'Restored') + (r.ticket ? ` · ticket #${r.ticket}` : ''));
    else setStatus(r, 'not-changed', want ? 'Still active in Qualys' : 'Still ignored in Qualys');
  }

  updateCounts('done');
  const pairs = runRows.filter((r) => r.hostId);
  const ok = pairs.filter((r) => r.key === 'verified' || r.key === 'already').length;
  $('progress').textContent = `Finished. ${ok} of ${pairs.length} pair(s) confirmed in Qualys.` +
    (ok < pairs.length ? ' Qualys can take a moment to update; use Re-check.' : '');
  return runRows.map((r) => ({
    hostId: r.hostId || null, ip: r.ip, dns: r.extra?.dns || null, qid: r.qid, ticket: r.ticket || r.extra?.ticket || null,
    outcome: r.key, detail: r.detail.textContent,
  }));
}

$('recheck').addEventListener('click', verify);

// Link to Qualys's own Remediation tickets page (where ignored tickets live) on the
// account's platform, opened in a new tab.
function showIgnoredLink() {
  $('ignored-link').href = qaaTicketsUrl(state.account.platformId);
  $('ignored-link').textContent = 'Open the Qualys Remediation tickets page in a new tab';
  $('ignored-link-wrap').classList.remove('hidden');
}

// Reverses what the name match changed on hosts that weren't picked. Each one is
// targeted by its own full DNS name, which can only match names that contain it.
$('undo-extra').addEventListener('click', async () => {
  $('undo-extra').disabled = true;
  const undo = state.mode === 'ignore' ? 'restore' : 'ignore';
  const comment = `Undo: changed by DNS name match. ${$('comment').value.trim()}`.slice(0, 255);
  for (const row of state.extras.filter((r) => r.key === 'extra')) {
    try {
      const { tickets } = await QualysApi.ignoreVuln({ action: undo, qids: [row.qid], dns: row.extra.dns, comments: comment });
      const more = tickets.filter((t) => t.dns.toLowerCase() !== row.extra.dns.toLowerCase());
      setStatus(row, 'undone', `${undo === 'restore' ? 'Restored' : 'Ignored again'}.` +
        (more.length ? ` Also matched: ${more.map((t) => t.dns).join(', ')}` : ''));
    } catch (e) {
      row.detail.textContent = `Undo failed: ${e.message}`;
    }
  }
  updateCounts('done');
  $('undo-extra').classList.add('hidden');
});

// ---------- close ----------

function close() {
  if (state.running) return;
  if (STANDALONE) window.close();
  else chrome.runtime.sendMessage({ cmd: 'close-modal' });
}
$('close').addEventListener('click', close);
$('done').addEventListener('click', close);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

init();
