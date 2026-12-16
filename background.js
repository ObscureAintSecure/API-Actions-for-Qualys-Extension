// Service worker: context menu, handing the page selection to the modal, and sign-in.
// The only Qualys calls it makes are the sign-in check (lib/signin.js), so a sign-in finishes
// even if the popup closes. Everything else calls the API from extension pages (DOMParser).
importScripts('lib/platforms.js', 'lib/accounts.js', 'lib/signin.js');
const ROOT_ID = 'qaa-root';
// Menu groups, one per Qualys app. Each group shows only on its app's URL paths
// (Qualys TotalAppSec still lives under /was/). VMDR, GAV and CSAM share one group
// because the asset actions read the selection on all of them.
const GROUPS = {
  vm: { title: 'VMDR/GAV/CSAM', paths: ['vm', 'am', 'fo'] },
  was: { title: 'TotalAppSec', paths: ['was'] },
};
// Submenu item id -> group, feature page (ui/<feature>.html) and mode. A null entry is a separator.
const ACTIONS = {
  'qaa-ignore': { group: 'vm', feature: 'modal', mode: 'ignore', title: 'Ignore vulnerability (saves ticket as Closed/Ignored)…' },
  'qaa-restore': { group: 'vm', feature: 'modal', mode: 'restore', title: 'Restore ignored vulnerability (reopens its remediation ticket)…' },
  'qaa-tickets': { group: 'vm', feature: 'tickets', mode: 'edit', title: 'Edit remediation tickets…' },
  'qaa-sep-1': { group: 'vm', separator: true },
  'qaa-tag-add': { group: 'vm', feature: 'tags', mode: 'add', title: 'Add tag to assets…' },
  'qaa-tag-remove': { group: 'vm', feature: 'tags', mode: 'remove', title: 'Remove tag from assets…' },
  'qaa-tag-create': { group: 'vm', feature: 'tagcreate', mode: 'create', title: 'Create tags…' },
  'qaa-tag-crit': { group: 'vm', feature: 'tagcrit', mode: 'set', title: 'Set tag criticality…' },
  'qaa-rename': { group: 'vm', feature: 'rename', mode: 'rename', title: 'Rename assets…' },
  'qaa-dupes': { group: 'vm', feature: 'dupes', mode: 'find', title: 'Find duplicate asset records…' },
  'qaa-sep-2': { group: 'vm', separator: true },
  'qaa-auth-add': { group: 'vm', feature: 'authrecords', mode: 'add', title: 'Add IPs to an auth record…' },
  'qaa-auth-move': { group: 'vm', feature: 'authrecords', mode: 'move', title: 'Move IPs between auth records…' },
  'qaa-sep-3': { group: 'vm', separator: true },
  'qaa-groups': { group: 'vm', feature: 'groups', mode: 'add', title: 'Add hosts to an asset (scan) group…' },
  'qaa-was-ignore': { group: 'was', feature: 'was', mode: 'ignore', title: 'Ignore web app findings…' },
  'qaa-was-restore': { group: 'was', feature: 'was', mode: 'restore', title: 'Restore ignored web app findings…' },
};
const UI_MATCHES = chrome.runtime.getManifest().content_scripts[0].matches;
// "https://host/*" -> ["https://host/vm/*", ...] for the group's paths.
const groupPatterns = (g) => UI_MATCHES.flatMap((m) => GROUPS[g].paths.map((p) => m.replace(/\/\*$/, `/${p}/*`)));
const pendingKey = (tabId) => `qaaPending:${tabId}`;

