// Remediation ticket helpers: list, plan edits, edit, verify. Used by ui/tickets.js.
// Needs lib/qualys.js (QualysApi) loaded first. Parsing avoids querySelector so it can
// be tested with a small DOM shim. Docs: Qualys VM API "Remediation Tickets"
// (ticket_list.php, ticket_edit.php, DTDs ticket_list_output.dtd / ticket_edit_output.dtd).
(() => {
  const X = () => QualysApi.xml;
  const norm = (n) => String(parseInt(String(n).trim(), 10)); // "00215555" and "215555" match
  const chunk = (arr, n) => {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };

  // states ticket_edit documents as settable by change_state: OPEN, RESOLVED, IGNORED.
  // IGNORED is deliberately not offered: use the Ignore action (ignore_vuln) for that.
  const SETTABLE = [['OPEN', 'Open'], ['RESOLVED', 'Resolved']];
  const LABEL = { OPEN: 'Open', RESOLVED: 'Resolved', CLOSED: 'Closed/Fixed', IGNORED: 'Closed/Ignored' };

  // UNVERIFIED: which of CURRENT_STATE / CURRENT_STATUS carries which word. The docs sample
  // shows STATE=CLOSED + STATUS=IGNORED and STATE=OPEN + STATUS=REOPENED; earlier notes had
  // STATUS=OPEN/RESOLVED/CLOSED/IGNORED. Reading both values makes either layout work.
  function stateKey(state, status) {
    const v = [state, status].map((s) => String(s || '').toUpperCase());
    if (v.includes('IGNORED')) return 'IGNORED';
    if (v.includes('RESOLVED')) return 'RESOLVED';
    if (v.includes('CLOSED') || v.includes('FIXED')) return 'CLOSED';
    return 'OPEN';
  }
  const stateLabel = (t) => (t.stateKey === 'OPEN' && /REOPEN/i.test(`${t.state} ${t.status}`) ? 'Open/Reopened' : LABEL[t.stateKey]);

  function rootError(doc) {
    const err = X().kid(doc.documentElement, 'ERROR');
    if (err) throw new QualysApi.QualysError(err.textContent.trim() || 'Qualys returned an error.', 'api', err.getAttribute('number'));
  }

  // ticket_list_output.dtd: TICKET(NUMBER, DUE_DATETIME, CURRENT_STATE, CURRENT_STATUS?, ASSIGNEE(NAME,EMAIL,LOGIN),
  // DETECTION(IP, HOST_ID?, DNSNAME?...), HISTORY_LIST?, VULNINFO(TITLE, QID...)).
  function parseTickets(doc) {
    const { kid, kidText, descText } = X();
    return [...doc.getElementsByTagName('TICKET')].map((t) => {
      const det = kid(t, 'DETECTION');
      const asg = kid(t, 'ASSIGNEE');
      const state = kidText(t, 'CURRENT_STATE');
      const status = kidText(t, 'CURRENT_STATUS');
      const comments = [...t.getElementsByTagName('HISTORY')].map((h) => descText(h, 'COMMENT')).filter(Boolean);
      return {
        number: kidText(t, 'NUMBER'),
        state, status,
        stateKey: stateKey(state, status),
        due: kidText(t, 'DUE_DATETIME'),
        assignee: asg ? { login: kidText(asg, 'LOGIN'), name: kidText(asg, 'NAME') } : { login: '', name: '' },
        ip: descText(det, 'IP'),
        hostId: descText(det, 'HOST_ID'),
        dns: descText(det, 'DNSNAME'),
        qid: descText(kid(t, 'VULNINFO'), 'QID'),
        title: descText(kid(t, 'VULNINFO'), 'TITLE'),
        comments,
      };
    });
  }

  // One ticket_list query, paged. since_ticket_number is inclusive, so continue at max+1.
  async function listQuery(params, withHistory) {
    const all = new Map();
    let since;
    for (let page = 0; page < 100; page++) {
      const { doc, text } = await QualysApi.call('/msp/ticket_list.php', {
        params: {
          show_vuln_details: 1, // required for VULNINFO (QID, title); UNVERIFIED that it is needed
          show_host_id: 1,
          exclude_history_list: withHistory ? 0 : 1,
          ...params,
          since_ticket_number: since,
        },
      });
      rootError(doc);
      const tickets = parseTickets(doc);
      for (const t of tickets) all.set(norm(t.number), t);
      const truncated = /Truncated after/i.test(text);
      if (!tickets.length || (tickets.length < 1000 && !truncated)) break;
      const next = Math.max(...tickets.map((t) => Number(t.number))) + 1;
      if (since !== undefined && next <= since) break;
      since = next;
    }
    return all;
  }

  // Find tickets. Give one of:
  //   ticketNumbers: ['123', '200-210']
  //   pairs: [{ hostId, qid }]           (host_id takes one host per call)
  //   ips + qids: cross product by IP     (manual entry)
  // states: optional filter, e.g. 'OPEN,RESOLVED'. Returns Map normNumber -> ticket.
  async function listTickets({ ticketNumbers, pairs, ips, qids, states, withHistory, onProgress }) {
    const queries = [];
    if (ticketNumbers?.length) {
      for (const c of chunk(ticketNumbers, 200)) queries.push({ params: { ticket_numbers: c.join(',') } });
    }
    if (pairs?.length) {
      const byHost = new Map();
      for (const p of pairs) {
        if (!byHost.has(p.hostId)) byHost.set(p.hostId, new Set());
        byHost.get(p.hostId).add(String(p.qid));
      }
      for (const [hostId, set] of byHost) {
        for (const q of chunk([...set], 10)) queries.push({ hostId, qids: new Set(q), params: { host_id: hostId, qids: q.join(',') } });
      }
    }
    if (ips?.length && qids?.length) {
      for (const ipChunk of chunk(ips, 50)) {
        for (const q of chunk(qids.map(String), 10)) queries.push({ params: { ips: ipChunk.join(','), qids: q.join(',') } });
      }
    }
    const out = new Map();
    for (const [i, q] of queries.entries()) {
      onProgress?.(i + 1, queries.length);
      const found = await listQuery({ ...q.params, states }, withHistory);
      for (const [k, t] of found) {
        if (q.hostId) {
          if (!q.qids.has(t.qid)) continue; // host_id query returned a QID we weren't asked about
          // Keep a ticket only if it names the queried host itself. A missing HOST_ID (or an
          // ignored host_id filter) must not pin tickets to this host.
          if (String(t.hostId) !== String(q.hostId)) continue;
        }
        out.set(k, t);
      }
    }
    return out;
  }

  // Assignable users: GET /msp/user_list.php. UNVERIFIED: element names from user_list_output.dtd
  // (USER_LOGIN, CONTACT_INFO/FIRSTNAME+LASTNAME, USER_ROLE, USER_STATUS). Docs say the assignee
  // can't have the Contact role. Needs Manager/Unit Manager to see users; callers fall back to free text.
  async function userLogins() {
    const { doc } = await QualysApi.call('/msp/user_list.php', { params: {} });
    rootError(doc);
    const { kid, kidText } = X();
    return [...doc.getElementsByTagName('USER')].map((u) => {
      const ci = kid(u, 'CONTACT_INFO');
      return {
        login: kidText(u, 'USER_LOGIN'),
        name: `${kidText(ci, 'FIRSTNAME')} ${kidText(ci, 'LASTNAME')}`.trim(),
        role: kidText(u, 'USER_ROLE'),
        status: kidText(u, 'USER_STATUS'),
      };
    }).filter((u) => u.login && !/contact/i.test(u.role) && (!u.status || /active/i.test(u.status)));
  }

  // want: { state: '' | 'OPEN' | 'RESOLVED', assignee: '', comment: '' }.
  // Returns one plan per ticket: { ticket, newState, newAssignee, comment, action, note }.
  // action: 'change' (something will be sent) | 'already' (nothing to do) | 'blocked' (Qualys won't allow it).
  function planEdits(tickets, want) {
    const wantAssignee = (want.assignee || '').trim();
    return tickets.map((ticket) => {
      let newState = null;
      let blocked = '';
      if (want.state && ticket.stateKey !== want.state) {
        if (want.state === 'RESOLVED' && (ticket.stateKey === 'CLOSED' || ticket.stateKey === 'IGNORED')) {
          blocked = `Qualys doesn't allow ${LABEL[ticket.stateKey]} tickets to be set to Resolved.`;
        } else newState = want.state;
      }
      const newAssignee = wantAssignee && wantAssignee.toLowerCase() !== ticket.assignee.login.toLowerCase() ? wantAssignee : null;
      const comment = !!want.comment;
      const action = newState || newAssignee || comment ? 'change' : blocked ? 'blocked' : 'already';
      return { ticket, newState, newAssignee, comment, action, note: blocked };
    });
  }

  // Tickets that need the same change_state + change_assignee share one call.
  function groupEdits(plans, size = 200) {
    const groups = new Map();
    for (const p of plans.filter((x) => x.action === 'change')) {
      const key = `${p.newState || ''}|${p.newAssignee || ''}`;
      if (!groups.has(key)) groups.set(key, { changeState: p.newState, changeAssignee: p.newAssignee, plans: [] });
      groups.get(key).plans.push(p);
    }
    return [...groups.values()].flatMap((g) => chunk(g.plans, size).map((c) => ({ ...g, plans: c })));
  }

  // POST /msp/ticket_edit.php. Response (ticket_edit_output.dtd):
  // TICKET_EDIT_OUTPUT/{ERROR | HEADER, CHANGES/TICKET_NUMBER_LIST/TICKET_NUMBER+, SKIPPED/TICKET_LIST/TICKET{NUMBER,REASON}}.
  // Never call with an empty number list: no selector would mean no filter.
  async function editTickets({ numbers, changeState, changeAssignee, comment, onWait }) {
    if (!numbers.length) throw new Error('No tickets to edit.');
    if (!changeState && !changeAssignee && !comment) throw new Error('Nothing to change.');
    const { doc, text } = await QualysApi.call('/msp/ticket_edit.php', {
      method: 'POST',
      onWait,
      params: { ticket_numbers: numbers.join(','), change_state: changeState, change_assignee: changeAssignee, add_comment: comment },
    });
    rootError(doc);
    const { kidText } = X();
    const changed = new Set([...doc.getElementsByTagName('TICKET_NUMBER')].map((n) => norm(n.textContent)));
    const skipped = new Map();
    for (const s of doc.getElementsByTagName('SKIPPED')) {
      for (const t of s.getElementsByTagName('TICKET')) skipped.set(norm(kidText(t, 'NUMBER')), kidText(t, 'REASON'));
    }
    return { changed, skipped, text };
  }

  // Comment limits from the docs: max 2000 ASCII characters.
  function commentProblem(c) {
    if (c.length > 2000) return 'Comment is over 2000 characters.';
    if (/[^\x20-\x7e\r\n\t]/.test(c)) return 'Qualys accepts ASCII characters only in ticket comments. Remove accents and symbols.';
    return '';
  }

  // "123, 200-205" -> ['123', '200-205']. Returns { numbers, bad }.
  function parseTicketNumbers(s) {
    const numbers = [];
    const bad = [];
    for (const tok of String(s || '').split(/[\s,;]+/).filter(Boolean)) {
      if (/^\d+(-\d+)?$/.test(tok)) numbers.push(tok);
      else bad.push(tok);
    }
    return { numbers, bad };
  }

  // Hosts box: IPv4 -> ips, digits -> host ids.
  function parseHosts(s) {
    const ips = [];
    const hostIds = [];
    const bad = [];
    for (const tok of String(s || '').split(/[\s,;]+/).filter(Boolean)) {
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tok)) ips.push(tok);
      else if (/^\d+$/.test(tok)) hostIds.push(tok);
      else bad.push(tok);
    }
    return { ips: [...new Set(ips)], hostIds: [...new Set(hostIds)], bad };
  }
  const parseQids = (s) => {
    const toks = String(s || '').split(/[\s,;]+/).filter(Boolean);
    return { qids: [...new Set(toks.filter((t) => /^\d+$/.test(t)))], bad: toks.filter((t) => !/^\d+$/.test(t)) };
  };

  globalThis.QaaTickets = {
    SETTABLE, LABEL, norm, chunk, stateKey, stateLabel, parseTickets, listTickets, userLogins,
    planEdits, groupEdits, editTickets, commentProblem, parseTicketNumbers, parseHosts, parseQids,
  };
})();
