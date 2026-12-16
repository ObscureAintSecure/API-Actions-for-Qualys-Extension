// Add / remove a static tag on assets: pick tag + assets -> preview -> confirm -> run -> verify -> undo.
// Menu mode comes from the right-click item ('add' | 'remove'). Uses lib/tags.js (QPS Asset Management).
const $ = (id) => document.getElementById(id);
const { el, msg } = QaaShell;
QaaShell.revealManual('in-assets');

const state = {
  mode: 'add',
  tag: null, // { id, name, dynamic }
  assets: new Map(), // asset id -> asset (see QaaTags.parseHostAssets)
  pending: {},
  plan: [], // [{ asset, action, label }]
  rows: [],
  running: false,
};

const verbWord = () => (state.mode === 'add' ? 'Add' : 'Remove');
const opOf = (mode) => (mode === 'add' ? 'add' : 'remove');
const show = (step) => {
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit');
};
const tagNames = (a) => (a.tagsKnown ? (a.tags.map((t) => t.name || t.id).join(', ') || 'none') : 'not returned');
const tagLabel = () => `${state.tag.name} (${state.tag.id})`;

// ---------- setup ----------

// QaaShell.start calls onAccount for the first account before it returns the selection,
// so the first load happens after start(); later calls come from the account picker.
async function loadForAccount() {
  state.assets.clear();
  state.tag = null;
  $('tag-rows').replaceChildren();
  Object.assign(tree, { tags: null, t: null, filter: '' });
  tree.open.clear();
  $('tag-note').textContent = '';
  $('tag-q').placeholder = 'Search tags by name';
  $('tag-browse').textContent = 'Browse all tags';
  show('edit');
  renderTag();
  if (state.pending.items?.length) await addItems(state.pending.items);
  else if (!QaaShell.standalone) msg(qaaEmptySelectionText(state.pending.page, 'Use "Add assets manually".'));
  render();
}

async function boot() {
  let started = false;
  const res = await QaaShell.start({ onAccount: async () => { if (started) await loadForAccount(); } });
  if (!res) return $('step-edit').classList.add('hidden');
  state.pending = res.pending || {};
  if (state.pending.mode === 'add' || state.pending.mode === 'remove') state.mode = state.pending.mode;
  $('title').textContent = state.mode === 'add' ? 'Add tag to assets' : 'Remove tag from assets';
  started = true;
  await loadForAccount();
}

// ---------- step 1: tag and assets ----------

function renderTag() {
  $('tag-chosen').textContent = state.tag
    ? `${verbWord()}: ${state.tag.name} (tag ID ${state.tag.id})`
    : 'No tag chosen yet.';
  validate();
}

// "Browse all tags": every tag, loaded only when that button is clicked, shown as a tree.
// Once loaded, Search filters the tree locally (no API call) until the account changes.
const tree = { tags: null, t: null, open: new Set(), filter: '' };
const TREE_MAX_ROWS = 1000;
const DYNAMIC_NOTE = ' Only static tags can be added or removed by hand. Dynamic tags are greyed out.';

function tagRow(t, depth, toggle, isOpen) {
  const radio = el('input', { type: 'radio', name: 'tag', disabled: t.dynamic, checked: state.tag?.id === t.id });
  radio.addEventListener('change', () => { state.tag = t; renderTag(); });
  const name = el('td', {});
  name.style.paddingLeft = `${4 + depth * 18}px`;
  if (toggle) {
    const b = el('button', { type: 'button', className: 'x', textContent: isOpen ? '▾' : '▸', title: isOpen ? 'Collapse' : 'Expand' });
    b.setAttribute('aria-expanded', String(isOpen));
    b.setAttribute('aria-label', `${isOpen ? 'Collapse' : 'Expand'} ${t.name}`);
    b.addEventListener('click', () => {
      if (tree.open.has(t.id)) tree.open.delete(t.id); else tree.open.add(t.id);
      renderTree();
    });
    name.append(b);
  } else {
    name.append(el('span', { className: 'x', textContent: ' ' }));
  }
  name.append(document.createTextNode(t.name));
  return el('tr', { className: t.dynamic ? 'muted' : '' },
    el('td', {}, radio), name,
    el('td', { textContent: t.id }),
    el('td', { textContent: t.dynamic ? `Dynamic (${t.ruleType})` : 'Static' }));
}

