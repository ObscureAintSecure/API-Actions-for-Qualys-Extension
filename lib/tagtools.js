// Tag tools: create a tag hierarchy, set tag criticality (ui/tagcreate.js, ui/tagcrit.js).
// Pure helpers (parseOutline, planCreate, planCriticality) take plain values; the API calls
// need QualysApi and QaaTags. One call per tag, always by ID in the path, never the filter
// form (which would change every tag matching the filter).
// Docs: docs.qualys.com/en/am/api/tags (Create Tag, Update Tag, Delete Tag, Tag Fields), read 2026-12-16.
// STATED there: create/am/tag takes name, parentTagId (Tag Fields: optional), criticalityScore;
// update/am/tag/<id> takes criticalityScore 1 to 5; delete/am/tag/<id> deletes one tag.
// UNVERIFIED live: parentTagId honoured on create; criticalityScore returned by search.
(() => {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const lower = (s) => String(s || '').toLowerCase();
  const digits = (x) => /^\d+$/.test(String(x));
  const MAX_NAME = 255;
  const MAX_LINES = 500;

  // Qualys system tags can't be edited. The API has no flag for them; these names come from
  // earlier hands-on use (INFERRED), so a refusal from Qualys still shows on the row.
  const SYSTEM_TAGS = new Set(['cloud agent', 'patch management', 'asset criticality', 'asset search']);
  const isSystem = (t) => SYSTEM_TAGS.has(lower(t?.name));

  // One tag per line. Leading ">" sets the depth ("" root, ">" child, ">>" grandchild).
  // Optional " ;crit=N" at the end sets criticality 1-5. Blank lines and "#" lines are skipped.
  // -> { items: [{ line, depth, name, crit }], errors: [text] }
  function parseOutline(text) {
    const items = [];
    const errors = [];
    const lines = String(text || '').split(/\r?\n/);
    if (lines.filter((l) => l.trim() && !l.trim().startsWith('#')).length > MAX_LINES) {
      return { items, errors: [`More than ${MAX_LINES} tags. Split the list into smaller runs.`] };
    }
    let prevDepth = -1;
    lines.forEach((raw, i) => {
      const line = i + 1;
      const t = raw.trim();
      if (!t || t.startsWith('#')) return;
      const m = t.match(/^(>*)\s*(.*)$/);
      const depth = m[1].length;
      let name = m[2];
      let crit = null;
      const c = name.match(/\s*;\s*crit(?:icality)?\s*=\s*(\S*)\s*$/i);
      if (c) {
        name = name.slice(0, c.index);
        if (!/^[1-5]$/.test(c[1])) errors.push(`Line ${line}: criticality must be 1 to 5.`);
        else crit = Number(c[1]);
      }
      name = name.trim();
      if (!name) errors.push(`Line ${line}: no tag name.`);
      else if (name.length > MAX_NAME) errors.push(`Line ${line}: name is longer than ${MAX_NAME} characters.`);
      // eslint-disable-next-line no-control-regex
      else if (/[\u0000-\u001f\u007f]/.test(name)) errors.push(`Line ${line}: name has a control character.`);
      if (depth > prevDepth + 1) errors.push(`Line ${line}: "${'>'.repeat(depth)}" skips a level. Each line can be at most one ">" deeper than the line above.`);
      prevDepth = Math.min(depth, prevDepth + 1);
      items.push({ line, depth, name, crit });
    });
    if (!items.length && !errors.length) errors.push('Enter at least one tag.');
    return { items, errors };
  }

  // Plan a create run. items from parseOutline (no errors); tree from QaaTags.tagTree of all
  // tags; under: the existing tag the outline goes under, or null for the top level.
  // An existing tag is reused only when both its name (any case) and its parent match.
  // -> [{ ...item, parentIndex, action: 'create' | 'exists' | 'dupe', tag?, label }]
  function planCreate(items, tree, under) {
    const nodes = [];
    const stack = []; // stack[d] = index of the latest node at depth d
    for (const it of items) {
      const parentIndex = it.depth ? stack[it.depth - 1] : null;
      stack[it.depth] = nodes.length;
      stack.length = it.depth + 1;
      nodes.push({ ...it, parentIndex });
    }
    const seen = new Set();
    for (const n of nodes) {
      const key = `${n.parentIndex ?? 'root'}|${lower(n.name)}`;
      if (seen.has(key)) {
        n.action = 'dupe';
        n.label = 'Not sent: same name twice under one parent in this list';
        continue;
      }
      seen.add(key);
      const p = n.parentIndex == null ? null : nodes[n.parentIndex];
      if (p && p.action === 'dupe') {
        n.action = 'dupe';
        n.label = 'Not sent: its parent line is a duplicate';
        continue;
      }
      if (p && p.action === 'create') {
        n.action = 'create';
        n.label = 'Will create';
        continue;
      }
      const parentId = p ? p.tag.id : under?.id || null;
      const siblings = parentId ? tree.kids.get(String(parentId)) || [] : tree.roots;
      const hit = siblings.find((t) => lower(t.name) === lower(n.name));
      if (hit) {
        n.action = 'exists';
        n.tag = hit;
        n.label = n.crit && String(hit.criticality || '') !== String(n.crit)
          ? 'Exists, reused (its criticality is not changed here)'
          : 'Exists, reused';
      } else {
        n.action = 'create';
        n.label = 'Will create';
      }
    }
    return nodes;
  }

  // Plan a criticality run. tags: fresh reads; score 1-5.
  // -> [{ tag, action: 'set' | 'noop' | 'blocked', old, label, noUndo }]
  function planCriticality(tags, score) {
    return tags.map((tag) => {
      const old = String(tag.criticality || '');
      if (isSystem(tag)) return { tag, old, action: 'blocked', label: 'Not sent: Qualys system tag' };
      if (old === String(score)) return { tag, old, action: 'noop', label: 'Already this score, not sent' };
      return {
        tag, old, action: 'set', noUndo: !old,
        label: old ? `Will change ${old} → ${score}` : `Will set ${score} (no score now; Undo can't clear it again)`,
      };
    });
  }

  // Every descendant of the given tag IDs (tree from QaaTags.tagTree), not including them.
  function descendants(tree, ids) {
    const out = new Map();
    const walk = (id) => {
      for (const k of tree.kids.get(String(id)) || []) {
        if (out.has(k.id)) continue;
        out.set(k.id, k);
        walk(k.id);
      }
    };
    ids.forEach(walk);
    return [...out.values()];
  }

  // ---------- request bodies ----------

  const createBody = (name, parentId, crit) =>
    `<ServiceRequest><data><Tag><name>${esc(name)}</name>` +
    (parentId ? `<parentTagId>${esc(parentId)}</parentTagId>` : '') +
    (crit ? `<criticalityScore>${esc(crit)}</criticalityScore>` : '') +
    '</Tag></data></ServiceRequest>';
  const criticalityBody = (score) => `<ServiceRequest><data><Tag><criticalityScore>${esc(score)}</criticalityScore></Tag></data></ServiceRequest>`;

  const refuse = (text) => { throw new QualysApi.QualysError(`Refusing to send: ${text}`, 'api'); };

  // ---------- API calls ----------

  // Create one static tag, optionally under parentId, optionally with a criticality.
  async function createTag(name, parentId, crit, onWait) {
    const n = String(name || '').trim();
    if (!n || n.length > MAX_NAME) refuse('tag name must be 1 to 255 characters.');
    if (parentId && !digits(parentId)) refuse('invalid parent tag ID.');
    if (crit && !/^[1-5]$/.test(String(crit))) refuse('criticality must be 1 to 5.');
    const { doc } = await QualysApi.call('/qps/rest/2.0/create/am/tag', { method: 'POST', xmlBody: createBody(n, parentId, crit), onWait });
    const tag = QaaTags.parseTags(doc)[0];
    if (!tag?.id) throw new QualysApi.QualysError("Qualys didn't return the new tag's ID.", 'parse');
    return tag;
  }

  async function deleteTag(id, onWait) {
    if (!digits(id)) refuse('invalid tag ID.'); // an empty ID would hit the filter form
    await QualysApi.call(`/qps/rest/2.0/delete/am/tag/${encodeURIComponent(id)}`, { method: 'POST', xmlBody: '<ServiceRequest></ServiceRequest>', onWait });
  }

  async function setCriticality(id, score, onWait) {
    if (!digits(id)) refuse('invalid tag ID.');
    if (!/^[1-5]$/.test(String(score))) refuse('criticality must be 1 to 5.');
    await QualysApi.call(`/qps/rest/2.0/update/am/tag/${encodeURIComponent(id)}`, { method: 'POST', xmlBody: criticalityBody(score), onWait });
  }

  // Fresh read of tags by ID: Map id -> tag; IDs not found are absent. 50 per call with id IN;
  // if Qualys refuses IN for tags (UNVERIFIED), one EQUALS call per ID.
  async function getTags(ids) {
    const want = [...new Set(ids.map(String))].filter(digits);
    const out = new Map();
    const take = (doc) => { for (const t of QaaTags.parseTags(doc)) if (want.includes(t.id)) out.set(t.id, t); };
    const search = async (op, value) => (await QualysApi.call('/qps/rest/2.0/search/am/tag', {
      method: 'POST', xmlBody: QaaTags.searchBody('id', op, value),
    })).doc;
    for (let i = 0; i < want.length; i += 50) {
      const chunk = want.slice(i, i + 50);
      try {
        take(await search('IN', chunk.join(',')));
      } catch (e) {
        if (e.kind !== 'api') throw e;
        for (const id of chunk) take(await search('EQUALS', id));
      }
    }
    return out;
  }

  globalThis.QaaTagTools = {
    MAX_NAME, isSystem, parseOutline, planCreate, planCriticality, descendants,
    createBody, criticalityBody, createTag, deleteTag, setCriticality, getTags,
  };
})();
