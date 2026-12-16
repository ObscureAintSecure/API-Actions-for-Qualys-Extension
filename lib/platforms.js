// Qualys platforms: UI host and API host.
// API hosts from https://www.qualys.com/platform-identification/ (checked 2026-12-09).
// UI hosts confirmed against the platform URL list (2026-12-10), GOV1 and EU3 included.
// Classic script (no modules) so the service worker, content script and pages share it.
globalThis.QAA_PLATFORMS = [
  { id: 'US1', ui: 'qualysguard.qualys.com', api: 'qualysapi.qualys.com' },
  { id: 'US2', ui: 'qualysguard.qg2.apps.qualys.com', api: 'qualysapi.qg2.apps.qualys.com' },
  { id: 'US3', ui: 'qualysguard.qg3.apps.qualys.com', api: 'qualysapi.qg3.apps.qualys.com' },
  { id: 'US4', ui: 'qualysguard.qg4.apps.qualys.com', api: 'qualysapi.qg4.apps.qualys.com' },
  { id: 'GOV1', ui: 'qualysguard.gov1.qualys.us', api: 'qualysapi.gov1.qualys.us' },
  { id: 'EU1', ui: 'qualysguard.qualys.eu', api: 'qualysapi.qualys.eu' },
  { id: 'EU2', ui: 'qualysguard.qg2.apps.qualys.eu', api: 'qualysapi.qg2.apps.qualys.eu' },
  { id: 'EU3', ui: 'qualysguard.qg3.apps.qualys.it', api: 'qualysapi.qg3.apps.qualys.it' },
  { id: 'IN1', ui: 'qualysguard.qg1.apps.qualys.in', api: 'qualysapi.qg1.apps.qualys.in' },
  { id: 'CA1', ui: 'qualysguard.qg1.apps.qualys.ca', api: 'qualysapi.qg1.apps.qualys.ca' },
  { id: 'AE1', ui: 'qualysguard.qg1.apps.qualys.ae', api: 'qualysapi.qg1.apps.qualys.ae' },
  { id: 'UK1', ui: 'qualysguard.qg1.apps.qualys.co.uk', api: 'qualysapi.qg1.apps.qualys.co.uk' },
  { id: 'AU1', ui: 'qualysguard.qg1.apps.qualys.com.au', api: 'qualysapi.qg1.apps.qualys.com.au' },
  { id: 'KSA1', ui: 'qualysguard.qg1.apps.qualysksa.com', api: 'qualysapi.qg1.apps.qualysksa.com' },
];

globalThis.qaaPlatform = (id) => globalThis.QAA_PLATFORMS.find((p) => p.id === id) || null;
// Qualys's own Remediation tickets list (VM > Remediation > Tickets) on a platform's UI host.
globalThis.qaaTicketsUrl = (platformId) => {
  const p = globalThis.qaaPlatform(platformId);
  return p ? `https://${p.ui}/fo/remedy/index.php?m=2` : '';
};
globalThis.qaaPlatformForUiHost = (host) => globalThis.QAA_PLATFORMS.find((p) => p.ui === host) || null;

// Message for an empty page selection. On an app dashboard there is no list to read, so
// point the user at the widget drill-down instead. page comes from content.js
// ({ app: 'vm' | 'was', dashboard }); enter is what to type by hand, e.g. "Enter assets below."
globalThis.qaaEmptySelectionText = (page, enter) => {
  if (page?.dashboard) {
    const list = page.app === 'was' ? 'detections' : 'vulnerabilities or assets';
    return `This is a dashboard, so there's no list to read. Click a dashboard widget to open its list of ${list}, ` +
      `tick the rows you want, then right-click and choose this action again. Or: ${enter}`;
  }
  // List pages: the reader takes ticked rows, or else the one row the right-click landed on.
  return 'Nothing was selected on the page. Tick the checkbox on each row you want, or right-click ' +
    'directly on one row (not on empty space or the column headers), then choose this action again. ' +
    `Or: ${enter}`;
};
