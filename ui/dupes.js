// Find duplicate asset records page. Read-only: no writes, nothing is logged.
// Shared frame (account picking, close) is lib/shell.js; lookups are lib/dupes.js.
(() => {
  const $ = (id) => document.getElementById(id);
  const { el, msg } = QaaShell;
  QaaShell.revealManual('in-manual');

  const SCORE_TEXT = 'How the suggested primary is chosen: activity is the newest of last vulnerability scan, agent last check-in and host list last activity. ' +
    'Only records within 24 hours of the newest activity compete. Among those, an agent-tracked (Cloud Agent) record is preferred. ' +
    'Remaining ties go to the record with more match reasons, then newer activity, then the higher host ID (created later). ' +
    'It is a suggestion only. Match confidence: Strong = FQDN match or two kinds of match. Weak = IP only, NetBIOS only or short name only (a reused IP or common name can belong to a different machine).';

  let pending = {};
  let groups = [];
  let stopRequested = false;
  let running = false;
  let selection = { hostIds: [], assetIds: [], unresolved: 0 };
  const picked = new Set(); // host IDs ticked for purge
  const purged = new Map(); // host ID -> outcome text, for this window's results

  function describeSelection() {
    const n = selection.hostIds.length + selection.assetIds.length;
    const parts = [];
    if (n) parts.push(`${n} asset${n === 1 ? '' : 's'} from the page`);
    if (selection.unresolved) parts.push(`${selection.unresolved} on the page can't be resolved here (open its Asset Details page first, or enter its host ID)`);
    $('sel-info').textContent = parts.length ? `Selected: ${parts.join('; ')}.` : pending?.page?.dashboard ? qaaEmptySelectionText(pending.page, 'Use "Add hosts manually".') : 'No selection was read from the page. Use "Add hosts manually".';
  }

  async function onAccount() {
    // Host IDs belong to one subscription: results from another account no longer apply.
    groups = [];
    show('edit');
  }

  function show(step) {
    for (const s of ['edit', 'run', 'results', 'purge']) $(`step-${s}`).classList.toggle('hidden', s !== step);
    QaaShell.lockAccount(step !== 'edit');
  }

  const manualState = () => QaaDupes.parseInput($('in-manual').value);
  $('in-manual').addEventListener('input', () => {
    const p = manualState();
    const bits = [];
    if (p.ids.length) bits.push(`${p.ids.length} host ID${p.ids.length === 1 ? '' : 's'}`);
    if (p.ips.length) bits.push(`${p.ips.length} IP${p.ips.length === 1 ? '' : 's'}`);
    if (p.names.length) bits.push(`${p.names.length} name${p.names.length === 1 ? '' : 's'}`);
    if (p.bad?.length) bits.push(`ignored: ${p.bad.slice(0, 3).join(', ')}`);
    $('parse-note').textContent = bits.join(', ');
  });

  $('why-score').title = SCORE_TEXT;
  $('why-score').addEventListener('click', () => {
    $('score-note').textContent = SCORE_TEXT;
    $('score-note').classList.toggle('hidden');
  });

  $('stop').addEventListener('click', () => {
    stopRequested = true;
    $('stop').disabled = true;
    $('progress').textContent = 'Stopping after the current call…';
  });

  $('again').addEventListener('click', () => { msg(''); show('edit'); });

  $('go').addEventListener('click', async () => {
    if (running) return;
    const manual = manualState();
    if (!selection.hostIds.length && !selection.assetIds.length && !manual.ids.length && !manual.ips.length && !manual.names.length) {
      return msg('Nothing to search for. Select assets on the Qualys page, enter hosts above, or scan the whole subscription.', 'bad');
    }
    running = true;
    stopRequested = false;
    $('stop').disabled = false;
    msg('');
    show('run');
    $('bar').value = 0;
    $('progress').textContent = 'Starting…';
    try {
      const hostIds = new Set([...selection.hostIds, ...manual.ids]);
      if (selection.assetIds.length) {
        $('progress').textContent = 'Resolving Asset IDs to host IDs…';
        const byAsset = await QualysApi.hostIdsForAssets(selection.assetIds);
        const skipped = [];
        for (const a of selection.assetIds) {
          if (byAsset.has(a)) hostIds.add(byAsset.get(a));
          else skipped.push(a);
        }
        if (skipped.length) msg(`No VM host record for Asset ID ${skipped.join(', ')}; skipped.`, 'warn');
      }
      const res = await QaaDupes.findDuplicates({
        hostIds: [...hostIds],
        ips: manual.ips,
        names: manual.names,
        shouldStop: () => stopRequested,
        onProgress: ({ done, total, text }) => {
          $('bar').max = Math.max(total, 1);
          $('bar').value = done;
          $('progress').textContent = `${text} (${done} of ${total})`;
        },
      });
      groups = res.groups;
      picked.clear();
      purged.clear();
      renderResults(res);
    } catch (e) {
      msg(e.message, 'bad');
      show('edit');
    } finally {
      running = false;
    }
  });

  $('scan').addEventListener('click', async () => {
    if (running) return;
    running = true;
    stopRequested = false;
    $('stop').disabled = false;
    msg('');
    show('run');
    $('bar').removeAttribute('value'); // total unknown until the last page
    $('progress').textContent = 'Starting…';
    try {
      const res = await QaaDupes.scanAll({
        shouldStop: () => stopRequested,
        onProgress: ({ text }) => { $('progress').textContent = text; },
      });
      groups = res.groups;
      picked.clear();
      purged.clear();
      renderResults(res);
    } catch (e) {
      msg(e.message, 'bad');
      show('edit');
    } finally {
      running = false;
    }
  });

  // ----- results -----

  const COLS = ['Purge?', 'Role', 'VM host ID', 'Asset ID', 'IP', 'DNS', 'NetBIOS', 'OS', 'Tracking', 'Last vuln scan', 'Last check-in', 'Last activity', 'Match', 'Confidence'];
  const fmt = (s) => (s ? s.replace('T', ' ').replace(/(:\d\d)?Z$/, ' UTC') : '');

  let lastResult = null;
  const updatePurgeBtn = () => {
    $('purge-open').disabled = !picked.size;
    $('purge-open').textContent = picked.size ? `Review purge (${picked.size})…` : 'Review purge…';
  };

  function renderResults(result = lastResult) {
    lastResult = result;
    const { notes, stopped, scanned } = result;
    show('results');
    $('res-count').textContent = `${groups.length} group${groups.length === 1 ? '' : 's'}` +
      (scanned != null ? ` from ${scanned} host records` : '');
    $('score-note').classList.add('hidden');
    $('notes').replaceChildren(
      ...(stopped ? [el('div', { className: 'box warn small', textContent: 'Stopped early. Results below are partial.' })] : []),
      ...notes.map((t) => el('div', { className: 'box warn small', textContent: t })),
    );
    $('export').disabled = !groups.length;
    const out = [];
    if (!groups.length) out.push(el('p', { className: 'muted', textContent: scanned != null ? 'No duplicate records were found.' : 'No hosts were found for what you entered.' }));
    groups.forEach((g, n) => {
      const dupes = g.records.length > 1;
      const head = el('h2', { textContent: `${n + 1}. ${g.label} ` },
        el('span', { className: 'muted small', textContent: dupes ? `${g.records.length} records` : 'no other records found' }));
      const box = el('div', { className: 'grp' }, head);
      if (g.selected.length) box.append(el('p', { className: 'small muted', textContent: `Selected host ID${g.selected.length === 1 ? '' : 's'}: ${g.selected.join(', ')}` }));
      if (dupes) {
        const tip = el('p', { className: 'small', textContent: g.primary ? `Suggested primary: host ID ${g.primary.id} (${g.primary.why}). ` : '' });
        if (g.primary) {
          const all = el('button', { className: 'link small', type: 'button', textContent: 'Select all but the primary' });
          all.addEventListener('click', () => {
            for (const r of g.records) if (r.id !== g.primary.id && !purged.has(r.id)) picked.add(r.id);
            renderResults();
          });
          tip.append(all);
        }
        box.append(tip);
        const rows = g.records.map((r) => {
          const isP = g.primary?.id === r.id;
          const role = [isP ? 'Suggested primary' : '', r.reasons.includes('Selected') ? 'Selected' : ''].filter(Boolean).join(', ');
          const cells = [role, r.id, r.assetId, r.ip, r.fqdn || r.dns, r.netbios, r.os, r.tracking,
            fmt(r.lastVulnScan), fmt(r.lastCheckIn), fmt(r.lastActivity),
            r.reasons.filter((x) => x !== 'Selected').join(', '), r.confidence];
          const done = purged.get(r.id);
          const box2 = el('input', { type: 'checkbox', checked: picked.has(r.id), disabled: !!done, title: done || 'Select for purge' });
          box2.addEventListener('change', () => { if (box2.checked) picked.add(r.id); else picked.delete(r.id); updatePurgeBtn(); });
          const tr = el('tr', { className: isP ? 'primary' : '' }, el('td', {}, box2), ...cells.map((c) => el('td', { textContent: c || '' })));
          if (done) tr.title = done;
          return tr;
        });
        box.append(el('div', { className: 'scroll-x' }, el('table', {},
          el('thead', {}, el('tr', {}, ...COLS.map((c) => el('th', { textContent: c })))),
          el('tbody', {}, ...rows))));
      }
      out.push(box);
    });
    $('groups').replaceChildren(...out);
    updatePurgeBtn();
  }

  // ----- purge -----

  let purgeRows = [];
  // Tag applied before the purge. { id, name } for an existing static tag, or { create: name }.
  let purgeTag = null;

  const tagOn = () => $('pg-tag-on').checked;
  const isAgent = (r) => /agent/i.test(r.h.tracking);
  const uninstallOn = () => $('pg-uninstall').checked;
  const purgeIdsOf = () => purgeRows.filter((r) => !(uninstallOn() && isAgent(r))).map((r) => r.h.id);
  const gateGo = () => {
    const tagReady = !tagOn() || !!purgeTag || !purgeIdsOf().length;
    $('pg-go').disabled = !(purgeRows.length && tagReady && $('pg-confirm').value.trim() === phrase());
  };
  $('pg-tag-on').addEventListener('change', () => { $('pg-tag-name').disabled = !tagOn(); $('pg-tag-find').disabled = !tagOn(); gateGo(); });
  $('pg-tag-name').addEventListener('input', () => { purgeTag = null; $('pg-tag-info').textContent = 'Click Find tag.'; gateGo(); });

  // Looks the name up. Exact (case-insensitive) static match -> use it; dynamic -> refuse;
  // none -> offer to create it when the purge runs (nothing is created before the confirmation).
  async function findPurgeTag() {
    const name = $('pg-tag-name').value.trim();
    purgeTag = null;
    if (!name) { $('pg-tag-info').textContent = 'Enter a tag name.'; return gateGo(); }
    $('pg-tag-info').textContent = 'Looking up…';
    try {
      const { tags } = await QaaTags.searchTags(name);
      const exact = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (exact?.dynamic) {
        $('pg-tag-info').textContent = `"${exact.name}" is a dynamic tag, which can't be added by hand. Pick another name.`;
        $('pg-tag-info').className = 'small status-bad';
      } else if (exact) {
        purgeTag = { id: exact.id, name: exact.name };
        $('pg-tag-info').textContent = `Will use the existing tag "${exact.name}" (ID ${exact.id}).`;
        $('pg-tag-info').className = 'small status-ok';
      } else {
        purgeTag = { create: name };
        $('pg-tag-info').textContent = `No tag named "${name}". A new static tag with this name will be created when you purge.`;
        $('pg-tag-info').className = 'small status-warn';
      }
    } catch (e) {
      $('pg-tag-info').textContent = `Couldn't look up tags: ${e.message}`;
      $('pg-tag-info').className = 'small status-bad';
    }
    gateGo();
  }
  $('pg-tag-find').addEventListener('click', findPurgeTag);
  const phrase = () => `PURGE ${purgeRows.length}`;
  const groupOf = (id) => groups.find((g) => g.records.some((r) => r.id === id));

  $('purge-open').addEventListener('click', async () => {
    const check = QaaDupes.checkPurge(groups, picked);
    if (!check.ok) return msg(check.errors.join(' '), 'bad');
    msg('');
    // Switch to the review step at once, so the short re-read doesn't look like a purge running.
    purgeRows = [];
    purgeTag = null;
    $('pg-tag-info').textContent = '';
    $('pg-rows').replaceChildren();
    $('pg-notes').replaceChildren(el('div', { className: 'box small',
      textContent: `Reading the ${picked.size} selected record${picked.size === 1 ? '' : 's'} from Qualys to build the review… Nothing is purged until you check the list below and type the confirmation.` }));
    $('pg-account').textContent = QaaAccounts.describe(QaaShell.account());
    $('pg-phrase').textContent = '…';
    $('pg-confirm').value = '';
    $('pg-confirm').disabled = true;
    $('pg-scope').disabled = true;
    $('pg-go').disabled = true;
    $('pg-go').classList.remove('hidden');
    $('pg-back').disabled = false;
    $('pg-progress').textContent = '';
    show('purge');
    let fresh;
    try {
      const ids = [...picked];
      fresh = new Map();
      for (let i = 0; i < ids.length; i += 100) {
        for (const h of await QaaDupes.hostList({ ids: ids.slice(i, i + 100).join(',') })) fresh.set(h.id, h);
      }
    } catch (e) {
      $('pg-notes').replaceChildren(el('div', { className: 'box bad small', textContent: `Couldn't read the records, so nothing can be purged: ${e.message}` }));
      return;
    }
    const gone = [...picked].filter((id) => !fresh.has(id));
    purgeRows = [...picked].filter((id) => fresh.has(id)).map((id) => {
      const h = fresh.get(id);
      const g = groupOf(id);
      const notes = [];
      if (/agent/i.test(h.tracking)) notes.push('Cloud Agent record: after a scan-data purge, the agent keeps reporting and the data comes back. Opt in below to uninstall the agent instead.');
      if (g?.primary?.id === id) notes.push('This is the suggested primary.');
      return { h, group: g?.label || '', note: notes.join(' '), status: el('td', { textContent: 'Not sent' }) };
    });
    $('pg-notes').replaceChildren(
      ...check.warnings.map((t) => el('div', { className: 'box warn small', textContent: t })),
      ...(gone.length ? [el('div', { className: 'box warn small', textContent: `No longer in Qualys (or outside this account's scope), left out: host ${gone.join(', ')}.` })] : []),
    );
    $('pg-rows').replaceChildren(...purgeRows.map((r) => el('tr', {},
      el('td', { textContent: r.h.id }), el('td', { textContent: r.h.ip }), el('td', { textContent: r.h.fqdn || r.h.dns }),
      el('td', { textContent: r.h.netbios }), el('td', { textContent: r.h.tracking }),
      el('td', { textContent: fmt(r.h.lastActivity || r.h.lastVulnScan) }), el('td', { textContent: r.group }),
      el('td', { className: r.note ? 'status-warn' : '', textContent: r.note }), r.status)));
    $('pg-account').textContent = QaaAccounts.describe(QaaShell.account());
    $('pg-phrase').textContent = phrase();
    $('pg-confirm').value = '';
    $('pg-confirm').disabled = false;
    $('pg-scope').disabled = false;
    $('pg-go').disabled = true;
    $('pg-go').classList.remove('hidden');
    $('pg-progress').textContent = purgeRows.length ? '' : 'Nothing left to purge.';
    const agents = purgeRows.filter(isAgent).length;
    $('pg-agentbox').classList.toggle('hidden', !agents);
    $('pg-uninstall').checked = false;
    $('pg-uninstall').disabled = false;
    $('pg-agent-label').textContent = `Uninstall the agent on the ${agents} Cloud Agent record${agents === 1 ? '' : 's'} instead of purging ${agents === 1 ? 'its' : 'their'} scan data`;
    $('pg-tag-on').disabled = false;
    $('pg-tag-name').disabled = !tagOn();
    $('pg-tag-find').disabled = !tagOn();
    show('purge');
    if (tagOn() && purgeRows.length) findPurgeTag();
  });

  $('pg-confirm').addEventListener('input', gateGo);
  $('pg-uninstall').addEventListener('change', gateGo);

  $('pg-back').addEventListener('click', () => { if (!running) renderResults(); });

  $('pg-go').addEventListener('click', async () => {
    if (running || $('pg-confirm').value.trim() !== phrase()) return;
    running = true;
    QaaShell.setBusy(true);
    $('pg-go').disabled = true;
    $('pg-confirm').disabled = true;
    $('pg-scope').disabled = true;
    $('pg-back').disabled = true;
    const scope = $('pg-scope').value;
    const byId = new Map(purgeRows.map((r) => [r.h.id, r]));
    $('pg-tag-on').disabled = true;
    $('pg-tag-name').disabled = true;
    $('pg-tag-find').disabled = true;
    let sent = 0;
    let results = [];
    const preResults = []; // hosts not purged because tagging them failed
    $('pg-uninstall').disabled = true;
    const toUninstall = uninstallOn() ? purgeRows.filter(isAgent).map((r) => r.h.id) : [];
    let toPurge = purgeIdsOf();
    let tagNote = '';
    if (tagOn() && purgeTag) {
      // Tag first. A host whose tag can't be applied is not purged: the point of the tag is
      // to be able to track the purge.
      try {
        if (purgeTag.create) {
          $('pg-progress').textContent = `Creating tag "${purgeTag.create}"…`;
          const t = await QaaTags.createTag(purgeTag.create);
          purgeTag = { id: t.id, name: t.name || purgeTag.create };
        }
        const ok = [];
        let n = 0;
        for (const id of toPurge) {
          const r = byId.get(id);
          $('pg-progress').textContent = `Tagging ${++n} of ${toPurge.length} with "${purgeTag.name}"…`;
          if (!r.h.assetId) { preResults.push({ id, outcome: 'not-sent', detail: 'Not purged: no Asset ID, so it could not be tagged.' }); continue; }
          try {
            await QaaTags.applyTag(r.h.assetId, 'add', purgeTag.id);
            ok.push(id);
          } catch (e) {
            preResults.push({ id, outcome: 'not-sent', detail: `Not purged: tagging failed (${e.message}).` });
            if (['auth', 'permission', 'network'].includes(e.kind)) {
              for (const rest of toPurge.slice(toPurge.indexOf(id) + 1)) preResults.push({ id: rest, outcome: 'not-sent', detail: `Not purged: tagging stopped (${e.message}).` });
              break;
            }
          }
        }
        toPurge = ok;
        tagNote = ` Tagged ${ok.length} with "${purgeTag.name}" (tag ID ${purgeTag.id}).`;
      } catch (e) {
        msg(`Tag step failed, nothing was purged: ${e.message}`, 'bad');
        toPurge = [];
      }
    }
    try {
      if (toPurge.length) results = await QaaDupes.purgeHosts(toPurge, scope, {
        onBatch: ({ ids }) => {
          sent += ids.length;
          $('pg-progress').textContent = `Sent ${sent} of ${byId.size}…`;
        },
      });
    } catch (e) {
      msg(e.message, 'bad');
    }
    // Opted-in agent records: uninstall, one asset per call.
    let k = 0;
    let stopAll = '';
    for (const id of toUninstall) {
      const r = byId.get(id);
      if (stopAll) { results.push({ id, outcome: 'not-sent', detail: `Not sent: ${stopAll}` }); continue; }
      $('pg-progress').textContent = `Uninstalling agent ${++k} of ${toUninstall.length}…`;
      if (!r.h.assetId) { results.push({ id, outcome: 'not-sent', detail: 'Not uninstalled: no Asset ID.' }); continue; }
      try {
        await QaaDupes.uninstallAgent(r.h.assetId);
        results.push({ id, outcome: 'uninstalled', detail: 'Qualys deletes the asset and host record now; the agent removes itself at its next check-in.' });
      } catch (e) {
        results.push({ id, outcome: 'failed', detail: e.message });
        if (['auth', 'permission', 'network'].includes(e.kind)) stopAll = e.message;
      }
    }
    results = [...preResults, ...results];
    const label = { uninstalled: '✓ Uninstall sent', queued: '✓ Queued', 'no-op': '– Nothing queued', failed: '✗ Failed', 'not-listed': '? Not listed', 'not-sent': '○ Not sent' };
    for (const r of results) {
      const row = byId.get(r.id);
      if (!row) continue;
      row.status.textContent = `${label[r.outcome] || r.outcome}: ${r.detail}`;
      row.status.className = r.outcome === 'queued' || r.outcome === 'uninstalled' ? 'status-ok' : r.outcome === 'failed' ? 'status-bad' : 'status-warn';
      if (['queued', 'no-op', 'uninstalled'].includes(r.outcome)) { purged.set(r.id, { queued: 'Purge queued', 'no-op': 'Already queued or gone', uninstalled: 'Agent uninstall sent' }[r.outcome]); picked.delete(r.id); }
    }
    const n = (k) => results.filter((r) => r.outcome === k).length;
    $('pg-progress').textContent = results.length
      ? `Done. ${n('queued')} queued for purge, ${n('uninstalled') ? `${n('uninstalled')} agent uninstall${n('uninstalled') === 1 ? '' : 's'} sent, ` : ''}${n('no-op')} already queued or gone, ${n('failed') + n('not-sent') + n('not-listed')} not purged. Qualys removes the data within 1 to 2 days.${tagNote}`
      : '';
    if (results.length) {
      await QaaLog.add(QaaShell.logBase('dupes-purge', {
        comment: `data_scope=${scope}${tagOn() && purgeTag?.id ? `; tag=${purgeTag.name} (${purgeTag.id})` : ''}`,
        results: results.map((r) => ({ hostId: r.id, ip: byId.get(r.id)?.h.ip || '', target: r.outcome === 'uninstalled' || toUninstall.includes(r.id) ? 'uninstall agent' : 'purge', detail: r.detail, outcome: r.outcome })),
      }));
    }
    $('pg-go').classList.add('hidden');
    $('pg-back').disabled = false;
    QaaShell.setBusy(false);
    running = false;
  });

  $('export').addEventListener('click', () => {
    const csv = QaaDupes.toCsv(groups);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    el('a', { href: url, download: `qualys-duplicate-records-${new Date().toISOString().slice(0, 10)}.csv` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });

  (async () => {
    const started = await QaaShell.start({ onAccount });
    if (!started) return;
    pending = started.pending;
    selection = QaaDupes.selectionTargets(pending.items);
    describeSelection();
  })();
})();
