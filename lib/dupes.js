// Find duplicate asset records. READ-ONLY: only list/search calls, nothing is changed.
// Pure helpers (parse input, score, group, CSV) plus the lookups that use QualysApi.
// Sources:
// - Host List API v5 (documented filters: ids, ips; no DNS or NetBIOS filter exists).
// - Asset Management (QPS) hostasset search, which can filter by dnsHostName, netbiosName,
//   address and qwebHostId, and returns agentInfo.lastCheckedIn.
(() => {
  const TIE_MS = 24 * 3600 * 1000; // activity within a day counts as a tie
  const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;

  const shortName = (name) => String(name || '').trim().split('.')[0].toLowerCase();
  const lc = (s) => String(s || '').trim().toLowerCase();
  const isAgent = (t) => /agent/i.test(String(t || ''));
  const ts = (s) => {
    const n = Date.parse(s || '');
    return Number.isFinite(n) ? n : 0;
  };
  const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Manual entry: split on whitespace/commas/semicolons. Digits = host ID, a.b.c.d = IP, else a name.
  function parseInput(text) {
    const out = { ids: [], ips: [], names: [] };
    for (const tok of String(text || '').split(/[\s,;]+/).filter(Boolean)) {
      if (/^\d{1,12}$/.test(tok)) out.ids.push(tok);
      else if (IPV4.test(tok)) out.ips.push(tok);
      else if (/^[A-Za-z0-9_.\-]{1,255}$/.test(tok)) out.names.push(tok);
      else out.bad = [...(out.bad || []), tok];
    }
    for (const k of ['ids', 'ips', 'names']) out[k] = [...new Set(out[k])];
    return out;
  }

  // Page selection -> unique targets. Items are [{ assetUuid, assetId?, hostId? }] (qid ignored).
  function selectionTargets(items) {
    const hostIds = new Set();
    const assetIds = new Set();
    let unresolved = 0;
    const seenUuid = new Set();
    for (const i of items || []) {
      if (i.hostId) hostIds.add(String(i.hostId));
      else if (i.assetId) assetIds.add(String(i.assetId));
      else if (i.assetUuid && !seenUuid.has(i.assetUuid)) { seenUuid.add(i.assetUuid); unresolved++; }
    }
    return { hostIds: [...hostIds], assetIds: [...assetIds], unresolved };
  }

  // QPS search body: one criterion. Values are XML-escaped.
  const qpsBody = (field, operator, value) =>
    `<ServiceRequest><filters><Criteria field="${field}" operator="${operator}">${xmlEsc(value)}</Criteria></filters></ServiceRequest>`;

  // The QPS searches that can find records matching one host. Each: { key, field, operator, value }.
  // key is the cache key. Short-name search uses CONTAINS, then results are filtered client-side
  // to an exact short-name match. UNVERIFIED: CONTAINS on dnsHostName, and case sensitivity of EQUALS.
  function nameQueries({ ip, dns, netbios }) {
    const q = [];
    const add = (field, operator, value) => {
      if (value) q.push({ key: `${field}|${operator}|${value}`, field, operator, value });
    };
    add('address', 'EQUALS', ip);
    if (dns) {
      add('dnsHostName', 'EQUALS', dns);
      const short = dns.split('.')[0];
      for (const v of new Set([short, short.toLowerCase()])) add('dnsHostName', 'CONTAINS', v);
    }
    if (netbios) for (const v of new Set([netbios, netbios.toUpperCase()])) add('netbiosName', 'EQUALS', v);
    return q;
  }

  // ----- scoring -----

  // Newest of: last vuln scan, agent last check-in, host list LAST_ACTIVITY.
  const activityOf = (r) => Math.max(ts(r.lastVulnScan), ts(r.lastCheckIn), ts(r.lastActivity));

  // Why a record matches the seed. Returns [] for no match.
  function reasonsFor(seed, r) {
    if (r.id === seed.id) return ['Selected'];
    const out = [];
    if (seed.ip && r.ip && seed.ip === r.ip) out.push('IP');
    if (seed.netbios && r.netbios && lc(seed.netbios) === lc(r.netbios)) out.push('NetBIOS');
    const sf = lc(seed.fqdn), rf = lc(r.fqdn);
    if (sf && rf && sf === rf) out.push('DNS (FQDN)');
    else if (shortName(seed.dns || seed.fqdn) && shortName(seed.dns || seed.fqdn) === shortName(r.dns || r.fqdn)) out.push('DNS (short name)');
    return out;
  }

  // IP-only, NetBIOS-only or short-name-only matches are weak: a reused DHCP/NAT IP or a common
  // name can belong to a different machine. An FQDN match, or two kinds of match, is strong.
  function confidence(reasons) {
    if (reasons.includes('Selected')) return '';
    if (reasons.includes('DNS (FQDN)') || reasons.length >= 2) return 'Strong';
    return 'Weak';
  }

  // Suggest the primary record. Rules, in order:
  // 1. Only records whose newest activity is within 24 hours of the newest record compete.
  // 2. Among those, agent-tracked (Cloud Agent) wins over IP/DNS/NetBIOS tracking.
  // 3. Then more match reasons (closer to the selected asset), then the newer activity,
  //    then the higher host ID (created later).
  // Returns { id, why } or null when there is nothing to compare.
  function suggestPrimary(recs) {
    if (recs.length < 2) return null;
    const top = Math.max(...recs.map(activityOf));
    const pool = recs.filter((r) => activityOf(r) >= top - TIE_MS);
    const agents = pool.filter((r) => isAgent(r.tracking));
    const pick = (agents.length ? agents : pool).slice().sort((a, b) =>
      (b.reasons.length - a.reasons.length) || (activityOf(b) - activityOf(a)) || (Number(b.id) - Number(a.id)))[0];
    const when = top ? 'most recent activity' : 'no activity dates found, so by match strength and newest host ID';
    const parts = [when];
    if (top && pool.length > 1 && agents.length && agents.length < pool.length) parts.push('agent-tracked preferred on a tie');
    else if (top && pool.length > 1) parts.push('tied within 24 hours, broken by match strength then newest host ID');
    return { id: pick.id, why: parts.join('; ') };
  }

  // Build one group for a seed from every record known so far.
  // pool: Map id -> record. Records that don't match the seed in any way are left out.
  function buildGroup(seed, pool) {
    const recs = [];
    for (const r of pool.values()) {
      const reasons = reasonsFor(seed, r);
      if (reasons.length) recs.push({ ...r, reasons, confidence: confidence(reasons), activity: activityOf(r) });
    }
    const primary = suggestPrimary(recs);
    recs.sort((a, b) => (b.id === primary?.id) - (a.id === primary?.id) || b.activity - a.activity || Number(b.id) - Number(a.id));
    return { seedId: seed.id, label: seed.fqdn || seed.dns || seed.netbios || seed.ip || seed.id, records: recs, primary };
  }

  // Selected assets that find the same set of records give one group, not several.
  function mergeGroups(groups) {
    const byKey = new Map();
    for (const g of groups) {
      const key = g.records.map((r) => r.id).sort().join(',');
      const cur = byKey.get(key);
      if (cur) cur.selected.push(g.seedId);
      else byKey.set(key, { ...g, selected: [g.seedId] });
    }
    return [...byKey.values()];
  }

  // ----- CSV -----

  const COLS = ['group', 'selected_host_ids', 'host_id', 'asset_id', 'ip', 'dns', 'netbios', 'os', 'tracking_method',
    'last_vuln_scan', 'last_checkin', 'last_activity', 'match_reasons', 'confidence', 'suggested_primary', 'primary_reason'];

  function toCsv(groups) {
    // Quote everything; neutralise cells a spreadsheet would run as a formula.
    const esc = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = [COLS];
    groups.forEach((g, n) => {
      for (const r of g.records) {
        rows.push([n + 1, g.selected.join(' '), r.id, r.assetId, r.ip, r.fqdn || r.dns, r.netbios, r.os, r.tracking,
          r.lastVulnScan, r.lastCheckIn, r.lastActivity, r.reasons.join('; '), r.confidence,
          g.primary?.id === r.id ? 'yes' : '', g.primary?.id === r.id ? g.primary.why : '']);
      }
    });
    return rows.map((r) => r.map(esc).join(',')).join('\r\n');
  }

  // ----- API lookups (need QualysApi; run in extension pages) -----

  // Host List v5 with details=All. Output field names beyond the verified ones
  // (ID, IP, TRACKING_METHOD, DNS, NETBIOS, LAST_VULN_SCAN_DATETIME, ASSET_ID) come from docs samples.
  async function hostList(filter) {
    const { kidText, descText } = QualysApi.xml;
    const { doc } = await QualysApi.call('/api/5.0/fo/asset/host/', {
      params: { action: 'list', details: 'All', show_asset_id: 1, truncation_limit: 1000, ...filter },
    });
    return [...doc.getElementsByTagName('HOST')].map((h) => {
      const dns = kidText(h, 'DNS');
      const fqdn = descText(h.querySelector('DNS_DATA'), 'FQDN') || (dns.includes('.') ? dns : ''); // UNVERIFIED: DNS_DATA/FQDN
      return {
        id: kidText(h, 'ID'),
        assetId: kidText(h, 'ASSET_ID'),
        ip: kidText(h, 'IP'),
        dns,
        fqdn,
        netbios: kidText(h, 'NETBIOS'),
        os: kidText(h, 'OS'),
        tracking: kidText(h, 'TRACKING_METHOD'),
        lastVulnScan: kidText(h, 'LAST_VULN_SCAN_DATETIME'),
        lastActivity: kidText(h, 'LAST_ACTIVITY'), // UNVERIFIED: present for details=All
        lastCheckIn: '',
      };
    });
  }

  // QPS hostasset search. Returns [{ hostId, assetId, lastCheckIn, status, dns, netbios, ip }].
  // Records with no VM host ID are dropped. UNVERIFIED: only the first 100 are read.
  async function qpsSearch(field, operator, value) {
    const { doc } = await QualysApi.call('/qps/rest/2.0/search/am/hostasset', {
      method: 'POST', xmlBody: qpsBody(field, operator, value),
    });
    const t = (el, n) => el.getElementsByTagName(n)[0]?.textContent.trim() ?? '';
    const more = t(doc.documentElement, 'hasMoreRecords') === 'true';
    const out = [];
    for (const a of doc.getElementsByTagName('HostAsset')) {
      const hostId = t(a, 'qwebHostId');
      if (!hostId) continue;
      const agent = a.getElementsByTagName('agentInfo')[0];
      out.push({
        hostId, assetId: t(a, 'id'), dns: t(a, 'dnsHostName'), netbios: t(a, 'netbiosName'), ip: t(a, 'address'),
        lastCheckIn: agent ? t(agent, 'lastCheckedIn') : '',
      });
    }
    return { rows: out, more };
  }

  // Walk the selected targets and collect candidate records. Callbacks:
  // onProgress({ done, total, text }); shouldStop() -> bool.
  // Returns { groups, notes: [string], stopped }.
  async function findDuplicates({ hostIds = [], ips = [], names = [], onProgress = () => {}, shouldStop = () => false }) {
    const notes = [];
    const pool = new Map(); // host id -> record
    const qpsCache = new Map(); // query key -> { rows, more }
    const checkIn = new Map(); // host id -> check-in string
    const names2 = new Set();
    let qpsDown = null;
    let done = 0;
    let total = 1;
    const step = (text) => onProgress({ done, total, text });
    const merge = (recs) => {
      for (const r of recs) {
        const cur = pool.get(r.id);
        pool.set(r.id, { ...r, lastCheckIn: checkIn.get(r.id) || cur?.lastCheckIn || '' });
      }
    };
    const runQps = async (q) => {
      if (qpsDown) return [];
      if (!qpsCache.has(q.key)) {
        try {
          qpsCache.set(q.key, await qpsSearch(q.field, q.operator, q.value));
        } catch (e) {
          if (e.kind === 'auth' || e.kind === 'network' || e.kind === 'limit' || e.kind === 'permission') throw e;
          qpsDown = e.message; // e.g. account lacks Asset Management read access
          notes.push(`Name search is unavailable (${e.message}). Only records that share an IP with the selected asset were checked. Name matching needs Asset Management read access.`);
          return [];
        }
        const { rows, more } = qpsCache.get(q.key);
        if (more) names2.add(`${q.field} ${q.operator} ${q.value}`);
        for (const r of rows) if (r.lastCheckIn) checkIn.set(r.hostId, r.lastCheckIn);
      }
      return qpsCache.get(q.key).rows;
    };
    const hostsById = async (ids) => {
      const need = ids.filter((i) => !pool.has(i));
      for (let i = 0; i < need.length; i += 100) {
        if (shouldStop()) return;
        merge(await hostList({ ids: need.slice(i, i + 100).join(',') }));
      }
    };
    const ipCache = new Map();
    const hostsByIp = async (ip) => {
      if (!ipCache.has(ip)) ipCache.set(ip, await hostList({ ips: ip }));
      merge(ipCache.get(ip));
      return ipCache.get(ip);
    };

    // 1. Seeds: host IDs, IPs, names -> host records.
    const seeds = new Map();
    total = 1 + ips.length + names.length;
    step('Reading the selected hosts');
    await hostsById(hostIds);
    for (const id of hostIds) {
      if (pool.has(id)) seeds.set(id, pool.get(id));
      else notes.push(`Host ID ${id} was not found (or is outside this account's scope).`);
    }
    done++;
    for (const ip of ips) {
      if (shouldStop()) break;
      step(`Looking up IP ${ip}`);
      const recs = await hostsByIp(ip);
      if (!recs.length) notes.push(`No host record has IP ${ip}.`);
      for (const r of recs) seeds.set(r.id, pool.get(r.id));
      done++;
    }
    for (const name of names) {
      if (shouldStop()) break;
      step(`Looking up name ${name}`);
      const q = name.includes('.')
        ? [{ key: `dnsHostName|EQUALS|${name}`, field: 'dnsHostName', operator: 'EQUALS', value: name }]
        : nameQueries({ dns: name, netbios: name }).filter((x) => x.field !== 'address');
      const found = new Set();
      for (const x of q) for (const r of await runQps(x)) found.add(r.hostId);
      await hostsById([...found]);
      let n = 0;
      for (const id of found) {
        const r = pool.get(id);
        const nm = lc(name);
        // Keep exact name matches only (FQDN, short name or NetBIOS); CONTAINS is broader.
        if (r && (lc(r.fqdn) === nm || lc(r.dns) === nm || lc(r.netbios) === nm || shortName(r.dns || r.fqdn) === shortName(nm))) {
          seeds.set(id, r);
          n++;
        }
      }
      if (!n) notes.push(`No host record matched the name ${name}.`);
      done++;
    }

    // 2. Candidates per seed.
    total = done + seeds.size;
    const groups = [];
    let stopped = false;
    for (const seed of seeds.values()) {
      if (shouldStop()) { stopped = true; break; }
      const label = seed.fqdn || seed.dns || seed.netbios || seed.ip || seed.id;
      step(`Searching for records like ${label} (host ${seed.id})`);
      if (seed.ip) await hostsByIp(seed.ip);
      const ids = new Set();
      for (const q of nameQueries(seed)) {
        if (shouldStop()) break;
        for (const r of await runQps(q)) ids.add(r.hostId);
      }
      await hostsById([...ids]);
      merge([...pool.values()]); // refresh check-in times learned from the searches
      groups.push(buildGroup(pool.get(seed.id), pool));
      done++;
    }
    if (shouldStop()) stopped = true;
    for (const q of names2) notes.push(`More than 100 records matched "${q}" and only the first page was read. Some candidates may be missing.`);
    return { groups: mergeGroups(groups), notes, stopped };
  }

  // ----- whole-subscription scan -----

  // A value shared by more records than this (NAT or DHCP pool IP, generic name) links nothing:
  // it would chain unrelated machines into one huge group. Such values are reported instead.
  const CROWDED = 10;
  const PAGE = 1000;

  // Match keys of one record: [kind, value]. A DNS value that is an IP gives no short name.
  function keysOf(r) {
    const out = [];
    if (r.ip) out.push(['IP', r.ip]);
    const fqdn = lc(r.fqdn);
    if (fqdn) out.push(['DNS (FQDN)', fqdn]);
    const name = r.dns || r.fqdn;
    if (name && !IPV4.test(String(name).trim())) out.push(['DNS (short name)', shortName(name)]);
    if (r.netbios) out.push(['NetBIOS', lc(r.netbios)]);
    return out.filter(([, v]) => v);
  }

  // One scan group from records already linked together. The anchor is the record that
  // directly matches the most others; every other record's reasons are relative to it.
  // A record only linked through a third record gets "Linked through another record" (Weak).
  function buildScanGroup(recs) {
    const direct = (a) => recs.filter((b) => b.id !== a.id && reasonsFor(a, b).length).length;
    const anchor = recs.slice().sort((a, b) => (direct(b) - direct(a)) || (activityOf(b) - activityOf(a)) || (Number(b.id) - Number(a.id)))[0];
    const others = recs.filter((r) => r.id !== anchor.id).map((r) => reasonsFor(anchor, r)).filter((x) => x.length);
    // The anchor's reasons list every kind it shares; its confidence is its best single match
    // (an IP shared with one record and a NetBIOS name with another is still two weak matches).
    const anchorReasons = [...new Set(others.flat())];
    const anchorConf = others.some((x) => confidence(x) === 'Strong') ? 'Strong' : 'Weak';
    const records = recs.map((r) => {
      if (r.id === anchor.id) return { ...r, reasons: anchorReasons, confidence: anchorConf, activity: activityOf(r) };
      let reasons = reasonsFor(anchor, r);
      const linked = !reasons.length;
      if (linked) reasons = ['Linked through another record'];
      return { ...r, reasons, confidence: linked ? 'Weak' : confidence(reasons), activity: activityOf(r) };
    });
    const primary = suggestPrimary(records);
    records.sort((a, b) => (b.id === primary?.id) - (a.id === primary?.id) || b.activity - a.activity || Number(b.id) - Number(a.id));
    return { seedId: anchor.id, label: anchor.fqdn || anchor.dns || anchor.netbios || anchor.ip || anchor.id, records, primary, selected: [] };
  }

  // Groups every record that shares a key with another (union-find), skipping crowded values.
  // Returns { groups (strong groups first, then larger first), crowded: [{ kind, value, count }] }.
  function groupAll(records) {
    const index = new Map(); // "kind|value" -> ids
    for (const r of records) {
      for (const [kind, v] of keysOf(r)) {
        const key = `${kind}|${v}`;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(r.id);
      }
    }
    const parent = new Map(records.map((r) => [r.id, r.id]));
    const find = (x) => {
      while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); }
      return x;
    };
    const crowded = [];
    const byIdRec = new Map(records.map((r) => [r.id, r]));
    let ipNameClash = 0;
    for (const [key, ids] of index) {
      if (ids.length < 2) continue;
      // Records on one IP with different NetBIOS names are different machines (NAT, DHCP reuse):
      // the IP links nothing for them.
      if (key.startsWith('IP|')) {
        const names = new Set(ids.map((id) => lc(byIdRec.get(id).netbios)).filter(Boolean));
        if (names.size > 1) { ipNameClash++; continue; }
      }
      if (ids.length > CROWDED) {
        const [kind, value] = key.split(/\|(.*)/s);
        crowded.push({ kind, value, count: ids.length });
        continue;
      }
      for (const id of ids.slice(1)) parent.set(find(id), find(ids[0]));
    }
    const comps = new Map();
    for (const r of records) {
      const root = find(r.id);
      if (!comps.has(root)) comps.set(root, []);
      comps.get(root).push(r);
    }
    const strong = (g) => g.records.some((r) => r.confidence === 'Strong');
    const groups = [...comps.values()].filter((c) => c.length > 1).map(buildScanGroup)
      .sort((a, b) => (strong(b) - strong(a)) || (b.records.length - a.records.length));
    crowded.sort((a, b) => b.count - a.count);
    return { groups, crowded, ipNameClash };
  }

  // Reads every host record in the account's scope (Host List v5, 1,000 per call, paged by
  // id_min), then groups them. Read-only. Agent check-in times are not fetched in this mode.
  async function scanAll({ onProgress = () => {}, shouldStop = () => false } = {}) {
    const byId = new Map();
    let idMin = null;
    let stopped = false;
    for (let page = 0; page < 2000; page++) {
      if (shouldStop()) { stopped = true; break; }
      onProgress({ read: byId.size, text: `Reading host records: ${byId.size} so far` });
      const rows = await hostList(idMin ? { id_min: idMin } : {});
      for (const r of rows) byId.set(r.id, r);
      if (rows.length < PAGE) break;
      const next = Math.max(...rows.map((r) => Number(r.id))) + 1;
      if (!Number.isFinite(next) || (idMin && next <= idMin)) break;
      idMin = next;
    }
    onProgress({ read: byId.size, text: `Grouping ${byId.size} host records` });
    const { groups, crowded, ipNameClash } = groupAll([...byId.values()]);
    const notes = [];
    if (ipNameClash) notes.push(`${ipNameClash} IP${ipNameClash === 1 ? ' is' : 's are'} shared by records with different NetBIOS names. Those are treated as different machines, so the shared IP alone doesn't group them.`);
    if (crowded.length) {
      const list = crowded.slice(0, 10).map((c) => `${c.kind} ${c.value} (${c.count} records)`).join('; ');
      notes.push(`Values shared by more than ${CROWDED} records were not used to link records, since they are usually a NAT or DHCP address or a generic name: ${list}${crowded.length > 10 ? `; and ${crowded.length - 10} more` : ''}.`);
    }
    notes.push('Agent check-in times are not read in a full scan, so the suggested primary uses last scan and last activity dates only.');
    return { groups, notes, stopped, scanned: byId.size };
  }

  // ----- purge (the only write in this feature) -----
  // POST /api/5.0/fo/asset/host/ action=purge, ids=<host ids>, data_scope=vm|pc|vm,pc.
  // Facts (live-verified by another tool, not yet here): a real purge answers HTTP 200 with a
  // BATCH that has no CODE and lists the host IDs; CODE 1921 "No Hosts Queued for Purging" means
  // the hosts were already queued or are gone (nothing happened). Qualys queues the purge and
  // removes the data 1-2 days later. It can't be undone.

  const PURGE_BATCH = 100;
  const SCOPES = ['vm', 'pc', 'vm,pc'];

  // Which selected records may be purged. Rules: at least one record of every group stays;
  // only numeric host IDs. Returns { ok, errors: [text], warnings: [text] }.
  function checkPurge(groups, selectedIds) {
    const sel = new Set([...selectedIds].map(String));
    const errors = [];
    const warnings = [];
    for (const g of groups) {
      const picked = g.records.filter((r) => sel.has(String(r.id)));
      if (!picked.length) continue;
      if (picked.length === g.records.length) errors.push(`Group "${g.label}": every record is selected. Keep at least one.`);
      if (g.primary && picked.some((r) => r.id === g.primary.id)) warnings.push(`Group "${g.label}": the suggested primary (host ${g.primary.id}) is selected.`);
    }
    for (const id of sel) if (!/^\d+$/.test(id)) errors.push(`Not a host ID: ${id}`);
    return { ok: !errors.length && sel.size > 0, errors, warnings };
  }

  // Host IDs in a purge response's BATCH (ID and ID_RANGE elements). UNVERIFIED element names:
  // any ID / ID_RANGE under BATCH is read.
  function purgeResult(doc, sentIds) {
    const t = (el, n) => el?.getElementsByTagName(n)[0]?.textContent.trim() || '';
    const batch = doc.getElementsByTagName('BATCH')[0] || null;
    const code = t(batch, 'CODE') || t(doc.getElementsByTagName('RESPONSE')[0], 'CODE');
    const text = t(batch, 'TEXT') || t(doc.getElementsByTagName('RESPONSE')[0], 'TEXT');
    if (code) return { ok: false, code, text: text || `Qualys code ${code}`, noop: code === '1921' };
    const listed = new Set();
    for (const el of batch ? batch.getElementsByTagName('*') : []) {
      const v = el.textContent.trim();
      if (el.tagName === 'ID' && /^\d+$/.test(v)) listed.add(v);
      if (el.tagName === 'ID_RANGE') {
        const [lo, hi] = v.split('-').map(Number);
        for (const id of sentIds) if (Number(id) >= lo && Number(id) <= hi) listed.add(String(id));
      }
    }
    return { ok: true, listed, text };
  }

  // Sends the purge, PURGE_BATCH host IDs per call, one call at a time.
  // onBatch({ ids, result }) after each call. Returns [{ id, outcome, detail }].
  async function purgeHosts(ids, scope, { onBatch = () => {}, shouldStop = () => false } = {}) {
    if (!SCOPES.includes(scope)) throw new Error(`Unknown purge scope: ${scope}`);
    const clean = [...new Set(ids.map(String))];
    if (!clean.length || !clean.every((x) => /^\d+$/.test(x))) throw new Error('Refusing to purge: host IDs missing or not numeric.');
    const out = [];
    for (let i = 0; i < clean.length; i += PURGE_BATCH) {
      const batch = clean.slice(i, i + PURGE_BATCH);
      if (shouldStop()) { batch.forEach((id) => out.push({ id, outcome: 'not-sent', detail: 'Stopped before sending.' })); continue; }
      let result;
      try {
        const { doc } = await QualysApi.call('/api/5.0/fo/asset/host/', {
          method: 'POST', params: { action: 'purge', ids: batch.join(','), data_scope: scope },
        });
        result = purgeResult(doc, batch);
      } catch (e) {
        result = { ok: false, text: e.message, error: e };
      }
      for (const id of batch) {
        if (!result.ok) {
          out.push({ id, outcome: result.noop ? 'no-op' : 'failed',
            detail: result.noop ? 'Qualys queued nothing: already queued for purge, or already gone.' : result.text });
        } else if (!result.listed.size || result.listed.has(id)) {
          out.push({ id, outcome: 'queued', detail: result.listed.size ? 'Queued for purge.' : "Queued (Qualys didn't list IDs)." });
        } else {
          out.push({ id, outcome: 'not-listed', detail: "Qualys accepted the call but didn't list this host." });
        }
      }
      onBatch({ ids: batch, result });
      // Login, permission and network errors will fail every later batch too.
      if (result.error && ['auth', 'permission', 'network'].includes(result.error.kind)) {
        for (const id of clean.slice(i + PURGE_BATCH)) out.push({ id, outcome: 'not-sent', detail: `Not sent: ${result.text}` });
        break;
      }
    }
    return out;
  }

  // Uninstall the Cloud Agent of one asset: POST /qps/rest/2.0/uninstall/am/asset/<asset id>.
  // Per another tool's live notes (2026-07-02): this deletes the asset and its VMDR host record
  // right away (processed over minutes for a batch); the agent removes itself at its next check-in.
  // Only digits are accepted: an empty id would hit the bulk endpoint.
  async function uninstallAgent(assetId) {
    if (!/^\d+$/.test(String(assetId))) throw new Error('Refusing to uninstall: invalid asset ID.');
    await QualysApi.call(`/qps/rest/2.0/uninstall/am/asset/${assetId}`, {
      method: 'POST', xmlBody: '<ServiceRequest></ServiceRequest>',
    });
  }

  const api = { uninstallAgent, checkPurge, purgeResult, purgeHosts, PURGE_BATCH, SCOPES, hostList, parseInput, selectionTargets, qpsBody, nameQueries, shortName, activityOf, reasonsFor, confidence,
    suggestPrimary, buildGroup, mergeGroups, toCsv, findDuplicates, keysOf, buildScanGroup, groupAll, scanAll, COLS, TIE_MS, CROWDED };
  globalThis.QaaDupes = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
