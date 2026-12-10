// Bulk edit remediation tickets: find -> choose changes -> preview -> confirm -> run -> verify -> undo.
// Page selection items and manual entry both end up as a set of tickets (ticket_list); the edit
// goes through ticket_edit in batches. See docs/features/tickets.md.
const $ = (id) => document.getElementById(id);
const { el, msg } = QaaShell;
const T = QaaTickets;

const state = {
  tickets: new Map(), // norm number -> ticket
  plans: [],
  users: [],
  running: false,
  busy: false,
  started: false,
  account: null,
};
let runRows = [];

const show = (step) => {
  for (const s of ['edit', 'preview', 'run']) $(`step-${s}`).classList.toggle('hidden', s !== step);
  QaaShell.lockAccount(step !== 'edit');
};
const sortedTickets = () => [...state.tickets.values()].sort((a, b) => Number(a.number) - Number(b.number));
const where = (t) => t.ip || t.dns || (t.hostId ? `host ${t.hostId}` : '');
const who = (a) => (a.login ? (a.name && a.name !== a.login ? `${a.login} (${a.name})` : a.login) : '(none)');
const want = () => ({ state: $('new-state').value, assignee: $('new-assignee').value.trim(), comment: $('comment').value.trim() });

// ---------- setup ----------

async function init() {
  // Registered before QaaShell.start so these run first and can stop the shell's close handlers.
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.running) e.stopImmediatePropagation(); }, true);
  $('close').addEventListener('click', (e) => { if (state.running) e.stopImmediatePropagation(); }, true);

  const ctx = await QaaShell.start({ onAccount });
  if (!ctx) return;
  state.started = true;
  const items = ctx.pending.items || [];
  $('sel-note').textContent = items.length
    ? `${items.length} detection(s) selected on the Qualys page. Looking for their remediation tickets.`
    : (ctx.pending.page?.dashboard ? qaaEmptySelectionText(ctx.pending.page, 'Enter ticket numbers, or hosts and QIDs, below.') : 'Nothing was selected on the page. Enter ticket numbers, or hosts and QIDs, below.');
  if (items.length) {
    $('manual').open = false;
    await findFromItems(items);
  }
}

async function onAccount(account) {
  state.account = account;
  if (state.started) {
    state.tickets.clear();
    renderTickets();
    msg('');
  }
  loadUsers();
}

async function loadUsers() {
  state.users = [];
  $('assignees').replaceChildren();
  $('assignee-note').textContent = '';
  try {
    state.users = await T.userLogins();
    $('assignees').replaceChildren(...state.users.map((u) => el('option', { value: u.login, label: u.name })));
    $('assignee-note').textContent = state.users.length ? 'Pick from the list or type a login.' : 'Type the Qualys login of an active user who is not a Contact.';
  } catch (e) {
    $('assignee-note').textContent = `Couldn't load the user list (${e.message}). Type the Qualys login of an active user who is not a Contact.`;
  }
  validate();
}

// Also tells the shell, which locks the account picker and blocks close while busy.
function setLookupBusy(on, text) {
  state.busy = on;
  $('find').disabled = on;
  QaaShell.setBusy?.(on);
  if (text !== undefined) msg(text);
  validate();
}

// ---------- step 1: find tickets ----------

const statesParam = () => $('state-filter').value || undefined;

const acctId = () => QaaShell.account()?.id;

// Returns the number found, or -1 if the account changed meanwhile (results dropped:
// ticket numbers are per subscription).
async function addFound(opts) {
  const tag = acctId();
  const found = await T.listTickets({
    ...opts,
    states: statesParam(),
    onProgress: (i, n) => msg(`Looking up tickets (query ${i} of ${n})…`),
  });
  if (acctId() !== tag) return -1;
  for (const [k, t] of found) state.tickets.set(k, t);
  return found.size;
}

