// Auth records flow: pick IPs + record type + record -> preview -> confirm -> run -> verify -> undo.
// Modes: 'add' (add IPs to a record) and 'move' (move IPs from the record(s) of the same type
// that cover them to the chosen record). All writes go through AuthRecords.updateRecord, which
// sends only the record id and add_ips / remove_ips.
const $ = (id) => document.getElementById(id);
const { el } = QaaShell;
const msg = QaaShell.msg;
QaaShell.revealManual('in-ips');
const AR = AuthRecords;

const state = {
  mode: 'add',
  items: new Map(), // text -> { item, from: Set<string> }
  lists: {},
  errors: {},
  pending: {},
  rows: [],
  batches: [],
  target: null, // { type, id, title }
  runRows: [],
  undoBatches: null,
  running: false,
};
let started = false;

const STATUS = {
  queued: ['○ Queued', 'muted'],
  sending: ['⟳ Sending…', ''],
  sent: ['✓ Sent, checking…', 'muted'],
  failed: ['✗ Failed', 'status-bad'],
  rolled: ['✗ Failed, rolled back', 'status-bad'],
  rollfail: ['✗ Failed, rollback failed', 'status-bad'],
  unknown: ['? Outcome unknown', 'status-warn'],
  skipped: ['– Not sent', 'muted'],
  blocked: ['– Blocked', 'status-bad'],
  already: ['✓ Already done', 'status-ok'],
  verified: ['✓ Done', 'status-ok'],
  'not-changed': ["✗ Didn't take effect", 'status-bad'],
  unverified: ['? Not checked', 'status-warn'],
};

const show = (step) => {
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit');
};
const typeLabel = (k) => AR.typeOf(k).label;
const verb = () => (state.mode === 'add' ? 'Add' : 'Move');

// ---------- setup ----------

function setMode(mode) {
  state.mode = mode;
  document.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
  $('title').textContent = mode === 'add' ? 'Add IPs to an authentication record' : 'Move IPs between authentication records';
  $('record-label').textContent = mode === 'add' ? 'Add to record' : 'Move to record';
  renderItems();
}

async function loadAccount() {
  state.items.clear();
  state.lists = {};
  msg('Reading authentication records…', 'busy');
  const r = await AR.listAll();
  state.lists = r.lists;
  state.errors = r.errors;
  const errs = Object.entries(r.errors).map(([k, m]) => `${typeLabel(k)}: ${m}`);
  msg(errs.length ? `Couldn't read some record types (the account may lack the role, or the type isn't enabled):\n${errs.join('\n')}` : '', errs.length ? 'warn' : '');
  $('type').replaceChildren(...AR.TYPES.map((t) => el('option', { value: t.key, textContent: t.label + (r.errors[t.key] ? ' (unavailable)' : '') })));
  fillRecords();
  if (state.pending.items?.length) await addPageItems(state.pending.items);
  else if (!QaaShell.standalone) msg(qaaEmptySelectionText(state.pending.page, 'Use "Add IPs manually".'), '');
  renderItems();
}

function fillRecords() {
  const key = $('type').value;
  const all = state.lists[key] || [];
  const usable = all.filter((r) => !r.tagBased);
  $('record').replaceChildren(...usable.map((r) => el('option', { value: r.id, textContent: `${r.title} (${r.id})` })));
  const t = AR.typeOf(key);
  const notes = [];
  if (all.length - usable.length) notes.push(`${all.length - usable.length} record(s) use tags instead of IPs and can't be edited here.`);
  if (t.ipSetUnconfirmed) notes.push('UNVERIFIED: the docs do not show IP lists for this type, so "covered today by" may be incomplete.');
  if (!usable.length && !state.errors[key]) notes.push('No records of this type.');
  $('type-note').textContent = notes.join(' ');
  renderItems();
  validate();
}

