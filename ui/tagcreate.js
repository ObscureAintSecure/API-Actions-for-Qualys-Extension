// Create a tag hierarchy: where + outline -> preview -> confirm -> run -> verify -> undo.
// One create call per tag, parents first; children get parentTagId. Existing tags with the
// same name under the same parent are reused, not created again. Uses lib/tagtools.js.
const $ = (id) => document.getElementById(id);
const { el, msg } = QaaShell;
const TT = QaaTagTools;

const state = {
  under: null, // existing tag the outline goes under, or null for the top level
  nodes: [], // planCreate output
  rows: [],
  running: false,
  undoArmed: false,
};

const show = (step) => {
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit');
};

const picker = QaaTagPicker.create({
  rows: $('tag-rows'), note: $('tag-note'), q: $('tag-q'), search: $('tag-search'), browse: $('tag-browse'),
  multi: false,
  onChange: () => { state.under = picker.selected()[0] || null; renderWhere(); },
});

function renderWhere() {
  $('where').replaceChildren(...(state.under
    ? ['New tags go under ', el('strong', { textContent: state.under.name }), ` (tag ID ${state.under.id}).`]
    : ['New tags go at the top level (no parent tag).']));
  $('top-level').classList.toggle('hidden', !state.under);
}
$('top-level').addEventListener('click', () => picker.clear());

async function boot() {
  let started = false;
  const res = await QaaShell.start({ onAccount: async () => { if (started) { picker.reset(); show('edit'); msg(''); } } });
  if (!res) return $('step-edit').classList.add('hidden');
  started = true;
  renderWhere();
}

// ---------- step 2: preview ----------

// Text for the "Under" column: the parent line's name, the picked tag, or the top level.
function underText(n) {
  if (n.parentIndex != null) return state.nodes[n.parentIndex].name;
  return state.under ? state.under.name : 'Top level';
}

$('review').addEventListener('click', async () => {
  const { items, errors } = TT.parseOutline($('outline').value);
  if (errors.length) return msg(errors.slice(0, 8).join(' ') + (errors.length > 8 ? ` (${errors.length - 8} more)` : ''), 'bad');
  $('review').disabled = true;
  try {
    // Every tag, fresh, so "exists" reflects Qualys now. A picked parent that is gone is dropped.
    const under = state.under;
    const all = await picker.reload();
    msg('');
    if (under && !all.tags.some((t) => t.id === under.id)) {
      state.under = null;
      renderWhere();
      return msg(`The tag "${under.name}" (ID ${under.id}) wasn't found in Qualys any more. Pick where the new tags go again.`, 'bad');
    }
    state.under = under ? all.tags.find((t) => t.id === under.id) : null;
    state.nodes = TT.planCreate(items, all.t, state.under);
    renderPreview();
    show('preview');
  } catch (e) {
    msg(e.message, 'bad');
  } finally {
    $('review').disabled = false;
  }
});

function nameCell(n) {
  const td = el('td', { textContent: n.name });
  td.style.paddingLeft = `${4 + n.depth * 18}px`;
  return td;
}

function renderPreview() {
  const todo = state.nodes.filter((n) => n.action === 'create');
  const reused = state.nodes.filter((n) => n.action === 'exists').length;
  const dupes = state.nodes.filter((n) => n.action === 'dupe').length;
  $('p-account').textContent = QaaShell.account()?.label || '';
  const rest = `.${reused ? ` ${reused} already exist and are reused.` : ''}${dupes ? ` ${dupes} won't be sent.` : ''}`;
  $('summary').replaceChildren(...(state.under
    ? [`Create ${todo.length} tag(s) under `, el('strong', { className: 'tag-name', textContent: state.under.name }), ` (${state.under.id})${rest}`]
    : [`Create ${todo.length} tag(s) at the top level${rest}`]));
  const critOnReused = state.nodes.some((n) => n.action === 'exists' && n.crit && String(n.tag.criticality || '') !== String(n.crit));
  $('p-warn').classList.toggle('hidden', !critOnReused);
  $('p-warn').textContent = critOnReused ? 'Some existing tags have a different criticality than your list. They are reused as they are; use "Set tag criticality" to change them.' : '';
  $('p-rows').replaceChildren(...state.nodes.map((n) => el('tr', {},
    el('td', { className: 'muted', textContent: n.line }),
    nameCell(n),
    el('td', { className: 'small', textContent: underText(n) }),
    el('td', { textContent: n.crit || '–' }),
    el('td', { className: n.action === 'create' ? 'status-warn' : 'muted', textContent: n.label + (n.tag ? ` (ID ${n.tag.id})` : '') }))));
  $('confirm').textContent = todo.length ? `Create ${todo.length} tag(s)` : 'Nothing to create';
  $('confirm').disabled = !todo.length;
}