// items: [{ hostId?, assetId?, assetUuid?, qid }] from the page. Asset ID -> host ID as in ui/modal.js.
async function findFromItems(items) {
  setLookupBusy(true, 'Looking up hosts…');
  const tag = acctId();
  try {
    const assetIds = [...new Set(items.filter((i) => !i.hostId && i.assetId).map((i) => String(i.assetId)))];
    const byAsset = assetIds.length ? await QualysApi.hostIdsForAssets(assetIds) : new Map();
    const pairs = [];
    const missing = new Set();
    for (const i of items) {
      const hostId = i.hostId ? String(i.hostId) : byAsset.get(String(i.assetId));
      if (hostId && i.qid) pairs.push({ hostId, qid: String(i.qid) });
      else missing.add(i.assetId ? `asset ${i.assetId}` : 'an asset (open its Asset Details page first, or enter its host ID)');
    }
    if (acctId() !== tag) return setLookupBusy(false, 'The account changed during the lookup. Nothing was added.');
    const n = pairs.length ? await addFound({ pairs }) : 0;
    if (n < 0) return setLookupBusy(false, 'The account changed during the lookup. Nothing was added.');
    const notes = [];
    if (missing.size) notes.push(`Host not found, skipped: ${[...missing].join(', ')}.`);
    if (!n) notes.push('No remediation tickets found for the selected detections. Tickets exist only for detections Qualys has created them for.');
    setLookupBusy(false, notes.join(' '));
    $('msg').firstChild?.classList.add('warn');
  } catch (e) {
    setLookupBusy(false, e.message);
    $('msg').firstChild?.classList.add('bad');
  }
  renderTickets();
}

$('find').addEventListener('click', async () => {
  const nums = T.parseTicketNumbers($('in-tickets').value);
  const hosts = T.parseHosts($('in-hosts').value);
  const q = T.parseQids($('in-qids').value);
  const bad = [...nums.bad, ...hosts.bad, ...q.bad];
  if (bad.length) return msg(`Not recognised: ${bad.join(', ')}`, 'bad');
  const hasHosts = hosts.ips.length || hosts.hostIds.length;
  if (!nums.numbers.length && !hasHosts) return msg('Enter ticket numbers, or hosts and QIDs.', 'warn');
  if (!nums.numbers.length && !q.qids.length) return msg('Enter at least one QID. Looking up every ticket on a host is not offered here.', 'warn');

  setLookupBusy(true, 'Looking up tickets…');
  try {
    const opts = nums.numbers.length
      ? { ticketNumbers: nums.numbers }
      : { pairs: hosts.hostIds.flatMap((hostId) => q.qids.map((qid) => ({ hostId, qid }))), ips: hosts.ips, qids: q.qids };
    const n = await addFound(opts);
    if (n < 0) return setLookupBusy(false, 'The account changed during the lookup. Nothing was added.');
    setLookupBusy(false, n ? '' : 'No tickets matched.');
    if (!n) $('msg').firstChild?.classList.add('warn');
  } catch (e) {
    setLookupBusy(false, e.message);
    $('msg').firstChild?.classList.add('bad');
  }
  renderTickets();
});

function renderTickets() {
  const rows = sortedTickets();
  $('tickets').replaceChildren(...rows.map((t) => {
    const del = el('button', { className: 'x', textContent: '✕', title: 'Remove' });
    del.addEventListener('click', () => { state.tickets.delete(T.norm(t.number)); renderTickets(); });
    return el('tr', {},
      el('td', {}, del),
      el('td', { textContent: t.number }),
      el('td', { textContent: where(t) }),
      el('td', { textContent: t.hostId }),
      el('td', { textContent: t.qid }),
      el('td', { className: 'small', textContent: t.title }),
      el('td', { textContent: T.stateLabel(t) }),
      el('td', { textContent: who(t.assignee) }),
    );
  }));
  $('no-tickets').classList.toggle('hidden', rows.length > 0);
  $('ticket-count').textContent = rows.length ? `(${rows.length})` : '';
  validate();
}

function validate() {
  const w = want();
  const raw = $('comment').value;
  const problem = w.comment ? T.commentProblem(raw) : '';
  $('comment-count').textContent = `${raw.length}/2000${problem ? ` · ${problem}` : ''}`;
  $('comment-count').className = problem ? 'status-bad small' : 'muted small';
  const badLogin = w.assignee && !/^[\w.@+-]+$/.test(w.assignee);
  const unknown = w.assignee && !badLogin && state.users.length && !state.users.some((u) => u.login.toLowerCase() === w.assignee.toLowerCase());
  if (badLogin) $('assignee-note').textContent = 'That is not a valid login.';
  else if (unknown) $('assignee-note').textContent = 'Not in the list Qualys returned. Qualys will refuse it if it is not an active, non-Contact user.';
  $('review').disabled = state.busy || !state.tickets.size || !(w.state || w.assignee || w.comment) || !!problem || !!badLogin;
}
for (const id of ['new-state', 'new-assignee', 'comment']) $(id).addEventListener('input', validate);