function renderTree() {
  const q = tree.filter.toLowerCase();
  let show = null; // with a filter: matching tags plus their ancestors, all expanded
  let matches = 0;
  if (q) {
    show = new Set();
    for (const t of tree.tags) {
      if (!t.name.toLowerCase().includes(q)) continue;
      matches++;
      for (let id = t.id; id && !show.has(id); id = tree.t.parent.get(id)) show.add(id);
    }
  }
  const rows = [];
  let cut = false;
  const walk = (list, depth) => {
    for (const t of list) {
      if (show && !show.has(t.id)) continue;
      if (rows.length >= TREE_MAX_ROWS) { cut = true; return; }
      const kids = tree.t.kids.get(t.id) || [];
      const open = show ? true : tree.open.has(t.id);
      rows.push(tagRow(t, depth, !show && kids.length > 0, open));
      if (open) walk(kids, depth + 1);
    }
  };
  walk(tree.t.roots, 0);
  $('tag-rows').replaceChildren(...rows);
  const statics = tree.tags.filter((t) => !t.dynamic).length;
  $('tag-note').textContent = `${tree.tags.length} tags (${statics} static).` +
    (q ? ` ${matches} match "${tree.filter}".` : ' Click ▸ to open a branch, or search to filter.') +
    (cut ? ` Showing the first ${TREE_MAX_ROWS} rows; search to narrow it down.` : '') + DYNAMIC_NOTE;
}

async function browseTags() {
  $('tag-browse').disabled = true;
  $('tag-search').disabled = true;
  $('tag-note').textContent = '';
  msg('Loading all tags…', 'busy');
  try {
    const tags = await QaaTags.listAllTags((n) => msg(`Loading all tags… ${n} so far`, 'busy'));
    tree.tags = tags;
    tree.t = QaaTags.tagTree(tags);
    tree.open.clear();
    tree.filter = $('tag-q').value.trim();
    $('tag-q').placeholder = 'Filter tags by name';
    $('tag-browse').textContent = 'Reload all tags';
    msg('');
    renderTree();
  } catch (e) {
    msg(e.message, 'bad');
  } finally {
    $('tag-browse').disabled = false;
    $('tag-search').disabled = false;
  }
}
$('tag-browse').addEventListener('click', browseTags);