// Page items are hosts: resolve each to its IP(s) via host ID / Asset ID.
async function addPageItems(items) {
  msg('Looking up hosts…', 'busy');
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
      if (!hosts.length) missing.add(i.hostId ? `host ${i.hostId}` : i.ip || (i.assetId ? `asset ${i.assetId}` : 'an asset (open its Asset Details page first, or enter its IP)'));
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

function coverageText(item) {
  const cov = AR.coverageOf(item, state.lists);
  if (!cov.length) return 'No record';
  return cov.map((c) => `${typeLabel(c.type)}: ${c.rec.title} (${c.rec.id})${c.full ? '' : ' (part)'}`).join('; ');
}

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
  $('review').disabled = !(state.items.size && $('record').value);
}

document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => setMode(r.value)));
$('type').addEventListener('change', fillRecords);
$('record').addEventListener('change', validate);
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

const targetRec = () => (state.lists[state.target.type] || []).find((r) => r.id === state.target.id);

$('review').addEventListener('click', async () => {
  $('review').disabled = true;
  try {
    const type = $('type').value;
    const id = $('record').value;
    const rec = (state.lists[type] || []).find((r) => r.id === id);
    state.target = { type, id, title: rec?.title || id };
    msg('Re-reading authentication records…', 'busy');
    const fresh = await AR.listAll();
    if (fresh.errors[type]) throw new Error(`Couldn't read ${typeLabel(type)} records: ${fresh.errors[type]}`);
    state.lists = fresh.lists;
    state.errors = fresh.errors;
    const items = [...state.items.values()].map((r) => r.item);
    let subEntries = null;
    if (state.mode === 'add') {
      msg("Checking the subscription's IP list…", 'busy');
      subEntries = (await QualysApi.ipsInSubscription(items.map((i) => i.text))).map(AR.parseEntry).filter(Boolean);
    }
    msg('');
    state.rows = AR.plan({ mode: state.mode, items, target: state.target, lists: state.lists, subEntries });
    state.batches = AR.buildBatches(state.rows, state.mode, state.target);
    renderPreview();
    show('preview');
  } catch (e) {
    msg(e.message, 'bad');
  } finally {
    validate();
  }
});

const joinList = (a) => (a.length ? a.join(', ') : '—');