// ---------- step 2: preview ----------

$('review').addEventListener('click', async () => {
  const w = want();
  // Re-list the chosen tickets now, under the current account, and build the preview only
  // from this fresh answer. Anything Qualys doesn't return is dropped.
  const tag = acctId();
  const chosen = sortedTickets();
  setLookupBusy(true, 'Re-checking the tickets with Qualys…');
  let fresh;
  try {
    fresh = await T.listTickets({ ticketNumbers: chosen.map((t) => t.number) });
  } catch (e) {
    return setLookupBusy(false, `Couldn't re-check the tickets: ${e.message}`);
  }
  if (acctId() !== tag) return setLookupBusy(false, 'The account changed. Find the tickets again.');
  const current = chosen.map((t) => fresh.get(T.norm(t.number)) && { ...fresh.get(T.norm(t.number)), hostId: fresh.get(T.norm(t.number)).hostId || t.hostId }).filter(Boolean);
  const dropped = chosen.length - current.length;
  state.tickets = new Map(current.map((t) => [T.norm(t.number), t]));
  renderTickets();
  setLookupBusy(false, dropped ? `${dropped} ticket(s) were not returned by Qualys and were dropped.` : '');
  if (dropped) $('msg').firstChild?.classList.add('warn');
  if (!current.length) return;
  state.plans = T.planEdits(sortedTickets(), w);
  const n = (a) => state.plans.filter((p) => p.action === a).length;
  $('p-account').textContent = QaaShell.account() ? `${QaaShell.account().label} (${QaaShell.account().username})` : '';
  const parts = [];
  if (w.state) parts.push(`state to ${T.LABEL[w.state]}`);
  if (w.assignee) parts.push(`assignee to ${w.assignee}`);
  if (w.comment) parts.push('add a comment');
  $('summary').textContent = `${n('change')} ticket(s) will be edited (${parts.join(', ')}). ${n('already')} already done, ${n('blocked')} not allowed by Qualys.`;
  $('blocked').classList.toggle('hidden', !n('blocked'));
  $('blocked-text').textContent = `${n('blocked')} ticket(s) can't be set to Resolved because they are Closed. They are left as they are.`;

  $('preview-rows').replaceChildren(...state.plans.map((p) => {
    const t = p.ticket;
    const stateCell = p.newState ? `${T.stateLabel(t)} → ${T.LABEL[p.newState]}` : T.stateLabel(t);
    const asgCell = p.newAssignee ? `${who(t.assignee)} → ${p.newAssignee}` : who(t.assignee);
    const result = p.action === 'already' ? 'Already done, not sent'
      : p.action === 'blocked' ? p.note
        : [p.newState ? 'Change state' : '', p.newAssignee ? 'Reassign' : '', p.comment ? 'Comment' : ''].filter(Boolean).join(' + ') + (p.note ? `. State not changed: ${p.note}` : '');
    const tr = el('tr', {},
      el('td', { textContent: t.number }),
      el('td', { textContent: [where(t), t.hostId && t.ip ? `(host ${t.hostId})` : ''].filter(Boolean).join(' ') }),
      el('td', { textContent: t.qid }),
      el('td', { className: 'small', textContent: t.title }),
      el('td', { textContent: stateCell }),
      el('td', { textContent: asgCell }),
      el('td', { className: 'small', textContent: result }),
    );
    if (p.action !== 'change') tr.className = 'muted';
    return tr;
  }));
  $('p-comment').textContent = w.comment || '(none)';
  const count = n('change');
  $('confirm').textContent = `Edit ${count} ticket(s)`;
  $('confirm').disabled = !count;
  show('preview');
});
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
  already: ['✓ Already done', 'status-ok'],
  blocked: ['– Not allowed', 'muted'],
  'not-changed': ["✗ Didn't take effect", 'status-bad'],
  unverified: ['? Not checked', 'status-warn'],
  undone: ['↺ Reverted', 'muted'],
};

