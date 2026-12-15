// Sign-in that runs in the service worker, so it finishes even if the popup closes.
// The popup hands the credentials to background.js, which calls start() below, then requests
// the API host permission (that needs the user's click). start() runs the sign-in once the
// permission is there. The account is saved only after Qualys
// accepts the login. Progress and the result go to session storage under PROGRESS_KEY (never the
// password), and the popup shows them when it's open or reopened.
// Service workers have no DOMParser, so the few fields needed are read with plain text matching.
(() => {
  const PROGRESS_KEY = 'qaaSignin';
  const CLIENT = 'API Actions for Qualys';
  const TIMEOUT_MS = 60000;
  const LIMIT_CODES = new Set(['1960', '1965']);

  const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  // First <name>…</name> in the text, CDATA unwrapped.
  const tag = (text, name) => {
    const m = String(text).match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
    return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
  };

  async function get(platform, auth, path, params) {
    const url = `https://${platform.api}${path}?${new URLSearchParams(params)}`;
    let res;
    try {
      res = await fetch(url, {
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error', // never carry the auth header to another URL
        headers: { Authorization: `Basic ${auth}`, 'X-Requested-With': CLIENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      const granted = await chrome.permissions.contains({ origins: [`https://${platform.api}/*`] });
      throw new Error(granted
        ? `Could not reach ${platform.api}. Check the platform and your network.`
        : `No permission to reach ${platform.api}. Add the account again and allow it.`);
    }
    return { res, text: await res.text() };
  }

  // Same check as QualysApi.testConnection (lib/qualys.js), without DOMParser. Returns { limits }.
  async function check({ platformId, username, password }) {
    const platform = qaaPlatform(platformId);
    if (!platform) throw new Error('Unknown platform.');
    const auth = b64(`${username}:${password}`);
    const { res, text } = await get(platform, auth, '/api/5.0/fo/asset/host/', { action: 'list', truncation_limit: 1 });
    if (res.status === 401) throw new Error('Qualys rejected the login. Check the username and password, and that the account has API access.');
    // Errors come as SIMPLE_RETURN/RESPONSE/CODE. A host list can also carry a truncation
    // WARNING with its own CODE, which is not an error, so only SIMPLE_RETURN counts.
    const code = /<SIMPLE_RETURN[\s>]/.test(text) ? tag(text, 'CODE') : '';
    const h = (n) => res.headers.get(n);
    if (res.status === 409 || LIMIT_CODES.has(code)) {
      throw new Error(`Qualys API limit reached. Try again in ${h('X-RateLimit-ToWait-Sec') || 'a few'} seconds.`);
    }
    if (code) throw new Error(tag(text, 'TEXT') || `Qualys error ${code}.`);
    if (!res.ok) throw new Error(`Qualys returned HTTP ${res.status}.`);
    const limits = {
      limit: h('X-RateLimit-Limit'),
      remaining: h('X-RateLimit-Remaining'),
      windowSec: h('X-RateLimit-Window-Sec'),
      toWaitSec: h('X-RateLimit-ToWait-Sec'),
      concurrencyLimit: h('X-Concurrency-Limit-Limit'),
      concurrencyRunning: h('X-Concurrency-Limit-Running'),
    };
    return { limits };
  }

  // Same as QualysApi.companyName. Runs only after check() passed, so a wrong password costs
  // one failed login, not two (Qualys can lock an account after repeated failures).
  async function company({ platformId, username, password }) {
    try {
      // Matches no tickets; the response header carries the company name.
      const t = await get(qaaPlatform(platformId), b64(`${username}:${password}`), '/msp/ticket_list.php', { states: 'IGNORED', since_ticket_number: 2000000000 });
      return t.res.ok ? tag(t.text, 'COMPANY') : '';
    } catch {
      return ''; // the company name is optional
    }
  }

  // Full sign-in. account: { label, platformId, username, password }.
  async function run(account) {
    const { label, platformId, username, password } = account;
    const base = { label, platformId, username, at: Date.now() };
    await chrome.storage.session.set({ [PROGRESS_KEY]: { ...base, state: 'checking' } });
    // A service worker idles out after about 30 s without extension activity; a cheap call
    // every 20 s keeps it alive while Qualys answers.
    const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
    try {
      const { limits } = await check(account);
      // An account added again keeps its company name until the lookup below replaces it.
      const prev = (await QaaAccounts.load()).accounts.find((a) => a.platformId === platformId && a.username.toLowerCase() === username.toLowerCase());
      const saved = await QaaAccounts.upsert({ label, platformId, username, password, company: prev?.company || '', limits, verifiedAt: Date.now() });
      await chrome.storage.local.set({ qaaPlatformId: platformId });
      // Seed the popup's API status with this first call (same shape as lib/qualys.js saves).
      const at = Date.now();
      await chrome.storage.session.set({
        [`qaaApiStatus:${saved.id}`]: { last: { at, ok: true, name: 'Host list' }, endpoints: { 'Host list': { at, limits } } },
      });
      await chrome.storage.session.set({ [PROGRESS_KEY]: { ...base, state: 'ok', company: saved.company, at } });
      // Saved and shown as verified already; the company name follows (the popup redraws on change).
      const name = await company(account);
      if (name) await QaaAccounts.update(saved.id, { company: name });
    } catch (e) {
      await chrome.storage.session.set({ [PROGRESS_KEY]: { ...base, state: 'error', message: e.message, at: Date.now() } });
    } finally {
      clearInterval(keepAlive);
    }
  }

  // Chrome's permission prompt closes the popup, so the popup hands the sign-in over before
  // asking for the API host permission. If the permission isn't there yet, the sign-in waits
  // here, in memory only (never stored), and runs when Chrome reports the permission added.
  const WAIT_MS = 120000;
  let pending = null; // { account, origin, keepAlive, timer }

  const originOf = (platformId) => `https://${qaaPlatform(platformId).api}/*`;
  const clearPending = () => {
    if (!pending) return;
    clearInterval(pending.keepAlive);
    clearTimeout(pending.timer);
    pending = null;
  };

  async function start(account) {
    clearPending();
    const origin = originOf(account.platformId);
    if (await chrome.permissions.contains({ origins: [origin] })) return run(account);
    const { label, platformId, username } = account;
    pending = {
      account,
      origin,
      keepAlive: setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000),
      timer: setTimeout(() => cancel('timeout'), WAIT_MS),
    };
    await chrome.storage.session.set({ [PROGRESS_KEY]: { label, platformId, username, at: Date.now(), state: 'waiting' } });
  }

  // reason: 'denied' | 'timeout' | 'interrupted'. Only ends a sign-in that is still waiting.
  async function cancel(reason) {
    clearPending();
    const p = (await chrome.storage.session.get(PROGRESS_KEY))[PROGRESS_KEY];
    if (p?.state !== 'waiting') return;
    const api = qaaPlatform(p.platformId)?.api || 'the Qualys API';
    const message = reason === 'interrupted'
      ? 'The check was interrupted.'
      : `The extension needs permission to reach ${api}, and it wasn't granted.`;
    await chrome.storage.session.set({ [PROGRESS_KEY]: { ...p, state: 'error', message, at: Date.now() } });
  }

  chrome.permissions.onAdded.addListener(async () => {
    if (!pending) return;
    const { account, origin } = pending;
    if (!(await chrome.permissions.contains({ origins: [origin] }))) return;
    if (pending?.account !== account) return; // replaced or cancelled meanwhile
    clearPending();
    run(account);
  });

  globalThis.QaaSignin = { PROGRESS_KEY, check, company, run, start, cancel, tag };
})();