function renderPreview() {
  const T = state.target;
  const targetName = `${typeLabel(T.type)} record ${T.title} (${T.id})`;
  const change = state.rows.filter((r) => r.status === 'change');
  const blocked = state.rows.filter((r) => r.status === 'blocked');
  const already = state.rows.filter((r) => r.status === 'already');
  $('p-account').textContent = QaaShell.account()?.label || '';
  $('summary').textContent = `${verb()} ${change.length} IP${change.length === 1 ? '' : 's'} ${state.mode === 'add' ? 'to' : 'to'} ${targetName}.`
    + (already.length ? ` ${already.length} already done.` : '') + (blocked.length ? ` ${blocked.length} blocked.` : '');
  const li = (r) => el('li', { textContent: `${r.item.text}: ${r.reason}` });
  $('blocked-list').replaceChildren(...blocked.map(li));
  $('blocked').classList.toggle('hidden', !blocked.length);
  $('already-list').replaceChildren(...already.map(li));
  $('already').classList.toggle('hidden', !already.length);

  $('p-rows').replaceChildren(...state.rows.map((r) => {
    const now = r.coverage.filter((c) => c.type === T.type).map((c) => `${c.rec.title} (${c.rec.id})`);
    const result = r.status === 'change' ? (state.mode === 'add' ? 'Will be added' : 'Will be moved')
      : r.status === 'already' ? 'Already done' : 'Blocked';
    return el('tr', {},
      el('td', { textContent: r.item.text }),
      el('td', { className: 'small', textContent: joinList(now) }),
      el('td', { className: 'small', textContent: r.status === 'blocked' ? '—' : `${T.title} (${T.id})` }),
      el('td', { className: `small ${r.status === 'blocked' ? 'status-bad' : r.status === 'already' ? 'status-ok' : ''}`, textContent: result }));
  }));

  const per = new Map();
  for (const b of state.batches) {
    for (const s of b.steps) {
      const key = `${s.type}:${s.id}`;
      const g = per.get(key) || { name: `${typeLabel(s.type)}: ${s.title} (${s.id})`, add: [], remove: [] };
      g[s.op === 'add' ? 'add' : 'remove'].push(...s.entries);
      per.set(key, g);
    }
  }
  $('p-recs').replaceChildren(...[...per.values()].map((g) => el('tr', {},
    el('td', { textContent: g.name }),
    el('td', { className: 'small', textContent: joinList(g.add) }),
    el('td', { className: 'small', textContent: joinList(g.remove) }))));

  $('order-note').textContent = state.mode === 'move'
    ? `Order: IPs are removed from their current record first, then added to the target, because Qualys keeps an IP in one record. If the add fails, the removed IPs are put back. Sent in ${state.batches.length} group${state.batches.length === 1 ? '' : 's'} of up to ${AR.BATCH_ITEMS}.`
    : `Sent in ${state.batches.length} call${state.batches.length === 1 ? '' : 's'} of up to ${AR.BATCH_ITEMS} IPs. Only the record ID and the IPs are sent: never the title or login.`;
  $('confirm').textContent = `${verb()} ${change.length} IP${change.length === 1 ? '' : 's'}`;
  // Moves that cut a piece out of a stored range need an explicit OK.
  const splits = change.flatMap((r) => (r.splits || []).map((t) => `${r.item.text}: splits ${t}`));
  $('split-list').replaceChildren(...splits.map((t) => el('li', { textContent: t })));
  $('split').classList.toggle('hidden', !splits.length);
  $('split-ok').checked = false;
  const gate = () => { $('confirm').disabled = !change.length || (splits.length > 0 && !$('split-ok').checked); };
  $('split-ok').onchange = gate;
  gate();
}

$('back').addEventListener('click', () => show('edit'));

// ---------- step 3: run ----------

function setStatus(row, key, detail) {
  const [label, cls] = STATUS[key];
  row.key = key;
  row.st.className = `st ${cls}`;
  row.st.textContent = label;
  if (detail !== undefined) row.detail.textContent = detail;
}

function buildRunTable(rows, noteFor) {
  state.runRows = rows.map((r) => {
    const st = el('td', { className: 'st' });
    const detail = el('td', { className: 'small' });
    const row = { row: r, st, detail, tr: el('tr', {}, st, el('td', { textContent: r.item.text }), detail) };
    if (r.status === 'change') setStatus(row, 'queued', noteFor(r));
    else if (r.status === 'already') setStatus(row, 'already', r.reason);
    else setStatus(row, 'blocked', r.reason);
    return row;
  });
  $('run-rows').replaceChildren(...state.runRows.map((x) => x.tr));
}

const fromText = (r) => (r.removes.length ? r.removes.map((s) => `${s.rec.title} (${s.rec.id})`).join(', ') : 'none');
const toText = () => `${state.target.title} (${state.target.id})`;

function updateCounts() {
  const c = (k) => state.runRows.filter((x) => x.key === k).length;
  $('counts').textContent = `Done ${c('verified')}, already ${c('already')}, failed ${c('failed') + c('rolled') + c('rollfail')}, not changed ${c('not-changed')}, blocked/not sent ${c('blocked') + c('skipped')}.`;
  $('bar').value = state.runRows.filter((x) => !['queued', 'sending', 'sent'].includes(x.key)).length;
}

