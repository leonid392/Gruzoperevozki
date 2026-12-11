// События интерфейса отправляются пакетами. Пользователь и роль определяются на сервере.
(function (global) {
  'use strict';
  const queue = [];
  const t0 = Date.now();
  let seq = 0, enabled = false, timer = null, pageProvider = () => '';

  function log(action, opt = {}) {
    if (!enabled) return null;
    const now = Date.now();
    const e = {
      timestamp: new Date(now).toISOString(),
      elapsed_ms: now - t0,
      sequence: ++seq,
      action,
      object: { type: opt.type || 'ui', id: String(opt.id ?? '') },
      outcome: opt.outcome || 'success',
      context: Object.assign({ page: pageProvider() }, opt.extra || {})
    };
    if (opt.changes && Object.keys(opt.changes).length) e.changes = opt.changes;
    queue.push(e);
    if (queue.length >= 20) flush(); else schedule();
    return e;
  }
  function schedule() { if (!timer) timer = setTimeout(flush, 3000); }
  function flush(useBeacon) {
    clearTimeout(timer); timer = null;
    if (!queue.length) return Promise.resolve();
    const batch = queue.splice(0, queue.length);
    const body = JSON.stringify({ events: batch });
    if (useBeacon && navigator.sendBeacon) {
      navigator.sendBeacon('/api/log', new Blob([body], { type: 'application/json' }));
      return Promise.resolve();
    }
    return fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true, credentials: 'same-origin' })
      .catch(() => { queue.unshift(...batch); schedule(); });
  }
  addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });

  global.Logger = {
    log, flush,
    enable(on) { enabled = !!on; if (!on) queue.length = 0; },
    setPageProvider(fn) { pageProvider = fn; }
  };
})(window);
