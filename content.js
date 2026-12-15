// Content script on Qualys UI pages. Reads which rows are selected (scrolling long lists to
// collect rows Qualys has not rendered yet, then restoring the scroll position) and
// shows the extension's modal in an iframe. It never sees credentials and never
// changes the Qualys page beyond adding and removing that iframe.
(() => {
  let frame = null;

  // Feature pages the modal iframe can show (ui/<name>.html). 'modal' is ignore/restore.
  const FEATURES = new Set(['modal', 'tickets', 'tags', 'dupes', 'authrecords', 'groups', 'was', 'rename']);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.cmd === 'open-modal') {
      const feature = FEATURES.has(msg.feature) ? msg.feature : 'modal';
      openModal(feature, typeof msg.mode === 'string' ? msg.mode : '');
    }
    if (msg?.cmd === 'close-modal') closeModal();
    // Popup asks whether the active tab is a Qualys page this script runs on.
    if (msg?.cmd === 'ping') sendResponse({ ok: true, host: location.host });
  });

  let opening = false;
  async function openModal(feature, mode) {
    if (frame || opening) return;
    opening = true;
    try {
      await openModalInner(feature, mode);
    } finally {
      opening = false;
    }
  }

  async function openModalInner(feature, mode) {
    let selection = { items: [], source: 'none' };
    try {
      // Feature readers live in content/<feature>.js and register on QAA_READERS.
      // A reader returning null falls back to the VMDR vulnerability-list reader.
      const reader = globalThis.QAA_READERS?.[feature];
      selection = (reader && (await reader({ contextTarget }))) || (await readSelection());
    } catch (e) {
      console.warn('[API Actions for Qualys] could not read selection:', e);
    }
    const page = {
      host: location.host,
      user: pageUser(),
      app: location.pathname.startsWith('/was/') ? 'was' : 'vm',
      dashboard: /dashboard/i.test(location.pathname + location.hash),
    };
    await chrome.runtime.sendMessage({ cmd: 'selection', selection: { ...selection, feature, mode, page } });

    frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL(`ui/${feature}.html`);
    Object.assign(frame.style, {
      position: 'fixed',
      inset: '0',
      width: '100vw',
      height: '100vh',
      border: '0',
      margin: '0',
      zIndex: '2147483647',
      background: 'transparent',
      colorScheme: 'normal',
    });
    document.documentElement.appendChild(frame);
  }

  function closeModal() {
    frame?.remove();
    frame = null;
  }

  // Asset UUID -> { hostId, assetId }, read from Asset Details pages as the user
  // visits them. The per-asset vulnlist page has only the UUID, and no documented
  // Basic-auth API maps a UUID to a host ID. The SPA keeps this script alive
  // across hash routes, so the cache lasts until the tab reloads.
  const assetIds = new Map();
  const ASSET_DETAILS = /^#\/vulnerabilities\/asset\/([0-9a-f-]{36})/i;
  // Qualys username this page is signed in as, used to pick the matching API account.
  // Legacy /fo/ pages always show #setup-menu-user-name-div. VMDR pages only render the
  // username while the user menu is open. The last one seen is reported to the
  // background, which keeps it per Qualys host for the modal.
  let lastUser = null;
  function pageUser() {
    const el = document.getElementById('setup-menu-user-name-div') ||
      document.querySelector('[data-cmp="app-frame-user-settings-username"]');
    const u = el?.textContent.trim();
    if (u && /^[\w.@-]{1,80}$/.test(u) && u !== lastUser) {
      lastUser = u;
      chrome.runtime.sendMessage({ cmd: 'page-user', user: u });
    }
    return lastUser;
  }

  setInterval(() => {
    pageUser();
    const m = location.hash.match(ASSET_DETAILS);
    if (!m || assetIds.get(m[1])?.hostId) return;
    const text = document.body.innerText;
    const hostId = text.match(/\bHost ID\s*\n\s*(\d+)/)?.[1];
    if (hostId) assetIds.set(m[1], { hostId, assetId: text.match(/\bAsset ID\s*\n\s*(\d+)/)?.[1] || null });
  }, 1500);

  // Row under the last right-click, used when no rows are checked.
  // contextTarget is the element itself, for feature readers on other page layouts.
  let contextRow = null;
  let contextTarget = null;
  document.addEventListener('contextmenu', (e) => {
    contextTarget = e.target instanceof Element ? e.target : null;
    contextRow = contextTarget ? contextTarget.closest('.rt-tbody .rt-tr-group') : null;
  }, true);

  // Returns { items: [{ hostId?, assetId?, assetUuid?, qid }], source }.
  // Two VMDR views (recon 2026-12-09, see .claude/rules/qualys-recon.md):
  // - Vulnerabilities list (#/vulnerabilities): row has QID link and asset link
  //   (#/vulnerabilities/asset/<uuid>) with the numeric Asset ID under it.
  // - One asset's list (#/<uuid>/vulnlist): rows have only QID; asset UUID is in the URL.
  // Neither shows the VM Host ID; the modal resolves it through the API.
  // Selectors use link hrefs and react-table structure, not hashed CSS classes.
  async function readSelection() {
    const assetPage = location.hash.match(/^#\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/vulnlist/i);
    const fromRow = (row) => {
      const qid = row.querySelector('a[href^="#/vulndetails/"]')?.textContent.trim();
      if (!/^\d+$/.test(qid || '')) return null;
      if (assetPage) {
        const known = assetIds.get(assetPage[1]);
        return { assetUuid: assetPage[1], hostId: known?.hostId || null, assetId: known?.assetId || null, qid };
      }
      const link = row.querySelector('a[href^="#/vulnerabilities/asset/"]');
      if (!link) return null;
      const assetUuid = link.getAttribute('href').split('/').pop();
      const cell = link.closest('.rt-td');
      const idEl = cell && [...cell.querySelectorAll('div')]
        .find((d) => !d.children.length && /^\d{5,}$/.test(d.textContent.trim()));
      return { assetUuid, assetId: idEl?.textContent.trim() || null, qid };
    };
    // Same QID on the same asset in two rows would be one pair anyway; QAA_READ_CHECKED dedupes.
    let { items, expected } = await QAA_READ_CHECKED(fromRow);
    let source = 'checked';
    if (!items.length && contextRow?.isConnected) {
      items = [fromRow(contextRow)].filter(Boolean);
      source = 'right-clicked row';
    }
    return { items, expected, source: items.length ? source : 'none' };
  }
})();
