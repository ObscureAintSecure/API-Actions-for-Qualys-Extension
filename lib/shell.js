// Shared frame for feature pages (ui/<feature>.html): page selection, account
// picking, account bar, close. Same behaviour as ui/modal.js, which predates this.
// Each page needs these element ids: account-bar, account, account-why,
// account-note, msg, close. See ui/tickets.html for the header markup.
(() => {
  const $ = (id) => document.getElementById(id);
  const STANDALONE = new URLSearchParams(location.search).has('standalone');
  const STANDALONE_KEY = 'qaaPending:standalone';

  // Build DOM with textContent only: API data is never treated as HTML.
  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids);
    return n;
  };
  // kind 'busy' shows a spinner (work in progress) and is announced to screen readers.
  const msg = (text, kind = '') => $('msg').replaceChildren(text
    ? el('div', { className: `box ${kind}`, textContent: text, ...(kind === 'busy' ? { role: 'status' } : {}) }) : '');
  // "Add … manually" link (#manual-open): shows the hidden panel (#manual), hides itself, focuses focusId.
  const revealManual = (focusId) => $('manual-open').addEventListener('click', () => {
    $('manual').classList.remove('hidden');
    $('manual-open').classList.add('hidden');
    $(focusId)?.focus();
  });

  let candidates = [];
  let current = null;
  let pageInfo = null;
  let onAccount = null;
  let pendingSel = {};
  let busy = false; // set while a change runs: close and Escape do nothing

  function setAccountNote(text, warn) {
    $('account-note').textContent = text;
    $('account-note').classList.toggle('warn', warn);
    $('account-note').classList.toggle('hidden', !warn || !text);
    $('account-why').title = text;
    $('account-why').classList.toggle('hidden', !text);
  }

  async function useAccount(id) {
    current = candidates.find((a) => a.id === id);
    QualysApi.useAccount(id);
    $('account').value = id;
    msg('');
    await onAccount?.(current, pendingSel);
  }

  // opts.onAccount(account, pending): called with the chosen account and the page
  // selection, before start() returns, and again if the user switches.
  // Returns { pending, page, standalone, account } or null when no account is usable.
  async function start(opts = {}) {
    onAccount = opts.onAccount;
    document.body.classList.toggle('overlay', !STANDALONE);
    $('close').addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    $('account-why').addEventListener('click', () => $('account-note').classList.toggle('hidden'));

    let pending;
    if (STANDALONE) {
      pending = (await chrome.storage.session.get(STANDALONE_KEY))[STANDALONE_KEY];
      await chrome.storage.session.remove(STANDALONE_KEY);
    } else {
      pending = await chrome.runtime.sendMessage({ cmd: 'get-selection' });
    }
    pending = pending || {};
    pendingSel = pending;

    // The popup names an account; on a Qualys page, match the page's platform
    // and signed-in Qualys username (or the last one seen for that host).
    const { accounts, activeId } = await QaaAccounts.load();
    let page = pending.page || null;
    if (page?.host && !page.user) {
      const key = `qaaPageUser:${page.host}`;
      page = { ...page, user: (await chrome.storage.session.get(key))[key] || null };
    }
    pageInfo = page;
    const named = accounts.find((a) => a.id === pending.accountId);
    const pick = named
      ? { candidates: accounts, account: named, matched: true, note: '' }
      : QaaAccounts.pick(accounts, activeId, page);
    if (!pick.account) {
      msg(pick.note, 'bad');
      return null;
    }
    candidates = pick.candidates;
    $('account').replaceChildren(...candidates.map((a) => el('option', { value: a.id, textContent: QaaAccounts.describe(a) })));
    $('account').disabled = candidates.length < 2;
    setAccountNote(pick.note, !pick.matched && !!pick.note);
    $('account-bar').classList.remove('hidden');
    $('account').addEventListener('change', async () => {
      const a = candidates.find((x) => x.id === $('account').value);
      const user = pageInfo?.user;
      const mismatch = user && a.username.toLowerCase() !== user.toLowerCase();
      setAccountNote(mismatch ? `This Qualys page is signed in as ${user}. You picked a different account.` : '', !!mismatch);
      await useAccount(a.id);
    });
    await useAccount(pick.account.id);
    return { pending, page, standalone: STANDALONE, account: current };
  }

  // Lock the account picker once a change is previewed or running.
  const lockAccount = (locked) => { $('account').disabled = locked || candidates.length < 2; };

  // Common fields for a QaaLog entry.
  const logBase = (action, extra = {}) => ({
    at: new Date().toISOString(),
    account: current?.label,
    company: current?.company || null,
    user: current?.username,
    platform: current?.platformId,
    action,
    ...extra,
  });

  function close() {
    if (busy) return;
    if (STANDALONE) window.close();
    else chrome.runtime.sendMessage({ cmd: 'close-modal' });
  }

  globalThis.QaaShell = {
    start, el, msg, revealManual, close, lockAccount, logBase,
    // Busy: close/Escape do nothing and the account can't change (results belong to one account).
    setBusy: (b) => { busy = !!b; lockAccount(busy); },
    account: () => current,
    platform: () => (current ? qaaPlatform(current.platformId) : null),
    standalone: STANDALONE,
  };
})();