// Runs batches in order; stops at the first failed batch (after its rollback). kind: 'do' | 'undo'.
async function execute(batches, kind) {
  const rowOf = new Map(state.runRows.map((x) => [x.row, x]));
  const results = new Map();
  let stop = false;
  for (const b of batches) {
    const rr = b.rows.map((r) => rowOf.get(r));
    if (stop) { rr.forEach((x) => setStatus(x, 'skipped', 'Not sent: an earlier group failed.')); continue; }
    rr.forEach((x) => setStatus(x, 'sending', ''));
    $('progress').textContent = `${kind === 'undo' ? 'Undoing' : 'Updating'} ${b.steps.map((s) => `${s.title} (${s.id})`).join(', ')}…`;
    const res = await AR.runBatch(b, {
      onWait: (s) => { $('progress').textContent = `Qualys asked us to wait ${s}s…`; },
      onStep: (s, ph, err) => {
        const what = `${s.op === 'add' ? 'adding to' : 'removing from'} ${s.title} (${s.id})`;
        if (ph === 'sending') rr.forEach((x) => { x.detail.textContent = `${what}…`; });
        if (ph === 'rollback') rr.forEach((x) => { x.detail.textContent = `Rolling back: ${what}…`; });
      },
    });
    if (res.ok) rr.forEach((x) => setStatus(x, 'sent', 'Sent, checking…'));
    else {
      stop = true;
      const s = res.failedStep;
      const base = `${s.op === 'add' ? 'Add to' : 'Remove from'} ${s.title} (${s.id}) failed: ${res.error}`;
      for (const x of rr) {
        if (res.unknown) setStatus(x, 'unknown', `${base}. The connection failed, so Qualys may or may not have applied it. Nothing was rolled back; see the re-check below.`);
        else if (res.rolledBack === true) setStatus(x, 'rolled', `${base}. Earlier steps were reversed, nothing changed for this IP.`);
        else if (res.rolledBack === false) setStatus(x, 'rollfail', `${base}. ROLLBACK FAILED (${res.rollbackError}). Check these records in Qualys now.`);
        else setStatus(x, 'failed', `${base}. Nothing was changed for this IP.`);
      }
    }
    results.set(b, res);
    updateCounts();
  }
  return results;
}

async function verifyAndLog(kind, rowsTried) {
  $('progress').textContent = 'Re-reading the records to check…';
  let fresh = null;
  try {
    fresh = await AR.listAll();
    state.lists = fresh.lists;
  } catch { /* leave unverified */ }
  const rowOf = new Map(state.runRows.map((x) => [x.row, x]));
  for (const r of rowsTried) {
    const x = rowOf.get(r);
    if (x.key === 'unknown' && fresh && !fresh.errors[state.target.type]) {
      // Connection failed mid-call: say what the records show now.
      const ok = kind === 'undo' ? AR.verifyUndo(r, state.mode, state.target, fresh.lists) : AR.verifyRow(r, state.mode, state.target, fresh.lists);
      const where = AR.coverageOf(r.item, fresh.lists).filter((c) => AR.typeOf(c.type).group === AR.typeOf(state.target.type).group)
        .map((c) => `${c.rec.title} (${c.rec.id})`);
      if (ok === 'verified') setStatus(x, 'verified', 'Applied, despite the connection error.');
      else setStatus(x, 'unknown', `Not applied as planned. Now in: ${where.length ? where.join(', ') : 'no record of this type'}. Check it in Qualys.`);
      continue;
    }
    if (x.key !== 'sent') continue;
    const outcome = !fresh || fresh.errors[state.target.type] ? 'unverified'
      : kind === 'undo' ? AR.verifyUndo(r, state.mode, state.target, fresh.lists) : AR.verifyRow(r, state.mode, state.target, fresh.lists);
    const d = kind === 'undo' ? `Back to: ${fromText(r)}` : `${fromText(r)} -> ${toText()}`;
    setStatus(x, outcome, outcome === 'verified' ? d : outcome === 'unverified' ? 'Sent, but the records could not be re-read to check.' : "Qualys accepted the call but the record doesn't show the change.");
  }
  updateCounts();
  await logRun(kind);
}

