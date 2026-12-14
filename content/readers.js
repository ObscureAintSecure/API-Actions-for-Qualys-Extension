// Registry for per-feature page readers. Each content/<feature>.js adds
// QAA_READERS.<feature> = ({ contextTarget }) => ({ items, source }) | null.
// Returning null means "not my page layout": content.js falls back to the
// VMDR vulnerability-list reader. Readers must never throw past content.js,
// must not read credentials or storage, and must not change the page.
globalThis.QAA_READERS = globalThis.QAA_READERS || {};

// The number in the page's "Actions (N)" button: how many rows Qualys counts as ticked.
// null when the page has no such button.
globalThis.QAA_SELECTED_COUNT = () => {
  for (const b of document.querySelectorAll('button, [role="button"]')) {
    const m = b.textContent.trim().match(/^Actions\s*\((\d+)\)$/i);
    if (m) return Number(m[1]);
  }
  return null;
};

// Ticked rows of a react-table list, parsed with parse(row) -> item | null.
// Qualys lists only build the rows on screen (rows carry data-index), so with a large page
// size most ticked rows aren't in the DOM. When the "Actions (N)" count is higher than what is
// visible, or unknown, this scrolls the list from top to bottom collecting ticked rows as they
// render, then puts the scroll position back. Scrolling is the only effect on the page.
// Returns { items, expected } (expected = the page's count, or null).
globalThis.QAA_READ_CHECKED = async (parse) => {
  const found = new Map();
  const take = () => {
    for (const r of document.querySelectorAll('.rt-tbody .rt-tr-group')) {
      if (!r.querySelector('input[type="checkbox"]')?.checked) continue;
      const item = parse(r);
      if (item) found.set(JSON.stringify(item), item);
    }
  };
  take();
  const expected = QAA_SELECTED_COUNT();
  if (expected !== null && found.size >= expected) return { items: [...found.values()], expected };
  if (!found.size && expected === null) return { items: [], expected };

  const tbody = document.querySelector('.rt-tbody');
  let sc = null;
  for (let e = tbody; e && e !== document.body; e = e.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 5) { sc = e; break; }
  }
  sc = sc || document.scrollingElement;
  if (!sc || sc.scrollHeight <= sc.clientHeight + 5) return { items: [...found.values()], expected };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const start = sc.scrollTop;
  try {
    sc.scrollTop = 0;
    await wait(150);
    take();
    for (let i = 0; i < 400; i++) {
      if (expected !== null && found.size >= expected) break;
      if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) break;
      sc.scrollTop += Math.max(100, Math.floor(sc.clientHeight * 0.8));
      await wait(150);
      take();
    }
  } finally {
    sc.scrollTop = start;
  }
  return { items: [...found.values()], expected };
};

// CSAM asset inventory (/am/#/inventory/asset/...), recon on qg3 2026-12-10:
// react-table rows (.rt-tbody .rt-tr-group), checkbox input.checked per row, and the
// name cell links to #/inventory/asset/<list>/<assetId>/<assetUuid>?assetName=...
// with the IP in a plain div under the link. The same hash shape is the asset
// details page URL, used when no row is checked or right-clicked.
// Returns { items: [{ assetId, assetUuid, name, ip }], source } or null when the
// page isn't a CSAM inventory, so content.js falls back to the VMDR reader.
globalThis.QAA_CSAM_ASSETS = async ({ contextTarget } = {}) => {
  const ASSET = /#\/inventory\/asset\/[\w-]+\/(\d+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
  const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
  const fromRow = (row) => {
    const link = [...row.querySelectorAll('a[href]')].find((a) => ASSET.test(a.getAttribute('href')));
    if (!link) return null;
    const [, assetId, assetUuid] = link.getAttribute('href').match(ASSET);
    const cell = link.closest('.rt-td');
    const ip = cell && [...cell.querySelectorAll('div')]
      .map((d) => (d.children.length ? '' : d.textContent.trim()))
      .find((t) => IPV4.test(t));
    return { assetId, assetUuid, name: link.textContent.trim(), ip: ip || null };
  };

  const rows = [...document.querySelectorAll('.rt-tbody .rt-tr-group')];
  if (rows.some((r) => [...r.querySelectorAll('a[href]')].some((a) => ASSET.test(a.getAttribute('href'))))) {
    let { items, expected } = await QAA_READ_CHECKED(fromRow);
    let source = 'checked';
    const ctxRow = contextTarget?.isConnected ? contextTarget.closest('.rt-tbody .rt-tr-group') : null;
    if (!items.length && ctxRow) { items = [fromRow(ctxRow)].filter(Boolean); source = 'right-clicked row'; }
    return { items, expected, source: items.length ? source : 'none' };
  }
  const page = location.hash.match(ASSET);
  if (page) return { items: [{ assetId: page[1], assetUuid: page[2], name: null, ip: null }], source: 'asset details page' };
  return null;
};
QAA_READERS.dupes = (ctx) => QAA_CSAM_ASSETS(ctx);

// VMDR Vulnerabilities grouped by asset (#/vulnerabilities?...groupByPivot=ASSET), recon on qg3
// 2026-12-14: react-table rows without checkboxes; the name cell links to
// #/vulnerabilities/asset/<uuid> with the IP in the same cell. The row shows no Asset ID or
// Host ID, so the item carries name and IP for the window to look up. Only the right-clicked
// row can be read. Returns null on other pages, so the CSAM and VMDR list readers still apply.
globalThis.QAA_VMDR_ASSETS = async ({ contextTarget } = {}) => {
  if (!/[?&]groupByPivot=ASSET(&|$)/i.test(location.hash)) return null;
  const ASSET = /^#\/vulnerabilities\/asset\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
  const row = contextTarget?.isConnected ? contextTarget.closest('.rt-tbody .rt-tr-group') : null;
  const link = row && [...row.querySelectorAll('a[href]')].find((a) => ASSET.test(a.getAttribute('href')));
  if (!link) return { items: [], source: 'none' };
  const cell = link.closest('.rt-td');
  const ip = cell && [...cell.querySelectorAll('*')]
    .map((e) => (e.children.length ? '' : e.textContent.trim()))
    .find((t) => IPV4.test(t));
  const assetUuid = link.getAttribute('href').match(ASSET)[1];
  return { items: [{ assetUuid, name: link.textContent.trim(), ip: ip || null }], source: 'right-clicked row' };
};
