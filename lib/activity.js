// "API calls" panel: a collapsible list under the window's status message (#msg) showing every
// Qualys API call as it starts, waits on a rate limit, and finishes. It shows the endpoint and a
// short parameter summary from QualysApi.onActivity; never credentials. Hidden until the first call.
(() => {
  const anchor = document.getElementById('msg');
  if (!anchor || !globalThis.QualysApi?.onActivity) return;

  const MAX_ROWS = 300;
  const nameOf = (path) => QualysApi.endpointName(path);
  const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;

  const summary = document.createElement('summary');
  const list = document.createElement('ol');
  list.className = 'api-activity-list';
  const panel = document.createElement('details');
  panel.className = 'api-activity small hidden';
  panel.append(summary, list);
  anchor.after(panel);

  const calls = new Map(); // id -> { li, state, started, path, detail, note }
  const counts = () => {
    let running = 0, done = 0, failed = 0;
    for (const c of calls.values()) {
      if (c.state === 'running' || c.state === 'waiting') running++;
      else if (c.state === 'ok') done++;
      else failed++;
    }
    summary.textContent = `API calls: ${running} running, ${done} done` + (failed ? `, ${failed} failed` : '');
  };
  const paint = (c) => {
    const icon = { running: '⟳', waiting: '⏸', ok: '✓', failed: '✗' }[c.state];
    const time = c.state === 'running' || c.state === 'waiting' ? secs(Date.now() - c.started) : secs(c.ms || 0);
    c.li.className = `api-${c.state}`;
    c.li.textContent = `${icon} ${c.method} ${nameOf(c.path)}${c.detail ? ` (${c.detail})` : ''} · ${time}${c.note ? ` · ${c.note}` : ''}`;
    c.li.title = c.path;
  };

  QualysApi.onActivity((e) => {
    if (e.phase === 'start') {
      panel.classList.remove('hidden');
      const c = { li: document.createElement('li'), state: 'running', started: Date.now(), method: e.method, path: e.path, detail: e.detail, note: '' };
      calls.set(e.id, c);
      list.append(c.li);
      while (list.children.length > MAX_ROWS) {
        const first = list.firstElementChild;
        for (const [k, v] of calls) if (v.li === first) calls.delete(k);
        first.remove();
      }
    } else {
      const c = calls.get(e.id);
      if (!c) return;
      if (e.phase === 'wait') { c.state = 'waiting'; c.note = `rate limit, waiting ${e.sec}s`; }
      if (e.phase === 'end') {
        c.state = e.ok ? 'ok' : 'failed';
        c.ms = e.ms;
        c.note = e.ok ? '' : e.error;
      }
    }
    const c = calls.get(e.id);
    if (c) paint(c);
    counts();
    if (panel.open) list.scrollTop = list.scrollHeight;
  });

  // Tick elapsed time on running calls so a slow call visibly isn't stuck.
  setInterval(() => {
    for (const c of calls.values()) if (c.state === 'running' || c.state === 'waiting') paint(c);
  }, 1000);
})();