// After an update (not a fresh install, not a reload of the same version), mark the
// toolbar icon and let the popup say what changed. Session storage: cleared when the
// browser closes, like the badge itself. The popup clears both.
const UPDATED_KEY = 'qaaUpdatedTo';
async function noteUpdate(details) {
  const version = chrome.runtime.getManifest().version;
  if (details.reason !== 'update' || details.previousVersion === version) return;
  await chrome.storage.session.set({ [UPDATED_KEY]: { from: details.previousVersion, to: version } });
  await chrome.action.setBadgeBackgroundColor({ color: '#1a56db' });
  await chrome.action.setBadgeText({ text: 'NEW' });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  noteUpdate(details).catch(() => {});
  await chrome.contextMenus.removeAll(); // menus persist across updates; avoid duplicate ids
  const contexts = ['all'];
  const all = Object.keys(GROUPS).flatMap(groupPatterns);
  chrome.contextMenus.create({ contexts, documentUrlPatterns: all, id: ROOT_ID, title: 'API Actions for Qualys' });
  for (const g of Object.keys(GROUPS)) {
    // Each app's actions sit in a submenu named after the app. Context menus can't style a
    // heading (disabled items render grey), so a submenu is the readable way to label a group.
    const groupId = `qaa-group-${g}`;
    const patterns = { contexts, documentUrlPatterns: groupPatterns(g) };
    chrome.contextMenus.create({ ...patterns, id: groupId, parentId: ROOT_ID, title: GROUPS[g].title });
    for (const [id, a] of Object.entries(ACTIONS)) {
      if (a.group !== g) continue;
      const base = { ...patterns, parentId: groupId };
      chrome.contextMenus.create(a.separator ? { ...base, id, type: 'separator' } : { ...base, id, title: a.title });
    }
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const action = ACTIONS[info.menuItemId];
  if (!action?.feature || !tab) return;
  chrome.tabs.sendMessage(tab.id, { cmd: 'open-modal', feature: action.feature, mode: action.mode }, { frameId: 0 });
});

const fromExtensionPage = (sender) => sender.url?.startsWith(chrome.runtime.getURL(''));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Popup: sign in. Runs here so closing the popup doesn't cut it off. Only from the
  // extension's own pages; the credentials never pass through a content script.
  if (msg?.cmd === 'sign-in' && fromExtensionPage(sender) && msg.account) {
    const { label, platformId, username, password } = msg.account;
    if (typeof username === 'string' && typeof password === 'string' && qaaPlatform(platformId)) {
      QaaSignin.start({ label: String(label || ''), platformId, username, password });
    }
    sendResponse(true);
    return;
  }
  if (msg?.cmd === 'sign-in-cancel' && fromExtensionPage(sender)) {
    QaaSignin.cancel(['denied', 'interrupted'].includes(msg.reason) ? msg.reason : 'denied');
    sendResponse(true);
    return;
  }
  if (!msg || !sender.tab) return;
  const tabId = sender.tab.id;

  // Content script: what was selected on the page. Kept in session storage,
  // which content scripts can't read, until the modal in this tab asks for it.
  if (msg.cmd === 'selection' && !fromExtensionPage(sender)) {
    chrome.storage.session.set({ [pendingKey(tabId)]: msg.selection }).then(() => sendResponse(true));
    return true;
  }

  // Content script: the Qualys username the page shows, kept per Qualys host so the
  // modal can pick the matching account even when the page no longer shows it.
  if (msg.cmd === 'page-user' && !fromExtensionPage(sender) && typeof msg.user === 'string') {
    chrome.storage.session.set({ [`qaaPageUser:${new URL(sender.url).host}`]: msg.user.slice(0, 80) });
    return;
  }

  // Modal iframe: take the selection for its tab.
  if (msg.cmd === 'get-selection' && fromExtensionPage(sender)) {
    const key = pendingKey(tabId);
    chrome.storage.session.get(key).then((r) => {
      chrome.storage.session.remove(key);
      sendResponse(r[key] || null);
    });
    return true;
  }

  if (msg.cmd === 'close-modal' && fromExtensionPage(sender)) {
    chrome.tabs.sendMessage(tabId, { cmd: 'close-modal' }, { frameId: 0 });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(pendingKey(tabId)));