$('back').addEventListener('click', () => show('edit'));

// ---------- step 3: run and verify ----------

const STATUS = {
  queued: ['○ Queued', 'muted'],
  sending: ['⟳ Sending…', ''],
  waiting: ['⏸ Waiting', 'status-warn'],
  sent: ['✓ Created, checking…', 'muted'],
  failed: ['✗ Failed', 'status-bad'],
  skipped: ['– Not sent', 'muted'],
  verified: ['✓ Created', 'status-ok'],
  reused: ['✓ Exists', 'status-ok'],
  'not-changed': ['✗ Not as asked', 'status-bad'],
  unverified: ['? Not checked', 'status-warn'],
  deleting: ['⟳ Deleting…', ''],
  undone: ['↺ Deleted', 'muted'],
  'not-deleted': ['✗ Still exists', 'status-bad'],
};

function setStatus(row, key, detail = '') {
  const [label, cls] = STATUS[key];
  row.key = key;
  row.st.className = `st ${cls}`;
  row.st.textContent = label;
  row.detail.textContent = detail;
}

function buildRunTable() {
  state.rows = state.nodes.map((n) => {
    const st = el('td', { className: 'st' });
    const detail = el('td', { className: 'small' });
    const idCell = el('td', { textContent: n.tag?.id || '' });
    const name = nameCell(n);
    const row = { node: n, st, detail, idCell, tagId: n.tag?.id || null, created: false, tr: el('tr', {}, st, name, el('td', { className: 'small', textContent: underText(n) }), idCell, detail) };
    if (n.action === 'exists') setStatus(row, 'reused', 'Already in Qualys, reused.');
    else if (n.action === 'dupe') setStatus(row, 'skipped', n.label.replace(/^Not sent: /, ''));
    else setStatus(row, 'queued');
    return row;
  });
  $('run-rows').replaceChildren(...state.rows.map((r) => r.tr));
}

function updateCounts() {
  const n = (k) => state.rows.filter((r) => r.key === k).length;
  $('counts').textContent = `${n('verified')} created, ${n('reused')} reused, ${n('failed') + n('not-changed')} failed, ${n('unverified')} not checked, ${n('skipped')} not sent.`;
}

const parentIdOf = (r) => (r.node.parentIndex != null ? state.rows[r.node.parentIndex].tagId : state.under?.id || null);

async function createAll(rows) {
  let stop = null;
  for (const r of rows) {
    const parentRow = r.node.parentIndex != null ? state.rows[r.node.parentIndex] : null;
    if (stop) { setStatus(r, 'skipped', `Stopped: ${stop}`); continue; }
    if (parentRow && !parentRow.tagId) { setStatus(r, 'skipped', "Its parent wasn't created."); continue; }
    setStatus(r, 'sending');
    r.tr.classList.add('active');
    try {
      const tag = await TT.createTag(r.node.name, parentIdOf(r), r.node.crit, (s) => setStatus(r, 'waiting', `Qualys rate limit. Waiting ${s}s.`));
      r.tagId = tag.id;
      r.created = true;
      r.idCell.textContent = tag.id;
      setStatus(r, 'sent');
    } catch (e) {
      setStatus(r, 'failed', e.message);
      if (['auth', 'permission', 'limit', 'network'].includes(e.kind)) stop = e.message;
    }
    r.tr.classList.remove('active');
    updateCounts();
  }
}

