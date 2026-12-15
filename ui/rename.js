// Rename assets: pick assets, set new names -> preview -> confirm -> run -> verify -> undo.
// Uses lib/tags.js for asset lookups and lib/rename.js for name rules and the update call.
const $ = (id) => document.getElementById(id);
const { el, msg } = QaaShell;
QaaShell.revealManual('in-assets');

const state = {
  items: new Map(), // asset id -> { asset, newName } (asset: see QaaTags.parseHostAssets)
  pending: {},
  plan: [], // [{ asset, newName, action, label }]
  rows: [],
  running: false,
};

const show = (step) => {
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit');
};
// Qualys's own name; an asset without one is shown in Qualys by its DNS or NetBIOS name.
const currentName = (a) => a.assetName || '';
const currentLabel = (a) => a.assetName || (a.name ? `(none; Qualys shows ${a.name})` : '(none)');
const altNames = (a) => [a.dns, a.netbios].filter(Boolean).join(' / ');

// ---------- setup ----------

async function loadForAccount() {
  state.items.clear();
  show('edit');
  if (state.pending.items?.length) await addItems(state.pending.items);
  else if (!QaaShell.standalone) msg(qaaEmptySelectionText(state.pending.page, 'Use "Add assets manually".'));
  render();
}

async function boot() {
  let started = false;
  const res = await QaaShell.start({ onAccount: async () => { if (started) await loadForAccount(); } });
  if (!res) return $('step-edit').classList.add('hidden');
  state.pending = res.pending || {};
  started = true;
  await loadForAccount();
}

// ---------- step 1: assets and new names ----------

// The New name box starts with Qualys's own name. For an asset without one it starts empty
// (no change), with the name Qualys shows as a placeholder.
const put = (a) => {
  if (!state.items.has(a.id)) state.items.set(a.id, { asset: a, newName: currentName(a) });
};

// items: page selection [{ assetUuid?, assetId?, hostId?, name?, ip? }] or manual { assetIds, hostIds, ips }.
// Same resolution as the tag window (lib/tags.js findAssets).
async function addItems(items) {
  const ids = new Set();
  const hostIds = new Set();
  let noId = 0;
  const byIp = []; // page rows with only a name and IP (VMDR list grouped by asset)
  for (const it of items) {
    if (it.assetId) ids.add(String(it.assetId));
    else if (it.hostId) hostIds.add(String(it.hostId));
    else if (it.ip && !it.ips) byIp.push(it);
    else if (it.assetIds || it.hostIds || it.ips) {
      (it.assetIds || []).forEach((x) => ids.add(x));
      (it.hostIds || []).forEach((x) => hostIds.add(x));
    } else noId++;
  }
  const ips = [...new Set(items.flatMap((it) => it.ips || []))];
  msg('Looking up assets…', 'busy');
  try {
    const { assets, missing } = await QaaTags.findAssets({ assetIds: [...ids], hostIds: [...hostIds], ips });
    for (const a of assets) put(a);
    const notes = [];
    if (missing.length) notes.push(`Not found in Qualys, skipped: ${missing.join(', ')}.`);
    // An IP can belong to more than one asset record: keep the record whose name matches the
    // row, and add nothing when that still leaves more than one.
    if (byIp.length) {
      const found = (await QaaTags.findAssets({ ips: [...new Set(byIp.map((it) => it.ip))] })).assets;
      for (const it of byIp) {
        const onIp = found.filter((a) => a.ip === it.ip);
        const named = onIp.filter((a) => it.name && String(a.name || '').toLowerCase() === it.name.toLowerCase());
        const hits = named.length ? named : onIp;
        const label = it.name ? `${it.name} (${it.ip})` : it.ip;
        if (hits.length === 1) put(hits[0]);
        else if (!hits.length) notes.push(`Not found in Qualys, skipped: ${label}.`);
        else notes.push(`${label} matches ${hits.length} assets (IDs ${hits.map((a) => a.id).join(', ')}), so none was added. Add the right one by Asset ID with "Add assets manually".`);
      }
    }
    if (noId) notes.push(`${noId} selected row(s) had no Asset ID or Host ID. Open the asset's details page or enter the ID with "Add assets manually".`);
    msg(notes.join(' '), notes.length ? 'warn' : '');
  } catch (e) {
    msg(e.message, 'bad');
  }
}

