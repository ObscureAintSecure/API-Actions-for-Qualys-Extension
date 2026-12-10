// Scan groups (Qualys asset groups): list them, add IPs, remove IPs (undo).
// Pure planning helpers plus thin wrappers over QualysApi.call. IP parsing and coverage
// come from lib/authrecords.js (AuthRecords), which must load first.
// API facts, from earlier live use of the same endpoint (not yet run from this extension):
// - GET /api/2.0/fo/asset/group/?action=list&show_attributes=ID,TITLE,IP_SET returns
//   ASSET_GROUP elements with IP_SET/IP and IP_SET/IP_RANGE ("a-b"). Without show_attributes
//   the IP set is left out.
// - POST action=edit&id=<id>&add_ips=... (or remove_ips=...) changes the set incrementally.
//   remove_ips of an IP that isn't there still succeeds. Qualys merges overlapping and adjacent
//   ranges on save, so check coverage, never exact text.
// - An IP can be in any number of asset groups.
(() => {
  const AR = () => globalThis.AuthRecords;
  const PATH = '/api/2.0/fo/asset/group/';
  const BATCH_ITEMS = 100; // IPs/ranges per edit call. UNVERIFIED limit; kept well under URL/body sizes.

  // Groups: [{ id, title, entries: [{text,lo,hi}] }], sorted by title. The built-in "All" group
  // holds every IP in the subscription and isn't edited here.
  // UNVERIFIED: whether list truncates for very many groups (no limit documented).
  async function listGroups() {
    const { doc } = await QualysApi.call(PATH, { params: { action: 'list', show_attributes: 'ID,TITLE,IP_SET' } });
    const { kid, kidText } = QualysApi.xml;
    const out = [];
    for (const g of doc.getElementsByTagName('ASSET_GROUP')) {
      const id = kidText(g, 'ID');
      const title = kidText(g, 'TITLE');
      if (!id || title === 'All') continue;
      const entries = [];
      for (const c of kid(g, 'IP_SET')?.children || []) {
        const e = AR().parseEntry(c.textContent);
        if (e) entries.push(e);
      }
      out.push({ id, title, entries });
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

  // Groups covering an item: [{ group, full }].
  function coverageOf(item, groups) {
    const out = [];
    for (const g of groups) {
      const hit = g.entries.filter((e) => AR().overlaps(e, item));
      if (hit.length) out.push({ group: g, full: AR().covered(item, hit) });
    }
    return out;
  }

  // rows: [{ item, coverage, status: 'change'|'already'|'blocked', reason, partial }]
  // partial = part of the item was already in the target: the add is fine (Qualys merges), but
  // undo would also remove that part, so undo skips the row.
  // subEntries: parsed IP List API entries (null skips the check). Qualys only accepts IPs that
  // are in the subscription.
  function plan({ items, target, groups, subEntries }) {
    const T = groups.find((g) => g.id === target.id);
    const sorted = [...items].sort((a, b) => a.lo - b.lo);
    return sorted.map((item, i) => {
      const row = { item, coverage: coverageOf(item, groups), status: 'change', reason: '', partial: false };
      const block = (reason) => { row.status = 'blocked'; row.reason = reason; };
      if (!T) { block('Scan group not found.'); return row; }
      if (i > 0 && sorted[i - 1].hi >= item.lo) { block(`Overlaps ${sorted[i - 1].text}, which is also in this list.`); return row; }
      const mine = row.coverage.find((c) => c.group.id === T.id);
      if (mine?.full) { row.status = 'already'; row.reason = `Already in ${T.title}.`; return row; }
      if (mine) row.partial = true;
      if (subEntries && !AR().covered(item, subEntries)) block("Not in the subscription's VM IP list (or your account's scope), so Qualys would refuse it.");
      return row;
    });
  }

  // Rows to send, split into calls of BATCH_ITEMS.
  function batches(rows) {
    const change = rows.filter((r) => r.status === 'change');
    const out = [];
    for (let i = 0; i < change.length; i += BATCH_ITEMS) out.push(change.slice(i, i + BATCH_ITEMS));
    return out;
  }

  // After a run: is the item in the target (do), or out of it (undo)?
  function verifyRow(row, target, groups, undo = false) {
    const T = groups.find((g) => g.id === target.id);
    if (!T) return 'unverified';
    const inIt = AR().covered(row.item, T.entries);
    const any = T.entries.some((e) => AR().overlaps(e, row.item));
    if (undo) return any ? 'not-changed' : 'verified';
    return inIt ? 'verified' : 'not-changed';
  }

  globalThis.QaaGroups = { PATH, BATCH_ITEMS, listGroups, editGroup, coverageOf, plan, batches, verifyRow };
})();
