// Tag helpers for the tags feature (ui/tags.js): QPS Asset Management tag search,
// host asset lookup, add/remove a static tag. Runs in extension pages (needs QualysApi).
// Pure helpers (parse*, build*, planFor) take a parsed XML Document or plain values.
// Docs: docs.qualys.com/en/am/api (Update Host Asset, Search Tags). XML shapes not seen live
// are marked UNVERIFIED.
(() => {
  const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const tokens = (t) => String(t || '').split(/[\s,;]+/).filter(Boolean);
  const uniq = (a) => [...new Set(a)];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const X = () => QualysApi.xml;

  // Manual entry: digits are Asset IDs or VM host IDs (the caller says which), dotted quads are IPs.
  function parseTargets(text) {
    const t = tokens(text);
    return {
      numbers: uniq(t.filter((x) => /^\d+$/.test(x))),
      ips: uniq(t.filter((x) => IPV4.test(x))),
      bad: t.filter((x) => !/^\d+$/.test(x) && !IPV4.test(x)),
    };
  }

  // Body for POST /qps/rest/2.0/search/am/<object>.
  const searchBody = (field, operator, value) =>
    `<ServiceRequest><filters><Criteria field="${esc(field)}" operator="${esc(operator)}">${esc(value)}</Criteria></filters></ServiceRequest>`;

  // Body for POST /qps/rest/2.0/update/am/hostasset/<id>. op: 'add' | 'remove'. Per docs (Update Host Asset).
  const updateBody = (op, tagId) =>
    `<ServiceRequest><data><HostAsset><tags><${op}><TagSimple><id>${esc(tagId)}</id></TagSimple></${op}></tags></HostAsset></data></ServiceRequest>`;

  // Tags from a search response. Dynamic tags have a ruleType; static ones don't.
  // INFERRED from docs: the Update API refuses dynamic tags and the search filter has ruleType;
  // a static tag's ruleType being empty or absent is UNVERIFIED (could be a value like STATIC).
  function parseTags(doc) {
    const { kidText, kid } = X();
    const out = [];
    for (const t of doc.getElementsByTagName('Tag')) {
      if (t.parentNode?.tagName !== 'data') continue; // skip nested children entries
      const ruleType = kidText(t, 'ruleType');
      // Children: docs sample shows children/list/SimpleTag{id,name}; other QPS objects use
      // TagSimple. UNVERIFIED live, so take any element under children that has an id.
      const childIds = [...(kid(t, 'children')?.getElementsByTagName('*') || [])]
        .map((c) => (c.tagName === 'list' ? '' : kidText(c, 'id')))
        .filter((x) => /^\d+$/.test(x));
      out.push({
        id: kidText(t, 'id'),
        name: kidText(t, 'name'),
        ruleType,
        dynamic: !!ruleType && ruleType.toUpperCase() !== 'STATIC',
        childIds: [...new Set(childIds)],
        parentId: kidText(t, 'parentTagId'), // not in the docs sample; used only if present
        criticality: kidText(t, 'criticalityScore'), // 1-5, empty when not set (Create/Search Tag docs samples)
      });
    }
    return out;
  }

  // Tag hierarchy from the children lists (and parentTagId when present).
  // -> { roots: [tag], kids: Map id -> [tag], parent: Map id -> id }, each level sorted by name.
  // A tag listed as a child of an unknown or cyclic parent stays a root.
  function tagTree(tags) {
    const byId = new Map(tags.map((t) => [t.id, t]));
    const parent = new Map();
    for (const t of tags) for (const c of t.childIds || []) if (byId.has(c) && c !== t.id) parent.set(c, t.id);
    for (const t of tags) if (!parent.has(t.id) && t.parentId && byId.has(t.parentId) && t.parentId !== t.id) parent.set(t.id, t.parentId);
    // Break cycles: walk up from each tag; a repeat means a loop, so cut the link where it closes.
    for (const t of tags) {
      const seen = new Set([t.id]);
      for (let p = parent.get(t.id); p; p = parent.get(p)) {
        if (seen.has(p)) { parent.delete(t.id); break; }
        seen.add(p);
      }
    }
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);
    const kids = new Map();
    const roots = [];
    for (const t of tags) {
      const p = parent.get(t.id);
      if (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(t); } else roots.push(t);
    }
    for (const list of kids.values()) list.sort(byName);
    roots.sort(byName);
    return { roots, kids, parent };
  }

  // Host assets from a search/get response. UNVERIFIED: tags/list item element name
  // (HostAssetTag vs TagSimple); any item with id + name under tags/list is accepted.
  function parseHostAssets(doc) {
    const { kidText, kid } = X();
    const out = [];
    for (const a of doc.getElementsByTagName('HostAsset')) {
      if (a.parentNode?.tagName !== 'data') continue;
      const list = kid(kid(a, 'tags'), 'list');
      out.push({
        id: kidText(a, 'id'),
        name: kidText(a, 'name') || kidText(a, 'dnsHostName') || kidText(a, 'netbiosName'),
        assetName: kidText(a, 'name'), // Qualys's own name field, '' when unset (rename feature)
        dns: kidText(a, 'dnsHostName'),
        netbios: kidText(a, 'netbiosName'),
        ip: kidText(a, 'address'),
        hostId: kidText(a, 'qwebHostId'),
        tags: [...(list?.children || [])].map((t) => ({ id: kidText(t, 'id'), name: kidText(t, 'name') })),
        tagsKnown: !!list,
      });
    }
    return out;
  }

  // What will happen to one asset. mode: 'add' | 'remove'.
  // -> { action: 'add'|'remove'|'noop', label }
  function planFor(asset, tagId, mode) {
    const has = asset.tags.some((t) => t.id === String(tagId));
    if (mode === 'add') return has ? { action: 'noop', label: 'Has tag already' } : { action: 'add', label: 'Will add' };
    return has ? { action: 'remove', label: 'Will remove' } : { action: 'noop', label: "Doesn't have it" };
  }

  // ---------- API calls ----------

  async function search(object, field, operator, value) {
    const { doc } = await QualysApi.call(`/qps/rest/2.0/search/am/${object}`, {
      method: 'POST', xmlBody: searchBody(field, operator, value),
    });
    return doc;
  }

  // Tags whose name contains `text`. Qualys returns at most 100 by default.
  // Returns { tags, more } (more: hasMoreRecords=true).
  async function searchTags(text) {
    const doc = await search('tag', 'name', 'CONTAINS', text);
    return { tags: parseTags(doc), more: X().descText(doc.documentElement, 'hasMoreRecords') === 'true' };
  }

  // Every tag the account can see, paged with startFromOffset (documented, 1-based; page size
  // asked for is 1000, and the offset moves by what actually came back in case Qualys caps it).
  // UNVERIFIED live: a search with no filters returns all tags.
  const TAG_PAGES = 50;
  async function listAllTags(onProgress) {
    const all = new Map();
    let offset = 1;
    for (let page = 0; page < TAG_PAGES; page++) {
      const { doc } = await QualysApi.call('/qps/rest/2.0/search/am/tag', {
        method: 'POST',
        xmlBody: `<ServiceRequest><preferences><startFromOffset>${offset}</startFromOffset><limitResults>1000</limitResults></preferences></ServiceRequest>`,
      });
      const tags = parseTags(doc);
      for (const t of tags) all.set(t.id, t);
      onProgress?.(all.size);
      if (X().descText(doc.documentElement, 'hasMoreRecords') !== 'true' || !tags.length) return [...all.values()];
      offset += tags.length;
    }
    throw new QualysApi.QualysError(`Stopped after ${all.size} tags (${TAG_PAGES} pages). Use the search instead.`, 'api');
  }

  // Host assets by { assetIds, hostIds, ips }: batched QPS searches (QualysApi.qpsHostAssetDocs,
  // 50 values per call). Returns { assets (deduped by asset id), missing: [text] }.
  async function findAssets({ assetIds = [], hostIds = [], ips = [] }) {
    const byId = new Map();
    const missing = [];
    const steps = [
      ['id', assetIds, 'Asset ID', (a) => a.id],
      ['qwebHostId', hostIds, 'Host ID', (a) => a.hostId],
      ['address', ips, 'IP', (a) => a.ip],
    ];
    for (const [field, values, label, keyOf] of steps) {
      const wanted = [...new Set(values.map(String))];
      if (!wanted.length) continue;
      const found = (await QualysApi.qpsHostAssetDocs(field, wanted)).flatMap(parseHostAssets);
      for (const v of wanted) {
        const hits = found.filter((a) => keyOf(a) === v);
        if (!hits.length) missing.push(`${label} ${v}`);
        for (const a of hits) if (!byId.has(a.id)) byId.set(a.id, { ...a, via: `${label} ${v}` });
      }
    }
    return { assets: [...byId.values()], missing };
  }

  // Add or remove one static tag on one asset. Throws QualysError on QPS errors.
  async function applyTag(assetId, op, tagId, onWait) {
    // An empty asset id would hit the bulk endpoint (no filter), so refuse anything but digits.
    if (!/^[0-9]+$/.test(String(assetId))) throw new QualysApi.QualysError('Refusing to update: invalid asset ID.', 'api');
    if (!/^[0-9]+$/.test(String(tagId))) throw new QualysApi.QualysError('Refusing to update: invalid tag ID.', 'api');
    if (op !== 'add' && op !== 'remove') throw new QualysApi.QualysError('Refusing to update: bad operation.', 'api');
    const { doc } = await QualysApi.call(`/qps/rest/2.0/update/am/hostasset/${encodeURIComponent(assetId)}`, {
      method: 'POST', xmlBody: updateBody(op, tagId), onWait,
    });
    return X().descText(doc.documentElement, 'count');
  }

  // Creates a static tag (no rule) and returns its id. POST /qps/rest/2.0/create/am/tag.
  // UNVERIFIED live: response shape data/Tag/id (per the Create Tag docs sample).
  async function createTag(name) {
    const n = String(name || '').trim();
    if (!n || n.length > 255) throw new QualysApi.QualysError('Tag name must be 1 to 255 characters.', 'api');
    const { doc } = await QualysApi.call('/qps/rest/2.0/create/am/tag', {
      method: 'POST', xmlBody: `<ServiceRequest><data><Tag><name>${esc(n)}</name></Tag></data></ServiceRequest>`,
    });
    const tag = parseTags(doc)[0];
    if (!tag?.id) throw new QualysApi.QualysError("Qualys didn't return the new tag's ID.", 'parse');
    return tag;
  }

  // Re-read one asset's tags.
  async function reread(assetId) {
    // Only accept the asset that was asked for; anything else counts as not found.
    const a = parseHostAssets(await search('hostasset', 'id', 'EQUALS', assetId)).find((x) => x.id === String(assetId));
    return a || null;
  }

  // Many assets at once (batched like findAssets). Returns Map id -> asset; ids not found are absent.
  async function rereadMany(assetIds) {
    const ids = [...new Set(assetIds.map(String))].filter((x) => /^\d+$/.test(x));
    const out = new Map();
    for (const a of (await QualysApi.qpsHostAssetDocs('id', ids)).flatMap(parseHostAssets)) {
      if (ids.includes(a.id)) out.set(a.id, a);
    }
    return out;
  }

  globalThis.QaaTags = { createTag, parseTargets, searchBody, updateBody, parseTags, tagTree, parseHostAssets, planFor, searchTags, listAllTags, findAssets, applyTag, reread, rereadMany };
})();
