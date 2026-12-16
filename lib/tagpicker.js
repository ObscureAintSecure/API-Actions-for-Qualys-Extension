// Tag picker for the tag tools windows: search by name, or load every tag and browse the
// hierarchy. Single choice (radio) or several (checkboxes). Table columns: control, Name,
// Tag ID, Type, Criticality. Uses QaaTags (listAllTags, tagTree, searchTags) and QaaShell.
(() => {
  const TREE_MAX_ROWS = 1000;

  // opts: { rows, note, q, search, browse (elements), multi, disabled(t) -> reason or '', onChange() }
  function create(opts) {
    const { el, msg } = QaaShell;
    const s = { tags: null, t: null, open: new Set(), filter: '', results: [], selected: new Map() };
    const typeText = (t) => (t.dynamic ? `Dynamic (${t.ruleType})` : 'Static');

    function control(t) {
      const why = opts.disabled?.(t) || '';
      const input = el('input', { type: opts.multi ? 'checkbox' : 'radio', name: 'tag', disabled: !!why, checked: s.selected.has(t.id), title: why });
      input.setAttribute('aria-label', `${opts.multi ? 'Select' : 'Choose'} ${t.name}`);
      input.addEventListener('change', () => {
        if (!opts.multi) s.selected.clear();
        if (input.checked) s.selected.set(t.id, t); else s.selected.delete(t.id);
        opts.onChange?.();
      });
      return input;
    }

    function row(t, depth, toggle, isOpen) {
      const name = el('td', {});
      name.style.paddingLeft = `${4 + depth * 18}px`;
      if (toggle) {
        const b = el('button', { type: 'button', className: 'x', textContent: isOpen ? '▾' : '▸', title: isOpen ? 'Collapse' : 'Expand' });
        b.setAttribute('aria-expanded', String(isOpen));
        b.setAttribute('aria-label', `${isOpen ? 'Collapse' : 'Expand'} ${t.name}`);
        b.addEventListener('click', () => {
          if (s.open.has(t.id)) s.open.delete(t.id); else s.open.add(t.id);
          renderTree();
        });
        name.append(b);
      } else if (s.t) {
        name.append(el('span', { className: 'x', textContent: ' ' }));
      }
      name.append(document.createTextNode(t.name));
      return el('tr', { className: opts.disabled?.(t) ? 'muted' : '' },
        el('td', {}, control(t)), name,
        el('td', { textContent: t.id }),
        el('td', { textContent: typeText(t) }),
        el('td', { textContent: t.criticality || '–' }));
    }

    function renderTree() {
      const q = s.filter.toLowerCase();
      let show = null;
      let matches = 0;
      if (q) {
        show = new Set();
        for (const t of s.tags) {
          if (!t.name.toLowerCase().includes(q)) continue;
          matches++;
          for (let id = t.id; id && !show.has(id); id = s.t.parent.get(id)) show.add(id);
        }
      }
      const rows = [];
      let cut = false;
      const walk = (list, depth) => {
        for (const t of list) {
          if (show && !show.has(t.id)) continue;
          if (rows.length >= TREE_MAX_ROWS) { cut = true; return; }
          const kids = s.t.kids.get(t.id) || [];
          const open = show ? true : s.open.has(t.id);
          rows.push(row(t, depth, !show && kids.length > 0, open));
          if (open) walk(kids, depth + 1);
        }
      };
      walk(s.t.roots, 0);
      opts.rows.replaceChildren(...rows);
      opts.note.textContent = `${s.tags.length} tags.` +
        (q ? ` ${matches} match "${s.filter}".` : ' Click ▸ to open a branch, or search to filter.') +
        (cut ? ` Showing the first ${TREE_MAX_ROWS} rows; search to narrow it down.` : '');
    }

    // Load every tag (once per account) and show the tree.
    async function ensureAll() {
      if (s.tags) return s;
      const tags = await QaaTags.listAllTags((n) => msg(`Loading all tags… ${n} so far`, 'busy'));
      s.tags = tags;
      s.t = QaaTags.tagTree(tags);
      // Selections made from search results point at the same IDs; keep the fresh objects.
      const byId = new Map(tags.map((t) => [t.id, t]));
      for (const id of [...s.selected.keys()]) if (byId.has(id)) s.selected.set(id, byId.get(id));
      return s;
    }

    async function browse() {
      opts.browse.disabled = true;
      opts.search.disabled = true;
      msg('Loading all tags…', 'busy');
      try {
        s.tags = null;
        await ensureAll();
        s.open.clear();
        s.filter = opts.q.value.trim();
        opts.q.placeholder = 'Filter tags by name';
        opts.browse.textContent = 'Reload all tags';
        msg('');
        renderTree();
      } catch (e) {
        msg(e.message, 'bad');
      } finally {
        opts.browse.disabled = false;
        opts.search.disabled = false;
      }
    }

    async function search() {
      const q = opts.q.value.trim();
      if (s.tags) {
        s.filter = q;
        return renderTree();
      }
      if (!q) return msg('Type part of a tag name, or click "Browse all tags".', 'bad');
      msg('');
      opts.search.disabled = true;
      opts.note.textContent = 'Searching…';
      try {
        const { tags, more } = await QaaTags.searchTags(q);
        s.results = tags;
        opts.note.textContent = `${tags.length} tag(s) found.` + (more ? ' Qualys has more matches; make the search more specific.' : '');
        opts.rows.replaceChildren(...tags.map((t) => row(t, 0, false, false)));
      } catch (e) {
        opts.note.textContent = '';
        msg(e.message, 'bad');
      } finally {
        opts.search.disabled = false;
      }
    }

    function reset() {
      Object.assign(s, { tags: null, t: null, filter: '', results: [] });
      s.open.clear();
      s.selected.clear();
      opts.rows.replaceChildren();
      opts.note.textContent = '';
      opts.q.placeholder = 'Search tags by name';
      opts.browse.textContent = 'Browse all tags';
      opts.onChange?.();
    }

    opts.browse.addEventListener('click', browse);
    opts.search.addEventListener('click', search);
    opts.q.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });

    // Fresh read of every tag, keeping the selection (by ID) and the tree view.
    async function reload() {
      s.tags = null;
      await ensureAll();
      for (const id of [...s.selected.keys()]) if (!s.tags.some((t) => t.id === id)) s.selected.delete(id);
      s.filter = opts.q.value.trim();
      opts.q.placeholder = 'Filter tags by name';
      opts.browse.textContent = 'Reload all tags';
      renderTree();
      return s;
    }

    return {
      reset, ensureAll, reload,
      selected: () => [...s.selected.values()],
      clear: () => { s.selected.clear(); if (s.t) renderTree(); else opts.rows.querySelectorAll('input').forEach((i) => { i.checked = false; }); opts.onChange?.(); },
    };
  }

  globalThis.QaaTagPicker = { create };
})();
