// Set tag criticality: pick tags (+ optional children) and a score -> preview -> confirm ->
// run -> verify -> undo. One update/am/tag/<id> call per tag. Uses lib/tagtools.js.
const $ = (id) => document.getElementById(id);
const { el, msg } = QaaShell;
const TT = QaaTagTools;

const state = { plan: [], rows: [], running: false, score: null };

const show = (step) => {
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit');
};

const picker = QaaTagPicker.create({
  rows: $('tag-rows'), note: $('tag-note'), q: $('tag-q'), search: $('tag-search'), browse: $('tag-browse'),
  multi: true,
  disabled: (t) => (TT.isSystem(t) ? 'Qualys system tag, can\'t be changed' : ''),
  onChange: () => validate(),
});

function validate() {
  const n = picker.selected().length;
  $('chosen').textContent = n ? `${n} tag(s) ticked${$('with-kids').checked ? ', plus their child tags' : ''}.` : 'No tags ticked yet.';
  $('review').disabled = !(n && $('score').value);
}
$('score').addEventListener('change', validate);
$('with-kids').addEventListener('change', validate);

async function boot() {
  let started = false;
  const res = await QaaShell.start({ onAccount: async () => { if (started) { picker.reset(); show('edit'); msg(''); } } });
  if (!res) return $('step-edit').classList.add('hidden');
  started = true;
  validate();
}

// ---------- step 2: preview ----------

$('review').addEventListener('click', async () => {
  $('review').disabled = true;
  try {
    let picked = picker.selected();
    if ($('with-kids').checked) {
      const all = await picker.ensureAll();
      const kids = TT.descendants(all.t, picked.map((t) => t.id));
      const ids = new Set(picked.map((t) => t.id));
      picked = [...picked, ...kids.filter((t) => !ids.has(t.id))];
    }
    msg('Reading the tags…', 'busy');
    // Fresh read so "Now" is the current score in Qualys.
    const fresh = await TT.getTags(picked.map((t) => t.id));
    const gone = picked.filter((t) => !fresh.has(t.id));
    msg(gone.length ? `Not found in Qualys any more, left out: ${gone.map((t) => t.name).join(', ')}.` : '', gone.length ? 'warn' : '');
    state.score = Number($('score').value);
    state.plan = TT.planCriticality(picked.filter((t) => fresh.has(t.id)).map((t) => fresh.get(t.id)), state.score);
    renderPreview();
    show('preview');
  } catch (e) {
    msg(e.message, 'bad');
  } finally {
    validate();
  }
});

function renderPreview() {
  const todo = state.plan.filter((p) => p.action === 'set');
  const noUndo = todo.filter((p) => p.noUndo).length;
  $('p-account').textContent = QaaShell.account()?.label || '';
  $('summary').replaceChildren('Set criticality ', el('strong', { className: 'tag-name', textContent: String(state.score) }),
    ` on ${todo.length} of ${state.plan.length} tag(s).` +
    (todo.length < state.plan.length ? ` ${state.plan.length - todo.length} won't be sent.` : ''));
  const warn = ['This changes the TruRisk score of every asset that has these tags.'];
  if (noUndo) warn.push(`${noUndo} tag(s) have no score now. The API can't clear a score, so Undo can't put those back to none.`);
  $('p-warn').textContent = warn.join(' ');
  $('p-warn').classList.remove('hidden');
  $('p-rows').replaceChildren(...state.plan.map((p) => el('tr', {},
    el('td', { textContent: p.tag.name }),
    el('td', { textContent: p.tag.id }),
    el('td', { textContent: p.tag.dynamic ? `Dynamic (${p.tag.ruleType})` : 'Static' }),
    el('td', { textContent: p.old || 'none' }),
    el('td', { className: p.action === 'set' ? 'status-warn' : 'muted', textContent: p.label }))));
  $('confirm').textContent = todo.length ? `Set criticality on ${todo.length} tag(s)` : 'Nothing to send';
  $('confirm').disabled = !todo.length;
}

$('back').addEventListener('click', () => show('edit'));

// ---------- step 3: run and verify ----------