function markInput(input, item) {
  const name = input.value.trim();
  const changed = name !== currentName(item.asset);
  const bad = changed ? QaaRename.checkName(name) : '';
  input.classList.toggle('changed', changed && !bad);
  input.classList.toggle('bad', !!bad);
  input.title = bad || '';
}

function render() {
  const list = [...state.items.values()];
  $('assets').replaceChildren(...list.map((item) => {
    const a = item.asset;
    const input = el('input', { type: 'text', className: 'newname', value: item.newName, placeholder: a.assetName ? '' : a.name || '', spellcheck: false, maxLength: QaaRename.MAX + 50 });
    input.setAttribute('aria-label', `New name for asset ${a.id}`);
    input.addEventListener('input', () => { item.newName = input.value; markInput(input, item); validate(); });
    markInput(input, item);
    const del = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
    del.addEventListener('click', () => { state.items.delete(a.id); render(); });
    return el('tr', {},
      el('td', { textContent: a.id }),
      el('td', { textContent: a.ip }),
      el('td', { className: a.assetName ? '' : 'muted', textContent: currentLabel(a) }),
      el('td', { className: 'small', textContent: altNames(a) }),
      el('td', {}, input),
      el('td', {}, del));
  }));
  $('no-assets').classList.toggle('hidden', list.length > 0);
  $('asset-count').textContent = list.length ? `(${list.length})` : '';
  validate();
}

function validate() {
  $('review').disabled = ![...state.items.values()].some((it) => {
    const n = String(it.newName).trim();
    return n !== currentName(it.asset) && !QaaRename.checkName(n);
  });
}

// Bulk tools change every row's New name, then redraw. They work from the New name, or for an
// asset without a name of its own, the name Qualys shows; a row the tool doesn't change stays as it was.
const each = (f) => {
  if (!state.items.size) return msg('Add assets first.', 'bad');
  msg('');
  for (const it of state.items.values()) {
    const base = String(it.newName) || it.asset.name || '';
    const out = f(base, it.asset);
    if (out !== base) it.newName = out;
  }
  render();
};
$('do-replace').addEventListener('click', () => {
  const find = $('find').value;
  if (!find) return msg('Type the text to find.', 'bad');
  each((n) => QaaRename.replaceAll(n, find, $('replace').value, $('match-case').checked));
});
$('do-prefix').addEventListener('click', () => {
  const p = $('prefix').value;
  if (!p) return msg('Type a prefix.', 'bad');
  each((n) => p + n);
});
$('do-suffix').addEventListener('click', () => {
  const s = $('suffix').value;
  if (!s) return msg('Type a suffix.', 'bad');
  each((n) => n + s);
});
// Sets the value even when Qualys already shows it, so an asset without a name gets it as its own.
$('do-from').addEventListener('click', () => {
  if (!state.items.size) return msg('Add assets first.', 'bad');
  msg('');
  const kind = $('from').value;
  let missing = 0;
  for (const it of state.items.values()) {
    const a = it.asset;
    const v = kind === 'dns' ? a.dns : kind === 'short' ? QaaRename.shortDns(a.dns) : a.netbios;
    if (v) it.newName = v; else missing++;
  }
  render();
  if (missing) msg(`${missing} asset(s) have no ${kind === 'netbios' ? 'NetBIOS' : 'DNS'} name in Qualys; their New name wasn't changed.`, 'warn');
});
$('do-reset').addEventListener('click', () => {
  for (const it of state.items.values()) it.newName = currentName(it.asset);
  msg('');
  render();
});

$('add').addEventListener('click', async () => {
  const t = QaaTags.parseTargets($('in-assets').value);
  if (t.bad.length) return msg(`Can't read: ${t.bad.join(', ')}. Use numbers and IPv4 addresses.`, 'bad');
  if (!t.numbers.length && !t.ips.length) return msg('Enter at least one asset.', 'bad');
  const kind = $('num-kind').value;
  $('add').disabled = true;
  await addItems([{ assetIds: kind === 'asset' ? t.numbers : [], hostIds: kind === 'host' ? t.numbers : [], ips: t.ips }]);
  $('in-assets').value = '';
  $('add').disabled = false;
  render();
});

// ---------- step 2: preview ----------

