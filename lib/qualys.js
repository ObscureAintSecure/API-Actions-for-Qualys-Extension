// Qualys VM API client for extension pages (popup, modal).
// Runs in extension pages, not the service worker, because it needs DOMParser.
// Credentials come from chrome.storage.session and go only to the platform's API host.
// XML shapes marked UNVERIFIED are read from docs, not from a live response yet.
(() => {
  const CLIENT = 'API Actions for Qualys';
  const MAX_RETRIES = 3;
  const MAX_WAIT_SEC = 120;
  const LIMIT_CODES = new Set(['1960', '1965']); // concurrency, rate

  class QualysError extends Error {
    constructor(message, kind, code) {
      super(message);
      this.kind = kind; // auth | network | limit | api | http | parse | permission
      this.code = code || null;
    }
  }

  let lastLimits = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

  // Which saved account calls use: set with useAccount(), else the active one (lib/accounts.js).
  let accountId = null;
  const getAuth = async () => {
    const { accounts, activeId } = await QaaAccounts.load();
    const acc = accounts.find((a) => a.id === (accountId || activeId));
    if (!acc) throw new QualysError('No API account saved. Open the extension popup and add one.', 'auth');
    const platform = qaaPlatform(acc.platformId);
    if (!platform) throw new QualysError('Unknown platform. Add the account again.', 'auth');
    return { ...acc, platform };
  };

  const readLimits = (res) => {
    const h = (n) => res.headers.get(n);
    return {
      limit: h('X-RateLimit-Limit'),
      remaining: h('X-RateLimit-Remaining'),
      windowSec: h('X-RateLimit-Window-Sec'),
      toWaitSec: h('X-RateLimit-ToWait-Sec'),
      concurrencyLimit: h('X-Concurrency-Limit-Limit'),
      concurrencyRunning: h('X-Concurrency-Limit-Running'),
    };
  };

  const kid = (el, name) => {
    for (const c of el?.children || []) if (c.tagName === name) return c;
    return null;
  };
  const kidText = (el, name) => kid(el, name)?.textContent.trim() ?? '';
  const descText = (el, name) => el?.getElementsByTagName(name)[0]?.textContent.trim() ?? '';

  // v2 errors: SIMPLE_RETURN/RESPONSE/CODE+TEXT. v1 (/msp/) errors: GENERIC_RETURN/RETURN[status=FAILED].
  const errorOf = (doc) => {
    const resp = doc.querySelector('SIMPLE_RETURN > RESPONSE');
    if (resp && kid(resp, 'CODE')) return { code: kidText(resp, 'CODE'), text: kidText(resp, 'TEXT') };
    // QPS (/qps/rest/...) answers HTTP 200 with the error in the body.
    const svc = doc.querySelector('ServiceResponse > responseCode');
    if (svc && svc.textContent.trim() !== 'SUCCESS') {
      return { code: svc.textContent.trim(), text: descText(doc.documentElement, 'errorMessage') || svc.textContent.trim() };
    }
    const ret = doc.querySelector('GENERIC_RETURN > RETURN');
    if (ret && ret.getAttribute('status') === 'FAILED') {
      return { code: ret.getAttribute('number') || '', text: ret.textContent.trim() };
    }
    return null;
  };

  // Activity feed for the windows' "API calls" panel (lib/activity.js). Events carry the
  // endpoint and a short summary of the parameters, never credentials or headers.
  const activityListeners = new Set();
  let activitySeq = 0;
  const emit = (e) => activityListeners.forEach((f) => { try { f(e); } catch { /* panel errors never break a call */ } });
  const paramSummary = (params, xmlBody) => {
    const parts = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => {
        const str = String(v);
        const n = str.split(',').length;
        return n > 3 ? `${k}: ${n} values` : `${k}=${str.length > 40 ? str.slice(0, 40) + '…' : str}`;
      });
    if (xmlBody) parts.push('XML request');
    return parts.join(', ');
  };

  // Plain names for the endpoints the extension uses (activity panel and API status).
  const ENDPOINTS = [
    [/\/fo\/asset\/host\/vm\/detection\//, 'Detections'],
    [/\/fo\/asset\/host\//, 'Host list'],
    [/\/fo\/asset\/ip\//, 'IP list'],
    [/\/fo\/ignore_vuln\//, 'Ignore / restore'],
    [/\/msp\/ticket_list\.php/, 'Ticket list'],
    [/\/msp\/ticket_edit\.php/, 'Ticket edit'],
    [/\/msp\/user_list\.php/, 'User list'],
    [/\/fo\/auth\//, 'Auth records'],
    [/\/search\/am\/hostasset/, 'Asset search'],
    [/\/search\/am\/tag/, 'Tag search'],
    [/\/update\/am\/hostasset/, 'Asset update'],
    [/\/create\/am\/tag/, 'Tag create'],
    [/\/update\/am\/tag/, 'Tag update'],
    [/\/delete\/am\/tag/, 'Tag delete'],
    [/\/search\/was\/finding/, 'WAS finding search'],
    [/\/ignore\/was\/finding/, 'WAS ignore'],
    [/\/activate\/was\/finding/, 'WAS restore'],
    [/\/search\/was\/webapp/, 'Web app search'],
  ];
  const endpointName = (path) => (ENDPOINTS.find(([re]) => re.test(path)) || [null, path.replace(/\/\d+\/?$/, '/')])[1];

  // Per account: the last call's outcome, and the rate-limit headers last seen for each
  // endpoint (Qualys applies limits per subscription, per API endpoint). Session storage:
  // cleared when the browser closes, like the credentials. Writes are chained so calls that
  // finish together don't overwrite each other's endpoint entries.
  const statusKey = (accId) => `qaaApiStatus:${accId}`;
  const apiStatus = async (accId) => (await chrome.storage.session.get(statusKey(accId)))[statusKey(accId)] || null;
  let statusChain = Promise.resolve();
  const saveStatus = (accId, { ok, error, path, limits }) => {
    if (!accId) return Promise.resolve();
    statusChain = statusChain.then(async () => {
      const cur = (await apiStatus(accId)) || {};
      const at = Date.now();
      const name = endpointName(path);
      const endpoints = { ...(cur.endpoints || {}) };
      if (limits) endpoints[name] = { at, limits };
      await chrome.storage.session.set({ [statusKey(accId)]: { last: { at, ok, error, name }, endpoints } });
    }).catch(() => {});
    return statusChain;
  };

  // One API call, reported to the activity feed and the saved API status. See callInner.
  async function call(path, opts = {}) {
    const id = ++activitySeq;
    const started = Date.now();
    const acc = await getAuth().catch(() => null);
    const accId = acc?.id;
    const meta = {}; // callInner sets meta.limits from this call's response
    emit({ id, phase: 'start', method: opts.method || 'GET', path, detail: paramSummary(opts.params || {}, opts.xmlBody) });
    const onWait = (sec) => { emit({ id, phase: 'wait', sec }); opts.onWait?.(sec); };
    try {
      const r = await callInner(path, { ...opts, onWait }, meta);
      emit({ id, phase: 'end', ok: true, ms: Date.now() - started });
      await saveStatus(accId, { ok: true, path, limits: meta.limits });
      // A password marked rejected works again (changed back in Qualys, or a passing outage).
      if (acc?.rejectedAt) await QaaAccounts.update(accId, { rejectedAt: null, verifiedAt: Date.now() });
      return r;
    } catch (e) {
      emit({ id, phase: 'end', ok: false, ms: Date.now() - started, error: e.message });
      await saveStatus(accId, { ok: false, error: e.message, path, limits: meta.limits });
      // Flips the popup's "Verified" badge to "Password rejected".
      if (accId && e.code === '401') await QaaAccounts.update(accId, { rejectedAt: Date.now() });
      throw e;
    }
  }

  // Known ways Qualys output breaks XML, repaired only when a response doesn't parse as sent:
  // - characters XML 1.0 forbids (some control characters), which can come through in scan output;
  // - ticket_list echoes exclude_history_list in HEADER/WHERE as an element with no name,
  //   `<>1</>` (seen live 2026-12-16), which makes every ticket list unreadable.
  const XML_ILLEGAL_ALL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
  const repairXml = (t) => t.replace(XML_ILLEGAL_ALL, '').replace(/<>[^<]*<\/>/g, '');

  // Why a response didn't parse, without its content: type, size, and the parser's
  // line/column/reason (e.g. "error on line 120 at column 33: PCDATA invalid Char value 11").
  function parseProblem(doc, res, text) {
    const type = (res.headers.get('content-type') || 'no content type').split(';')[0];
    const where = doc.querySelector('parsererror')?.textContent.match(/error on line \d+ at column \d+:[^\n]*/)?.[0]
      ?.replace(/Below is a rendering.*$/, '').trim();
    return `HTTP ${res.status}, ${type}, ${text.length} characters${where ? `; ${where}` : ''}`;
  }

  // Retries only on rate/concurrency limits, which Qualys rejects
  // before running the call, so retrying an ignore is safe.
  async function callInner(path, { method = 'GET', params = {}, xmlBody, onWait } = {}, meta = {}) {
    const auth = await getAuth();
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.append(k, String(v));

    let url = `https://${auth.platform.api}${path}`;
    const init = {
      method,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error', // never carry the auth header to another URL
      headers: {
        Authorization: 'Basic ' + b64(`${auth.username}:${auth.password}`),
        'X-Requested-With': CLIENT,
      },
    };
    if (xmlBody) {
      init.body = xmlBody;
      init.headers['Content-Type'] = 'text/xml';
    } else if (method === 'GET') url += '?' + q;
    else init.body = q;

    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, init);
      } catch {
        const granted = await chrome.permissions.contains({ origins: [`https://${auth.platform.api}/*`] });
        if (!granted) throw new QualysError(`No permission to reach ${auth.platform.api}. Add the account again from the popup.`, 'permission');
        throw new QualysError(`Could not reach ${auth.platform.api}. Check the platform and your network.`, 'network');
      }
      lastLimits = readLimits(res);
      meta.limits = lastLimits;
      const text = await res.text();

      if (res.status === 401) {
        throw new QualysError('Qualys rejected the login. Check the username and password, and that the account has API access.', 'auth', '401');
      }

      let doc = new DOMParser().parseFromString(text, 'text/xml');
      let parsed = !doc.querySelector('parsererror');
      const parseError = parsed ? '' : parseProblem(doc, res, text);
      if (!parsed) {
        const fixed = repairXml(text);
        if (fixed !== text) {
          doc = new DOMParser().parseFromString(fixed, 'text/xml');
          parsed = !doc.querySelector('parsererror');
        }
      }
      const err = parsed ? errorOf(doc) : null;

      if (res.status === 409 || (err && LIMIT_CODES.has(err.code))) {
        const wait = Number(lastLimits.toWaitSec) || 5 * 2 ** attempt;
        if (attempt >= MAX_RETRIES || wait > MAX_WAIT_SEC) {
          throw new QualysError(`Qualys API limit reached${err ? ` (${err.code})` : ''}. Try again in ${wait} seconds.`, 'limit', err?.code);
        }
        onWait?.(wait);
        await sleep(wait * 1000);
        continue;
      }
      // A well-formed HTML page (an error or maintenance page) parses as XML too; it isn't an answer.
      if (parsed && doc.documentElement?.nodeName.toLowerCase() === 'html') {
        throw new QualysError(`Qualys sent a web page instead of an API response (${parseProblem(doc, res, text)}).`, 'parse');
      }
      if (err) throw new QualysError(err.text || `Qualys error ${err.code}`, 'api', err.code);
      if (!res.ok) throw new QualysError(`Qualys returned HTTP ${res.status}.`, 'http');
      if (!parsed) throw new QualysError(`Qualys sent a response this extension could not read (${parseError}).`, 'parse');
      return { doc, text };
    }
  }

  // Cheap call that proves the login works and the account has API access.
  async function testConnection() {
    await call('/api/5.0/fo/asset/host/', { params: { action: 'list', truncation_limit: 1 } });
    return lastLimits;
  }

  // Subscription (company) name, from the ticket list header (seen live: HEADER/COMPANY).
  // The query matches no tickets. Best effort: returns '' on any error.
  async function companyName() {
    try {
      const { doc } = await call('/msp/ticket_list.php', { params: { states: 'IGNORED', since_ticket_number: 2000000000 } });
      return descText(doc.documentElement, 'COMPANY');
    } catch {
      return '';
    }
  }

  // Host records by host ID or by IP (filters are ANDed, so never both in one call).
  // UNVERIFIED: NETWORK_ID presence.
  // tags: also ask for each host's asset tag names (show_tags=1; tags is [] when not asked).
  async function hosts({ ids = [], ips = [], tags = false }) {
    const out = new Map();
    for (const filter of [{ ids }, { ips }]) {
      const [key, list] = Object.entries(filter)[0];
      if (!list.length) continue;
      for (const h of await hostList({ [key]: list.join(','), ...(tags ? { show_tags: 1 } : {}) })) out.set(h.id, h);
    }
    return [...out.values()];
  }

  // Asset tag names of a <HOST>: TAGS/TAG/NAME (per the host list DTD; UNVERIFIED live).
  const hostTags = (h) => [...(kid(h, 'TAGS')?.children || [])].map((t) => kidText(t, 'NAME')).filter(Boolean);

  async function hostList(filter) {
    const { doc } = await call('/api/5.0/fo/asset/host/', {
      params: { action: 'list', details: 'All', truncation_limit: 1000, ...filter },
    });
    return [...doc.getElementsByTagName('HOST')].map((h) => ({
      tags: hostTags(h),
      id: kidText(h, 'ID'),
      ip: kidText(h, 'IP'),
      networkId: kidText(h, 'NETWORK_ID'),
      tracking: kidText(h, 'TRACKING_METHOD'),
      dns: kidText(h, 'DNS'),
      netbios: kidText(h, 'NETBIOS'),
      lastVulnScan: kidText(h, 'LAST_VULN_SCAN_DATETIME'),
    }));
  }

  // UI "Asset ID" -> VM host ID, via the Asset Management (QPS) API.
  // INFERRED: QPS HostAsset id equals the UI Asset ID (docs don't say so). UNVERIFIED live.
  // Returns Map assetId -> hostId (missing when the asset has no VM host record).
  async function hostIdsForAssets(assetIds) {
    const ids = [...new Set(assetIds.map(String))].filter((x) => /^\d+$/.test(x));
    const out = new Map();
    for (const doc of await qpsHostAssetDocs('id', ids)) {
      for (const asset of doc.getElementsByTagName('HostAsset')) {
        // Take the HostAsset whose own id was asked for, never just any result.
        const id = kidText(asset, 'id');
        const hostId = kidText(asset, 'qwebHostId');
        if (ids.includes(id) && hostId) out.set(id, hostId);
      }
    }
    return out;
  }

  // QPS hostasset search for many values of one field: one call per 50 values (operator IN)
  // instead of one per value, since each call counts toward the endpoint's rate limit.
  // Returns the response documents. If Qualys says a batch has more records than it returned
  // (possible when one IP matches many assets), that batch is redone one value at a time.
  const QPS_BATCH = 50;
  async function qpsHostAssetDocs(field, values) {
    const esc = (v) => String(v).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const search = async (operator, value, limit) => {
      const { doc } = await call('/qps/rest/2.0/search/am/hostasset', {
        method: 'POST',
        xmlBody: `<ServiceRequest><preferences><limitResults>${limit}</limitResults></preferences>` +
          `<filters><Criteria field="${field}" operator="${operator}">${esc(value)}</Criteria></filters></ServiceRequest>`,
      });
      const code = descText(doc.documentElement, 'responseCode');
      if (code && code !== 'SUCCESS') {
        throw new QualysError(descText(doc.documentElement, 'errorMessage') || `Asset lookup failed (${code}).`, 'api', code);
      }
      return doc;
    };
    const docs = [];
    for (let i = 0; i < values.length; i += QPS_BATCH) {
      const batch = values.slice(i, i + QPS_BATCH);
      let doc = null;
      // Qualys refuses IN on address ("Invalid operator for criteria 'address' (IN)", seen live
      // 2026-12-14), so IPs go straight to one search per value.
      if (field !== 'address') try {
        doc = await search('IN', batch.join(','), QPS_BATCH * 4);
      } catch (e) {
        // UNVERIFIED that every field accepts IN. On an API error (not auth/limit/network),
        // fall back to the one-value-per-call search that is known to work.
        if (e.kind !== 'api') throw e;
      }
      if (doc && descText(doc.documentElement, 'hasMoreRecords') !== 'true') { docs.push(doc); continue; }
      for (const v of batch) docs.push(await search('EQUALS', v, 100));
    }
    return docs;
  }

  // Which of these IPs are in the subscription's VM IP list (and the user's scope).
  // Output verified live: IP_LIST_OUTPUT/RESPONSE/IP_SET/{IP, IP_RANGE}.
  // Returns the raw entries ("ip" or "lo-hi"); match with QaaPlan.ipInSet.
  async function ipsInSubscription(ips) {
    const entries = [];
    for (let i = 0; i < ips.length; i += 30) { // keep the ips parameter short
      const { doc } = await call('/api/2.0/fo/asset/ip/', { params: { action: 'list', ips: ips.slice(i, i + 30).join(',') } });
      for (const el of doc.querySelectorAll('IP_SET > IP, IP_SET > IP_RANGE')) entries.push(el.textContent.trim());
    }
    return entries;
  }

  // Qualys rejects IPs outside the subscription's VM IP list (seen live for
  // agent-only hosts): "parameter ips has invalid value: <ip> (IPs do not exist
  // in the license or user account.)"
  const NOT_IN_SUBSCRIPTION = /do not exist in the license or user account/i;

  // action: 'ignore' | 'restore'. One IP per call (see lib/plan.js for why), max 10 QIDs.
  // Response (verified live 2026-12-09): IGNORE_VULN_OUTPUT/RESPONSE[status=SUCCESS]/
  // IGNORED_LIST/IGNORED { TICKET_NUMBER, QID, IP, DNS, NETBIOS }.
  // Restore's list element name is UNVERIFIED, so any child of the *_LIST is read.
  // Target is either one IP (ips) or one full DNS name (dns_contains, for hosts whose IP
  // Qualys refuses). dns_contains is a substring match: check the returned list.
  // Returns { text, tickets: [{ ticket, qid, ip, dns }] }.
  async function ignoreVuln({ action, qids, ip, dns, networkId, comments, reopenDays, onWait }) {
    let res;
    try {
      res = await call('/api/2.0/fo/ignore_vuln/index.php', {
        method: 'POST',
        onWait,
        params: {
          action,
          qids: qids.join(','),
          ips: dns ? undefined : ip,
          dns_contains: dns,
          network_id: networkId,
          comments,
          reopen_ignored_days: action === 'ignore' ? reopenDays : undefined,
        },
      });
    } catch (e) {
      if (e.kind === 'api' && NOT_IN_SUBSCRIPTION.test(e.message)) {
        throw new QualysError(
          `Qualys refused this IP: it isn't in the subscription's VM IP list or your account's scope. This is common for agent-only hosts. (${e.message})`,
          'not-in-subscription', e.code);
      }
      throw e;
    }
    const resp = res.doc.querySelector('IGNORE_VULN_OUTPUT > RESPONSE');
    if (resp && resp.getAttribute('status') && resp.getAttribute('status') !== 'SUCCESS') {
      throw new QualysError(kidText(resp, 'MESSAGE') || `Qualys returned status ${resp.getAttribute('status')}.`, 'api');
    }
    const list = resp ? [...resp.children].find((c) => c.tagName.endsWith('_LIST')) : null;
    const tickets = [...(list?.children || [])].map((t) => ({
      ticket: kidText(t, 'TICKET_NUMBER'),
      qid: kidText(t, 'QID'),
      ip: kidText(t, 'IP'),
      dns: kidText(t, 'DNS'),
    }));
    return { text: res.text, tickets };
  }

  // Detection state per host and QID, including ignored ones.
  // Returns Map hostId -> Map qid -> { ignored: bool, ports: [] }.
  async function detections(hostIds, qids) {
    const { doc } = await call('/api/2.0/fo/asset/host/vm/detection/', {
      params: {
        action: 'list',
        ids: hostIds.join(','),
        qids: qids.join(','),
        include_ignored: 1,
        show_results: 0,
      },
    });
    const out = new Map();
    for (const h of doc.getElementsByTagName('HOST')) {
      const byQid = new Map();
      for (const d of h.getElementsByTagName('DETECTION')) {
        const qid = kidText(d, 'QID');
        const cur = byQid.get(qid) || { ignored: true, ports: [] };
        cur.ignored = cur.ignored && kidText(d, 'IS_IGNORED') === '1';
        cur.ports.push(kidText(d, 'PORT'));
        byQid.set(qid, cur);
      }
      out.set(kidText(h, 'ID'), byQid);
    }
    return out;
  }

  // Ignored remediation tickets. UNVERIFIED: field names and Basic auth on /msp/.
  async function ignoredTickets({ qids = [], ips = [] } = {}) {
    const all = [];
    let since;
    for (let page = 0; page < 50; page++) {
      const { doc } = await call('/msp/ticket_list.php', {
        params: { states: 'IGNORED', qids: qids.join(','), ips: ips.join(','), since_ticket_number: since },
      });
      const tickets = [...doc.getElementsByTagName('TICKET')].map((t) => ({
        number: kidText(t, 'NUMBER'),
        ip: descText(kid(t, 'DETECTION'), 'IP'),
        dns: descText(kid(t, 'DETECTION'), 'DNSNAME'),
        port: descText(kid(t, 'DETECTION'), 'PORT'),
        qid: descText(kid(t, 'VULNINFO'), 'QID'),
        title: descText(kid(t, 'VULNINFO'), 'TITLE'),
      }));
      all.push(...tickets);
      if (tickets.length < 1000) break;
      // since_ticket_number is inclusive, so start after the highest one seen.
      since = Math.max(...tickets.map((t) => Number(t.number))) + 1;
    }
    return all;
  }

  globalThis.QualysApi = {
    QualysError,
    useAccount: (id) => { accountId = id || null; },
    testConnection,
    companyName,
    hosts,
    hostIdsForAssets,
    qpsHostAssetDocs,
    ipsInSubscription,
    ignoreVuln,
    detections,
    ignoredTickets,
    lastLimits: () => lastLimits,
    apiStatus,
    statusKey,
    endpointName,
    // fn({ id, phase: 'start'|'wait'|'end', ... }); returns an unsubscribe function.
    onActivity: (fn) => { activityListeners.add(fn); return () => activityListeners.delete(fn); },
    // For feature libs (lib/<feature>.js): raw call plus XML helpers.
    call,
    xml: { kid, kidText, descText, hostTags },
  };
})();