// Re-read the new tags and their parents: name, parent (the child's parentTagId or the
// parent's children list) and criticality.
async function verifyAll(rows) {
  const sent = rows.filter((r) => r.key === 'sent');
  if (!sent.length) return;
  let fresh;
  try {
    fresh = await TT.getTags([...sent.map((r) => r.tagId), ...sent.map(parentIdOf).filter(Boolean)]);
  } catch (e) {
    for (const r of sent) setStatus(r, 'unverified', e.message);
    return;
  }
  for (const r of sent) {
    const t = fresh.get(String(r.tagId));
    if (!t) { setStatus(r, 'unverified', 'Not returned when read back.'); continue; }
    const problems = [];
    if (t.name.toLowerCase() !== r.node.name.toLowerCase()) problems.push(`name came back as "${t.name}"`);
    const pid = parentIdOf(r);
    let parentNote = '';
    if (pid) {
      const p = fresh.get(String(pid));
      const under = t.parentId === String(pid) || !!p?.childIds.includes(String(r.tagId));
      if (!under && p) problems.push(`not under ${p.name}`);
      if (!under && !p) parentNote = ' Parent not checked.';
    }
    if (r.node.crit && t.criticality && t.criticality !== String(r.node.crit)) problems.push(`criticality is ${t.criticality}`);
    if (r.node.crit && !t.criticality) parentNote += ' Criticality not returned when read back.';
    if (problems.length) setStatus(r, 'not-changed', `Created, but ${problems.join(', ')}.`);
    else setStatus(r, parentNote ? 'unverified' : 'verified', parentNote.trim());
  }
  updateCounts();
}

async function logRows(action, comment, rows) {
  await QaaLog.add(QaaShell.logBase(action, {
    comment,
    results: rows.map((r) => ({
      hostId: '', ip: '', target: r.node.name,
      detail: `tag ${r.tagId || '-'} under ${parentIdOf(r) || 'top level'}`, outcome: r.key,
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
    const todo = state.rows.filter((r) => r.node.action === 'create');
    $('progress').textContent = 'Creating tags…';
    $('bar').max = todo.length || 1;
    $('bar').value = 0;
    mark = setInterval(() => { $('bar').value = todo.filter((r) => !['queued', 'sending', 'waiting'].includes(r.key)).length; }, 300);
    await createAll(todo);
    await verifyAll(todo);
    clearInterval(mark);
    $('bar').value = todo.length;
    $('progress').textContent = 'Finished.';
    updateCounts();
    try {
      await logRows('tag-create', '', state.rows);
    } catch (e) {
      msg(`Couldn't write the activity log: ${e.message}`, 'warn');
    }
    const made = state.rows.filter((r) => r.created).length;
    if (made) {
      $('undo').textContent = `Undo: delete the ${made} tag(s) created`;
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

// Undo deletes only the tags this run created, deepest first. First click explains, second deletes.
$('undo').addEventListener('click', async () => {
  const rows = state.rows.filter((r) => r.created && r.key !== 'undone');
  if (!state.undoArmed) {
    state.undoArmed = true;
    $('undo-warn').textContent = `This deletes the ${rows.length} tag(s) this run created. If anyone added them to assets since, those assets lose the tags. Tags that already existed are not touched.`;
    $('undo-warn').classList.remove('hidden');
    $('undo').textContent = `Yes, delete ${rows.length} tag(s)`;
    return;
  }
  $('undo').disabled = true;
  $('undo-warn').classList.add('hidden');
  state.running = true;
  QaaShell.setBusy(true);
  try {
    let stop = null;
    const order = [...rows].sort((a, b) => b.node.depth - a.node.depth || b.node.line - a.node.line);
    const sent = [];
    for (const r of order) {
      if (stop) { setStatus(r, 'not-deleted', `Stopped: ${stop}`); continue; }
      setStatus(r, 'deleting');
      try {
        await TT.deleteTag(r.tagId, (s) => setStatus(r, 'waiting', `Qualys rate limit. Waiting ${s}s.`));
        sent.push(r);
      } catch (e) {
        setStatus(r, 'not-deleted', e.message);
        if (['auth', 'permission', 'limit', 'network'].includes(e.kind)) stop = e.message;
      }
    }
    try {
      const left = await TT.getTags(sent.map((r) => r.tagId));
      for (const r of sent) {
        if (left.has(String(r.tagId))) setStatus(r, 'not-deleted', 'Qualys accepted the delete but the tag is still there.');
        else setStatus(r, 'undone', 'Deleted.');
      }
    } catch (e) {
      for (const r of sent) setStatus(r, 'unverified', `Delete sent, not checked: ${e.message}`);
    }
    updateCounts();
    try {
      await logRows('tag-delete', 'Undo of earlier run', rows);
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