$('review').addEventListener('click', async () => {
  $('review').disabled = true;
  msg('Reading current names…', 'busy');
  const gone = [];
  try {
    // Fresh read so the preview compares against Qualys now, not when the window opened.
    const fresh = await QaaTags.rereadMany([...state.items.keys()]);
    for (const [id, it] of [...state.items]) {
      const a = fresh.get(String(id));
      if (a) it.asset = { ...it.asset, ...a, id };
      else { state.items.delete(id); gone.push(id); }
    }
  } catch (e) {
    msg(e.message, 'bad');
    render();
    return;
  }
  msg(gone.length ? `Not found in Qualys on re-read, removed from the list: ${gone.join(', ')}.` : '', gone.length ? 'warn' : '');
  const { plan, dupes } = QaaRename.plan([...state.items.values()]);
  state.plan = plan;
  renderPreview(dupes);
  show('preview');
});

function renderPreview(dupes) {
  const todo = state.plan.filter((p) => p.action === 'rename');
  const noUndo = todo.filter((p) => !currentName(p.asset)).length;
  $('p-account').textContent = QaaShell.account()?.label || '';
  $('summary').textContent = `Rename ${todo.length} of ${state.plan.length} asset(s).` +
    (todo.length < state.plan.length ? ` ${state.plan.length - todo.length} won't be sent.` : '');
  const warn = [];
  if (dupes) warn.push(`${dupes} asset(s) would share a new name with another asset in this list. Qualys allows that, but check it's what you want.`);
  if (noUndo) warn.push(`${noUndo} asset(s) have no name of their own in Qualys now, so Undo can't put them back the way they were.`);
  $('p-warn').classList.toggle('hidden', !warn.length);
  $('p-warn').textContent = warn.join(' ');
  $('p-rows').replaceChildren(...state.plan.map((p) => el('tr', {},
    el('td', { textContent: p.asset.id }),
    el('td', { textContent: p.asset.ip }),
    el('td', { className: p.asset.assetName ? '' : 'muted', textContent: currentLabel(p.asset) }),
    el('td', { textContent: p.newName }),
    el('td', { className: p.action === 'rename' ? 'status-warn' : p.action === 'invalid' ? 'status-bad' : 'muted', textContent: p.label }))));
  $('confirm').textContent = todo.length ? `Rename ${todo.length} asset(s)` : 'Nothing to send';
  $('confirm').disabled = !todo.length;
}

$('back').addEventListener('click', () => {
  show('edit');
  render();
});

// ---------- step 3: run and verify ----------

const STATUS = {
  queued: ['○ Queued', 'muted'],
  sending: ['⟳ Sending…', ''],
  waiting: ['⏸ Waiting', 'status-warn'],
  sent: ['✓ Sent, checking…', 'muted'],
  failed: ['✗ Failed', 'status-bad'],
  skipped: ['– Not sent', 'muted'],
  verified: ['✓ Done', 'status-ok'],
  'not-changed': ["✗ Didn't take effect", 'status-bad'],
  unverified: ['? Not checked', 'status-warn'],
  undone: ['↺ Undone', 'muted'],
};

function setStatus(row, key, detail = '') {
  const [label, cls] = STATUS[key];
  row.key = key;
  row.st.className = `st ${cls}`;
  row.st.textContent = label;
  row.detail.textContent = detail;
}

function buildRunTable() {
  state.rows = state.plan.map((p) => {
    const st = el('td', { className: 'st' });
    const detail = el('td', { className: 'small' });
    const row = {
      asset: p.asset, action: p.action, oldName: currentName(p.asset), newName: p.newName, st, detail,
      tr: el('tr', {}, st, el('td', { textContent: p.asset.id }), el('td', { textContent: p.asset.ip }),
        el('td', { textContent: currentLabel(p.asset) }), el('td', { textContent: p.newName }), detail),
    };
    if (p.action === 'rename') setStatus(row, 'queued');
    else { setStatus(row, 'skipped', p.label); row.outcome = 'skipped'; }
    return row;
  });
  $('run-rows').replaceChildren(...state.rows.map((r) => r.tr));
}

function updateCounts() {
  const n = (k) => state.rows.filter((r) => r.key === k).length;
  $('counts').textContent = `${n('verified')} renamed, ${n('failed') + n('not-changed')} failed, ${n('unverified')} not checked, ${n('skipped')} not sent.`;
}