async function logRun(kind) {
  const T = state.target;
  const target = `${typeLabel(T.type)} record ${T.title} (${T.id})`;
  const results = state.runRows.map((x) => {
    const r = x.row;
    const outcome = x.key === 'blocked' ? 'skipped' : x.key === 'rolled' || x.key === 'rollfail' ? 'failed' : x.key;
    const detail = kind === 'undo' ? `undo: ${toText()} -> ${fromText(r)}`
      : state.mode === 'move' ? `${fromText(r)} -> ${toText()}` : `none -> ${toText()}`;
    return { ip: r.item.text, target, detail: x.key === 'blocked' ? `${detail} (${r.reason})` : detail, outcome };
  });
  try {
    await QaaLog.add(QaaShell.logBase(state.mode === 'add' ? 'auth-add' : 'auth-move', { comment: kind === 'undo' ? 'Undo' : '', results }));
  } catch { /* the log is best effort */ }
}

function setUndo() {
  const done = state.runRows.filter((x) => x.key === 'verified' && x.row.status === 'change').map((x) => x.row);
  state.undoRows = done;
  state.undoArmed = false;
  $('undo').classList.toggle('hidden', !done.length);
  $('undo-note').classList.add('hidden');
  $('undo').textContent = `Undo ${done.length} IP${done.length === 1 ? '' : 's'}`;
}

$('undo').addEventListener('click', async () => {
  if (state.running || !state.undoRows?.length) return;
  const rows = state.undoRows;
  if (!state.undoArmed) {
    state.undoArmed = true;
    $('undo').textContent = `Confirm undo of ${rows.length} IP${rows.length === 1 ? '' : 's'}`;
    $('undo-note').textContent = state.mode === 'add'
      ? `Removes ${rows.map((r) => r.item.text).slice(0, 5).join(', ')}${rows.length > 5 ? ', …' : ''} from ${state.target.title} (${state.target.id}).`
      : `Removes these IPs from ${state.target.title} (${state.target.id}) and puts each back in the record it came from.`;
    $('undo-note').classList.remove('hidden');
    return;
  }
  state.running = true;
  QaaShell.setBusy(true);
  try {
    $('undo').disabled = true;
    $('done').classList.add('hidden');
    $('progress').textContent = 'Re-reading the records before undoing…';
    const fresh = await AR.listAll();
    if (fresh.errors[state.target.type]) throw new Error(`Couldn't read ${typeLabel(state.target.type)} records: ${fresh.errors[state.target.type]}`);
    state.lists = fresh.lists;
    const blocks = AR.undoBlocks(rows, state.target, state.lists);
    const doRows = rows.filter((r) => !blocks.has(r));
    buildRunTable(rows, (r) => `Undo: back to ${fromText(r)}`);
    for (const x of state.runRows) if (blocks.has(x.row)) setStatus(x, 'blocked', blocks.get(x.row));
    $('bar').max = Math.max(1, rows.length);
    if (doRows.length) {
      const batches = AR.undoBatches(AR.buildBatches(doRows.map((r) => ({ ...r, status: 'change' })), state.mode, state.target)
        .map((b) => ({ ...b, rows: b.rows.map((c) => doRows.find((r) => r.item.text === c.item.text)) })));
      await execute(batches, 'undo');
      await verifyAndLog('undo', doRows);
    }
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
    buildRunTable(state.rows, (r) => `${fromText(r)} -> ${toText()}`);
    $('bar').max = Math.max(1, state.rows.length);
    updateCounts();
    await execute(state.batches, 'do');
    await verifyAndLog('do', state.rows);
    $('progress').textContent = 'Finished.';
    setUndo();
  } catch (e) {
    $('progress').textContent = `Stopped: ${e.message}. Check the records in Qualys.`;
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
      if (!started) { started = true; setMode(state.pending.mode === 'move' ? 'move' : 'add'); }
      await loadAccount();
    },
  });
  if (!ctx) $('step-edit').classList.add('hidden');
})();
