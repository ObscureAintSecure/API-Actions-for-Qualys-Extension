// Pure planning helpers: parse input, group API calls, flag risky targets.
// No chrome.* or DOM use, so tests can load this in Node.
(() => {
  const QIDS_PER_CALL = 10; // ignore_vuln limit
  const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const tokens = (text) => String(text || '').split(/[\s,;]+/).filter(Boolean);
  const uniq = (a) => [...new Set(a)];

  const chunk = (arr, n) => {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };

  function parseQids(text) {
    const t = tokens(text);
    return { qids: uniq(t.filter((x) => /^\d+$/.test(x))), bad: t.filter((x) => !/^\d+$/.test(x)) };
  }

  // Numbers are host IDs, dotted quads are IPs. IPv6 and ranges are not supported yet.
  function parseTargets(text) {
    const t = tokens(text);
    return {
      hostIds: uniq(t.filter((x) => /^\d+$/.test(x))),
      ips: uniq(t.filter((x) => IPV4.test(x))),
      bad: t.filter((x) => !/^\d+$/.test(x) && !IPV4.test(x)),
    };
  }

  // ignore_vuln applies every listed QID to every host matching the listed IPs.
  // So we send one IP per call, and only that IP's QIDs. A call still reaches every
  // host record on that IP, so `affects` lists all of them, marking unselected pairs.
  //
  // pairs: [{ hostId, qid }] the user picked.
  // hostById: Map id -> host. hostsByIp: Map "ip|networkId" -> [host] (all records on that IP).
  function buildCalls(pairs, hostById, hostsByIp) {
    const groups = new Map();
    for (const { hostId, qid } of pairs) {
      const h = hostById.get(hostId);
      if (!h || !h.ip) continue;
      const key = `${h.ip}|${h.networkId || ''}`;
      const g = groups.get(key) || { ip: h.ip, networkId: h.networkId || '', qids: new Set(), hostIds: new Set(), picked: new Set() };
      g.qids.add(qid);
      g.hostIds.add(hostId);
      g.picked.add(`${hostId}:${qid}`);
      groups.set(key, g);
    }
    const calls = [];
    for (const [key, g] of groups) {
      // If the IP lookup found nothing, still list the hosts the user picked.
      const onIp = hostsByIp.get(key)?.length ? hostsByIp.get(key) : [...g.hostIds].map((id) => hostById.get(id));
      for (const qids of chunk([...g.qids].sort((a, b) => a - b), QIDS_PER_CALL)) {
        const affects = [];
        for (const h of onIp) {
          for (const qid of qids) affects.push({ hostId: h.id, qid, selected: g.picked.has(`${h.id}:${qid}`) });
        }
        calls.push({ target: 'ip', ip: g.ip, networkId: g.networkId, qids, affects });
      }
    }
    return calls;
  }

  // For pairs whose IP Qualys refuses (agent-only hosts): target by the host's full
  // DNS name with dns_contains instead (verified live 2026-12-09). Qualys matches any
  // host whose DNS name CONTAINS the text, so short names (no dot) are not used.
  // One call per DNS name, only that name's QIDs. Returns { calls, noDns }.
  function buildDnsCalls(pairs, hostById) {
    const groups = new Map();
    const noDns = [];
    for (const p of pairs) {
      const h = hostById.get(p.hostId);
      const dns = (h?.dns || '').trim();
      if (!dns.includes('.')) { noDns.push(p); continue; }
      const key = dns.toLowerCase();
      const g = groups.get(key) || { dns, ip: h.ip, networkId: h.networkId || '', hostIds: new Set(), qids: new Set(), picked: new Set() };
      g.hostIds.add(p.hostId);
      g.qids.add(p.qid);
      g.picked.add(`${p.hostId}:${p.qid}`);
      groups.set(key, g);
    }
    const calls = [];
    for (const g of groups.values()) {
      for (const qids of chunk([...g.qids].sort((a, b) => a - b), QIDS_PER_CALL)) {
        const affects = [];
        for (const hostId of g.hostIds) {
          for (const qid of qids) affects.push({ hostId, qid, selected: g.picked.has(`${hostId}:${qid}`) });
        }
        calls.push({ target: 'dns', dns: g.dns, ip: g.ip, networkId: g.networkId, qids, affects });
      }
    }
    return { calls, noDns };
  }

  // Warnings shown next to a host in the review screen.
  function hostFlags(host, recordsOnIp) {
    const f = [];
    if (host.tracking && host.tracking !== 'IP') {
      f.push(`Tracked by ${host.tracking}: its IP can change, and the ignore is applied by IP.`);
    }
    if (recordsOnIp > 1) f.push(`${recordsOnIp} host records share this IP. The ignore may apply to all of them.`);
    if (!host.lastVulnScan) f.push('No vulnerability scan on record. Qualys only ignores on hosts with scan results.');
    return f;
  }

  // IP set from the IP List API: entries are "a.b.c.d" or "a.b.c.d-e.f.g.h".
  // ignore_vuln only accepts IPs in this set (verified live 2026-12-09).
  const ipNum = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
  function ipInSet(ip, entries) {
    if (!IPV4.test(ip)) return false;
    const n = ipNum(ip);
    return entries.some((e) => {
      const [lo, hi = lo] = e.split('-').map((s) => s.trim());
      return IPV4.test(lo) && IPV4.test(hi) && n >= ipNum(lo) && n <= ipNum(hi);
    });
  }

  globalThis.QaaPlan = { QIDS_PER_CALL, chunk, parseQids, parseTargets, buildCalls, buildDnsCalls, hostFlags, ipInSet };
})();