function setStatus(row, key, detail = '') {
  const [label, cls] = STATUS[key];
  row.key = key;
  row.st.className = `st ${cls}`;
  row.st.textContent = label;
  row.detail.textContent = detail;
}

function buildRunTable() {
  runRows = state.plans.map((p) => {
    const t = p.ticket;
    const st = el('td', { className: 'st' });
    const detail = el('td', { className: 'small' });
    const row = { plan: p, st, detail, tr: el('tr', {}, st, el('td', { textContent: t.number }), el('td', { textContent: where(t) }), el('td', { textContent: t.qid }), detail) };
    if (p.action === 'already') setStatus(row, 'already', 'Already in the wanted state and assignee, so it was not sent.');
    else if (p.action === 'blocked') setStatus(row, 'blocked', p.note);
    else setStatus(row, 'queued');
    return row;
  });
  $('run-rows').replaceChildren(...runRows.map((r) => r.tr));
}

function updateCounts(phase) {
  const n = (...k) => runRows.filter((r) => k.includes(r.key)).length;
  const sendable = runRows.filter((r) => r.plan.action === 'change');
  const doneCalls = sendable.filter((r) => r.key !== 'queued' && r.key !== 'sending' && r.key !== 'waiting').length;
  $('bar').max = sendable.length || 1;
  $('bar').value = phase === 'done' ? $('bar').max : doneCalls;
  $('counts').textContent = [
    `${n('verified', 'undone')} done`,
    n('already') ? `${n('already')} already done` : '',
    n('blocked') ? `${n('blocked')} not allowed` : '',
    n('not-changed') ? `${n('not-changed')} didn't take effect` : '',
    n('unverified') ? `${n('unverified')} not checked` : '',
    n('failed', 'skipped') ? `${n('failed', 'skipped')} failed or not sent` : '',
    `${runRows.length} ticket(s) total`,
  ].filter(Boolean).join(' · ');
}

$('confirm').addEventListener('click', run);

async function run() {
  state.running = true;
  QaaShell.setBusy?.(true);
  try {
    await runInner();
  } catch (e) {
    $('progress').textContent = `Stopped by an error: ${e.message}. Check the table, then use Re-check.`;
  } finally {
    state.running = false;
    QaaShell.setBusy?.(false);
    finishRun();
  }
}

async function runInner() {
  QaaShell.lockAccount(true);
  show('run');
  buildRunTable();
  const w = want();
  const groups = T.groupEdits(state.plans);
  const rowOf = new Map(runRows.map((r) => [T.norm(r.plan.ticket.number), r]));
  const raw = [];
  const calls = [];
  let stop = '';

  for (const [i, g] of groups.entries()) {
    const rows = g.plans.map((p) => rowOf.get(T.norm(p.ticket.number)));
    const label = [g.changeState && `state ${g.changeState}`, g.changeAssignee && `assignee ${g.changeAssignee}`, w.comment && 'comment'].filter(Boolean).join(', ');
    if (stop) { rows.forEach((r) => setStatus(r, 'skipped', stop)); continue; }
    $('progress').textContent = `Sending edit ${i + 1} of ${groups.length} (${rows.length} ticket(s): ${label})…`;
    rows.forEach((r) => { setStatus(r, 'sending'); r.tr.classList.add('active'); });
    rows[0]?.tr.scrollIntoView({ block: 'nearest' });
    try {
      const res = await T.editTickets({
        numbers: g.plans.map((p) => p.ticket.number),
        changeState: g.changeState,
        changeAssignee: g.changeAssignee,
        comment: w.comment,
        onWait: (s) => rows.forEach((r) => setStatus(r, 'waiting', `Qualys API limit reached. Retrying in ${s}s.`)),
      });
      calls.push({ tickets: rows.length, state: g.changeState, assignee: g.changeAssignee, ok: true });
      for (const r of rows) {
        const k = T.norm(r.plan.ticket.number);
        if (res.skipped.has(k)) setStatus(r, 'failed', `Qualys skipped this ticket: ${res.skipped.get(k) || 'no reason given'}`);
        else setStatus(r, 'sent', res.changed.has(k) ? '' : 'Qualys did not list it as changed; checking.');
      }
      raw.push(`--- edit ${i + 1}: ${label}\n${res.text}`);
    } catch (e) {
      calls.push({ tickets: rows.length, state: g.changeState, assignee: g.changeAssignee, ok: false, error: e.message });
      rows.forEach((r) => setStatus(r, 'failed', e.message));
      raw.push(`--- edit ${i + 1}: ${label}\nERROR: ${e.message}`);
      if (e.kind === 'auth' || e.kind === 'permission') stop = `Stopped after a login error: ${e.message}`;
    }
    rows.forEach((r) => r.tr.classList.remove('active'));
    updateCounts();
  }
  $('raw').textContent = raw.join('\n\n');
  $('raw-wrap').classList.toggle('hidden', !raw.length);

  await verify();
  await QaaLog.add(QaaShell.logBase('ticket-edit', {
    comment: w.comment,
    calls,
    results: logResults(),
  }));
}

