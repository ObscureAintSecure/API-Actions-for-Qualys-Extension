const $ = (id) => document.getElementById(id);

// Build DOM with textContent only: API data is never treated as HTML.
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const msg = (target, text, kind = '') => {
  $(target).replaceChildren(text ? el('div', { className: `box ${kind}`, textContent: text }) : '');
};

const params = new URLSearchParams(location.search);

// The content script answers a ping only on Qualys pages it runs on. Tabs opened
// before the extension was installed or updated don't have it until reloaded.
async function onQualysPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return false;
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { cmd: 'ping' }, { frameId: 0 });
    return !!r?.ok;
  } catch {
    return false;
  }
}

$('about-version').textContent = `Version ${chrome.runtime.getManifest().version}`;
$('about-open').addEventListener('click', () => $('about').showModal());
// Works on any page, like About. Opens GitHub's "new issue" chooser (bug report / feature request).
$('report-open').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://github.com/ObscureAintSecure/API-Actions-for-Qualys-Extension/issues/new/choose' });
});
const RELEASE_NOTES = 'https://github.com/ObscureAintSecure/API-Actions-for-Qualys-Extension/blob/main/CHANGELOG.md';
$('release-notes').addEventListener('click', () => chrome.tabs.create({ url: RELEASE_NOTES }));

// Set by background.js after an update. Opening the popup clears the toolbar badge;
// the line stays until dismissed or the release notes are opened.
const UPDATED_KEY = 'qaaUpdatedTo';
async function showUpdated() {
  chrome.action.setBadgeText({ text: '' });
  const u = (await chrome.storage.session.get(UPDATED_KEY))[UPDATED_KEY];
  if (!u?.to) return;
  const done = () => {
    $('updated').classList.add('hidden');
    chrome.storage.session.remove(UPDATED_KEY);
  };
  $('updated-text').replaceChildren('Updated to ', el('strong', { textContent: String(u.to) }), '.');
  $('updated-notes').addEventListener('click', () => { done(); chrome.tabs.create({ url: RELEASE_NOTES }); });
  $('updated-dismiss').addEventListener('click', done);
  $('updated').classList.remove('hidden');
}
showUpdated();
$('about-close').addEventListener('click', () => $('about').close());

async function init() {
  if (!(await onQualysPage())) {
    $('off-qualys').classList.remove('hidden');
    return;
  }
  for (const p of QAA_PLATFORMS) $('platform').append(el('option', { value: p.id, textContent: `${p.id} (${p.api})` }));
  const { qaaPlatformId } = await chrome.storage.local.get('qaaPlatformId');
  if (qaaPlatformId) $('platform').value = qaaPlatformId;
  await render();
  // A sign-in started earlier may still be running, or have finished while this was closed.
  await showSignin(await signinProgress(), true);
}

// Account used by this popup: the one named in the link, else the active one.
async function currentAccount() {
  const { accounts, activeId } = await QaaAccounts.load();
  return accounts.find((a) => a.id === params.get('account')) || accounts.find((a) => a.id === activeId) || null;
}

async function render() {
  const { accounts, activeId } = await QaaAccounts.load();
  $('accounts-wrap').classList.toggle('hidden', !accounts.length);
  // Nothing stays signed in: every API call sends the saved password. The badge shows whether
  // Qualys last accepted it (when saved, or after a later call) or rejected it (HTTP 401).
  const rejected = accounts.filter((a) => a.rejectedAt).length;
  $('accounts-summary').textContent = `Accounts (${accounts.length} saved${rejected ? `, ${rejected} password rejected` : ''})`;
  $('accounts-summary').classList.toggle('status-bad', !!rejected);
  $('accounts').replaceChildren(...accounts.map((a) => {
    const radio = el('input', { type: 'radio', name: 'active', checked: a.id === activeId, title: 'Use this account' });
    radio.addEventListener('change', async () => { await QaaAccounts.setActive(a.id); render(); });
    const out = el('button', { textContent: 'Forget password', title: 'Deletes this account and its password from the browser' });
    out.addEventListener('click', async () => { await QaaAccounts.remove(a.id); render(); });
    const badge = a.rejectedAt
      ? el('span', { className: 'status-bad', textContent: 'Password rejected', title: `Qualys rejected the password ${ago(Date.now() - a.rejectedAt)}. Add the account again with the right password; it replaces this one.` })
      : el('span', { className: 'status-ok', textContent: 'Verified', title: a.verifiedAt ? `Qualys accepted the password ${ago(Date.now() - a.verifiedAt)}` : 'Qualys accepted the password when it was saved' });
    return el('tr', {},
      el('td', {}, radio),
      el('td', { textContent: a.label }),
      el('td', { textContent: `${a.username} · ${a.platformId}` }),
      el('td', { textContent: a.company || '' }),
      el('td', {}, badge),
      el('td', {}, out),
    );
  }));

  const acc = await currentAccount();
  if (!acc) {
    $('main').classList.add('hidden');
    showAdd(false);
    return;
  }
  QualysApi.useAccount(acc.id);
  $('signin').classList.add('hidden');
  $('main').classList.remove('hidden');
  $('who').textContent = QaaAccounts.describe(acc);
  statusAccId = acc.id;
  logAcc = acc;
  renderApiStatus();
  renderLog();
}

