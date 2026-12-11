// Наблюдатели запускаются до загрузки приложения. Shadow DOM изолирует панель от измерений.
(function () {
  'use strict';
  const now = () => performance.now();
  const r1 = v => Math.round(v * 10) / 10;
  const p75 = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.75) - 1)]; };
  const max = a => a.length ? Math.max(...a) : null;
  const median = a => { if (!a.length) return null; const x = [...a].sort((p, q) => p - q); return x[Math.floor(x.length / 2)]; };
  const FRAME = 1000 / 60;
  const TOKENS = [150, 250, 400];

  const D = {
    paint: {}, lcp: null, lcpEl: '', longtasks: [], shifts: [], events: [],
    input: [], click: [], clickNoChange: 0, hover: [], memory: [], renders: 0, fullRenders: 0, mutated: [], hadKids: false,
    fps: null, anim: null, gest: { total: 0, ok: 0, log: [] }, longClicks: [], usedRules: new Set(), visited: new Set(), synthetic: [], toolSpans: [], loaf: []
  };
  // работа самого инструмента (панель, аудиты): длинные задачи в эти интервалы не считаются задачами приложения
  const tool = fn => { const a = now(); try { return fn(); } finally { const b = now(); if (b - a > 5) { D.toolSpans.push([a, b]); if (D.toolSpans.length > 500) D.toolSpans.shift(); } } };
  function classify(l) {
    if (l.artificial) return 'artificial';
    const end = l.start + l.dur;
    const f = D.loaf.find(x => x.start <= l.start + 1 && x.end >= end - 1);
    if (f && f.scripts.length) {
      const byDur = [...f.scripts].sort((p, q) => q.dur - p.dur);
      l.src = byDur.slice(0, 2).map(x => `${x.src} ${Math.round(x.dur)} мс`).join(', ');
      const total = f.scripts.reduce((n, x) => n + x.dur, 0), mine = f.scripts.filter(x => /perf\.js/.test(x.src)).reduce((n, x) => n + x.dur, 0);
      if (total && mine > total / 2) return 'tool';
    }
    if (D.toolSpans.some(([a, b]) => l.start < b && end > a)) return 'tool';
    return 'app';
  }
  const appTasks = () => D.longtasks.filter(l => (l.kind = classify(l)) === 'app');
  const mark = async fn => { if (D.lcpFrozenAt == null) D.lcpFrozenAt = now(); const a = now(); try { return await fn(); } finally { D.synthetic.push([a, now()]); } };
  let host = null;
  const fromPanel = e => !!host && e.composedPath().includes(host);
  const observe = (type, cb, extra = {}) => {
    try { new PerformanceObserver(l => l.getEntries().forEach(cb)).observe({ type, buffered: true, ...extra }); return true; }
    catch { return false; }
  };

  observe('paint', e => { D.paint[e.name] = e.startTime; });
  observe('largest-contentful-paint', e => {
    // LCP фиксируется до первого ввода; кроме того — до первого действия с панелью или сценария
    // (программные действия сценария браузер вводом не считает, и LCP иначе «уплыл» бы на поздние элементы)
    if (D.lcpFrozenAt != null && e.startTime > D.lcpFrozenAt) return;
    D.lcp = e.renderTime || e.loadTime || e.startTime;
    const el = e.element;
    D.lcpEl = el ? el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '') + (e.size ? ` (${Math.round(e.size)} px²)` : '') : '';
  });
  observe('longtask', e => { D.longtasks.push({ start: e.startTime, dur: e.duration, at: location.hash, artificial: D.longClicks.some(t => e.startTime <= t + 5 && e.startTime + e.duration >= t) }); });
  // Long Animation Frames (Chromium 123+): какие скрипты выполнялись в длинном кадре — чтобы отличить код приложения от кода инструмента
  observe('long-animation-frame', e => {
    D.loaf.push({ start: e.startTime, end: e.startTime + e.duration, scripts: (e.scripts || []).map(x => ({ src: (x.sourceURL || '').split('/').pop().split('?')[0] || x.invokerType || '?', dur: x.duration })) });
    if (D.loaf.length > 300) D.loaf.shift();
  });
  observe('layout-shift', e => {
    if (e.hadRecentInput) return;
    D.shifts.push({ t: e.startTime, v: e.value, src: (e.sources || []).map(x => describe(x.node)).slice(0, 3) });
  });
  observe('event', e => {
    if (!e.interactionId) return;
    if (host && e.target === host && !D.longClicks.some(t => Math.abs(t - e.startTime) < 2)) return;
    D.events.push({ id: e.interactionId, dur: e.duration, name: e.name, t: e.startTime, long: D.longClicks.some(t => Math.abs(t - e.startTime) < 2) });
  }, { durationThreshold: 16 });

  addEventListener('pointerdown', e => {
    if (!e.isTrusted || fromPanel(e)) return;
    const t0 = e.timeStamp;
    requestAnimationFrame(() => D.input.push(now() - t0));
  }, true);
  addEventListener('keydown', e => {
    if (!e.isTrusted || fromPanel(e)) return;
    const t0 = e.timeStamp;
    requestAnimationFrame(() => D.input.push(now() - t0));
  }, true);
  addEventListener('click', e => {
    if (!e.isTrusted || fromPanel(e)) return;
    const t0 = e.timeStamp;
    let done = false;
    const mo = new MutationObserver(() => {
      if (done) return; done = true; mo.disconnect();
      requestAnimationFrame(() => D.click.push(now() - t0));
    });
    mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    setTimeout(() => { if (!done) { done = true; mo.disconnect(); D.clickNoChange++; } }, 1000);
  }, true);
  const HOVERABLE = 'a,button,.btn,.card,.pick,.pickrow,.linkbtn,.check,select';
  let lastHover = null;
  addEventListener('pointerover', e => {
    if (!e.isTrusted || e.pointerType !== 'mouse' || fromPanel(e)) return;
    const el = e.target.closest && e.target.closest(HOVERABLE);
    if (!el || el === lastHover) return;
    lastHover = el;
    const t0 = e.timeStamp;
    requestAnimationFrame(() => D.hover.push(now() - t0));
  }, true);

  function memSample() {
    if (performance.memory) D.memory.push({ t: now(), used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize });
  }
  setInterval(memSample, 5000);

  document.addEventListener('DOMContentLoaded', () => {
    memSample();
    const app = document.getElementById('app');
    if (!enabled()) return;
    if (app) {
      let seen = new WeakSet([...app.children]);
      new MutationObserver(list => {
        const kids = [...app.children];
        D.renders++;
        D.mutated.push(list.reduce((n, m) => n + (m.type === 'childList' ? m.addedNodes.length + m.removedNodes.length : 1), 0));
        if (!D.testRender && D.hadKids && kids.length && kids.every(k => !seen.has(k))) { D.fullRenders++; (D.fullAt = D.fullAt || []).push(location.hash); }
        D.hadKids = kids.length > 0;
        seen = new WeakSet(kids);
        scheduleCssPass();
      }).observe(app, { childList: true, subtree: true, attributes: true, characterData: true });
    }
    D.visited.add(location.hash || '#');
    new MutationObserver(scheduleCssPass).observe(document.body, { childList: true, subtree: true, attributes: true });
    addEventListener('resize', scheduleCssPass);
    addEventListener('hashchange', () => D.visited.add(location.hash));
    mountPanel();
  });

  function ttiTbt() {
    const fcp = D.paint['first-contentful-paint'];
    if (fcp == null) return { tti: null, tbt: null, pending: true };
    const nav = performance.getEntriesByType('navigation')[0];
    const lts = appTasks().filter(l => l.start + l.dur > fcp).sort((a, b) => a.start - b.start);
    // TTI: конец последней длинной задачи перед первым окном тишины 5 с после FCP
    let quiet = fcp;
    for (const l of lts) {
      if (l.start - quiet >= 5000) break;
      quiet = Math.max(quiet, l.start + l.dur);
    }
    const tti = Math.max(quiet, nav ? nav.domContentLoadedEventEnd : 0);
    const pending = now() - quiet < 5000;
    // TBT: Σ(duration − 50 мс) для задач между FCP и TTI (часть задачи до FCP не считается)
    let tbt = 0;
    for (const l of lts) {
      const s = Math.max(l.start, fcp), e = Math.min(l.start + l.dur, tti);
      if (e - s > 50) tbt += e - s - 50;
    }
    return { tti, tbt, pending };
  }
  const isSynthetic = t => D.synthetic.some(([a, b]) => t >= a && t <= b + 500);
  function cls() {   // окна сессий: разрыв < 1 с, окно ≤ 5 с; берётся максимальное окно
    D.shifts.forEach(s => (s.synthetic = isSynthetic(s.t)));
    let best = 0, cur = 0, start = 0, prev = -Infinity, total = 0;
    for (const s of D.shifts) {
      if (s.synthetic) continue;
      total += s.v;
      if (s.t - prev > 1000 || s.t - start > 5000) { cur = 0; start = s.t; }
      cur += s.v; prev = s.t; best = Math.max(best, cur);
    }
    return { cls: best, total, n: D.shifts.filter(s => !s.synthetic).length, synthetic: D.shifts.filter(s => s.synthetic).length };
  }
  function inp() {
    const by = new Map(), byLong = new Map();
    for (const e of D.events) {
      const m = e.long ? byLong : by;
      m.set(e.id, Math.max(m.get(e.id) || 0, e.dur));
    }
    const all = [...by.values()], withLong = [...all, ...byLong.values()];
    return { p75: p75(all), max: max(all), n: all.length, withLong: max(withLong), nLong: byLong.size };
  }

  function frameCounter(ms, onFrame) {
    return new Promise(res => {
      const deltas = []; let t0 = null, prev = null;
      function step(t) {
        if (t0 === null) { t0 = prev = t; } else { deltas.push(t - prev); prev = t; }
        if (onFrame) onFrame(t - t0);
        if (t - t0 < ms) requestAnimationFrame(step); else res({ deltas, dur: t - t0 });
      }
      requestAnimationFrame(step);
    });
  }
  function frameStats({ deltas, dur }) {
    const fps = deltas.length / (dur / 1000);
    let minFps = Infinity, acc = 0, cnt = 0;
    for (const d of deltas) { acc += d; cnt++; if (acc >= 500) { minFps = Math.min(minFps, cnt / (acc / 1000)); acc = 0; cnt = 0; } }
    const over = deltas.filter(d => d > FRAME + 0.5).length;            // строго «> 16,7 мс» (допуск 0,5 мс на джиттер vsync)
    const dropped = deltas.filter(d => d > FRAME * 1.5).length;
    return { fps, minFps: isFinite(minFps) ? minFps : fps, frames: deltas.length, over, overShare: deltas.length ? over / deltas.length : 0, dropped, droppedShare: deltas.length ? dropped / deltas.length : 0, worst: max(deltas) || 0 };
  }
  async function scrollTest() {
    const se = document.scrollingElement, range = se.scrollHeight - se.clientHeight;
    if (range < 200) return { error: 'Мало содержимого для прокрутки (< 200 px). Откройте «Журнал» или уменьшите окно.' };
    const startY = se.scrollTop;
    const r = await frameCounter(4000, t => { const ph = (t % 2000) / 2000; se.scrollTop = Math.round(range * (ph < 0.5 ? ph * 2 : 2 - ph * 2)); });
    se.scrollTop = startY;
    return { ...frameStats(r), range };
  }
  async function animTest() {
    if (typeof window.render !== 'function') return { error: 'render() недоступен' };
    D.testRender = true;   // намеренная перерисовка теста — не считается в Repaint/reflow
    document.getElementById('app').textContent = '';
    window.render();
    try { return frameStats(await frameCounter(1500)); } finally { D.testRender = false; }
  }

  function parseTimes(s) { return s.split(',').map(x => x.trim()).map(x => x.endsWith('ms') ? parseFloat(x) : parseFloat(x) * 1000); }
  function animAudit() {
    const found = [], bad = [];
    for (const el of document.body.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      for (const [kind, prop] of [['transition', cs.transitionDuration], ['animation', cs.animationDuration]]) {
        if (kind === 'animation' && cs.animationName === 'none') continue;
        for (const ms of parseTimes(prop)) {
          if (!(ms > 0)) continue;
          const rec = { el: describe(el), kind, ms: Math.round(ms) };
          found.push(rec);
          if (!TOKENS.includes(Math.round(ms))) bad.push(rec);
        }
      }
    }
    for (const a of document.getAnimations ? document.getAnimations() : []) {
      const ms = a.effect && a.effect.getTiming ? Number(a.effect.getTiming().duration) : 0;
      if (ms > 0 && !TOKENS.includes(Math.round(ms))) bad.push({ el: describe(a.effect.target), kind: 'web-animation', ms });
    }
    return { total: found.length, ok: found.length - bad.length, share: found.length ? (found.length - bad.length) / found.length : null, bad: bad.slice(0, 10), distinct: [...new Set(found.map(f => f.ms))].sort((a, b) => a - b) };
  }
  function describe(el) { if (!el || !el.tagName) return '?'; return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''); }

  function doubleTap() {
    const vp = document.querySelector('meta[name=viewport]');
    const content = vp ? vp.content : '';
    const deviceWidth = /width\s*=\s*device-width/i.test(content);
    const blocksZoom = /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/i.test(content);
    const els = [...document.querySelectorAll('a[href],button,input,select,textarea,label,[data-act],.card,.pick,.pickrow')];
    const okTA = v => v === 'manipulation' || v === 'none' || /pan-x pan-y/.test(v);
    const covered = els.filter(el => okTA(getComputedStyle(el).touchAction));
    return { content, deviceWidth, blocksZoom, total: els.length, covered: covered.length, share: els.length ? covered.length / els.length : 1, sample: els.filter(el => !okTA(getComputedStyle(el).touchAction)).slice(0, 3).map(describe) };
  }

  function bundle() {
    const res = performance.getEntriesByType('resource').filter(r => /\.(js|css)(\?|$)/.test(r.name) && !/perf\.js/.test(r.name));
    const files = {};
    for (const r of res) {
      files[new URL(r.name).pathname] = { transfer: r.transferSize, encoded: r.encodedBodySize, decoded: r.decodedBodySize };
    }
    const sum = ext => Object.entries(files).filter(([n]) => n.endsWith(ext)).reduce((a, [, f]) => ({ transfer: a.transfer + f.transfer, decoded: a.decoded + f.decoded, encoded: a.encoded + f.encoded }), { transfer: 0, decoded: 0, encoded: 0 });
    return { files, js: sum('.js'), css: sum('.css') };
  }
  // Размер файлов: загружаем их в обход кеша — Resource Timing кешированной загрузки (304) показывает 0 байт
  async function bundleAudit() {
    const urls = [...document.querySelectorAll('script[src],link[rel=stylesheet]')].map(e => e.src || e.href).filter(u => !/perf\.js/.test(u));
    const files = {};
    for (const u of urls) {
      const r = await fetch(u, { cache: 'no-store' });
      const size = (await r.arrayBuffer()).byteLength;
      await new Promise(res => setTimeout(res, 0));
      const e = performance.getEntriesByName(r.url).pop() || {};
      files[new URL(u).pathname] = { transfer: e.transferSize || size, encoded: e.encodedBodySize || size, decoded: size, gzip: r.headers.get('content-encoding') === 'gzip' };
    }
    const sum = ext => Object.entries(files).filter(([n]) => n.endsWith(ext)).reduce((a, [, f]) => ({ transfer: a.transfer + f.transfer, decoded: a.decoded + f.decoded, encoded: a.encoded + f.encoded }), { transfer: 0, decoded: 0, encoded: 0 });
    return { files, js: sum('.js'), css: sum('.css'), gzip: Object.values(files).every(f => f.gzip) };
  }
  function domStats() {
    let nodes = 0, depth = 0, deepest = null;
    (function walk(el, d) {
      nodes++;
      if (d > depth) { depth = d; deepest = el; }
      for (const c of el.children) if (c !== host) walk(c, d + 1);
    })(document.documentElement, 1);
    return { nodes, depth, deepest: describe(deepest) };
  }

  // --- Специфичность селекторов (Selectors Level 4: :is/:not/:has — по максимальному аргументу, :where — 0)
  const IDENT = /[\w\- -￿\\]/;
  const skipIdent = (s, i) => { while (i < s.length && IDENT.test(s[i])) i += s[i] === '\\' ? 2 : 1; return i; };
  function closeParen(s, i) { let d = 0; for (; i < s.length; i++) { if (s[i] === '(') d++; else if (s[i] === ')' && --d === 0) return i; } return s.length - 1; }
  function splitList(s) {
    const out = []; let d = 0, cur = '';
    for (const ch of s) { if (ch === '(' || ch === '[') d++; if (ch === ')' || ch === ']') d--; if (ch === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += ch; }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  const cmp = (x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  function specificity(s) {
    let a = 0, b = 0, c = 0, i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '#') { a++; i = skipIdent(s, i + 1); }
      else if (ch === '.') { b++; i = skipIdent(s, i + 1); }
      else if (ch === '[') { b++; i = s.indexOf(']', i) + 1 || s.length; }
      else if (ch === ':') {
        if (s[i + 1] === ':') { c++; i = skipIdent(s, i + 2); if (s[i] === '(') i = closeParen(s, i) + 1; continue; }
        const j = skipIdent(s, i + 1), name = s.slice(i + 1, j).toLowerCase();
        if (s[j] === '(') {
          const k = closeParen(s, j), inner = s.slice(j + 1, k);
          if (name === 'where') { /* 0 */ }
          else if (['is', 'not', 'has', 'matches', '-webkit-any'].includes(name)) { const m = splitList(inner).map(specificity).sort(cmp).pop() || [0, 0, 0]; a += m[0]; b += m[1]; c += m[2]; }
          else b++;
          i = k + 1;
        } else { if (['before', 'after', 'first-line', 'first-letter'].includes(name)) c++; else b++; i = j; }
      }
      else if (ch === '*') i++;
      else if (IDENT.test(ch)) { c++; i = skipIdent(s, i); }
      else i++;
    }
    return [a, b, c];
  }
  function* styleRules() {
    for (const sh of document.styleSheets) {
      let rules; try { rules = sh.cssRules; } catch { continue; }
      const file = sh.href ? new URL(sh.href).pathname : 'inline';
      yield* walkRules(rules, file, [], true);
    }
  }
  function* walkRules(rules, file, path, active) {
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (r.selectorText != null) yield { r, file, key: file + ':' + [...path, i].join('.'), active };
      else if (r.cssRules) {
        const ok = r.media ? matchMedia(r.media.mediaText).matches : (r.conditionText != null && typeof CSS !== 'undefined' && CSS.supports ? CSS.supports(r.conditionText) : true);
        yield* walkRules(r.cssRules, file, [...path, i], active && ok);
      }
    }
  }
  function specAudit() {
    let maxS = [0, 0, 0], maxSel = '', total = 0, above = 0; const top = [];
    for (const { r } of styleRules()) {
      for (const sel of splitList(r.selectorText)) {
        const s = specificity(sel); total++;
        if (cmp(s, [0, 1, 0]) > 0) above++;
        top.push({ sel, s });
        if (cmp(s, maxS) > 0) { maxS = s; maxSel = sel; }
      }
    }
    top.sort((x, y) => cmp(y.s, x.s));
    return { max: maxS, maxSel, total, above, share: total ? above / total : 0, top: top.slice(0, 5).map(t => `${t.s.join('-')}  ${t.sel}`) };
  }
  // --- Unused CSS: правило «использовано», если хотя бы один его селектор совпал с элементом страницы.
  // Селекторы разбираются один раз; при изменениях DOM проверяются только ещё не найденные правила (дёшево).
  const DYN = /::?(hover|focus-visible|focus-within|focus|active|visited|link|placeholder|before|after|selection|marker|-webkit-[\w-]+|-moz-[\w-]+|first-line|first-letter)(\([^)]*\))?/gi;
  let ruleCache = null;
  function rulesList() {
    if (ruleCache) return ruleCache;
    ruleCache = [];
    for (const sh of document.styleSheets) {
      let rules; try { rules = sh.cssRules; } catch { continue; }
      (function walk(list, media, path) {
        for (let i = 0; i < list.length; i++) {
          const r = list[i];
          if (r.selectorText != null) ruleCache.push({ key: path + '.' + i, len: r.cssText.length, media, sels: splitList(r.selectorText).map(x => x.replace(DYN, '').replace(/:(where|is)\(\s*\)/g, '').trim() || '*') });
          else if (r.cssRules) walk(r.cssRules, r.media ? [...media, matchMedia(r.media.mediaText)] : media, path + '.' + i);
        }
      })(rules, [], sh.href || 'inline');
    }
    return ruleCache;
  }
  const isActive = x => x.media.every(m => m.matches);
  const matches = x => x.sels.some(sel => { try { return !!document.querySelector(sel); } catch { return true; } });
  function accumulate() { for (const x of rulesList()) if (!D.usedRules.has(x.key) && isActive(x) && matches(x)) D.usedRules.add(x.key); }
  function cssPass() {
    accumulate();
    let bytes = 0, unusedBytes = 0, unusedRules = 0, cum = 0;
    for (const x of rulesList()) {
      bytes += x.len;
      if (!(isActive(x) && matches(x))) { unusedBytes += x.len; unusedRules++; }
      if (!D.usedRules.has(x.key)) cum += x.len;
    }
    return { rules: rulesList().length, bytes, unusedRules, unusedBytes, share: bytes ? unusedBytes / bytes : 0, cumShare: bytes ? cum / bytes : 0, pages: D.visited.size };
  }
  function cssView() {
    if (!D.css) D.css = tool(cssPass);
    let total = 0, cum = 0;
    for (const x of rulesList()) { total += x.len; if (!D.usedRules.has(x.key)) cum += x.len; }
    return { ...D.css, cumShare: total ? cum / total : 0, pages: D.visited.size };
  }
  let cssQueued = false;
  function scheduleCssPass() {   // после отрисовки кадра, в простое: замер не создаёт длинных задач
    if (cssQueued) return; cssQueued = true;
    const run = () => { cssQueued = false; tool(accumulate); };
    requestAnimationFrame(() => (window.requestIdleCallback ? requestIdleCallback(run, { timeout: 200 }) : setTimeout(run, 0)));
  }
  function memStats() {
    const m = D.memory; if (!m.length) return null;
    const mb = v => v / 1048576;
    const xs = m.map(s => (s.t - m[0].t) / 60000), ys = m.map(s => mb(s.used));
    const n = m.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    const slope = n > 2 ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / (xs.reduce((a, x) => a + (x - mx) ** 2, 0) || 1) : 0;
    return { n, first: ys[0], last: ys[n - 1], min: Math.min(...ys), max: Math.max(...ys), slope };
  }

  const GESTURES = ['left', 'right', 'up', 'down', 'tap', 'left', 'right', 'up', 'down', 'tap', 'drag', 'drag'];
  const G_NAME = { left: 'свайп влево', right: 'свайп вправо', up: 'свайп вверх', down: 'свайп вниз', tap: 'одиночный тап', drag: 'перетащите кружок в рамку' };
  let gIdx = -1;
  function recognize(p0, p1, dt, droppedInTarget, startedOnChip) {
    const dx = p1.x - p0.x, dy = p1.y - p0.y, dist = Math.hypot(dx, dy);
    if (startedOnChip) return droppedInTarget ? 'drag' : 'drag-miss';
    if (dist < 10 && dt < 500) return 'tap';
    if (dist < 30) return 'unknown';
    return Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
  }

  const ms = v => v == null ? '—' : (v >= 1000 ? (v / 1000).toFixed(2).replace('.', ',') + ' с' : Math.round(v) + ' мс');
  const pct = v => v == null ? '—' : (v * 100).toFixed(1).replace('.', ',') + ' %';
  const f1 = v => v.toFixed(1).replace('.', ',');
  const kb = v => (v / 1024).toFixed(1).replace('.', ',') + ' КБ';
  const lvl = (v, good, poor, lower = true) => v == null ? 'n/a' : (lower ? (v <= good ? 'Good' : v <= poor ? 'Needs work' : 'Poor') : (v >= good ? 'Good' : v >= poor ? 'Needs work' : 'Poor'));
  const REC = {
    fp: 'Встроить критический CSS шапки, убрать блокирующие скрипты из <head> (defer)',
    fcp: 'Загружать app.js с defer, встроить критический CSS, отдавать статику со сжатием',
    lcp: 'Рендерить заголовок и карточки без ожидания второго запроса /api/me → /api/trips (отдавать данные одним запросом или SSR)',
    tti: 'Сократить работу главного потока при старте: дробить рендер, откладывать некритичные модули',
    tbt: 'Дробить длинные задачи (scheduler.yield / setTimeout), не строить всю страницу одной строкой innerHTML',
    cls: 'Показывать страницу только в готовом виде (класс booting), задавать размеры изображений',
    inp: 'Не перерисовывать весь #app на каждое действие; выносить тяжёлую работу из обработчиков',
    fps: 'Анимировать только transform/opacity, не менять геометрию при прокрутке',
    lt: 'Разбивать обработку на части < 50 мс, переносить вычисления в Web Worker',
    jank: 'Убрать тяжёлые box-shadow/clip-path на больших блоках, использовать content-visibility для длинных таблиц',
    il: 'Обработчики pointerdown/keydown держать короткими, тяжёлое — после кадра (requestAnimationFrame + setTimeout)',
    click: 'Точечно обновлять изменившийся узел вместо полной перерисовки страницы',
    hover: 'Hover-эффекты только на transform/opacity/цвете, без пересчёта макета',
    anim: 'Задавать длительности только через токены --t-fast/--t-base/--t-slow',
    gest: 'Задавать touch-action: none зонам жестов, порог распознавания свайпа ≥ 30 px',
    dtap: 'Сохранять touch-action: manipulation у интерактивных элементов и viewport без запрета масштабирования',
    bundle: 'Сохранять gzip и ETag-кеширование статики; при росте кода — минификация',
    dom: 'Выводить длинные списки постранично (журнал — по 25 записей)',
    depth: 'Упростить вложенность обёрток subgrid (.wrap → .screen → .block → .row …)',
    spec: 'Контекст и состояния писать в :where(), новые правила — на уровне одного класса',
    unused: 'Удалять правила вместе с разметкой, проверять файл вкладкой Coverage',
    mem: 'Снимать обработчики и таймеры при уходе со страницы, не хранить старые выборки в ui',
    rr: 'Сохранять точечное обновление DOM (patch), не читать геометрию сразу после записи стилей'
  };
  // FPS: результаты двух независимых тестов — прокрутки и анимации карточек; статус по худшему из выполненных
  function fpsText(f, an) {
    const parts = [];
    if (f) parts.push(f.error ? f.error : `прокрутка ${f1(f.fps)} (мин. ${f1(f.minFps)})`);
    if (an) parts.push(an.error ? an.error : `анимация карточек ${f1(an.fps)} (мин. ${f1(an.minFps)})`);
    return parts.length ? parts.join(' · ') : 'запустите тест прокрутки или анимации';
  }
  function fpsStatus(f, an) {
    const ok = [f, an].filter(x => x && !x.error);
    if (!ok.length) return 'n/a';
    const avg = Math.min(...ok.map(x => x.fps)), low = Math.min(...ok.map(x => x.minFps));
    return avg >= 55 && low >= 30 ? 'Good' : avg >= 30 ? 'Needs work' : 'Poor';
  }
  function rows() {
    const fcp = D.paint['first-contentful-paint'], fp = D.paint['first-paint'];
    const t = ttiTbt(), c = cls(), i = inp(), lts = appTasks(), art = D.longtasks.filter(l => l.kind === 'artificial'), own = D.longtasks.filter(l => l.kind === 'tool');
    const ltTotal = lts.reduce((a, l) => a + l.dur, 0);
    const f = D.fps, an = D.anim, g = D.gest;
    const aa = D.animAudit || animAudit(), dt = D.dtap || doubleTap(), b = D.bundle || bundle(), ds = domStats(), sp = D.spec || specAudit(), css = cssView(), mem = memStats();
    const dtStatus = dt.deviceWidth && !dt.blocksZoom && dt.share === 1 ? 'Good' : dt.deviceWidth && !dt.blocksZoom ? 'Needs work' : 'Poor';
    const mStatus = !mem || mem.n < 3 ? 'n/a' : (mem.slope <= 0.5 ? 'Good' : mem.slope <= 2 ? 'Needs work' : 'Poor');
    const R = (grp, k, name, value, thr, status, tool) => ({ grp, k, name, value, thr, status, tool, rec: REC[k] || '' });
    return [
      R(1, 'fp', 'First Paint (FP)', ms(fp), '—', fp == null ? 'n/a' : 'Good', 'PerformanceObserver: paint'),
      R(1, 'fcp', 'First Contentful Paint (FCP)', ms(fcp), '≤ 1,8 с', lvl(fcp, 1800, 3000), 'PerformanceObserver: paint'),
      R(1, 'lcp', 'Largest Contentful Paint (LCP)', ms(D.lcp) + (D.lcpEl ? ' · ' + D.lcpEl : ''), '≤ 2,5 с', lvl(D.lcp, 2500, 4000), 'PerformanceObserver: largest-contentful-paint'),
      R(1, 'tti', 'Time to Interactive (TTI)', ms(t.tti) + (t.pending ? ' (ждём 5 с тишины)' : ''), '≤ 3,9 с', t.pending ? 'n/a' : lvl(t.tti, 3900, 7300), 'longtask: 5 с без задач > 50 мс после FCP'),
      R(1, 'tbt', 'Total Blocking Time (TBT)', ms(t.tbt), '≤ 200 мс', lvl(t.tbt, 200, 600), 'longtask: Σ(duration − 50 мс) между FCP и TTI'),
      R(1, 'cls', 'Cumulative Layout Shift (CLS)', c.cls.toFixed(3).replace('.', ',') + ` (сдвигов: ${c.n}` + (c.synthetic ? `, исключено синтетических: ${c.synthetic}` : '') + ')', '≤ 0,1', lvl(c.cls, 0.1, 0.25), 'PerformanceObserver: layout-shift'),
      R(1, 'inp', 'Interaction to Next Paint (INP)', i.n ? `p75 ${ms(i.p75)} · макс. ${ms(i.max)} · n=${i.n}` + (i.nLong ? ` · с длинной задачей ${ms(i.withLong)}` : '') : 'нет взаимодействий', '≤ 200 мс', lvl(i.p75, 200, 500), 'PerformanceObserver: event (p75)'),
      R(1, 'fps', 'Frame rate (FPS)', fpsText(f, an), '60, минимум 30', fpsStatus(f, an), 'rAF-счётчик: программная прокрутка и анимация карточек'),
      R(1, 'lt', 'Long Tasks', `${lts.length} шт., Σ ${ms(ltTotal)}` + (lts.length ? `, макс. ${ms(max(lts.map(l => l.dur)))}` : '') + (art.length ? ` · искусственных: ${art.length} (${ms(max(art.map(l => l.dur)))})` : '') + (own.length ? ` · задач инструмента: ${own.length} (не учитываются)` : ''), 'минимум', lts.length === 0 ? 'Good' : ltTotal <= 250 ? 'Needs work' : 'Poor', 'PerformanceObserver: longtask'),
      R(1, 'jank', 'Scroll jank', f && !f.error ? `${pct(f.droppedShare)} пропущенных кадров (> 25 мс) · > 16,7 мс: ${pct(f.overShare)} · худший кадр ${ms(f.worst)}` : '—', '≈ 0', f && !f.error ? lvl(f.droppedShare, 0.01, 0.05) : 'n/a', 'rAF-тайминги кадров при прокрутке'),
      R(2, 'il', 'Input latency', D.input.length ? `p75 ${ms(p75(D.input))} · макс. ${ms(max(D.input))} · n=${D.input.length}` : 'нет данных', '≤ 100 мс', lvl(p75(D.input), 100, 300), 'pointerdown/keydown → rAF'),
      R(2, 'click', 'Click response time', D.click.length ? `p75 ${ms(p75(D.click))} · макс. ${ms(max(D.click))} · n=${D.click.length}` : 'нет данных', '≤ 100 мс', lvl(p75(D.click), 100, 300), 'click → изменение DOM → rAF'),
      R(2, 'hover', 'Hover response time', D.hover.length ? `p75 ${ms(p75(D.hover))} · макс. ${ms(max(D.hover))} · n=${D.hover.length}` : 'наведите мышь на кнопки/карточки', '≤ 50 мс', lvl(p75(D.hover), 50, 100), 'pointerover → rAF'),
      R(2, 'anim', 'Animation duration consistency', aa.total ? `${pct(aa.share)} (${aa.ok}/${aa.total}; длительности: ${aa.distinct.join(', ')} мс)` : 'анимаций нет', '100 %', aa.share == null ? 'n/a' : lvl(aa.share, 1, 0.8, false), 'DOM-аудит getComputedStyle + getAnimations()'),
      R(2, 'gest', 'Gesture recognition accuracy', g.total ? `${pct(g.ok / g.total)} (${g.ok}/${g.total})` : 'пройдите тест жестов', '≈ 100 %', g.total ? lvl(g.ok / g.total, 0.95, 0.8, false) : 'n/a', 'Pointer Events, эмуляция тача DevTools'),
      R(2, 'dtap', 'Double-tap zoom prevention', `viewport: ${dt.deviceWidth ? 'device-width' : 'нет'}${dt.blocksZoom ? ', зум запрещён' : ''}; touch-action у ${dt.covered}/${dt.total} интерактивных`, 'обязательно', dtStatus, 'meta viewport + getComputedStyle(touch-action)'),
      R(3, 'bundle', 'Bundle size', b.js.decoded ? `JS ${kb(b.js.decoded)} · CSS ${kb(b.css.decoded)}; по сети ${kb(b.js.encoded + b.css.encoded)}${b.gzip ? ' (gzip)' : b.gzip === false ? ' (без сжатия)' : ''}` : 'нажмите «Аудит»', 'бюджет JS ≤ 170 КБ', b.js.decoded ? lvl(b.js.encoded / 1024, 170, 350) : 'n/a', 'Resource Timing + measure/bundle_report.py'),
      R(3, 'dom', 'DOM size', `${ds.nodes} узлов`, '≤ 1500', lvl(ds.nodes, 1500, 3000), 'обход document.documentElement'),
      R(3, 'depth', 'DOM depth', `${ds.depth} (${ds.deepest})`, '≤ 32', lvl(ds.depth, 32, 48), 'обход дерева'),
      R(3, 'spec', 'CSS specificity max', `${sp.max.join('-')} «${sp.maxSel}»; выше 0-1-0: ${pct(sp.share)}`, '≤ 0-1-0', cmp(sp.max, [0, 1, 0]) <= 0 ? 'Good' : cmp(sp.max, [0, 2, 0]) <= 0 ? 'Needs work' : 'Poor', 'разбор document.styleSheets'),
      R(3, 'unused', 'Unused CSS rate', `${pct(css.cumShare)} за сеанс (${css.pages} стр.); на одной странице ${pct(css.share)}`, '≤ 20 %', lvl(css.cumShare, 0.2, 0.4), 'Coverage (DevTools) + querySelector-аудит'),
      R(3, 'mem', 'Memory footprint', mem ? `${f1(mem.last)} МБ (мин. ${f1(mem.min)}, макс. ${f1(mem.max)}), тренд ${mem.slope >= 0 ? '+' : ''}${mem.slope.toFixed(2).replace('.', ',')} МБ/мин, сэмплов ${mem.n}` : 'performance.memory недоступен', 'без роста', mStatus, 'performance.memory, сэмпл каждые 5 с'),
      R(3, 'rr', 'Repaint and reflow count', `обновлений #app: ${D.renders}, из них полных перерисовок: ${D.fullRenders}; изменено узлов за обновление: медиана ${median(D.mutated) ?? '—'}`, 'минимум', D.renders < 2 ? 'n/a' : D.fullRenders === 0 ? 'Good' : 'Needs work', 'MutationObserver + DevTools Rendering / Performance')
    ];
  }

  function enabled() {
    return new URLSearchParams(location.search).get('perf') === '1';
  }
  let root, open = false, busy = false, timer = null;
  const CSS_PANEL = `
    :host{all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483000;font:13px/20px "Segoe UI",Roboto,Arial,sans-serif;color:#15191e}
    .tg{height:40px;padding:0 16px;border:0;background:#15191e;color:#fff;font:600 13px/40px inherit;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25)}
    .pn{position:fixed;top:16px;right:16px;bottom:64px;width:min(640px,calc(100vw - 32px));overflow:auto;background:#fff;box-shadow:0 8px 32px rgba(0,0,0,.3);padding:16px;box-sizing:border-box}
    h2{margin:0 0 8px;font:700 16px/24px inherit}
    h3{margin:16px 0 4px;font:700 13px/20px inherit;text-transform:uppercase;letter-spacing:.05em;color:#646b73}
    table{width:100%;border-collapse:collapse}
    td,th{padding:4px 8px 4px 0;border-bottom:1px solid #e3e0d8;vertical-align:top;text-align:left}
    th{font-weight:600;color:#646b73;font-size:12px}
    td.v{font-variant-numeric:tabular-nums}
    .s{font-weight:700;white-space:nowrap}.Good{color:#23824f}.Needs{color:#b86e00}.Poor{color:#c0392b}.na{color:#9a9fa6}
    .bar{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}
    button.b{height:32px;padding:0 12px;border:1px solid #15191e;background:#fff;font:600 12px/30px inherit;cursor:pointer}
    button.b:hover{background:#f0eee8}button.b.p{background:#15191e;color:#fff}button.b:disabled{opacity:.4;cursor:wait}
    .note{color:#646b73;font-size:12px}
    .zone{position:relative;height:180px;margin-top:8px;background:repeating-linear-gradient(135deg,#f5f4f0 0 8px,#efede8 8px 16px);border:1px dashed #b8b4ab;touch-action:none;user-select:none}
    .zone b{position:absolute;left:12px;top:8px}
    .chip{position:absolute;left:24px;bottom:24px;width:40px;height:40px;border-radius:50%;background:#f05a28;touch-action:none;cursor:grab}
    .target{position:absolute;right:24px;bottom:16px;width:64px;height:56px;border:2px solid #23824f}
    @media (max-width:520px){.s{white-space:normal}td,th{font-size:12px}}
    pre{white-space:pre-wrap;font:11px/16px ui-monospace,Consolas,monospace;background:#f5f4f0;padding:8px;margin:4px 0 0}`;
  function mountPanel() {
    host = document.createElement('div');
    host.id = 'perf-host';
    document.body.appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS_PANEL}</style><div class="pn" hidden></div><button class="tg" type="button">Метрики ЛР7</button>`;
    root.querySelector('.tg').addEventListener('click', () => { open = !open; draw(); });
    root.addEventListener('click', onPanelClick);
    root.addEventListener('pointerdown', onZoneDown);
    window.PerfLab = api;
  }
  // перерисовка панели: и её JS, и следующий кадр (макет и отрисовка большой таблицы панели) — работа инструмента
  function draw() { const a = now(); tool(drawPanel); requestAnimationFrame(() => setTimeout(() => D.toolSpans.push([a, now()]), 0)); }
  function drawPanel() {
    const pn = root.querySelector('.pn');
    pn.hidden = !open;
    clearInterval(timer);
    if (!open) return;
    timer = setInterval(() => { if (!busy) draw(); }, 2000);
    const rs = rows();
    const tbl = g => `<table><tr><th>Метрика</th><th>Значение</th><th>Порог</th><th>Статус</th></tr>${rs.filter(r => r.grp === g).map(r =>
      `<tr title="${r.tool}"><td>${r.name}</td><td class="v">${r.value}</td><td>${r.thr}</td><td class="s ${r.status === 'n/a' ? 'na' : r.status.split(' ')[0]}">${r.status}</td></tr>`).join('')}</table>`;
    const aa = D.animAudit, sp = D.spec, dt = D.dtap;
    pn.innerHTML = `<h2>Метрики UI — ЛР7</h2><p class="note">Страница: ${location.hash || '#'} · ${navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] || ''} · ${innerWidth}×${innerHeight}</p>
      <div class="bar">
        <button class="b p" data-a="scroll">Тест прокрутки 4 с (FPS, jank)</button>
        <button class="b" data-a="anim">FPS анимации карточек</button>
        <button class="b" data-a="long">Длинная задача ~300 мс</button>
        <button class="b" data-a="audit">Аудит DOM/CSS/анимаций</button>
        <button class="b" data-a="tour">Сценарий: проход по функциям (~1 мин)</button>
      </div>
      <h3>Группа 1. Рендеринг и отклик</h3>${tbl(1)}
      ${D.longtasks.length ? `<p class="note">Длинные задачи (время · длительность · страница · чья · скрипт):</p><pre>${D.longtasks.slice(-8).map(l => `${(l.start / 1000).toFixed(1)} с · ${Math.round(l.dur)} мс · ${l.at || '#'} · ${{ app: 'приложение', tool: 'инструмент', artificial: 'искусственная' }[l.kind || classify(l)]}${l.src ? ' · ' + l.src : ''}`).join('\n')}</pre>` : ''}
      <h3>Группа 2. Интерактивность и ввод</h3>${tbl(2)}
      <div class="zone" data-zone><b>${gIdx >= 0 && gIdx < GESTURES.length ? `Жест ${gIdx + 1}/${GESTURES.length}: ${G_NAME[GESTURES[gIdx]]}` : 'Зона жестов (touch-action: none)'}</b><div class="target"></div><div class="chip" data-chip></div></div>
      <div class="bar"><button class="b" data-a="gest">Начать тест жестов (12 шт.)</button>${D.gest.log.length ? `<span class="note">Последние: ${D.gest.log.slice(-4).join(' · ')}</span>` : ''}</div>
      <h3>Группа 3. Ресурсная стоимость</h3>${tbl(3)}
      ${sp ? `<p class="note">Самые специфичные селекторы:</p><pre>${sp.top.join('\n')}</pre>` : ''}
      ${aa && aa.bad.length ? `<p class="note">Длительности вне токенов:</p><pre>${aa.bad.map(x => `${x.el} ${x.kind} ${x.ms} мс`).join('\n')}</pre>` : ''}
      ${dt && dt.sample.length ? `<p class="note">Без touch-action: ${dt.sample.join(', ')} …</p>` : ''}
      <div class="bar"><button class="b p" data-a="tsv">Копировать таблицу (для Word)</button><button class="b" data-a="csv">Скачать CSV</button><button class="b" data-a="json">Скачать JSON</button></div>
      <p class="note">Наведите курсор на строку, чтобы увидеть инструмент. Задержки ввода и INP копятся по мере работы со страницей: покликайте по меню, карточкам, кнопкам.</p>`;
  }
  async function onPanelClick(e) {
    if (D.lcpFrozenAt == null) D.lcpFrozenAt = now();
    const a = e.target.closest('[data-a]'); if (!a) return;
    const act = a.dataset.a;
    if (act === 'long') {
      D.longClicks.push(e.timeStamp);
      const t = now(); while (now() - t < 300) { /* занятый цикл */ }
      return setTimeout(draw, 100);
    }
    if (act === 'gest') { gIdx = 0; D.gest = { total: 0, ok: 0, log: [] }; return draw(); }
    if (act === 'tsv') { const t = toTable('\t'); try { await navigator.clipboard.writeText(t); a.textContent = 'Скопировано'; } catch { console.log(t); a.textContent = 'См. консоль'; } return; }
    if (act === 'csv') return save('lr7_metrics.csv', '﻿' + toTable(';'), 'text/csv');
    if (act === 'json') return save('lr7_metrics.json', JSON.stringify(api.report(), null, 2), 'application/json');
    busy = true; root.querySelectorAll('button.b').forEach(b => (b.disabled = true));
    if (act === 'scroll') { root.querySelector('.pn').hidden = true; D.fps = await mark(scrollTest); }
    if (act === 'anim') { root.querySelector('.pn').hidden = true; D.anim = await mark(animTest); }
    if (act === 'audit') { tool(() => { D.animAudit = animAudit(); D.dtap = doubleTap(); D.spec = specAudit(); D.css = cssPass(); }); D.bundle = await bundleAudit(); }
    if (act === 'tour') { root.querySelector('.pn').hidden = true; await mark(tour); }
    busy = false; draw();
  }
  // Сценарий: полный проход по функциям системы — все разделы и их состояния (ошибки, календарь, отчёт,
  // назначение ресурсов). Нужен для оценки памяти и для Unused CSS: стили состояния применяются только в нём.
  const sleep = t => new Promise(r => setTimeout(r, t));
  async function waitFor(sel, t = 2500) { const t0 = now(); while (now() - t0 < t) { const el = document.querySelector(sel); if (el) return el; await sleep(50); } return null; }
  async function press(sel) {
    const el = await waitFor(sel);
    if (!el || el.disabled || el.classList.contains('disabled')) return false;
    el.click(); await sleep(450); return true;
  }
  async function visit(h) { location.hash = h; await sleep(700); }
  async function walkthrough() {
    await visit('#list'); await press('[data-act=toggle_active]'); await press('[data-act=toggle_active]');
    if (await press('[data-act=trip_new]')) {
      await press('[data-act=trip_create]');
      await press('.calbtn[data-cal=dep]'); await press('#calPop [data-day="12"]'); await press('#calPop [data-cal-ok]');
      await press('[data-act=edit_cancel]');
    }
    await visit('#trip/107');
    if (await press('a[data-act=res_open]')) { await press('.pick[data-pick=driver]:not([disabled])'); await press('.pick[data-pick=vehicle]:not([disabled])'); await press('a[data-act=res_cancel]'); }
    await visit('#stats'); await press('[data-act=stats_show]');
    await visit('#reports'); await press('[data-act=report_generate]'); await sleep(300);
    await visit('#refs'); if (await press('[data-act=driver_new]')) { await press('[data-act=driver_save]'); await press('[data-act=driver_cancel]'); }
    await visit('#users'); if (await press('[data-act=user_new]')) await press('[data-act=user_cancel]');
    await visit('#logs'); await press('[data-act=logs_next]');
    await visit('#profile'); await press('[data-act=password_save]');
    await visit('#list');
  }
  async function tour() {
    memSample();
    for (let k = 0; k < 3; k++) await walkthrough();
    memSample();
  }
  function onZoneDown(e) {
    const zone = e.target.closest('[data-zone]'); if (!zone || gIdx < 0 || gIdx >= GESTURES.length) return;
    e.preventDefault();
    const chip = root.querySelector('[data-chip]'), onChip = e.target === chip, p0 = { x: e.clientX, y: e.clientY }, t0 = e.timeStamp;
    const zr = zone.getBoundingClientRect();
    const move = ev => { if (onChip) { chip.style.left = (ev.clientX - zr.left - 20) + 'px'; chip.style.top = (ev.clientY - zr.top - 20) + 'px'; chip.style.bottom = 'auto'; } };
    const up = ev => {
      removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true);
      const tr = root.querySelector('.target').getBoundingClientRect();
      const inT = ev.clientX >= tr.left && ev.clientX <= tr.right && ev.clientY >= tr.top && ev.clientY <= tr.bottom;
      const got = ev.type === 'pointercancel' ? 'cancel' : recognize(p0, { x: ev.clientX, y: ev.clientY }, ev.timeStamp - t0, inT, onChip);
      const want = GESTURES[gIdx];
      D.gest.total++; if (got === want) D.gest.ok++;
      D.gest.log.push(`${G_NAME[want].split(' ')[0]}→${got}${got === want ? ' ✓' : ' ✗'}`);
      chip.style.cssText = '';
      gIdx++; draw();
    };
    addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
  }
  function toTable(sep) {
    const q = v => sep === ';' ? `"${String(v).replace(/"/g, '""')}"` : String(v).replace(/\s+/g, ' ');
    return [['Группа', 'Метрика', 'Значение', 'Порог', 'Статус', 'Инструмент', 'Рекомендация'], ...rows().map(r => [r.grp, r.name, r.value, r.thr, r.status, r.tool, r.rec])].map(r => r.map(q).join(sep)).join('\n');
  }
  function save(name, text, mime) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name;
    root.appendChild(a); a.click(); a.remove();
  }
  // Методы, которые вызывает measure/run_measurements.py.
  const api = {
    raw: D, rows, scrollTest: async () => (D.fps = await mark(scrollTest)), animTest: async () => (D.anim = await mark(animTest)),
    async audit() { tool(() => { D.animAudit = animAudit(); D.dtap = doubleTap(); D.spec = specAudit(); D.css = cssPass(); }); D.bundle = await bundleAudit(); return { anim: D.animAudit, dtap: D.dtap, spec: D.spec, css: D.css, dom: domStats(), bundle: D.bundle }; },
    longTask(msDur = 300) { const t = now(); while (now() - t < msDur) { /* busy */ } },
    gesture: (want, got) => { D.gest.total++; if (want === got) D.gest.ok++; },
    dom: domStats, recognize, specificity, memSample, ttiTbt, cls, inp,
    syntheticStart() { api._s = now(); }, syntheticEnd() { D.synthetic.push([api._s, now()]); },
    report() { return { url: location.href, ua: navigator.userAgent, viewport: [innerWidth, innerHeight], at: new Date().toISOString(), rows: rows(), memory: D.memory, longtasks: D.longtasks, shifts: D.shifts, renders: D.renders, fullRenders: D.fullRenders, fullAt: D.fullAt, mutated: D.mutated }; }
  };
  window.PerfLab = api;
})();