const STATUS = {
  queued: ['○ Queued', 'muted'],
  sending: ['⟳ Sending…', ''],
  waiting: ['⏸ Waiting', 'status-warn'],
  sent: ['✓ Sent, checking…', 'muted'],
  failed: ['✗ Failed', 'status-bad'],
  skipped: ['– Not sent', 'muted'],
  verified: ['✓ Done', 'status-ok'],
  already: ['✓ Already set', 'status-ok'],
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
    const row = { ...p, st, detail, tr: el('tr', {}, st, el('td', { textContent: p.tag.name }), el('td', { textContent: p.tag.id }), el('td', { textContent: p.old || 'none' }), detail) };
    if (p.action === 'noop') setStatus(row, 'already', p.label);
    else if (p.action === 'blocked') setStatus(row, 'skipped', p.label.replace(/^Not sent: /, ''));
    else setStatus(row, 'queued');
    return row;
  });
  $('run-rows').replaceChildren(...state.rows.map((r) => r.tr));
}

function updateCounts() {
  const n = (k) => state.rows.filter((r) => r.key === k).length;
  $('counts').textContent = `${n('verified')} done, ${n('already')} already set, ${n('failed') + n('not-changed')} failed, ${n('unverified')} not checked.`;
}

// Send `scoreOf(row)` to each row, then re-read and compare. okKey: 'verified' or 'undone'.
async function applyAndVerify(rows, scoreOf, okKey) {
  let stop = null;
  for (const r of rows) {
    if (stop) { setStatus(r, 'skipped', `Stopped: ${stop}`); continue; }
    setStatus(r, 'sending');
    r.tr.classList.add('active');
    try {
      await TT.setCriticality(r.tag.id, scoreOf(r), (s) => setStatus(r, 'waiting', `Qualys rate limit. Waiting ${s}s.`));
      setStatus(r, 'sent');
    } catch (e) {
      setStatus(r, 'failed', e.message);
      if (['auth', 'permission', 'limit', 'network'].includes(e.kind)) stop = e.message;
    }
    r.tr.classList.remove('active');
    updateCounts();
  }
  const sent = rows.filter((r) => r.key === 'sent');
  if (!sent.length) return;
  let fresh;
  try {
    fresh = await TT.getTags(sent.map((r) => r.tag.id));
  } catch (e) {
    for (const r of sent) setStatus(r, 'unverified', e.message);
    return updateCounts();
  }
  for (const r of sent) {
    const t = fresh.get(r.tag.id);
    if (!t) setStatus(r, 'unverified', 'Not returned when read back.');
    else if (!t.criticality) setStatus(r, 'unverified', 'Qualys didn\'t return the score when read back.');
    else if (t.criticality === String(scoreOf(r))) setStatus(r, okKey, okKey === 'undone' ? `Back to ${scoreOf(r)}.` : '');
    else setStatus(r, 'not-changed', `Qualys accepted the request but the score is ${t.criticality}.`);
  }
  updateCounts();
}

async function logRows(action, comment, rows, fromOf, toOf) {
  await QaaLog.add(QaaShell.logBase(action, {
    comment,
    results: rows.map((r) => ({
      hostId: '', ip: '', target: r.tag.name, detail: `tag ${r.tag.id}: ${fromOf(r)} → ${toOf(r)}`, outcome: r.key,
    })),
  }));
}

$('confirm').addEventListener('click', async () => {
  if (state.running) return;
  state.running = true;
  QaaShell.setBusy(true);
  let mark;
  try {
    show('run');
    buildRunTable();
    const todo = state.rows.filter((r) => r.action === 'set');
    $('progress').textContent = `Setting criticality ${state.score}…`;
    $('bar').max = todo.length || 1;
    $('bar').value = 0;
    mark = setInterval(() => { $('bar').value = todo.filter((r) => !['queued', 'sending', 'waiting'].includes(r.key)).length; }, 300);
    await applyAndVerify(todo, () => state.score, 'verified');
    clearInterval(mark);
    $('bar').value = todo.length;
    $('progress').textContent = 'Finished.';
    try {
      await logRows('tag-criticality', '', state.rows, (r) => r.old || 'none', (r) => (r.action === 'set' ? state.score : r.old || 'none'));
    } catch (e) {
      msg(`Couldn't write the activity log: ${e.message}`, 'warn');
    }
    const back = todo.filter((r) => r.key === 'verified' && r.old);
    const stuck = todo.filter((r) => r.key === 'verified' && !r.old).length;
    if (back.length) {
      $('undo').textContent = `Undo: put the old score back on ${back.length} tag(s)` + (stuck ? ` (${stuck} had none and stay at ${state.score})` : '');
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
    const rows = state.rows.filter((r) => r.key === 'verified' && r.old);
    await applyAndVerify(rows, (r) => r.old, 'undone');
    try {
      await logRows('tag-criticality', 'Undo of earlier run', rows, () => state.score, (r) => r.old);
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
