// Local action log in chrome.storage.local. Never holds credentials.
(() => {
  const KEY = 'qaaLog';
  const MAX = 500;

  async function add(entry) {
    const { [KEY]: log = [] } = await chrome.storage.local.get(KEY);
    log.unshift(entry);
    await chrome.storage.local.set({ [KEY]: log.slice(0, MAX) });
  }

  async function all() {
    const { [KEY]: log = [] } = await chrome.storage.local.get(KEY);
    return log;
  }

  const clear = () => chrome.storage.local.remove(KEY);

  // Entries belong to an account by API username + platform (what every entry records),
  // so entries written before accounts had ids, or by a removed and re-added account, still match.
  const mine = (acc) => (e) => e.user === acc.username && e.platform === acc.platformId;
  const forAccount = async (acc) => (await all()).filter(mine(acc));
  async function clearAccount(acc) {
    const keep = (await all()).filter((e) => !mine(acc)(e));
    await chrome.storage.local.set({ [KEY]: keep });
  }

  // One CSV row per result. Entries: { at, account, company, user, platform, action,
  // comment, reopenDays?, results: [{ hostId?, ip?, qid?, ticket?, target?, detail?, outcome }] }.
  // target = what was acted on besides host/QID (tag, auth record, WAS finding); detail = free text.
  function toCsv(log) {
    // Leading = + - @ (or tab/CR) would run as a formula in Excel: prefix a quote.
    // Tag names, record titles and app names come from other Qualys users.
    const esc = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = [['when', 'account', 'company', 'user', 'platform', 'action', 'host_id', 'ip', 'qid', 'ticket', 'target', 'detail', 'outcome', 'comment', 'reopen_days']];
    for (const e of log) {
      for (const r of e.results || []) {
        rows.push([e.at, e.account || '', e.company || '', e.user, e.platform, e.action, r.hostId, r.ip, r.qid, r.ticket || '', r.target || '', r.detail || '', r.outcome, e.comment, e.reopenDays || '']);
      }
    }
    return rows.map((r) => r.map(esc).join(',')).join('\r\n');
  }

  globalThis.QaaLog = { add, all, clear, forAccount, clearAccount, toCsv };
})();
