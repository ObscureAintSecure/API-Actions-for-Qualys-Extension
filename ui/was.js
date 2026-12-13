// WAS findings: ignore / restore. Pick findings -> preview -> confirm -> run -> verify -> log.
// Same flow as ui/modal.js, on QPS REST 3.0 (see lib/was.js).
(() => {
  const $ = (id) => document.getElementById(id);
  const { el, msg } = QaaShell;
  QaaShell.revealManual('in-ids');
  const W = QaaWas;

  const state = {
    mode: 'ignore',
    picked: new Map(), // finding id -> finding (details from the last search)
    pickedApp: null, // { id, name } chosen in the web app list
    plan: null, // { todo, already, skipped, notFound }
    rows: [],
    calls: [],
    extras: [],
    running: false,
    undone: false,
  };
  const verb = () => (state.mode === 'ignore' ? 'Ignore' : 'Restore');
  const reasonLabel = (v) => W.REASONS.find((r) => r[0] === v)?.[1] || v;
  const show = (step) => {
    for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
    QaaShell.lockAccount(step !== 'edit');
  };
  const sev = (f) => f.severity || '';

  // ---------- setup ----------

  $('reason').replaceChildren(...W.REASONS.map(([v, l]) => el('option', { value: v, textContent: l })));
  $('in-status').replaceChildren(el('option', { value: '', textContent: 'Any' }), ...W.STATUSES.map((s) => el('option', { value: s, textContent: s })));

  function setMode(mode) {
    state.mode = mode;
    document.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
    $('ignore-opts').classList.toggle('hidden', mode !== 'ignore');
    $('title').textContent = mode === 'ignore' ? 'Ignore web app findings' : 'Restore ignored web app findings';
    igNote('ig-note', [...state.picked.values()]);
    validate();
  }

  // Qualys doesn't allow ignoring Information Gathered findings. Say so up front, not only
  // in the preview's per-row reason.
  function igNote(id, findings) {
    const n = state.mode === 'ignore' ? findings.filter((f) => f.type === 'INFORMATION_GATHERED').length : 0;
    $(id).classList.toggle('hidden', !n);
    $(id).firstElementChild.textContent = n === findings.length
      ? "Qualys doesn't allow ignoring Information Gathered findings, so there's nothing to ignore here. Pick vulnerability findings instead."
      : `Qualys doesn't allow ignoring Information Gathered findings. ${n} of these won't be sent.`;
  }

  // TotalAppSec Detections list filtered to ignored findings, on the account's platform.
  function showIgnoredLink() {
    const platform = QaaShell.platform();
    if (!platform) return;
    const search = encodeURIComponent('finding.status: `ACTIVE` and finding.isIgnored:true');
    $('ignored-link').href = `https://${platform.ui}/was/#/detections/detections?searchPivotToken=DETECTION&source=&pageSize=50&pageNumber=0&search=${search}`;
    $('ignored-link-wrap').classList.remove('hidden');
  }

  async function init() {
    const started = await QaaShell.start({ onAccount });
    if (!started) $('step-edit').classList.add('hidden');
    return started;
  }

  // Switching accounts clears the list: finding IDs belong to one subscription.
  async function onAccount() {
    if (!state.pending) return; // first call from start(); init() reloads once the selection is known
    state.picked.clear();
    state.pickedApp = null;
    $('app-pick').replaceChildren();
    $('app-pick').classList.add('hidden');
    $('add-app').disabled = true;
    const pending = state.pending || {};
    // content/was.js reads TotalAppSec detections. Items from other readers (no finding ID) don't apply.
    const ids = (pending.items || []).map((i) => i.findingId).filter(Boolean).map(String);
    if (ids.length) await addIds(ids);
    else if (pending.items?.length) msg('The selection on this page is not a WAS finding list, so it was ignored. Use "Add findings manually".', 'warn');
    else if (!QaaShell.standalone) msg(pending.page?.dashboard ? qaaEmptySelectionText(pending.page, 'Use "Add findings manually".') : 'No WAS findings were read from this page. Use "Add findings manually".');
    render();
  }

  // ---------- step 1: pick ----------

  function render() {
    const rows = [...state.picked.values()].sort((a, b) => a.id - b.id);
    $('picked').replaceChildren(...rows.map((f) => {
      const del = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
      del.addEventListener('click', () => { state.picked.delete(f.id); render(); });
      return el('tr', {},
        el('td', { textContent: f.id }),
        el('td', { textContent: f.webApp }),
        el('td', { textContent: f.qid }),
        el('td', { textContent: f.title }),
        el('td', { textContent: sev(f) }),
        el('td', { textContent: W.stateText(f) }),
        el('td', {}, del));
    }));
    $('no-picked').classList.toggle('hidden', rows.length > 0);
    $('count').textContent = rows.length ? `(${rows.length})` : '';
    igNote('ig-note', rows);
    validate();
  }

  function validate() {
    $('comment-count').textContent = `${$('comment').value.length}/${W.COMMENT_MAX}`;
    const days = $('reactivate').value;
    const daysOk = state.mode !== 'ignore' || !days || (Number.isInteger(+days) && +days >= 1);
    $('review').disabled = !(state.picked.size && $('comment').value.trim() && daysOk);
  }
  $('comment').maxLength = W.COMMENT_MAX;
  $('comment').addEventListener('input', validate);
  $('reactivate').addEventListener('input', validate);
  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => setMode(r.value)));

  // Looks the IDs up so every picked finding has its details; unknown IDs are reported.
  async function addIds(ids) {
    msg('Looking up findings…', 'busy');
    try {
      const asked = new Set(ids);
      // Keep only the IDs asked for, in case the API ignored the id criterion.
      const findings = (await W.searchFindings({ ids })).findings.filter((f) => asked.has(f.id));
      for (const f of findings) state.picked.set(f.id, f);
      const found = new Set(findings.map((f) => f.id));
      const missing = ids.filter((i) => !found.has(i));
      msg(missing.length ? `Not found (wrong ID, or the web app is outside your scope), skipped: ${missing.join(', ')}` : '', missing.length ? 'warn' : '');
    } catch (e) {
      msg(W.friendlyError(e), 'bad');
    }
  }

  $('add-ids').addEventListener('click', async () => {
    const { ids, bad } = W.parseNumbers($('in-ids').value);
    if (bad.length) return msg(`Can't read: ${bad.join(', ')}. Finding IDs are numbers.`, 'bad');
    if (!ids.length) return msg('Enter at least one finding ID.', 'bad');
    $('add-ids').disabled = true;
    await addIds(ids);
    $('add-ids').disabled = false;
    $('in-ids').value = '';
    render();
  });

  $('find-app').addEventListener('click', async () => {
    const text = $('in-app').value.trim();
    if (!text) return msg('Enter a web app name or ID.', 'bad');
    $('find-app').disabled = true;
    msg('Searching web apps…', 'busy');
    try {
      const apps = await W.searchWebApps(text);
      state.apps = new Map(apps.map((a) => [a.id, a]));
      $('app-pick').replaceChildren(...apps.map((a) => el('option', { value: a.id, textContent: `${a.name} (ID ${a.id})${a.url ? ` ${a.url}` : ''}` })));
      $('app-pick').classList.toggle('hidden', !apps.length);
      $('add-app').disabled = true;
      state.pickedApp = null;
      msg(apps.length ? 'Pick a web app below.' : 'No web apps matched.', apps.length ? '' : 'warn');
    } catch (e) {
      msg(W.friendlyError(e), 'bad');
    }
    $('find-app').disabled = false;
  });
  $('in-app').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('find-app').click(); });
  $('app-pick').addEventListener('change', () => {
    state.pickedApp = state.apps.get($('app-pick').value) || null;
    $('add-app').disabled = !state.pickedApp;
  });

  $('add-app').addEventListener('click', async () => {
    const q = W.parseNumbers($('in-qids').value);
    if (q.bad.length) return msg(`Can't read: ${q.bad.join(', ')}. QIDs are numbers.`, 'bad');
    $('add-app').disabled = true;
    msg('Searching findings…', 'busy');
    try {
      const { findings, truncated } = await W.searchFindings({
        webAppId: state.pickedApp.id,
        qids: q.ids,
        status: $('in-status').value,
        ignoredOnly: state.mode === 'restore',
      });
      for (const f of findings) state.picked.set(f.id, f);
      let note = `${findings.length} finding(s) found in ${state.pickedApp.name}.`;
      if (truncated) note += ` Stopped at ${W.MAX_FINDINGS}. Narrow the search with QIDs or a status to see the rest.`;
      msg(note, truncated || !findings.length ? 'warn' : '');
    } catch (e) {
      msg(W.friendlyError(e), 'bad');
    }
    $('add-app').disabled = false;
    render();
  });

  // ---------- step 2: preview ----------

  $('review').addEventListener('click', async () => {
    $('review').disabled = true;
    msg('Checking the current state in Qualys…', 'busy');
    try {
      const ids = [...state.picked.keys()];
      // Only findings the user picked go on: never act on extra results the API sent back.
      const findings = (await W.searchFindings({ ids })).findings.filter((f) => state.picked.has(f.id));
      const have = new Set(findings.map((f) => f.id));
      state.plan = { ...W.classify(findings, state.mode), notFound: ids.filter((i) => !have.has(i)), all: findings };
    } catch (e) {
      validate();
      return msg(W.friendlyError(e), 'bad');
    }
    msg('');
    renderPreview();
    show('preview');
  });

  function renderPreview() {
    const p = state.plan;
    const after = (f) => (state.mode === 'ignore' ? `Ignored (${reasonLabel($('reason').value)})` : 'Active');
    const skipWhy = new Map(p.skipped.map((s) => [s.finding.id, s.why]));
    const isTodo = new Set(p.todo.map((f) => f.id));
    $('summary').textContent = `${verb()} ${p.todo.length} finding(s) in ${Math.ceil(p.todo.length / W.IDS_PER_CALL)} API call(s). ` +
      `${p.already.length} already done and skipped, ${p.skipped.length} can't be changed.`;
    $('preview-rows').replaceChildren(...p.all.map((f) => el('tr', { className: isTodo.has(f.id) ? '' : 'skip' },
      el('td', { textContent: f.id }),
      el('td', { textContent: f.webApp }),
      el('td', { textContent: f.qid }),
      el('td', { textContent: f.title }),
      el('td', { textContent: sev(f) }),
      el('td', { className: 'wrap', textContent: f.url }),
      el('td', { textContent: W.stateText(f) }),
      el('td', { textContent: isTodo.has(f.id) ? after(f) : skipWhy.get(f.id) || 'Already done, not sent' }))));
    igNote('p-ig-note', p.all);
    $('notfound').classList.toggle('hidden', !p.notFound.length);
    $('notfound-head').textContent = `Not found now, skipped: ${p.notFound.join(', ')}`;
    $('p-reason').textContent = state.mode === 'ignore' ? reasonLabel($('reason').value) + ($('reactivate').value ? `, reactivate after ${$('reactivate').value} day(s)` : '') : 'n/a (restore)';
    $('p-comment').textContent = $('comment').value.trim();
    $('p-account').textContent = QaaAccounts.describe(QaaShell.account());
    $('confirm').textContent = p.todo.length ? `${verb()} ${p.todo.length} finding(s)` : 'Nothing to send';
    $('confirm').disabled = !p.todo.length;
  }

  $('back').addEventListener('click', () => { show('edit'); validate(); });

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
    'not-found': ['? Not found', 'status-warn'],
    unverified: ['? Not checked', 'status-warn'],
    extra: ['⚠ Also changed', 'status-warn'],
    undone: ['↺ Undone', 'muted'],
  };

  function setStatus(row, key, detail = '') {
    const [label, cls] = STATUS[key];
    row.key = key;
    row.st.className = `st ${cls}`;
    row.st.textContent = label;
    row.detail.textContent = detail;
  }

  function addRow(f, call) {
    const st = el('td', { className: 'st' });
    const detail = el('td', { className: 'small' });
    const tr = el('tr', {}, st, el('td', { textContent: f.id }), el('td', { textContent: f.webApp || '' }),
      el('td', { textContent: f.qid || '' }), el('td', { textContent: f.title || '' }), detail);
    const row = { f, call, tr, st, detail };
    state.rows.push(row);
    return row;
  }

  function counts(phase) {
    const sent = state.calls.filter((c) => c.ok).length;
    const failed = state.calls.filter((c) => c.ok === false).length;
    const n = (k) => state.rows.filter((r) => r.key === k).length;
    $('bar').max = state.calls.length || 1;
    $('bar').value = phase === 'done' ? $('bar').max : sent + failed;
    $('counts').textContent = phase === 'done'
      ? [`${n('verified')} done`, n('already') ? `${n('already')} already done` : '', `${n('not-changed')} didn't take effect`,
        `${n('unverified')} unclear`, `${n('failed') + n('skipped')} failed or not sent`, n('not-found') ? `${n('not-found')} not found` : '',
        n('extra') ? `${n('extra')} other finding(s) also changed` : '', `${state.rows.length} findings total`].filter(Boolean).join(' · ')
      : `API calls: ${sent + failed} of ${state.calls.length} (${failed} failed) · ${state.rows.length} findings`;
  }

  $('confirm').addEventListener('click', run);

  async function run() {
    state.running = true;
    QaaShell.setBusy(true);
    try {
      await runInner();
    } catch (e) {
      msg(`Stopped by an unexpected error: ${W.friendlyError(e)}. Check the table and use Re-check.`, 'bad');
    } finally {
      state.running = false;
      QaaShell.setBusy(false);
      $('done').classList.remove('hidden');
      $('recheck').classList.remove('hidden');
      showIgnoredLink();
      showUndo();
    }
  }

  async function runInner() {
    const p = state.plan;
    const comment = $('comment').value.trim();
    const reason = $('reason').value;
    const reactivateDays = state.mode === 'ignore' ? $('reactivate').value : '';
    state.rows = [];
    state.extras = [];
    state.undone = false;
    state.runMode = state.mode;
    state.runReason = reason;
    state.runComment = comment;
    show('run');

    state.calls = W.chunk(p.todo, W.IDS_PER_CALL).map((batch) => ({ batch, ids: batch.map((f) => f.id), rows: [] }));
    for (const c of state.calls) {
      c.rows = c.batch.map((f) => addRow(f, c));
      c.rows.forEach((r) => setStatus(r, 'queued'));
    }
    const notSent = { ok: false };
    for (const f of p.already) setStatus(addRow(f, notSent), 'already', `Already ${state.mode === 'ignore' ? 'ignored' : 'active'} before this run, so it wasn't sent.`);
    // Rows Qualys can't change (Information Gathered) aren't counted in the confirmed total.
    for (const s of p.skipped) { const r = addRow(s.finding, notSent); r.cant = true; setStatus(r, 'skipped', s.why); }
    for (const id of p.notFound) setStatus(addRow({ id }, notSent), 'not-found', "Qualys didn't return this finding.");
    $('run-rows').replaceChildren(...state.rows.map((r) => r.tr));

    const raw = [];
    let stop = '';
    for (const [i, c] of state.calls.entries()) {
      if (stop) { c.rows.forEach((r) => setStatus(r, 'skipped', stop)); continue; }
      $('progress').textContent = `${verb()}: sending API call ${i + 1} of ${state.calls.length} (${c.ids.length} finding(s))…`;
      c.rows.forEach((r) => { setStatus(r, 'sending'); r.tr.classList.add('active'); });
      c.rows[0]?.tr.scrollIntoView({ block: 'nearest' });
      counts();
      try {
        const onWait = (s) => c.rows.forEach((r) => setStatus(r, 'waiting', `Qualys API limit reached. Retrying in ${s}s.`));
        const { changed, text } = state.mode === 'ignore'
          ? await W.ignoreFindings({ ids: c.ids, reason, comment, reactivateDays, onWait })
          : await W.activateFindings({ ids: c.ids, onWait });
        c.ok = true;
        const listed = new Set(changed);
        for (const r of c.rows) setStatus(r, 'sent', listed.has(r.f.id) ? 'Listed in the Qualys response' : 'Not listed in the Qualys response');
        // Findings Qualys changed that weren't in this batch.
        for (const id of changed.filter((x) => !c.ids.includes(x))) {
          const row = addRow({ id }, { ok: false });
          setStatus(row, 'extra', "Not picked, but Qualys listed it as changed. Not undone automatically (earlier state unknown): review it in Qualys.");
          $('run-rows').append(row.tr);
          state.extras.push(row);
        }
        raw.push(`--- call ${i + 1}, findings ${c.ids.join(',')}\n${text}`);
      } catch (e) {
        c.ok = false;
        const m = W.friendlyError(e);
        c.rows.forEach((r) => setStatus(r, 'failed', m));
        raw.push(`--- call ${i + 1}, findings ${c.ids.join(',')}\nERROR: ${m}`);
        if (e.kind === 'auth' || e.kind === 'permission' || m !== e.message) stop = `Stopped after an access error: ${m}`;
      }
      c.rows.forEach((r) => r.tr.classList.remove('active'));
      counts();
    }
    $('raw').textContent = raw.join('\n\n');
    $('raw-wrap').classList.remove('hidden');

    await verify();
    await log(`was-${state.runMode}`, comment);
  }

  // Re-searches every finding that was sent (and any extras) and updates its row.
  async function verify() {
    const sent = state.rows.filter((r) => r.call.ok || r.key === 'extra');
    $('progress').textContent = 'Checking results with Qualys…';
    let now = null;
    let err = '';
    if (sent.length) {
      try {
        const { findings } = await W.searchFindings({ ids: sent.map((r) => r.f.id) });
        now = new Map(findings.map((f) => [f.id, f]));
      } catch (e) {
        err = W.friendlyError(e);
      }
    }
    const want = state.runMode === 'ignore';
    for (const r of sent) {
      if (!now) { setStatus(r, 'unverified', `Couldn't check: ${err}`); continue; }
      const f = now.get(r.f.id);
      if (r.key === 'extra') { r.detail.textContent = f ? `Now ${W.stateText(f)}. Not picked.` : r.detail.textContent; continue; }
      if (!f) setStatus(r, 'not-found', 'Qualys no longer returns this finding.');
      else if (f.ignored === want) setStatus(r, 'verified', want ? W.stateText(f) : 'Restored');
      else setStatus(r, 'not-changed', want ? 'Still active in Qualys' : 'Still ignored in Qualys');
    }
    counts('done');
    const total = state.rows.filter((r) => r.key !== 'extra' && r.key !== 'not-found' && !r.cant).length;
    const ok = state.rows.filter((r) => r.key === 'verified' || r.key === 'already').length;
    $('progress').textContent = `Finished. ${ok} of ${total} finding(s) confirmed in Qualys.` +
      (ok < total ? ' Qualys can take a moment to update; use Re-check.' : '');
  }
  $('recheck').addEventListener('click', verify);

  async function log(action, comment, rows = state.rows) {
    await QaaLog.add(QaaShell.logBase(action, {
      comment,
      reason: action === 'was-ignore' ? state.runReason : null,
      reactivateDays: action === 'was-ignore' ? ($('reactivate').value || null) : null,
      results: rows.map((r) => ({
        target: `finding ${r.f.id}`,
        detail: `${r.f.webApp || ''} QID ${r.f.qid || ''}`.trim(),
        qid: r.f.qid || '',
        outcome: r.key,
      })),
    }));
  }

  // ---------- undo ----------

  // Reverses the findings that changed. Undoing an ignore activates them; undoing a restore
  // ignores them again with the reason each had before. Extras from a restore have no known
  // earlier reason, so they are left alone and listed.
  // Verified rows only. Extras are never undone (earlier state unknown). After a restore,
  // a finding with no recorded earlier ignore reason can't be ignored again faithfully.
  const undoable = () => state.rows.filter((r) => r.key === 'verified' && (state.runMode === 'ignore' || r.f.reason));

  function showUndo() {
    const changed = undoable();
    $('undo').classList.toggle('hidden', !changed.length || state.undone);
    $('undo').textContent = `Undo: ${state.runMode === 'ignore' ? 'restore' : 'ignore again'} the ${changed.length} finding(s) changed`;
  }

  $('undo').addEventListener('click', async () => {
    $('undo').disabled = true;
    state.running = true;
    QaaShell.setBusy(true);
    try {
      await undoInner();
    } catch (e) {
      msg(`Undo stopped by an unexpected error: ${W.friendlyError(e)}. Use Re-check to see the current state.`, 'bad');
    } finally {
      state.running = false;
      QaaShell.setBusy(false);
      $('undo').disabled = false;
    }
  });

  async function undoInner() {
    const rows = undoable();
    for (const r of state.rows.filter((r) => r.key === 'verified' && !rows.includes(r))) {
      r.detail.textContent = 'Not undone: no earlier ignore reason was recorded for this finding.';
    }
    const byId = new Map(rows.map((r) => [r.f.id, r]));
    const comment = `Undo: ${state.runComment}`.slice(0, W.COMMENT_MAX);
    const done = [];
    for (const step of W.undoPlan(state.runMode, rows.map((r) => r.f))) {
      for (const ids of W.chunk(step.ids, W.IDS_PER_CALL)) {
        try {
          if (step.action === 'restore') await W.activateFindings({ ids });
          else await W.ignoreFindings({ ids, reason: step.reason, comment });
          ids.forEach((id) => done.push(byId.get(id)));
        } catch (e) {
          ids.forEach((id) => { byId.get(id).detail.textContent = `Undo failed: ${W.friendlyError(e)}`; });
        }
      }
    }
    // Confirm by re-reading, then set the rows.
    if (done.length) {
      try {
        const { findings } = await W.searchFindings({ ids: done.map((r) => r.f.id) });
        const now = new Map(findings.map((f) => [f.id, f]));
        const undoWant = state.runMode !== 'ignore'; // the ignored state after the undo
        for (const r of done) {
          const f = now.get(r.f.id);
          if (f && f.ignored === undoWant) setStatus(r, 'undone', 'Back to its earlier state.');
          else r.detail.textContent = 'Undo was sent but Qualys still shows the changed state. Use Re-check.';
        }
      } catch (e) {
        done.forEach((r) => { r.detail.textContent = `Undo sent, couldn't check: ${W.friendlyError(e)}`; });
      }
      await log(state.runMode === 'ignore' ? 'was-restore' : 'was-ignore', `Undo of ${state.runMode}. ${state.runComment}`.slice(0, 255), done);
    }
    state.undone = true;
    counts('done');
    $('undo').classList.add('hidden');
    $('recheck').classList.add('hidden'); // Re-check would compare to the old goal
  }

  // ---------- close ----------

  const close = () => { if (!state.running) QaaShell.close(); };
  $('done').addEventListener('click', close);

  init().then((s) => {
    if (!s) return;
    state.pending = s.pending;
    if (s.pending?.mode) setMode(s.pending.mode);
    // onAccount ran before state.pending was set: load the page items now.
    return onAccount();
  });
})();
