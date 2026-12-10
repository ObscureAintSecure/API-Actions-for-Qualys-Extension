// Authentication records: list, add IPs, move IPs between records of one type.
// Pure planning helpers (no DOM, no chrome.*) plus thin API wrappers over QualysApi.call.
// Everything marked UNVERIFIED comes from docs.qualys.com (checked 2026-12-09), not a live response.
(() => {
  const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const ipNum = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
  const numIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
  const BATCH_ITEMS = 50; // IPs/ranges per update call. UNVERIFIED: the docs state no limit.

  // One row per record type we support. API versions per type, from a live read-only probe
  // reported by another tool (POD 3, 2026-06-27): unix and windows answer on 3.0 (4.0 is 404);
  // network_ssh and snmp on 4.0. network_ssh is listed on 3.0 and updated on 4.0, the pairing
  // that tool uses in production (3.0 and 4.0 list output were the same there). Don't make the
  // two match without a live test. 3.0 goes End-of-Sale Feb 2027, EOL Aug 2027.
  // group: types that share one "an IP lives in only one record" rule. Docs (Unix page):
  // "Each IP address may be included in one Unix or one Cisco or one Checkpoint Firewall
  // record"; Network SSH page: an IP in a Network SSH record can't also be in Unix/Cisco/Checkpoint.
  // Windows and SNMP pages say nothing, so each is its own group and we assume one record per IP.
  const TYPES = [
    { key: 'unix', label: 'Unix / Cisco / Checkpoint', path: '/api/3.0/fo/auth/unix/', item: 'AUTH_UNIX', group: 'unix-ssh' },
    { key: 'windows', label: 'Windows', path: '/api/3.0/fo/auth/windows/', item: 'AUTH_WINDOWS', group: 'windows' },
    { key: 'network_ssh', label: 'Network SSH', path: '/api/3.0/fo/auth/network_ssh/', updatePath: '/api/4.0/fo/auth/network_ssh/', item: 'AUTH_NETWORK_SSH', group: 'unix-ssh' },
    // UNVERIFIED: the SNMP docs sample shows no IP_SET in list output.
    { key: 'snmp', label: 'SNMP', path: '/api/4.0/fo/auth/snmp/', item: 'AUTH_SNMP', group: 'snmp', ipSetUnconfirmed: true },
  ];
  const typeOf = (key) => TYPES.find((t) => t.key === key);

  // ---------- IPs and ranges ----------

  // Item: { text, lo, hi } where text is "a.b.c.d" or "a.b.c.d-e.f.g.h" (normalised).
  function parseEntry(s) {
    const t = String(s || '').trim().replace(/\s*-\s*/g, '-');
    const [a, b = a, extra] = t.split('-');
    if (extra !== undefined || !IPV4.test(a) || !IPV4.test(b)) return null;
    const lo = ipNum(a);
    const hi = ipNum(b);
    if (lo > hi) return null;
    return { text: lo === hi ? numIp(lo) : `${numIp(lo)}-${numIp(hi)}`, lo, hi };
  }

  // Manual entry: IPv4 addresses and ranges, separated by space, comma, semicolon or newline.
  // CIDR is not accepted (the docs don't say update takes it).
  function parseItems(text) {
    const norm = String(text || '').replace(/\s*-\s*/g, '-');
    const items = new Map();
    const bad = [];
    for (const tok of norm.split(/[\s,;]+/).filter(Boolean)) {
      const e = parseEntry(tok);
      if (e) items.set(e.text, e); else bad.push(tok);
    }
    return { items: [...items.values()], bad };
  }

  const overlaps = (a, b) => a.lo <= b.hi && b.lo <= a.hi;
  const within = (inner, outer) => inner.lo >= outer.lo && inner.hi <= outer.hi;

  // Is every address of item in the union of entries ([{lo,hi}])?
  function covered(item, entries) {
    let cur = item.lo;
    for (const e of [...entries].sort((x, y) => x.lo - y.lo)) {
      if (e.lo > cur) break;
      if (e.hi >= cur) cur = e.hi + 1;
      if (cur > item.hi) return true;
    }
    return cur > item.hi;
  }

  // ---------- list / update ----------

  // Records of one type: [{ id, title, entries: [{text,lo,hi}], tagBased, hasIpSet }].
  // UNVERIFIED: whether list truncates or paginates for many records (no limit documented);
  // whether IP_SET holds IP and IP_RANGE children (network_ssh docs show both; unix and windows
  // samples show IP only); tag-based records show TAGS instead of IP_SET.
  async function listRecords(typeKey) {
    const t = typeOf(typeKey);
    const { doc } = await QualysApi.call(t.path, { params: { action: 'list' } });
    const { kid, kidText } = QualysApi.xml;
    const out = [];
    for (const r of doc.getElementsByTagName(t.item)) {
      const set = kid(r, 'IP_SET');
      const entries = [];
      for (const c of set?.children || []) {
        const e = parseEntry(c.textContent);
        if (e) entries.push(e);
      }
      out.push({
        id: kidText(r, 'ID'),
        title: kidText(r, 'TITLE'),
        entries,
        hasIpSet: !!set,
        tagBased: !set && !!kid(r, 'TAGS'),
      });
    }
    return out.filter((r) => r.id).sort((a, b) => a.title.localeCompare(b.title));
  }

  // The ONLY write this module makes. Sends the record id and IP add/remove params and
  // nothing else: never title, login or password (renaming via the API has corrupted stored passwords).
  // Success = HTTP 200 with no error element (QualysApi.call throws otherwise; invalid input is
  // HTTP 400 with code 1905). Returns the raw response text.
  async function updateRecord(typeKey, id, { add = [], remove = [], onWait } = {}) {
    if (!/^\d+$/.test(String(id))) throw new Error(`Bad record id: ${id}`);
    if (!add.length && !remove.length) throw new Error('Nothing to change.');
    const params = { action: 'update', ids: String(id) };
    if (add.length) params.add_ips = add.join(',');
    if (remove.length) params.remove_ips = remove.join(',');
    const t = typeOf(typeKey);
    const { text } = await QualysApi.call(t.updatePath || t.path, { method: 'POST', params, onWait });
    return text;
  }

  // Lists every supported type. Returns { lists: {key: records[]}, errors: {key: message} }.
  async function listAll(keys = TYPES.map((t) => t.key)) {
    const lists = {};
    const errors = {};
    for (const k of keys) {
      try { lists[k] = await listRecords(k); } catch (e) { lists[k] = []; errors[k] = e.message; }
    }
    return { lists, errors };
  }

  // ---------- planning ----------

  // For each type: records whose IP set overlaps the item. [{ type, rec, full }]
  function coverageOf(item, lists) {
    const out = [];
    for (const t of TYPES) {
      for (const rec of lists[t.key] || []) {
        const hit = rec.entries.filter((e) => overlaps(e, item));
        if (hit.length) out.push({ type: t.key, rec, full: covered(item, hit), entries: hit });
      }
    }
    return out;
  }

  const recLabel = (typeKey, rec) => `${typeOf(typeKey).label} record ${rec.title} (${rec.id})`;

  // mode 'add' | 'move'. target = { type, id }. lists from listAll. subEntries = parsed entries
  // from the IP List API (add-mode only; null skips the check).
  // Returns rows: [{ item, coverage, status: 'change'|'already'|'blocked', reason, removes: [{type, rec, entries[]}] }]
  //
  // Order decision (see docs/features/authrecords.md): Qualys documents one record per IP
  // (Unix/Cisco/Checkpoint/Network SSH), so a move is remove-from-source THEN add-to-target,
  // with automatic rollback. Add never moves anything: an IP in another record is blocked.
  function plan({ mode, items, target, lists, subEntries }) {
    const T = (lists[target.type] || []).find((r) => r.id === target.id);
    const group = typeOf(target.type).group;
    const sorted = [...items].sort((a, b) => a.lo - b.lo);
    const rows = [];
    for (let i = 0; i < sorted.length; i++) {
      const item = sorted[i];
      const row = { item, coverage: coverageOf(item, lists), status: 'change', reason: '', removes: [] };
      rows.push(row);
      const block = (reason) => { row.status = 'blocked'; row.reason = reason; };

      if (!T) { block('Target record not found.'); continue; }
      if (i > 0 && sorted[i - 1].hi >= item.lo) { block(`Overlaps ${sorted[i - 1].text}, which is also in this list.`); continue; }

      const mine = row.coverage.find((c) => c.rec.id === T.id && c.type === target.type);
      if (mine && !mine.full && mine.entries.length) {
        block(`Partly in ${recLabel(target.type, T)} already (${mine.entries.map((e) => e.text).join(', ')}). Enter only the missing addresses.`);
        continue;
      }
      const others = row.coverage.filter((c) => !(c.rec.id === T.id && c.type === target.type) && typeOf(c.type).group === group);
      if (mine?.full && !others.length) { row.status = 'already'; row.reason = `Already in ${recLabel(target.type, T)}.`; continue; }

      if (mine?.full) { block(`Already in ${recLabel(target.type, T)} and also in ${recLabel(others[0].type, others[0].rec)}. Remove it from the other record in Qualys.`); continue; }
      if (mode === 'add') {
        if (others.length) {
          const o = others[0];
          block(`Already in ${recLabel(o.type, o.rec)}. Qualys keeps an IP in one record of this kind: use "Move IPs between auth records" instead.`);
          continue;
        }
      } else {
        const foreign = others.find((c) => c.type !== target.type);
        if (foreign) {
          block(`Covered by ${recLabel(foreign.type, foreign.rec)}. Move works inside one record type; remove it there first.`);
          continue;
        }
        if (!others.length) { block(`Not in any ${typeOf(target.type).label} record, so there is nothing to move. Use "Add IPs to an auth record".`); continue; }
        // Removing part of a stored range splits that range in Qualys rather than failing
        // (live-verified by another tool). Allowed, but flagged: the UI asks for confirmation.
        // What is removed from each source entry is only its overlap with the item.
        const part = (e) => { const lo = Math.max(e.lo, item.lo); const hi = Math.min(e.hi, item.hi); return lo === hi ? numIp(lo) : `${numIp(lo)}-${numIp(hi)}`; };
        row.splits = others.flatMap((c) => c.entries.filter((e) => !within(e, item)).map((e) => `${e.text} in ${recLabel(c.type, c.rec)}`));
        row.removes = others.map((c) => ({ type: c.type, rec: c.rec, entries: c.entries.map(part) }));
      }
      if (mode === 'add' || !others.length) {
        if (subEntries && !covered(item, subEntries)) block("Not in the subscription's VM IP list (or your account's scope), so Qualys would refuse it.");
      }
    }
    return rows;
  }

  // Split changing rows into batches. A batch = ordered steps; rollback walks them backwards.
  // step: { type, id, title, op: 'add'|'remove', entries[] }
  function buildBatches(rows, mode, target) {
    const T = { type: target.type, id: target.id, title: target.title };
    const changing = rows.filter((r) => r.status === 'change');
    const batches = [];
    for (let i = 0; i < changing.length; i += BATCH_ITEMS) {
      const part = changing.slice(i, i + BATCH_ITEMS);
      const steps = [];
      if (mode === 'move') {
        const by = new Map();
        for (const r of part) {
          for (const s of r.removes) {
            const key = `${s.type}:${s.rec.id}`;
            const g = by.get(key) || { type: s.type, id: s.rec.id, title: s.rec.title, op: 'remove', entries: new Set() };
            s.entries.forEach((e) => g.entries.add(e));
            by.set(key, g);
          }
        }
        for (const g of by.values()) steps.push({ ...g, entries: [...g.entries] });
      }
      steps.push({ ...T, op: 'add', entries: part.map((r) => r.item.text) });
      batches.push({ rows: part, steps });
    }
    return batches;
  }

  const flip = (s) => ({ ...s, op: s.op === 'add' ? 'remove' : 'add' });
  const inverse = (steps) => [...steps].reverse().map(flip);

  // Undo plan for rows that really changed: reverse every step of their batches.
  function undoBatches(batches) {
    return batches.map((b) => ({ rows: b.rows, steps: inverse(b.steps) }));
  }

  // Apply the update for one step.
  const runStep = (s, onWait) => updateRecord(s.type, s.id, s.op === 'add' ? { add: s.entries, onWait } : { remove: s.entries, onWait });

  // Runs a batch in order. If a step fails, steps already applied are reversed (rollback).
  // Returns { ok, error?, failedStep?, rolledBack: bool|null, rollbackError? }.
  async function runBatch(batch, { onStep, onWait } = {}) {
    const done = [];
    for (const s of batch.steps) {
      onStep?.(s, 'sending');
      try {
        await runStep(s, onWait);
      } catch (e) {
        onStep?.(s, 'failed', e.message);
        // A network failure leaves the outcome unknown: Qualys may have applied the call. Don't
        // roll back on a guess; the caller re-reads the records and shows what really happened.
        if (e.kind === 'network') return { ok: false, unknown: true, error: e.message, failedStep: s, rolledBack: null };
        if (!done.length) return { ok: false, error: e.message, failedStep: s, rolledBack: null };
        try {
          for (const d of inverse(done)) { onStep?.(d, 'rollback'); await runStep(d, onWait); }
          return { ok: false, error: e.message, failedStep: s, rolledBack: true };
        } catch (re) {
          return { ok: false, error: e.message, failedStep: s, rolledBack: false, rollbackError: re.message };
        }
      }
      done.push(s);
      onStep?.(s, 'done');
    }
    return { ok: true };
  }

  // After the run: did each row end up as planned? lists = fresh listAll result.
  // Returns 'verified' | 'not-changed' | 'unverified' (when the target's list can't be read).
  function verifyRow(row, mode, target, lists) {
    const T = (lists[target.type] || []).find((r) => r.id === target.id);
    if (!T) return 'unverified';
    if (!covered(row.item, T.entries)) return 'not-changed';
    if (mode === 'move') {
      const group = typeOf(target.type).group;
      const stillElsewhere = coverageOf(row.item, lists).some((c) => !(c.type === target.type && c.rec.id === T.id) && typeOf(c.type).group === group);
      if (stillElsewhere) return 'not-changed';
    }
    return 'verified';
  }

  // Verify an undo: the item is out of the target, and (for moves) back in its sources.
  function verifyUndo(row, mode, target, lists) {
    const T = (lists[target.type] || []).find((r) => r.id === target.id);
    if (!T) return 'unverified';
    if (T.entries.some((e) => overlaps(e, row.item))) return 'not-changed';
    if (mode === 'move') {
      for (const s of row.removes) {
        const rec = (lists[s.type] || []).find((r) => r.id === s.rec.id);
        // Qualys may merge adjacent IPs into a range, so check coverage, not exact text.
        if (!rec || !s.entries.every((t) => { const e = parseEntry(t); return e && covered(e, rec.entries); })) return 'not-changed';
      }
    }
    return 'verified';
  }

  // Before an undo: removing the item from the target must not split a range (Qualys may have
  // merged it into a bigger entry). Returns Map(row -> reason) for rows that can't be undone.
  function undoBlocks(rows, target, lists) {
    const T = (lists[target.type] || []).find((r) => r.id === target.id);
    const out = new Map();
    for (const r of rows) {
      if (!T) { out.set(r, 'Target record not found.'); continue; }
      const bad = T.entries.find((e) => overlaps(e, r.item) && !within(e, r.item));
      if (bad) out.set(r, `Now part of ${bad.text} in ${target.title} (${target.id}). Removing it would split the range, so edit it in Qualys.`);
    }
    return out;
  }

  globalThis.AuthRecords = {
    TYPES, typeOf, BATCH_ITEMS,
    parseEntry, parseItems, overlaps, within, covered,
    listRecords, listAll, updateRecord,
    coverageOf, plan, buildBatches, undoBatches, inverse, runBatch, verifyRow, verifyUndo, undoBlocks, recLabel,
  };
})();