async function searchTags() {
  const q = $('tag-q').value.trim();
  if (tree.tags) {
    tree.filter = q;
    return renderTree();
  }
  if (!q) return msg('Type part of a tag name.', 'bad');
  msg('');
  $('tag-search').disabled = true;
  $('tag-note').textContent = 'Searching…';
  try {
    const { tags, more } = await QaaTags.searchTags(q);
    $('tag-note').textContent = `${tags.length} tag(s) found.` + (more ? ' Qualys has more matches; make the search more specific.' : '') +
      DYNAMIC_NOTE;
    $('tag-rows').replaceChildren(...tags.map((t) => {
      const radio = el('input', { type: 'radio', name: 'tag', disabled: t.dynamic });
      radio.addEventListener('change', () => {
        state.tag = t;
        renderTag();
      });
      return el('tr', { className: t.dynamic ? 'muted' : '' },
        el('td', {}, radio),
        el('td', { textContent: t.name }),
        el('td', { textContent: t.id }),
        el('td', { textContent: t.dynamic ? `Dynamic (${t.ruleType})` : 'Static' }),
      );
    }));
    if (state.tag && !tags.some((t) => t.id === state.tag.id)) state.tag = null;
    renderTag();
  } catch (e) {
    $('tag-note').textContent = '';
    msg(e.message, 'bad');
  } finally {
    $('tag-search').disabled = false;
  }
}
$('tag-search').addEventListener('click', searchTags);
$('tag-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchTags(); });

// items: page selection [{ assetUuid?, assetId?, hostId?, qid? }] (qid ignored, duplicates collapsed),
// or manual { assetIds, hostIds, ips }.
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
    for (const a of assets) state.assets.set(a.id, a);
    const notes = [];
    if (missing.length) notes.push(`Not found in Qualys, skipped: ${missing.join(', ')}.`);
    // An IP can belong to more than one asset record, so keep only the record whose name
    // matches the row, and add nothing when that still leaves more than one.
    if (byIp.length) {
      const found = (await QaaTags.findAssets({ ips: [...new Set(byIp.map((it) => it.ip))] })).assets;
      for (const it of byIp) {
        const onIp = found.filter((a) => a.ip === it.ip);
        const named = onIp.filter((a) => it.name && String(a.name || '').toLowerCase() === it.name.toLowerCase());
        const hits = named.length ? named : onIp;
        const label = it.name ? `${it.name} (${it.ip})` : it.ip;
        if (hits.length === 1) state.assets.set(hits[0].id, hits[0]);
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

function render() {
  const rows = [...state.assets.values()];
  $('assets').replaceChildren(...rows.map((a) => {
    const del = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
    del.addEventListener('click', () => {
      state.assets.delete(a.id);
      render();
    });
    return el('tr', {},
      el('td', { textContent: a.id }),
      el('td', { textContent: a.name }),
      el('td', { textContent: a.ip }),
      el('td', { className: 'small', textContent: tagNames(a) }),
      el('td', {}, del));
  }));
  $('no-assets').classList.toggle('hidden', rows.length > 0);
  $('asset-count').textContent = rows.length ? `(${rows.length})` : '';
  validate();
}

function validate() {
  $('review').disabled = !(state.tag && !state.tag.dynamic && state.assets.size);
}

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
  msg('Reading current tags…', 'busy');
  const gone = [];
  try {
    // Fresh read so the preview reflects Qualys now, not what was read when the page opened.
    const freshById = await QaaTags.rereadMany([...state.assets.keys()]);
    for (const id of [...state.assets.keys()]) {
      const fresh = freshById.get(String(id));
      if (fresh) state.assets.set(id, { ...state.assets.get(id), ...fresh, id });
      else {
        state.assets.delete(id);
        gone.push(id);
      }
    }
  } catch (e) {
    msg(e.message, 'bad');
    render();
    return;
  }
  msg(gone.length ? `Not found in Qualys on re-read, removed from the list: ${gone.join(', ')}.` : '', gone.length ? 'warn' : '');
  state.plan = [...state.assets.values()].map((asset) => ({ asset, ...QaaTags.planFor(asset, state.tag.id, state.mode) }));
  renderPreview();
  show('preview');
});

function renderPreview() {
  const todo = state.plan.filter((p) => p.action !== 'noop');
  const unknown = state.plan.some((p) => !p.asset.tagsKnown);
  $('p-account').textContent = QaaShell.account()?.label || '';
  $('summary').replaceChildren(`${verbWord()} tag `, el('strong', { className: 'tag-name', textContent: state.tag.name }),
    ` (${state.tag.id}) ${state.mode === 'add' ? 'on' : 'from'} ${todo.length} of ${state.plan.length} asset(s).` +
    (todo.length < state.plan.length ? ` ${state.plan.length - todo.length} need no change and won't be sent.` : ''));
  $('p-warn').classList.toggle('hidden', !unknown);
  $('p-warn').textContent = unknown ? "Qualys didn't return the tag list for some assets, so the current state is unknown. Those will be sent anyway." : '';
  $('p-rows').replaceChildren(...state.plan.map((p) => el('tr', {},
    el('td', { textContent: p.asset.id }),
    el('td', { textContent: p.asset.name }),
    el('td', { textContent: p.asset.ip }),
    el('td', { className: 'small', textContent: tagNames(p.asset) }),
    el('td', { className: p.action === 'noop' ? 'muted' : 'status-warn', textContent: p.label }))));
  $('confirm').textContent = todo.length ? `${verbWord()} tag on ${todo.length} asset(s)` : 'Nothing to send';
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
  already: ['✓ Already done', 'status-ok'],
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
      asset: p.asset, action: p.action, st, detail,
      tr: el('tr', {}, st, el('td', { textContent: p.asset.id }), el('td', { textContent: p.asset.name }), el('td', { textContent: p.asset.ip }), detail),
    };
    if (p.action === 'noop') setStatus(row, 'already', p.label);
    else setStatus(row, 'queued');
    return row;
  });
  $('run-rows').replaceChildren(...state.rows.map((r) => r.tr));
}