function finishRun() {
  const platform = QaaShell.platform();
  if (platform) $('tickets-link').href = `https://${platform.ui}/fo/remedy/`;
  $('done').classList.remove('hidden');
  $('recheck').classList.remove('hidden');
  $('undo').classList.toggle('hidden', !undoable().length);
}

function logResults(prefix = '') {
  return runRows.filter((r) => r.key).map((r) => {
    const t = r.plan.ticket;
    return { ticket: t.number, hostId: t.hostId || null, ip: t.ip, qid: t.qid, detail: prefix + r.detail.textContent, outcome: r.key };
  });
}

// Re-lists the edited tickets and compares state and assignee with what was asked for.
async function verify() {
  const w = want();
  const sent = runRows.filter((r) => r.key === 'sent' || r.key === 'verified' || r.key === 'not-changed' || r.key === 'unverified');
  $('progress').textContent = 'Checking results with Qualys…';
  let after = null;
  let err = '';
  if (sent.length) {
    try {
      after = await T.listTickets({ ticketNumbers: sent.map((r) => r.plan.ticket.number), withHistory: true });
    } catch (e) { err = e.message; }
  }
  for (const r of sent) {
    const p = r.plan;
    if (!after) { setStatus(r, 'unverified', `Couldn't check: ${err}`); continue; }
    const t = after.get(T.norm(p.ticket.number));
    if (!t) { setStatus(r, 'unverified', 'Qualys did not return this ticket when re-listing it.'); continue; }
    r.after = t;
    const bad = [];
    const done = [];
    if (p.newState) (t.stateKey === p.newState ? done : bad).push(`state ${T.stateLabel(p.ticket)} → ${T.stateLabel(t)}`);
    if (p.newAssignee) (t.assignee.login.toLowerCase() === p.newAssignee.toLowerCase() ? done : bad).push(`assignee ${who(p.ticket.assignee)} → ${who(t.assignee)}`);
    if (p.comment) done.push(t.comments.some((c) => c.trim() === w.comment) ? 'comment added' : 'comment not seen in history yet');
    const commentSeen = !p.comment || t.comments.some((c) => c.trim() === w.comment);
    if (bad.length) setStatus(r, 'not-changed', `Now: ${bad.join('; ')}`);
    else if (!commentSeen && !p.newState && !p.newAssignee) setStatus(r, 'unverified', 'Comment not seen in the ticket history yet. Use Re-check.');
    else setStatus(r, 'verified', done.join(' · '));
  }
  updateCounts('done');
  const ok = runRows.filter((r) => ['verified', 'already', 'blocked'].includes(r.key)).length;
  $('progress').textContent = `Finished. ${ok} of ${runRows.length} ticket(s) confirmed in Qualys.` +
    (ok < runRows.length ? ' Qualys can take a moment to update; use Re-check.' : '');
}
$('recheck').addEventListener('click', async () => {
  $('recheck').disabled = true;
  state.running = true;
  QaaShell.setBusy?.(true);
  try { await verify(); } catch (e) { $('progress').textContent = `Re-check failed: ${e.message}`; } finally {
    state.running = false;
    QaaShell.setBusy?.(false);
    $('recheck').disabled = false;
  }
  $('undo').classList.toggle('hidden', !undoable().length);
});

// ---------- undo ----------

const REVERTABLE = ['OPEN', 'RESOLVED', 'IGNORED']; // states ticket_edit can set; Closed/Fixed can't be restored