async function logRows(comment, rows, from, to) {
  await QaaLog.add(QaaShell.logBase('rename', {
    comment,
    results: rows.map((r) => ({
      hostId: r.asset.hostId || '', ip: r.asset.ip, target: `${r[from] || '(none)'} → ${r[to]}`, detail: `asset ${r.asset.id}`, outcome: r.outcome || r.key,
    })),
  }));
}

// Rename each row to row[field] one at a time, then re-read the assets and compare names.
// okKey is the status for a confirmed row ('verified' or 'undone').
async function applyAndVerify(rows, field, okKey) {
  let stop = null;
  for (const r of rows) {
    if (stop) { setStatus(r, 'skipped', `Stopped: ${stop}`); r.outcome = 'skipped'; continue; }
    setStatus(r, 'sending');
    r.tr.classList.add('active');
    try {
      await QaaRename.rename(r.asset.id, r[field], (s) => setStatus(r, 'waiting', `Qualys rate limit. Waiting ${s}s.`));
      setStatus(r, 'sent');
    } catch (e) {
      setStatus(r, 'failed', e.message);
      r.outcome = 'failed';
      if (['auth', 'permission', 'limit', 'network'].includes(e.kind)) stop = e.message;
    }
    r.tr.classList.remove('active');
    updateCounts();
  }
  const sentRows = rows.filter((x) => x.key === 'sent');
  let after = null;
  let afterError = '';
  try {
    after = sentRows.length ? await QaaTags.rereadMany(sentRows.map((r) => r.asset.id)) : new Map();
  } catch (e) {
    afterError = e.message;
  }
  for (const r of sentRows) {
    if (!after) { setStatus(r, 'unverified', afterError); r.outcome = 'unverified'; continue; }
    const a = after.get(String(r.asset.id));
    if (!a) { setStatus(r, 'unverified', 'Asset not found on re-read.'); r.outcome = 'unverified'; continue; }
    if (a.assetName === r[field]) {
      setStatus(r, okKey, okKey === 'undone' ? 'Old name back.' : '');
      r.outcome = okKey;
    } else {
      setStatus(r, 'not-changed', `Qualys accepted the request but the name is "${a.assetName || '(none)'}".`);
      r.outcome = 'not-changed';
    }
    updateCounts();
  }
}

$('confirm').addEventListener('click', async () => {
  if (state.running) return;
  state.running = true;
  QaaShell.setBusy(true);
  let mark;
  try {
    show('run');
    buildRunTable();
    const todo = state.rows.filter((r) => r.action === 'rename');
    $('progress').textContent = 'Renaming assets…';
    $('bar').max = todo.length || 1;
    $('bar').value = 0;
    mark = setInterval(() => { $('bar').value = todo.filter((r) => !['queued', 'sending', 'waiting'].includes(r.key)).length; }, 300);
    await applyAndVerify(todo, 'newName', 'verified');
    clearInterval(mark);
    $('bar').value = todo.length;
    $('progress').textContent = 'Finished.';
    updateCounts();
    try {
      await logRows('', state.rows, 'oldName', 'newName');
    } catch (e) {
      msg(`Couldn't write the activity log: ${e.message}`, 'warn');
    }
    // Assets that had no name of their own can't get "no name" back, so Undo skips them.
    const undoable = todo.filter((r) => r.key === 'verified' && r.oldName);
    if (undoable.length) {
      $('undo').textContent = `Undo: put the old name back on ${undoable.length} asset(s)`;
      $('undo').classList.remove('hidden');
    }
    $('done').classList.remove('hidden');
  } catch (e) {
    msg(`Run stopped: ${e.message}`, 'bad');
    $('done').classList.remove('hidden');
  } finally {
    clearInterval(mark);
    state.running = false;
    QaaShell.setBusy(false);
  }
});

$('undo').addEventListener('click', async () => {
  $('undo').disabled = true;
  state.running = true;
  QaaShell.setBusy(true);
  try {
    const rows = state.rows.filter((r) => r.key === 'verified' && r.oldName);
    await applyAndVerify(rows, 'oldName', 'undone');
    try {
      await logRows('Undo of earlier run', rows, 'newName', 'oldName');
    } catch (e) {
      msg(`Couldn't write the activity log: ${e.message}`, 'warn');
    }
    $('undo').classList.add('hidden');
  } catch (e) {
    msg(`Undo stopped: ${e.message}`, 'bad');
  } finally {
    state.running = false;
    QaaShell.setBusy(false);
  }
});

$('done').addEventListener('click', () => QaaShell.close());

boot();
