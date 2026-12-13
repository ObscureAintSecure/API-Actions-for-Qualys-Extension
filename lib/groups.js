// Scan groups (Qualys asset groups): list them, add IPs, remove IPs (undo), and find hosts
// whose IP is in no scan group, with a suggested group for each.
// Pure planning helpers plus thin wrappers over QualysApi.call. IP parsing and coverage
// come from lib/authrecords.js (AuthRecords), which must load first.
// API facts, from earlier live use of the same endpoint (not yet run from this extension):
// - GET /api/2.0/fo/asset/group/?action=list&show_attributes=ID,TITLE,IP_SET returns
//   ASSET_GROUP elements with IP_SET/IP and IP_SET/IP_RANGE ("a-b"), and may carry
//   EXCLUDED_IP / EXCLUDED_RANGE. Without show_attributes the IP set is left out.
// - POST action=edit&id=<id>&add_ips=... (or remove_ips=...) changes the set incrementally.
//   remove_ips of an IP that isn't there still succeeds. Qualys merges overlapping and adjacent
//   ranges on save, so check coverage, never exact text.
// - An IP can be in any number of asset groups.
(() => {
  const AR = () => globalThis.AuthRecords;
  const PATH = '/api/2.0/fo/asset/group/';
  const BATCH_ITEMS = 100; // IPs/ranges per edit call. UNVERIFIED limit; kept well under URL/body sizes.
  const HOST_PAGE = 1000;

  // Lower-cased text of each child element of a list (DNS_LIST, NETBIOS_LIST). Qualys docs show
  // NETBIOS_LIST/NETBIOS; DNS_LIST's child name isn't shown, so any child is read.
  const listNames = (g, tag) => new Set([...(QualysApi.xml.kid(g, tag)?.children || [])]
    .map((c) => c.textContent.trim().toLowerCase()).filter(Boolean));

  // Groups: [{ id, title, entries, excludes, dns, netbios }] (entries/excludes: [{text,lo,hi}];
  // dns/netbios: Sets of lower-cased names; groups can hold hosts by name when the subscription
  // has scan-by-hostname on), sorted by title. The built-in "All" group holds every IP in the
  // subscription and isn't offered.
  // UNVERIFIED: where EXCLUDED_IP / EXCLUDED_RANGE sit (read from anywhere in the group), and
  // whether list truncates for very many groups.
  async function listGroups() {
    const { doc } = await QualysApi.call(PATH, { params: { action: 'list', show_attributes: 'ID,TITLE,IP_SET,DNS_LIST,NETBIOS_LIST' } });
    const { kid, kidText } = QualysApi.xml;
    const out = [];
    for (const g of doc.getElementsByTagName('ASSET_GROUP')) {
      const id = kidText(g, 'ID');
      const title = kidText(g, 'TITLE');
      if (!id || title === 'All') continue;
      const entries = [];
      for (const c of kid(g, 'IP_SET')?.children || []) {
        if (c.tagName !== 'IP' && c.tagName !== 'IP_RANGE') continue;
        const e = AR().parseEntry(c.textContent);
        if (e) entries.push(e);
      }
      const excludes = [];
      for (const c of g.getElementsByTagName('*')) {
        if (c.tagName !== 'EXCLUDED_IP' && c.tagName !== 'EXCLUDED_RANGE') continue;
        const e = AR().parseEntry(c.textContent);
        if (e) excludes.push(e);
      }
      out.push({ id, title, entries, excludes, dns: listNames(g, 'DNS_LIST'), netbios: listNames(g, 'NETBIOS_LIST') });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  // The only write. Sends the group id and add_ips or remove_ips, nothing else (never set_ips,
  // which would replace the whole list).
  async function editGroup(id, { add = [], remove = [], onWait } = {}) {
    if (!/^\d+$/.test(String(id))) throw new Error(`Bad group id: ${id}`);
    if (!add.length && !remove.length) throw new Error('Nothing to change.');
    const params = { action: 'edit', id: String(id) };
    if (add.length) params.add_ips = add.join(',');
    if (remove.length) params.remove_ips = remove.join(',');
    await QualysApi.call(PATH, { method: 'POST', params, onWait });
  }

  // How a group holds an item: 'full', 'part', or null. An excluded address is not in the group.
  function inGroup(item, g) {
    const hit = g.entries.filter((e) => AR().overlaps(e, item));
    if (!hit.length) return null;
    const excluded = (g.excludes || []).some((e) => AR().overlaps(e, item));
    return AR().covered(item, hit) && !excluded ? 'full' : 'part';
  }

  // Does a group hold any of these hosts ([{ dns, netbios }]) by name? Returns 'DNS name',
  // 'NetBIOS name' or null. Exact match, case ignored. UNVERIFIED: how Qualys itself matches
  // (FQDN vs short name, case), so a near miss shows as not in the group.
  function nameIn(hosts, g) {
    for (const h of hosts || []) {
      if (h.dns && g.dns?.has(h.dns.toLowerCase())) return 'DNS name';
      if (h.netbios && g.netbios?.has(h.netbios.toLowerCase())) return 'NetBIOS name';
    }
    return null;
  }

  // Groups holding an item: [{ group, full, byName }]. hosts: the host records behind the item
  // (empty for typed IPs); a group that holds one of them by name and not by IP has byName set.
  function coverageOf(item, groups, hosts = []) {
    const out = [];
    for (const g of groups) {
      const how = inGroup(item, g);
      if (how) { out.push({ group: g, full: how === 'full', byName: null }); continue; }
      const byName = nameIn(hosts, g);
      if (byName) out.push({ group: g, full: true, byName });
    }
    return out;
  }

  // items: [{ item, target: { id, title }, hosts? }], each with its own target group.
  // rows: [{ item, target, hosts, coverage, status: 'change'|'already'|'blocked', reason, partial, byName }]
  // partial = part of the item was already in the target: the add is fine (Qualys merges), but
  // undo would also remove that part, so undo skips the row.
  // byName = the target already holds the host by DNS/NetBIOS name; the IP is still added.
  // subEntries: parsed IP List API entries (null skips the check). Qualys only accepts IPs that
  // are in the subscription.
  function plan({ items, groups, subEntries }) {
    const sorted = [...items].sort((a, b) => (a.target.id === b.target.id ? a.item.lo - b.item.lo : a.target.title.localeCompare(b.target.title)));
    return sorted.map((x, i) => {
      const { item } = x;
      const T = groups.find((g) => g.id === x.target.id);
      const hosts = x.hosts || [];
      const row = { item, target: x.target, hosts, coverage: coverageOf(item, groups, hosts), status: 'change', reason: '', partial: false, byName: null };
      const block = (reason) => { row.status = 'blocked'; row.reason = reason; };
      if (!T) { block('Scan group not found.'); return row; }
      const prev = sorted[i - 1];
      if (prev && prev.target.id === x.target.id && prev.item.hi >= item.lo) { block(`Overlaps ${prev.item.text}, which is also going to ${T.title}.`); return row; }
      const how = inGroup(item, T);
      if (how === 'full') { row.status = 'already'; row.reason = `Already in ${T.title}.`; return row; }
      if (how === 'part') row.partial = true;
      else row.byName = nameIn(hosts, T);
      if (subEntries && !AR().covered(item, subEntries)) block("Not in the subscription's VM IP list (or your account's scope), so Qualys would refuse it.");
      return row;
    });
  }

  // Rows to send: per target group, split into calls of BATCH_ITEMS.
  // Returns [{ target, rows }].
  function batches(rows) {
    const byTarget = new Map();
    for (const r of rows.filter((x) => x.status === 'change')) {
      if (!byTarget.has(r.target.id)) byTarget.set(r.target.id, []);
      byTarget.get(r.target.id).push(r);
    }
    const out = [];
    for (const list of byTarget.values()) {
      for (let i = 0; i < list.length; i += BATCH_ITEMS) out.push({ target: list[0].target, rows: list.slice(i, i + BATCH_ITEMS) });
    }
    return out;
  }

  // After a run: is the item in its target (do), or out of it (undo)?
  function verifyRow(row, groups, undo = false) {
    const T = groups.find((g) => g.id === row.target.id);
    if (!T) return 'unverified';
    const how = inGroup(row.item, T);
    if (undo) return how ? 'not-changed' : 'verified';
    return how === 'full' ? 'verified' : 'not-changed';
  }

  // ---------- hosts in no scan group ----------

  const slash24 = (n) => [n - (n % 256), n - (n % 256) + 255];
  const overlapSize = (e, lo, hi) => Math.max(0, Math.min(e.hi, hi) - Math.max(e.lo, lo) + 1);
  const distance = (n, e) => (n < e.lo ? e.lo - n : n > e.hi ? n - e.hi : 0);

  // Suggested group for one IP (number) among the scan groups. Rules:
  // 1. The group with the most addresses in the IP's own /24.
  // 2. Tie: the group whose nearest address is closest to the IP.
  // 3. No group has anything in that /24: the group with the nearest address, marked for review.
  // Returns { group, reason, review } or null when there are no scan groups with addresses.
  function suggest(n, scanGroups) {
    const [lo, hi] = slash24(n);
    const scored = scanGroups.map((g) => {
      const inc = g.entries.reduce((s, e) => s + overlapSize(e, lo, hi), 0);
      const exc = (g.excludes || []).reduce((s, e) => s + overlapSize(e, lo, hi), 0);
      let near = Infinity;
      let nearAt = 0;
      for (const e of g.entries) {
        const d = distance(n, e);
        if (d < near) { near = d; nearAt = n < e.lo ? e.lo : n > e.hi ? e.hi : n; }
      }
      return { g, inSubnet: Math.max(0, inc - exc), near, nearAt };
    }).filter((x) => Number.isFinite(x.near));
    if (!scored.length) return null;
    const subnet = `${[24, 16, 8].map((sh) => Math.floor(lo / 2 ** sh) % 256).join('.')}.0/24`;
    const best = scored.filter((x) => x.inSubnet > 0).sort((a, b) => (b.inSubnet - a.inSubnet) || (a.near - b.near))[0];
    if (best) return { group: best.g, reason: `${best.inSubnet} address${best.inSubnet === 1 ? ' of ' + subnet + ' is' : 'es of ' + subnet + ' are'} in this group`, review: false };
    const nearest = scored.sort((a, b) => a.near - b.near)[0];
    const ip = [24, 16, 8, 0].map((sh) => Math.floor(nearest.nearAt / 2 ** sh) % 256).join('.');
    return { group: nearest.g, reason: `No scan group covers ${subnet}. Closest address in a scan group: ${ip}. Check before adding.`, review: true };
  }

  // Every VM host with an IPv4 that is in none of the scan groups, with a suggestion.
  // Reads the Host List (1,000 per call, paged by id_min). Hosts with no IPv4 are counted and
  // skipped. Agent-tracked hosts go to agentGroup when one is given.
  // Returns { hosts, total, noIp, stopped }.
  async function findUnassigned({ scanGroups, agentGroup = null, onProgress = () => {}, shouldStop = () => false }) {
    const { kidText, hostTags } = QualysApi.xml;
    const byId = new Map();
    let idMin = null;
    let stopped = false;
    for (let page = 0; page < 2000; page++) {
      if (shouldStop()) { stopped = true; break; }
      onProgress(`Reading host records: ${byId.size} so far`);
      const { doc } = await QualysApi.call('/api/5.0/fo/asset/host/', {
        params: { action: 'list', details: 'All', show_tags: 1, truncation_limit: HOST_PAGE, ...(idMin ? { id_min: idMin } : {}) },
      });
      const rows = [...doc.getElementsByTagName('HOST')].map((h) => ({
        id: kidText(h, 'ID'), ip: kidText(h, 'IP'), dns: kidText(h, 'DNS'), netbios: kidText(h, 'NETBIOS'),
        os: kidText(h, 'OS'), tracking: kidText(h, 'TRACKING_METHOD'), tags: hostTags(h),
      })).filter((h) => h.id);
      for (const h of rows) byId.set(h.id, h);
      if (rows.length < HOST_PAGE) break;
      const next = Math.max(...rows.map((h) => Number(h.id))) + 1;
      if (!Number.isFinite(next) || (idMin && next <= idMin)) break;
      idMin = next;
    }
    onProgress(`Checking ${byId.size} host records against ${scanGroups.length} scan groups`);
    let noIp = 0;
    const hosts = [];
    for (const h of byId.values()) {
      const e = AR().parseEntry(h.ip);
      if (!e) { noIp++; continue; }
      if (scanGroups.some((g) => inGroup(e, g) === 'full' || nameIn([h], g))) continue;
      const agent = /agent/i.test(h.tracking);
      const s = agent && agentGroup
        ? { group: agentGroup, reason: 'Cloud Agent tracked: agent group', review: false }
        : suggest(e.lo, scanGroups);
      hosts.push({ ...h, entry: e, agent, suggestion: s });
    }
    hosts.sort((a, b) => a.entry.lo - b.entry.lo);
    return { hosts, total: byId.size, noIp, stopped };
  }

  globalThis.QaaGroups = { PATH, BATCH_ITEMS, listGroups, editGroup, inGroup, nameIn, coverageOf, plan, batches, verifyRow, suggest, findUnassigned };
})();