function showAdd(cancellable) {
  if (!$('signin-progress').classList.contains('hidden')) return; // a sign-in is running
  $('signin').classList.remove('hidden');
  $('cancel-add').classList.toggle('hidden', !cancellable);
}
$('add-account').addEventListener('click', () => { showAdd(true); $('label').focus(); });
$('cancel-add').addEventListener('click', () => $('signin').classList.add('hidden'));

// "API status" box: the last call's outcome and Qualys's rate-limit headers for the current
// account, saved by lib/qualys.js after every call (any window). Check now makes one small call.
let statusAccId = null;
const ago = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};
const span = (sec) => {
  const n = Number(sec);
  if (!n) return '';
  if (n % 3600 === 0) return `${n / 3600} hour${n === 3600 ? '' : 's'}`;
  if (n % 60 === 0) return `${n / 60} min`;
  return `${n}s`;
};
async function renderApiStatus() {
  if (!statusAccId) return;
  const st = await QualysApi.apiStatus(statusAccId);
  const out = [];
  if (!st?.last) {
    out.push(el('div', { className: 'muted', textContent: 'No API calls yet in this browser session. Check now makes one small call.' }));
  } else {
    const last = st.last;
    out.push(el('div', {
      className: last.ok ? '' : 'status-bad',
      textContent: `Last call: ${last.name}, ${ago(Date.now() - last.at)}, ${last.ok ? 'OK' : `failed: ${last.error}`}`,
    }));
    // Qualys applies limits per subscription and per API endpoint, so show each endpoint's last reading.
    const rows = Object.entries(st.endpoints || {}).sort((a, b) => b[1].at - a[1].at);
    if (rows.length) {
      out.push(el('table', { className: 'api-limits' },
        el('thead', {}, el('tr', {},
          el('th', { textContent: 'Endpoint' }), el('th', { textContent: 'Calls left' }),
          el('th', { textContent: 'Concurrent' }), el('th', { textContent: 'Read' }))),
        el('tbody', {}, ...rows.map(([name, e]) => {
          const l = e.limits || {};
          const has = l.limit && l.remaining != null;
          const low = has && Number(l.remaining) <= Math.max(5, Number(l.limit) * 0.1);
          const wait = Number(l.toWaitSec) - Math.round((Date.now() - e.at) / 1000);
          const left = !has ? 'no limit info from Qualys'
            : Number(l.toWaitSec) > 0 && wait > 0 ? `limit reached, wait ~${wait}s`
              : `${l.remaining} of ${l.limit}${span(l.windowSec) ? ` per ${span(l.windowSec)}` : ''}`;
          return el('tr', {},
            el('td', { textContent: name }),
            el('td', { className: !has ? 'muted' : low || wait > 0 ? 'status-warn' : '', textContent: left }),
            el('td', { className: l.concurrencyLimit ? '' : 'muted', textContent: l.concurrencyLimit ? `${l.concurrencyRunning ?? '?'} of ${l.concurrencyLimit}` : '-' }),
            el('td', { className: 'muted', textContent: ago(Date.now() - e.at) }));
        }))));
    }
  }
  out.push(el('div', { className: 'muted', textContent: 'Qualys counts limits per API endpoint, shared by every API user in the subscription. Values are from this extension\'s latest call to each endpoint; Check now reads Host list.' }));
  $('api-status-lines').replaceChildren(...out);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && statusAccId && changes[QualysApi.statusKey(statusAccId)]) renderApiStatus();
  // A 401 (or the next accepted call) in any window changes the account's badge.
  if (area === 'session' && changes.qaaAccounts && $('signin').classList.contains('hidden')) render();
});
$('api-check').addEventListener('click', async () => {
  $('api-check').disabled = true;
  try {
    await QualysApi.testConnection();
  } catch { /* the failure is saved and shown by renderApiStatus */ }
  $('api-check').disabled = false;
  renderApiStatus();
});

const updateSigninBtn = () => {
  $('signin-btn').disabled = !($('consent').checked && $('username').value.trim() && $('password').value);
};
for (const id of ['consent', 'username', 'password']) $(id).addEventListener('input', updateSigninBtn);