// Rows whose state or assignee we changed, with what to put back.
function undoable() {
  return runRows.filter((r) => r.key === 'verified' && (r.plan.newState || r.plan.newAssignee)).map((r) => {
    const t = r.plan.ticket;
    const backState = r.plan.newState && REVERTABLE.includes(t.stateKey) ? t.stateKey : null;
    const backAssignee = r.plan.newAssignee && t.assignee.login ? t.assignee.login : null;
    return { row: r, backState, backAssignee, stuck: r.plan.newState && !backState };
  }).filter((u) => u.backState || u.backAssignee || u.stuck);
}

$('undo').addEventListener('click', () => {
  const list = undoable();
  $('undo-list').replaceChildren(...list.map((u) => {
    const t = u.row.plan.ticket;
    const bits = [
      u.backState ? `state back to ${T.LABEL[u.backState]}` : '',
      u.backAssignee ? `assignee back to ${u.backAssignee}` : '',
      u.stuck ? `can't restore state (was ${T.LABEL[t.stateKey]})` : '',
    ].filter(Boolean);
    return el('li', { textContent: `#${t.number}: ${bits.join(', ')}` });
  }));
  $('undo-go').disabled = !list.some((u) => u.backState || u.backAssignee);
  $('undo-box').classList.remove('hidden');
});
$('undo-cancel').addEventListener('click', () => $('undo-box').classList.add('hidden'));

$('undo-go').addEventListener('click', async () => {
  $('undo-box').classList.add('hidden');
  $('undo').disabled = true;
  state.running = true;
  QaaShell.setBusy?.(true);
  try {
    await undoInner();
  } catch (e) {
    $('progress').textContent = `Undo stopped by an error: ${e.message}. Use Re-check to see the current state.`;
  } finally {
    state.running = false;
    QaaShell.setBusy?.(false);
    $('undo').disabled = false;
  }
});

async function undoInner() {
  const list = undoable().filter((u) => u.backState || u.backAssignee);
  const byNum = new Map(list.map((u) => [T.norm(u.row.plan.ticket.number), u]));
  const fake = list.map((u) => ({ ticket: u.row.plan.ticket, newState: u.backState, newAssignee: u.backAssignee, comment: true, action: 'change' }));
  const comment = 'Reverted an earlier bulk edit (API Actions for Qualys).';
  const groups = T.groupEdits(fake);
  for (const g of groups) {
    const rows = g.plans.map((p) => byNum.get(T.norm(p.ticket.number)).row);
    $('progress').textContent = `Reverting ${rows.length} ticket(s)…`;
    rows.forEach((r) => setStatus(r, 'sending'));
    try {
      const res = await T.editTickets({ numbers: g.plans.map((p) => p.ticket.number), changeState: g.changeState, changeAssignee: g.changeAssignee, comment });
      for (const r of rows) {
        const k = T.norm(r.plan.ticket.number);
        if (res.skipped.has(k)) setStatus(r, 'failed', `Undo skipped by Qualys: ${res.skipped.get(k) || 'no reason given'}`);
        else r.undoSent = true;
      }
    } catch (e) {
      rows.forEach((r) => setStatus(r, 'failed', `Undo failed: ${e.message}`));
    }
  }
  // Verify the revert by re-listing.
  const sent = list.filter((u) => u.row.undoSent);
  try {
    const after = sent.length ? await T.listTickets({ ticketNumbers: sent.map((u) => u.row.plan.ticket.number) }) : new Map();
    for (const u of sent) {
      const t = after.get(T.norm(u.row.plan.ticket.number));
      const ok = t && (!u.backState || t.stateKey === u.backState) && (!u.backAssignee || t.assignee.login.toLowerCase() === u.backAssignee.toLowerCase());
      setStatus(u.row, ok ? 'undone' : 'not-changed', ok ? 'State and assignee restored. The comment from the edit stays in the history.' : 'Undo sent, but Qualys does not show the old values yet. Use Re-check.');
    }
  } catch (e) {
    sent.forEach((u) => setStatus(u.row, 'unverified', `Undo sent, couldn't check: ${e.message}`));
  }
  await QaaLog.add(QaaShell.logBase('ticket-edit', { comment, results: logResults('Undo: ').filter((r) => list.some((u) => u.row.plan.ticket.number === r.ticket)) }));
  updateCounts('done');
  $('progress').textContent = 'Undo finished.';
  $('undo').classList.add('hidden');
}

$('done').addEventListener('click', () => QaaShell.close());

init();