function updateCounts() {
  const n = (k) => state.rows.filter((r) => r.key === k).length;
  $('counts').textContent = `${n('verified')} done, ${n('already')} already done, ${n('failed') + n('not-changed')} failed, ${n('unverified')} not checked.`;
}

async function logRows(action, comment, rows) {
  await QaaLog.add(QaaShell.logBase(action, {
    comment,
    results: rows.map((r) => ({
      hostId: r.asset.hostId || '', ip: r.asset.ip, target: tagLabel(), detail: `asset ${r.asset.id}`, outcome: r.outcome || r.key,
    })),
  }));
}

// Apply `op` to each row sequentially, then re-read each asset and check the tag list.
// okKey is the status for a verified row ('verified' or 'undone').
async function applyAndVerify(rows, op, okKey) {
  const wantTag = op === 'add';
  let stop = null;
  for (const r of rows) {
    if (stop) { setStatus(r, 'skipped', `Stopped: ${stop}`); r.outcome = 'skipped'; continue; }
    setStatus(r, 'sending');
    r.tr.classList.add('active');
    try {
      await QaaTags.applyTag(r.asset.id, op, state.tag.id, (s) => setStatus(r, 'waiting', `Qualys rate limit. Waiting ${s}s.`));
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
    try {
      if (!after) throw new Error(afterError);
      const a = after.get(String(r.asset.id)) || null;
      if (!a || !a.tagsKnown) { setStatus(r, 'unverified', "Qualys didn't return the tag list."); r.outcome = 'unverified'; continue; }
      r.asset = { ...r.asset, ...a };
      const has = a.tags.some((t) => t.id === String(state.tag.id));
      if (has === wantTag) { setStatus(r, okKey, okKey === 'undone' ? 'Reversed.' : ''); r.outcome = okKey === 'undone' ? 'undone' : 'verified'; }
      else { setStatus(r, 'not-changed', `Qualys accepted the request but the tag ${wantTag ? 'is not on' : 'is still on'} the asset.`); r.outcome = 'not-changed'; }
    } catch (e) {
      setStatus(r, 'unverified', e.message);
      r.outcome = 'unverified';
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
  const todo = state.rows.filter((r) => r.action !== 'noop');
  $('progress').textContent = `${verbWord()} tag ${tagLabel()}…`;
  $('bar').max = todo.length || 1;
  $('bar').value = 0;
  const op = opOf(state.mode);
  mark = setInterval(() => { $('bar').value = todo.filter((r) => r.key !== 'queued' && r.key !== 'sending' && r.key !== 'waiting').length; }, 300);
  await applyAndVerify(todo, op, 'verified');
  clearInterval(mark);
  $('bar').value = todo.length;
  $('progress').textContent = 'Finished.';
  updateCounts();
  try {
    await logRows(`tag-${op}`, '', state.rows.map((r) => ({ ...r, outcome: r.outcome || (r.key === 'already' ? 'already' : r.key) })));
  } catch (e) {
    msg(`Couldn't write the activity log: ${e.message}`, 'warn');
  }
  const changed = todo.filter((r) => r.key === 'verified');
  if (changed.length) {
    $('undo').textContent = `Undo: ${state.mode === 'add' ? 'remove' : 'add back'} the tag on ${changed.length} asset(s)`;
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
  const undoOp = state.mode === 'add' ? 'remove' : 'add';
  const rows = state.rows.filter((r) => r.key === 'verified');
  await applyAndVerify(rows, undoOp, 'undone');
  try {
    await logRows(`tag-${undoOp}`, 'Undo of earlier run', rows);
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