$('signin-btn').addEventListener('click', async () => {
  const platform = qaaPlatform($('platform').value);
  const username = $('username').value.trim();
  // The check and the save run in the background worker (lib/signin.js), so closing this
  // popup doesn't interrupt them. The account is saved only if Qualys accepts the login.
  // Chrome's permission prompt (first sign-in per platform) closes this popup, so the worker
  // gets the sign-in first and starts it once the permission is granted. Both calls start
  // here, inside the click gesture that permissions.request needs.
  const sent = chrome.runtime.sendMessage({ cmd: 'sign-in', account: {
    label: $('label').value.trim() || `${platform.id} ${username}`,
    platformId: platform.id,
    username,
    password: $('password').value,
  } });
  const asked = chrome.permissions.request({ origins: [`https://${platform.api}/*`] });
  await sent;
  if (!(await asked)) {
    await chrome.runtime.sendMessage({ cmd: 'sign-in-cancel', reason: 'denied' });
    return;
  }
  $('password').value = '';
  $('signin-btn').disabled = true;
  showSignin(await signinProgress());
});

// Sign-in progress written by the background worker: { state: 'checking'|'ok'|'error', label, ... }.
const signinProgress = async () => (await chrome.storage.session.get(QaaSignin.PROGRESS_KEY))[QaaSignin.PROGRESS_KEY] || null;

// opening: true when called as the popup opens, false for live updates.
async function showSignin(p, opening = false) {
  if (!p) return;
  if (p.state === 'waiting') {
    const api = qaaPlatform(p.platformId)?.api;
    if (opening) {
      // The prompt is gone by the time the popup reopens. Granted but still waiting means the
      // worker lost the sign-in (it was stopped); not granted means it was denied or dismissed.
      // Either way the worker turns this into an error, which shows through onChanged.
      const granted = api && await chrome.permissions.contains({ origins: [`https://${api}/*`] });
      await chrome.runtime.sendMessage({ cmd: 'sign-in-cancel', reason: granted ? 'interrupted' : 'denied' });
      return;
    }
    $('signin').classList.add('hidden');
    $('signin-progress').textContent = `Waiting for you to allow access to ${api} in Chrome's prompt. The check starts as soon as you allow it.`;
    $('signin-progress').classList.remove('hidden');
    return;
  }
  if (p.state === 'checking') {
    // Only the progress line shows: the form would look like nothing is happening.
    $('signin').classList.add('hidden');
    $('signin-progress').textContent = `Checking the password for ${p.username} (${p.platformId}) with Qualys… You can close this window: the check keeps going and the result shows here next time.`;
    $('signin-progress').classList.remove('hidden');
    return;
  }
  $('signin-progress').classList.add('hidden');
  // A finished result is shown once, then cleared.
  await chrome.storage.session.remove(QaaSignin.PROGRESS_KEY);
  if (p.state === 'ok') {
    for (const id of ['label', 'username', 'password']) $(id).value = '';
    $('consent').checked = false;
    msg('signin-msg', '');
    $('signin').classList.add('hidden');
    await render();
    msg('signed-in', `Verified and saved: ${p.label}${p.company ? ` (${p.company})` : ''}.`, 'ok');
  } else {
    $('signin').classList.remove('hidden');
    $('label').value = p.label || '';
    $('username').value = p.username || '';
    if (p.platformId) $('platform').value = p.platformId;
    msg('signin-msg', `Not saved. Qualys didn't accept ${p.username}: ${p.message} Enter the password and try again.`, 'bad');
  }
  updateSigninBtn();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[QaaSignin.PROGRESS_KEY]?.newValue) showSignin(changes[QaaSignin.PROGRESS_KEY].newValue);
});

// The log shows, exports and clears only the current account's runs, like the API status.
let logAcc = null;
async function renderLog() {
  if (!logAcc) return;
  const log = await QaaLog.forAccount(logAcc);
  $('log-who').textContent = `for ${logAcc.label} (${log.length})`;
  if (!log.length) return $('log').replaceChildren(el('p', { className: 'muted small', textContent: 'No actions yet for this account.' }));
  $('log').replaceChildren(el('table', {},
    el('thead', {}, el('tr', {}, ...['When', 'Action', 'Items', 'Verified'].map((h) => el('th', { textContent: h })))),
    el('tbody', {}, ...log.slice(0, 20).map((e) => {
      const ok = (e.results || []).filter((r) => r.outcome === 'verified').length;
      return el('tr', { title: e.comment },
        el('td', { textContent: new Date(e.at).toLocaleString() }),
        el('td', { textContent: e.action }),
        el('td', { textContent: String(e.results?.length || 0) }),
        el('td', { textContent: `${ok}/${e.results?.length || 0}` }),
      );
    })),
  ));
}

$('export').addEventListener('click', async () => {
  if (!logAcc) return;
  const csv = QaaLog.toCsv(await QaaLog.forAccount(logAcc));
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const tag = String(logAcc.label || logAcc.platformId).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 30);
  el('a', { href: url, download: `qualys-api-actions-log-${tag}-${new Date().toISOString().slice(0, 10)}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

$('clear').addEventListener('click', async () => {
  if (!logAcc) return;
  if (!confirm(`Delete the local activity log for ${logAcc.label}? Other accounts' entries are kept. This cannot be undone. Qualys keeps its own ticket history.`)) return;
  await QaaLog.clearAccount(logAcc);
  renderLog();
});

init();
