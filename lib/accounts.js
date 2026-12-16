// Saved Qualys API accounts, kept in chrome.storage.session (cleared when the
// browser closes; readable only by extension pages). Each account:
// { id, label, platformId, username, password, company, limits, verifiedAt, rejectedAt }.
// verifiedAt: when Qualys last accepted the password. rejectedAt: set by an HTTP 401, cleared
// by the next accepted call.
(() => {
  const KEY = 'qaaAccounts';
  const ACTIVE = 'qaaActiveId';

  async function load() {
    const r = await chrome.storage.session.get([KEY, ACTIVE]);
    const accounts = r[KEY] || [];
    const activeId = accounts.some((a) => a.id === r[ACTIVE]) ? r[ACTIVE] : accounts[0]?.id || null;
    return { accounts, activeId };
  }

  // Same platform + username replaces the existing entry. The added account becomes active.
  async function upsert(acc) {
    const { accounts } = await load();
    const i = accounts.findIndex((a) => a.platformId === acc.platformId && a.username.toLowerCase() === acc.username.toLowerCase());
    const saved = { ...acc, id: i >= 0 ? accounts[i].id : crypto.randomUUID() };
    if (i >= 0) accounts[i] = saved;
    else accounts.push(saved);
    await chrome.storage.session.set({ [KEY]: accounts, [ACTIVE]: saved.id });
    return saved;
  }

  async function update(id, patch) {
    const { accounts } = await load();
    await chrome.storage.session.set({ [KEY]: accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)) });
  }

  async function remove(id) {
    const { accounts, activeId } = await load();
    const rest = accounts.filter((a) => a.id !== id);
    await chrome.storage.session.set({ [KEY]: rest, [ACTIVE]: activeId === id ? rest[0]?.id || null : activeId });
  }

  const setActive = (id) => chrome.storage.session.set({ [ACTIVE]: id });

  const describe = (a) => `${a.label} (${a.username} · ${a.platformId}${a.company ? ` · ${a.company}` : ''})${a.rejectedAt ? ' · password rejected' : ''}`;

  // Which account to use on a Qualys page. page: { host, user } read from the page.
  // Returns { candidates, account, matched, note }. account is null when none fits;
  // matched is true when the page's Qualys username equals the account's.
  function pick(accounts, activeId, page) {
    const platform = page?.host ? qaaPlatformForUiHost(page.host) : null;
    const candidates = platform ? accounts.filter((a) => a.platformId === platform.id) : accounts;
    let note = page?.host && !platform ? 'Couldn\'t tell which Qualys platform this page is on. Check the account below.' : '';
    if (!candidates.length) {
      return {
        candidates,
        account: null,
        note: platform
          ? `No saved API account for this page's Qualys platform (${platform.id}). Add one from the extension popup.`
          : 'No API account saved. Click the extension icon in the toolbar and add one.',
      };
    }
    const user = page?.user?.toLowerCase();
    let account = user ? candidates.find((a) => a.username.toLowerCase() === user) : null;
    if (account) {
      return { candidates, account, matched: true, note: `Chosen because this Qualys page is signed in as ${page.user}.` };
    }
    account = candidates.find((a) => a.id === activeId) || candidates[0];
    const notes = [note];
    if (user) notes.push(`This Qualys page is signed in as ${page.user}, which doesn't match a saved API account. Check the account below.`);
    else if (candidates.length > 1 && !note) notes.push(`Using ${account.label}, your active account. Qualys only shows who's signed in while the user menu (your initials, top right) is open. Open it once and the extension matches the account by itself.`);
    return { candidates, account, matched: false, note: notes.filter(Boolean).join(' ') };
  }

  globalThis.QaaAccounts = { load, upsert, update, remove, setActive, describe, pick };
})();
