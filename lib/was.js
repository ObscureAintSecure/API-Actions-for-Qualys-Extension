// WAS (Web Application Scanning) findings: search, ignore, activate (restore).
// QPS REST 3.0, Basic auth on the qualysapi host, XML. Loaded after lib/qualys.js.
// Pure helpers (parse, build, group) are separate from the API calls so tests can load this in Node.
// Docs: docs.qualys.com/en/was/api/finding/{search,ignore,activate}_finding.htm
// Anything marked UNVERIFIED was not confirmed in the docs and has not run against a live account.
(() => {
  const REASONS = [
    ['FALSE_POSITIVE', 'False positive'],
    ['RISK_ACCEPTED', 'Risk accepted'],
    ['NOT_APPLICABLE', 'Not applicable'],
  ];
  const STATUSES = ['NEW', 'ACTIVE', 'REOPENED', 'PROTECTED', 'FIXED'];
  const COMMENT_MAX = 255; // UNVERIFIED: docs give no limit; this mirrors the VM ignore comment limit
  const IDS_PER_SEARCH = 50; // UNVERIFIED: no documented cap on an IN list; kept small
  const IDS_PER_CALL = 20; // ignore/activate batch size, same caveat
  const PAGE = 100; // limitResults per search page
  const MAX_FINDINGS = 1000; // stop paging here and say so
  const MAX_PAGES = 20;

  const uniq = (a) => [...new Set(a)];
  const chunk = (arr, n) => {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };
  const tokens = (text) => String(text || '').split(/[\s,;]+/).filter(Boolean);
  const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

  // Numeric tokens are IDs; anything else is returned in bad.
  function parseNumbers(text) {
    const t = tokens(text);
    return { ids: uniq(t.filter((x) => /^\d+$/.test(x))), bad: t.filter((x) => !/^\d+$/.test(x)) };
  }

  const crit = (field, operator, value) =>
    `<Criteria field="${field}" operator="${operator}">${xmlEsc(value)}</Criteria>`;

  // Search request body. opts: { ids, qids, webAppId, status, ignoredOnly, offset, verbose }.
  // Criteria are ANDed. ignoredOnly adds ignoredReason IN (all reasons), because isIgnored is
  // not a documented search field (UNVERIFIED that the filter is accepted on every platform).
  function searchBody({ ids, qids, webAppId, status, ignoredOnly, offset = 1, limit = PAGE, verbose = false }) {
    const c = [];
    if (ids?.length) c.push(crit('id', 'IN', ids.join(',')));
    if (qids?.length) c.push(crit('qid', 'IN', qids.join(',')));
    if (webAppId) c.push(crit('webApp.id', 'EQUALS', webAppId));
    if (status) c.push(crit('status', 'EQUALS', status));
    if (ignoredOnly) c.push(crit('ignoredReason', 'IN', REASONS.map((r) => r[0]).join(',')));
    if (!c.length) throw new Error('A finding search needs at least one criterion.');
    return '<ServiceRequest><preferences>' +
      `<limitResults>${limit}</limitResults><startFromOffset>${offset}</startFromOffset>` +
      (verbose ? '<verbose>true</verbose>' : '') +
      `</preferences><filters>${c.join('')}</filters></ServiceRequest>`;
  }

  // Every write must name finding IDs, all numeric. Thrown before any request is built.
  function checkIds(ids, what) {
    if (!Array.isArray(ids) || !ids.length || !ids.every((i) => /^\d+$/.test(String(i)))) {
      throw new Error(`Refusing to ${what}: finding IDs missing or not numeric.`);
    }
  }

  // Ignore request body for one batch of finding IDs. INFORMATION_GATHERED findings can't be
  // ignored (docs), so they are excluded in the filter as well as in the preview.
  function ignoreBody({ ids, reason, comment, reactivateDays }) {
    checkIds(ids, 'ignore');
    if (!REASONS.some((r) => r[0] === reason)) throw new Error(`Unknown ignore reason: ${reason}`);
    return '<ServiceRequest><filters>' +
      crit('id', 'IN', ids.join(',')) + crit('type', 'NOT EQUALS', 'INFORMATION_GATHERED') +
      '</filters><data><Finding>' +
      `<ignoredReason>${reason}</ignoredReason><ignoredComment>${xmlEsc(comment)}</ignoredComment>` +
      (reactivateDays ? `<reactivateIn>${Number(reactivateDays)}</reactivateIn>` : '') +
      '</Finding></data></ServiceRequest>';
  }

  // Activate request body. Without a filter Qualys activates EVERY ignored finding in scope,
  // so an empty ID list must never reach the API.
  function activateBody({ ids }) {
    checkIds(ids, 'restore'); // an activate without a filter would reactivate every ignored finding
    return `<ServiceRequest><filters>${crit('id', 'IN', ids.join(','))}</filters></ServiceRequest>`;
  }

  // Finding elements -> plain objects. Field names from the doc samples; the type element may be
  // "type" or "findingType" (UNVERIFIED which one the search returns).
  function parseFindings(doc) {
    const { kid, kidText } = QualysApi.xml;
    const root = doc.documentElement;
    const out = [];
    for (const f of doc.getElementsByTagName('Finding')) {
      if (f.parentNode?.tagName !== 'data') continue; // skip nested history/retest Finding-like elements
      const app = kid(f, 'webApp');
      const reason = kidText(f, 'ignoredReason');
      const hasFlag = !!kid(f, 'isIgnored');
      out.push({
        id: kidText(f, 'id'),
        qid: kidText(f, 'qid'),
        title: kidText(f, 'name'),
        type: kidText(f, 'type') || kidText(f, 'findingType'),
        severity: kidText(f, 'severity'),
        url: kidText(f, 'url'),
        status: kidText(f, 'status'),
        webAppId: app ? kidText(app, 'id') : '',
        webApp: app ? kidText(app, 'name') : '',
        ignored: kidText(f, 'isIgnored') === 'true' || !!reason,
        reason,
        ignoredKnown: hasFlag || !!reason,
      });
    }
    return { findings: out, hasMore: kidText(root, 'hasMoreRecords') === 'true' };
  }

  // IDs listed in an ignore/activate response (the findings Qualys changed).
  function parseChangedIds(doc) {
    return [...doc.getElementsByTagName('Finding')]
      .filter((f) => f.parentNode?.tagName === 'data')
      .map((f) => QualysApi.xml.kidText(f, 'id'))
      .filter(Boolean);
  }

  // Plain wording when the account can't use the WAS API. UNVERIFIED: the exact error code and
  // text Qualys returns for an account without WAS; this matches likely wording and HTTP failures.
  const NO_WAS_TEXT = /not (been )?(enabled|licensed|subscribed|authorized|entitled)|module|web application scanning|\bWAS\b|access denied|not allowed|no permission|forbidden/i;
  const NO_WAS_CODES = new Set(['ACCESS_DENIED', 'FORBIDDEN', 'UNAUTHORIZED', 'MODULE_NOT_ENABLED', 'INVALID_LICENSE']);
  function friendlyError(e) {
    const noAccess = e.kind === 'http' || (e.kind === 'api' && (NO_WAS_CODES.has(e.code) || NO_WAS_TEXT.test(e.message)));
    if (!noAccess) return e.message;
    return "This account doesn't have WAS API access. WAS must be enabled for the subscription, and the user needs " +
      `API Access and the Ignore Vulnerabilities permission. (Qualys said: ${e.message})`;
  }

  // Current state -> plain text.
  const stateText = (f) => (f.ignored ? `Ignored${f.reason ? ` (${f.reason})` : ''}` : `Active${f.status ? ` (${f.status})` : ''}`);

  // Decide what a run does with each finding. Returns { todo, already, skipped }.
  // skipped: [{ finding, why }]
  function classify(findings, mode) {
    const todo = [];
    const already = [];
    const skipped = [];
    for (const f of findings) {
      if (mode === 'ignore' && f.type === 'INFORMATION_GATHERED') skipped.push({ finding: f, why: "Information gathered findings can't be ignored." });
      else if (f.ignored === (mode === 'ignore')) already.push(f);
      else todo.push(f);
    }
    return { todo, already, skipped };
  }

  // For undo: group the findings an ignore/restore changed so each group has one reverse call.
  // Undoing an ignore = activate them all. Undoing a restore = ignore again with each one's
  // earlier reason, so one group per reason.
  function undoPlan(mode, changed) {
    if (mode === 'ignore') return [{ action: 'restore', ids: changed.map((f) => f.id) }];
    // Findings with no recorded earlier reason are left out: guessing a reason would be wrong.
    const by = new Map();
    for (const f of changed.filter((x) => x.reason)) by.set(f.reason, [...(by.get(f.reason) || []), f.id]);
    return [...by].map(([reason, ids]) => ({ action: 'ignore', reason, ids }));
  }

  // ---------- API calls ----------

  const qps = (path, xmlBody, onWait) => QualysApi.call(path, { method: 'POST', xmlBody, onWait });

  // Search findings. Pages until done or MAX_FINDINGS. Returns { findings, truncated }.
  // ids are split into chunks (one search each). Each other criterion applies to every chunk.
  async function searchFindings(opts) {
    const idChunks = opts.ids?.length ? chunk(opts.ids, IDS_PER_SEARCH) : [undefined];
    const seen = new Map();
    let truncated = false;
    for (const ids of idChunks) {
      let offset = 1;
      let verbose = false;
      for (let page = 0; page < MAX_PAGES; page++) {
        const { doc } = await qps('/qps/rest/3.0/search/was/finding', searchBody({ ...opts, ids, offset, verbose }));
        const r = parseFindings(doc);
        // If ignore fields are missing from a short response, ask once for the verbose form.
        if (!verbose && r.findings.length && !r.findings.some((f) => f.ignoredKnown) && !opts.ignoredOnly) {
          verbose = true;
          page--;
          continue;
        }
        const before = seen.size;
        for (const f of r.findings) seen.set(f.id, f);
        if (!r.hasMore || seen.size === before) break; // no new IDs: offset not honoured, stop
        if (seen.size >= MAX_FINDINGS) { truncated = true; break; }
        offset += PAGE;
      }
      if (truncated) break;
    }
    return { findings: [...seen.values()], truncated };
  }

  // Web apps by name (contains) or ID. Returns [{ id, name, url }].
  async function searchWebApps(text) {
    const t = text.trim();
    const bodies = [`<Criteria field="name" operator="CONTAINS">${xmlEsc(t)}</Criteria>`];
    if (/^\d+$/.test(t)) bodies.push(crit('id', 'EQUALS', t));
    const out = new Map();
    for (const c of bodies) {
      const { doc } = await qps('/qps/rest/3.0/search/was/webapp',
        `<ServiceRequest><preferences><limitResults>50</limitResults></preferences><filters>${c}</filters></ServiceRequest>`);
      for (const w of doc.getElementsByTagName('WebApp')) {
        if (w.parentNode?.tagName !== 'data') continue;
        out.set(QualysApi.xml.kidText(w, 'id'), {
          id: QualysApi.xml.kidText(w, 'id'),
          name: QualysApi.xml.kidText(w, 'name'),
          url: QualysApi.xml.kidText(w, 'url'),
        });
      }
    }
    return [...out.values()];
  }

  // One ignore or activate call per batch. Returns the IDs Qualys says it changed.
  // Batches are sent in order by the caller; this sends one.
  async function ignoreFindings({ ids, reason, comment, reactivateDays, onWait }) {
    const { doc, text } = await qps('/qps/rest/3.0/ignore/was/finding', ignoreBody({ ids, reason, comment, reactivateDays }), onWait);
    return { changed: parseChangedIds(doc), text };
  }
  async function activateFindings({ ids, onWait }) {
    const { doc, text } = await qps('/qps/rest/3.0/activate/was/finding', activateBody({ ids }), onWait);
    return { changed: parseChangedIds(doc), text };
  }

  globalThis.QaaWas = {
    REASONS, STATUSES, COMMENT_MAX, IDS_PER_CALL, MAX_FINDINGS,
    parseNumbers, searchBody, ignoreBody, activateBody, parseFindings, parseChangedIds,
    friendlyError, stateText, classify, undoPlan, chunk,
    searchFindings, searchWebApps, ignoreFindings, activateFindings,
  };
})();
