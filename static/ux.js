// Модерируемый UX-тест. Панель в Shadow DOM, сессия сохраняется после каждой попытки.
(function () {
  'use strict';
  if (window.__ux) return;
  window.__ux = true;

  const KEY = 'ux_state_v1';
  const NOV = { from: '2026-11-01', to: '2026-11-30' };

  // Сценарии
  const S2_SPECS = [
    { origin: 'Уфа', destination: 'Пермь', cargo: 'Трубы', mass: 10, dep: '2026-12-05T08:00', arr: '2026-12-05T18:00',
      text: 'Уфа → Пермь, груз «Трубы», 10 т. Отправление — 5 декабря 2026 г. в 08:00, прибытие — в тот же день в 18:00.' },
    { origin: 'Казань', destination: 'Москва', cargo: 'Бумага', mass: 7, dep: '2026-12-08T09:00', arr: '2026-12-08T21:00',
      text: 'Казань → Москва, груз «Бумага», 7 т. Отправление — 8 декабря 2026 г. в 09:00, прибытие — в тот же день в 21:00.' },
    { origin: 'Уфа', destination: 'Екатеринбург', cargo: 'Кирпич', mass: 18, dep: '2026-12-10T06:00', arr: '2026-12-10T16:00',
      text: 'Уфа → Екатеринбург, груз «Кирпич», 18 т. Отправление — 10 декабря 2026 г. в 06:00, прибытие — в тот же день в 16:00.' }
  ];
  const s2 = (n) => ({
    code: 'S2', attempt: n, title: 'Новая перевозка', limit: 360, pages: ['list', 'card', 'resources'], spec: S2_SPECS[n - 1],
    text: `Оформите новую перевозку: ${S2_SPECS[n - 1].text} Затем назначьте на неё свободного водителя и подходящий транспорт.`
  });
  const PLAN = [
    { code: 'S1', attempt: 1, title: 'Поиск перевозки', limit: 180, pages: ['list', 'card'], target: 108,
      text: 'Клиент спрашивает о перевозке зерна из Оренбурга. Найдите эту перевозку и откройте её карточку.' },
    s2(1),
    { code: 'S3', attempt: 1, title: 'Статус рейса', limit: 180, pages: ['list', 'card'], target: 104,
      text: 'Водитель сообщил, что рейс № 104 (Уфа → Казань) доставлен. Отметьте это в системе.' },
    s2(2),
    { code: 'S4', attempt: 1, title: 'Статистика', limit: 240, pages: ['list', 'stats', 'reports', 'report'], answer: true,
      text: 'Руководитель спрашивает: сколько перевозок было выполнено за ноябрь 2026 года? Найдите ответ в системе и введите число ниже.' },
    s2(3),
    { code: 'S5', attempt: 1, title: 'Отчёт', limit: 300, pages: ['list', 'reports', 'report'],
      text: 'Подготовьте отчёт о перевозках за ноябрь 2026 года с показателями «Выполненные рейсы» и «Рейсы с задержкой» (общее количество перевозок не нужно) и сохраните его в файл.' }
  ];

  // Анкета
  const SUS = [
    'Думаю, что я хотел(а) бы пользоваться этой системой регулярно.',
    'Система показалась мне излишне сложной.',
    'Системой просто пользоваться.',
    'Думаю, мне понадобилась бы помощь специалиста, чтобы пользоваться этой системой.',
    'Функции системы хорошо объединены между собой.',
    'В системе слишком много несогласованности.',
    'Думаю, большинство людей очень быстро научатся пользоваться этой системой.',
    'Система показалась мне очень неудобной.',
    'Я чувствовал(а) себя уверенно, пользуясь системой.',
    'Мне пришлось многому научиться, прежде чем начать работать с системой.'
  ];
  const UMUX = ['Возможности системы соответствуют задачам логиста.', 'Системой легко пользоваться.'];
  const LIKERT = ['Статусы рейсов и их обозначения понятны.', 'Вводить даты и время удобно.', 'Назначать водителя и транспорт удобно.'];

  let S = load() || { mode: 'mod' };
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(S)); } catch {} };
  function load() { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch { return null; } }
  const cur = () => S.cur;
  const now = () => Date.now();

  const host = document.createElement('div');
  host.id = 'uxRoot';
  const root = host.attachShadow({ mode: 'open' });
  document.body.appendChild(host);
  const pageStyle = document.createElement('style');
  pageStyle.textContent = 'body.ux-task{padding-bottom:var(--ux-bar,180px)}';
  document.head.appendChild(pageStyle);

  const CSS = `
  :host{all:initial;font:400 14px/22px var(--font,system-ui,sans-serif);color:#15191e}
  *{box-sizing:border-box}
  button,input,textarea{font:inherit;color:inherit;margin:0}
  .ov{position:fixed;inset:0;z-index:2147483000;background:rgba(21,25,30,.62);display:grid;place-items:start center;overflow:auto;padding:48px 16px}
  .dlg{background:#f5f4f0;width:min(760px,100%);padding:32px;box-shadow:inset 0 4px #f05a28,0 24px 64px rgba(0,0,0,.35)}
  .dlg.wide{width:min(980px,100%)}
  h2{font:700 28px/36px var(--font,system-ui);margin:0 0 8px;letter-spacing:-.02em}
  h3{font:700 18px/28px var(--font,system-ui);margin:24px 0 8px}
  p{margin:0 0 12px}
  .muted{color:#646b73}
  .kick{font:600 12px/16px var(--font,system-ui);letter-spacing:.08em;text-transform:uppercase;color:#f05a28;margin-bottom:8px}
  .task{font-size:18px;line-height:28px;margin:16px 0 24px;padding:16px 20px;background:#fff;box-shadow:inset 4px 0 #15191e}
  .btn{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:8px 20px;border:2px solid #15191e;background:#fff;cursor:pointer;font-weight:600;text-decoration:none;color:#15191e}
  .btn.pri{background:#15191e;color:#fff}
  .btn.acc{background:#f05a28;border-color:#f05a28;color:#fff}
  .btn:disabled{opacity:.4;cursor:default}
  .btn.sm{min-height:32px;padding:4px 12px;font-size:13px}
  .btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
  label.f{display:grid;gap:4px;font-weight:600}
  input[type=text],textarea{border:2px solid #b8b4ab;background:#fff;padding:8px 10px;min-height:40px;width:100%}
  input:focus-visible,textarea:focus-visible,.btn:focus-visible,.sc button:focus-visible{outline:3px solid #f05a28;outline-offset:2px}
  .grid2{display:grid;grid-template-columns:1fr auto;gap:16px;align-items:end}
  .chk{display:flex;gap:8px;align-items:center;margin-top:12px}
  table{border-collapse:collapse;width:100%;background:#fff;font-size:13px}
  th,td{padding:6px 8px;border-bottom:1px solid #d7d4cc;text-align:left}
  th{font-weight:600;color:#646b73}
  .sc{display:flex;flex-wrap:wrap;gap:6px}
  .sc button{min-width:44px;height:44px;border:2px solid #b8b4ab;background:#fff;cursor:pointer;font-weight:700}
  .sc button.on{background:#15191e;border-color:#15191e;color:#fff}
  .scw{display:inline-grid;gap:4px}
  .ends{display:flex;justify-content:space-between;gap:24px;color:#646b73;font-size:12px}
  .q{padding:12px 0;border-bottom:1px solid #d7d4cc}
  .q.miss{box-shadow:inset 4px 0 #c0392b;padding-left:12px}
  .q b{display:block;margin-bottom:8px;font-weight:600}
  .bar{position:fixed;left:0;right:0;bottom:0;z-index:2147483000;background:#15191e;color:#fff;box-shadow:inset 0 4px #f05a28}
  .bar .in{max-width:1200px;margin:0 auto;padding:16px;display:grid;grid-template-columns:1fr auto;gap:8px 24px;align-items:center}
  .bar .t{font:600 12px/16px var(--font,system-ui);letter-spacing:.06em;text-transform:uppercase;color:#f8a585}
  .bar .x{font-size:16px;line-height:24px;max-width:820px}
  .bar .btn{border-color:#fff}
  .bar .btn.ghost{background:transparent;color:#fff}
  .bar .act{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
  .bar input{width:120px;color:#15191e}
  .mod{grid-column:1/-1;display:flex;gap:8px;align-items:center;font-size:12px;color:#a9b0b8;flex-wrap:wrap}
  .mod button{background:transparent;border:1px solid #646b73;color:#a9b0b8;padding:2px 10px;cursor:pointer;font-size:12px}
  .mod button:hover{color:#fff;border-color:#fff}
  .pill{position:fixed;right:16px;bottom:16px;z-index:2147483000;background:#15191e;color:#fff;border:0;padding:10px 16px;cursor:pointer;font-weight:600;box-shadow:inset 0 -3px #f05a28}
  .note{background:#fff;padding:12px 16px;box-shadow:inset 4px 0 #f05a28;margin:12px 0}
  .ok{color:#23824f;font-weight:600}.bad{color:#c0392b;font-weight:600}
  ol,ul{margin:0 0 12px;padding-left:20px}
  `;

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = s => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'.]/g, '').replace(/^г\s+/, '').replace(/\s+/g, ' ').trim();
  const user = () => (typeof ui !== 'undefined' ? ui.user : null);
  const canRun = () => ['admin', 'logist'].includes(user()?.role);

  function ev(type, detail) {
    const c = cur(); if (!c) return;
    c.events.push({ t: now() - c.t0, type, detail: detail == null ? '' : String(detail).slice(0, 160) });
    save();
  }
  function addError(reason) {
    const c = cur(); if (!c || S.mode !== 'task') return;
    c.errors++; c.error_list.push(reason); ev('error', reason);
  }
  function describe(el) {
    if (!el || !el.tagName) return '?';
    const a = el.dataset || {};
    const key = a.act || a.nav || a.f || a.s || a.pick || a.day || (el.getAttribute('href')) || (typeof el.className === 'string' && el.className.split(' ')[0]) || '';
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return `${el.tagName.toLowerCase()}${key ? '[' + key + ']' : ''}${txt ? ' «' + txt + '»' : ''}`;
  }
  const pageOf = h => { const p = String(h || '').replace(/^#/, '').split('/'); return p[0] === 'trip' ? (p[2] === 'resources' ? 'resources' : 'card') : (p[0] || 'list'); };

  // Перехват событий приложения
  const origLog = Logger.log;
  Logger.log = function (action, opt = {}) {
    try { onApp(action, opt || {}); } catch (e) { console.warn('ux', e); }
    return origLog.apply(this, arguments);
  };
  function onApp(action, opt) {
    const c = cur(); if (!c || S.mode !== 'task') return;
    const sc = PLAN[S.idx];
    const ex = opt.extra || {};
    if (action !== 'field_change') ev('app', `${action}${opt.id != null && opt.id !== '' ? ' ' + opt.id : ''}${opt.outcome === 'failure' ? ' FAIL' : ''}`);
    if (opt.outcome === 'failure') addError(`${action}${ex.fields ? ':' + ex.fields : ex.error ? ':' + ex.error : ''}`);
    switch (action) {
      case 'page_open':
        if (!sc.pages.includes(pageOf(opt.id))) addError('wrong_section:' + pageOf(opt.id));
        break;
      case 'card_open':
        if (sc.target && +opt.id !== sc.target) addError('wrong_card:' + opt.id);
        break;
      case 'search_submit': {
        const q = (opt.changes?.query?.new) ?? '';
        setTimeout(() => {
          const cards = [...document.querySelectorAll('#app .gallery .card')];
          const n = cards.length;
          const hit = sc.target ? cards.some(k => k.querySelector(`[data-id="${sc.target}"]`)) : n > 0;
          c.searches++; if (!n) c.zero_searches++; if (n && hit) c.search_successes++;
          ev('search', `«${q}» → ${n}${sc.target ? (hit ? ' (цель найдена)' : ' (цели нет)') : ''}`);
          if (!n) addError('search_zero:' + q);
          save();
        }, 0);
        break;
      }
      case 'filter_active': c.active_filter_used++; break;
      case 'filter_status': c.status_filter_used++; break;
      case 'calendar_open': c.calendar_used++; break;
      case 'field_change':
        if (/^(dep|arr|st_from|st_to|rep_from|rep_to)$/.test(opt.id)) {
          if (ex.method === 'calendar') ev('date', opt.id + ' календарь'); else { c.dates_typed++; ev('date', opt.id + ' вручную'); }
        } else ev('input', opt.id);
        break;
      case 'edit_cancel':
        if (!ex.reason && typeof ui !== 'undefined' && ui.mode === 'edit') { c.backtracks++; ev('backtrack', 'edit_cancel'); }
        break;
      case 'trip_create_start': c.funnel_form = 1; break;
      case 'report_save': {
        const r = ui.rep.result;
        c.saves.push({ from: r.from, to: r.to, ind: { ...r.ind } });
        break;
      }
    }
    save();
  }

  const origFetch = window.fetch.bind(window);
  window.fetch = async function (input, init = {}) {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();
    const res = await origFetch(input, init);
    try {
      const c = cur();
      if (c && S.mode === 'task' && !/^\/api\/(log|ux)/.test(url)) {
        const path = url.split('?')[0];
        if (res.status >= 400 && res.status !== 401) { addError(`api_${res.status}:${method} ${path}`); }
        else if (res.ok) {
          const sc = PLAN[S.idx];
          if (method !== 'GET') c.dirty = true;
          if (method === 'POST' && path === '/api/trips') {
            res.clone().json().then(t => { c.created.push(t.id); c.funnel_created = 1; ev('app', 'trip_created ' + t.id); save(); }).catch(() => {});
          }
          let m;
          if (method === 'POST' && (m = /^\/api\/trips\/(\d+)\/status$/.exec(path))) {
            const st = JSON.parse(init.body || '{}').status;
            ev('app', `status_change ${m[1]} → ${st}`);
            if (!(sc.code === 'S3' && +m[1] === 104 && st === 'done')) addError(`wrong_status:${m[1]}→${st}`);
          }
          if (method === 'POST' && (m = /^\/api\/trips\/(\d+)\/assign$/.exec(path))) {
            ev('app', 'assign ' + m[1]);
            if (sc.code === 'S2' && c.created.includes(+m[1])) c.funnel_assigned = 1;
            else addError('unneeded_assign:' + m[1]);
          }
          if (method === 'DELETE' && /^\/api\/trips\/\d+$/.test(path)) addError('trip_deleted:' + path.split('/').pop());
          if (method === 'GET' && path === '/api/stats') {
            res.clone().json().then(d => { ev('app', `stats ${d.from}..${d.to} total=${d.total}`); c.stats_views.push({ from: d.from, to: d.to }); if (!d.total) addError('stats_empty'); save(); }).catch(() => {});
          }
          if (method === 'GET' && path === '/api/report') {
            const q = new URLSearchParams(url.split('?')[1] || '');
            c.reports.push({ from: q.get('from'), to: q.get('to'), ind: q.get('ind') }); save();
          }
        }
      }
    } catch (e) { console.warn('ux', e); }
    return res;
  };

  /* клики и ложные клики (pointerdown ловит и нажатия на недоступные кнопки) */
  const INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,option,[data-act],[data-pick],[data-demo],[data-nav],[data-day],[data-mon],[data-cal],[data-cal-ok],[data-cal-x],[role=button],.pickrow';
  document.addEventListener('pointerdown', e => {
    const c = cur(); if (!c || S.mode !== 'task' || e.button !== 0) return;
    if (e.composedPath().includes(host)) return;
    if (e.clientX >= document.documentElement.clientWidth) return;
    const t = e.target instanceof Element ? e.target : e.target.parentElement;
    c.clicks++;
    const inter = t && t.closest(INTERACTIVE);
    const dis = t && t.closest('button:disabled,.btn.disabled,input:disabled,select:disabled,textarea:disabled,.pick.busy');
    if (!inter || dis) { c.misclicks++; ev('misclick', describe(dis || t)); } else ev('click', describe(inter));
    save();
  }, true);

  window.addEventListener('hashchange', () => {
    const c = cur(); if (!c || S.mode !== 'task') return;
    const h = location.hash || '#list';
    c.navigations++;
    const st = c.stack;
    // возврат на предыдущий экран без сохранения чего-либо — откат после неверного шага;
    // переход «назначение ресурсов → карточка» после сохранения — это движение вперёд
    if (st.length >= 2 && st[st.length - 2] === h && !c.dirty) { st.pop(); c.backtracks++; ev('backtrack', h); }
    else st.push(h);
    c.dirty = false;
    ev('nav', h);
    save();
  });

  document.addEventListener('keydown', e => {
    if (!e.altKey || !e.shiftKey) return;
    const k = e.code;
    if (k === 'KeyH' && S.mode === 'task') { e.preventDefault(); assist(); }
    else if (k === 'KeyE' && S.mode === 'task') { e.preventDefault(); manualError(); }
    else if (k === 'KeyM') { e.preventDefault(); if (S.session && !confirm('Прервать сессию и открыть панель исследователя? Собранные попытки сохранятся.')) return; abortSession(); }
  }, true);

  function tripMatches(t, spec) {
    const bad = [];
    if (norm(t.origin) !== norm(spec.origin)) bad.push('origin');
    if (norm(t.destination) !== norm(spec.destination)) bad.push('destination');
    if (norm(t.cargo) !== norm(spec.cargo)) bad.push('cargo');
    if (Math.abs(+t.mass_t - spec.mass) > 1e-6) bad.push('mass');
    if (t.dep !== spec.dep) bad.push('dep');
    if (t.arr !== spec.arr) bad.push('arr');
    return bad;
  }
  const s5ok = x => x.from === NOV.from && x.to === NOV.to;
  const s5ind = ind => !!ind.done && !!ind.delay && !ind.count;

  /** Автоматическая проверка: true — задание выполнено (вызывается часто, только по состоянию клиента) */
  function autoCheck() {
    const sc = PLAN[S.idx], c = cur();
    if (typeof ui === 'undefined' || !c) return false;
    if (sc.code === 'S1') return ui.page === 'card' && ui.trip?.id === 108;
    if (sc.code === 'S3') return ui.page === 'card' && ui.trip?.id === 104 && ui.trip.status === 'done';
    if (sc.code === 'S2') return ui.page === 'card' && ui.mode === 'view' && ui.trip && c.created.includes(ui.trip.id)
      && !!ui.trip.driver_id && !!ui.trip.vehicle_id && !tripMatches(ui.trip, sc.spec).length;
    if (sc.code === 'S5') return c.saves.some(x => s5ok(x) && s5ind(x.ind));
    return false;
  }
  async function judge(reason) {
    const sc = PLAN[S.idx], c = cur();
    if (autoCheck()) return { result: 'success', note: '' };
    if (sc.code === 'S2') {
      let best = null;
      for (const id of c.created) {
        try {
          const t = await api('GET', `/api/trips/${id}`);
          const bad = tripMatches(t, sc.spec), assigned = !!(t.driver_id && t.vehicle_id);
          const sc_ = !bad.length && assigned ? 3 : (assigned && bad.length <= 2) || (!bad.length && !assigned) ? 2 : 1;
          if (!best || sc_ > best.s) best = { s: sc_, note: `рейс ${id}: ${bad.length ? 'расхождения ' + bad.join(',') : 'данные верны'}; ${assigned ? 'ресурсы назначены' : 'ресурсы не назначены'}` };
        } catch {}
      }
      if (best && best.s === 3) return { result: 'success', note: best.note };
      if (best && best.s === 2) return { result: 'partial', note: best.note };
      return { result: reason === 'done' ? 'fail' : reason, note: best ? best.note : 'рейс не создан' };
    }
    if (sc.code === 'S3') {
      try { const t = await api('GET', '/api/trips/104'); if (t.status === 'done') return { result: 'success', note: '' }; return { result: reason === 'done' ? 'fail' : reason, note: 'статус ' + t.status }; } catch {}
    }
    if (sc.code === 'S5') {
      const half = c.saves.some(x => s5ok(x) || s5ind(x.ind))
        || c.reports.some(x => x.from === NOV.from && x.to === NOV.to && x.ind === 'done,delay');
      if (half) return { result: 'partial', note: 'отчёт сформирован, но не сохранён или с неверными параметрами' };
    }
    return { result: reason === 'done' ? 'fail' : reason, note: '' };
  }
  const SCORE = { success: 1, partial: 0.5, fail: 0, abandon: 0, timeout: 0 };

  // Ход сессии
  async function startSession(code, pilot) {
    if (!canRun()) return alert('Войдите под логистом (petrov / logist123) или администратором.');
    try { await api('POST', '/api/ux/reset', { respondent: code }); } catch (e) { return alert('Не удалось сбросить данные: ' + e.message); }
    S = {
      mode: 'intro', idx: 0, cur: null,
      session: { id: 's-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 6), respondent: code, pilot: !!pilot,
        started_at: new Date().toISOString(), finished_at: null, login: user().login, ua: navigator.userAgent,
        viewport: `${innerWidth}x${innerHeight}`, plan: PLAN.map(p => `${p.code}#${p.attempt}`), attempts: [], survey: null }
    };
    resetApp();
    save(); draw(); push();
  }
  function resetApp() {
    if (typeof ui === 'undefined') return;
    const keep = { user: ui.user, meta: ui.meta };
    Object.assign(ui, freshUi(), keep);
    ui.page = '';
    window.scrollTo(0, 0);
    go('#list');
  }
  /** Каждое задание начинается с одной точки — списка перевозок без поиска и фильтров */
  function toList() {
    if (typeof ui === 'undefined') return;
    Object.assign(ui, { query: '', statusSel: 'all', applied: { q: '', status: 'all' }, mode: 'view', draft: null, msg: null, sideMsg: null, errors: {} });
    window.scrollTo(0, 0);
    go('#list');
  }
  function startAttempt() {
    const sc = PLAN[S.idx];
    S.cur = {
      order: S.idx + 1, scenario: sc.code, attempt: sc.attempt, title: sc.title, limit_s: sc.limit,
      started_at: new Date().toISOString(), t0: now(), result: null, score: null, time_s: null,
      clicks: 0, misclicks: 0, errors: 0, backtracks: 0, navigations: 0, assists: 0, seq: null,
      calendar_used: 0, dates_typed: 0, searches: 0, zero_searches: 0, search_successes: 0,
      active_filter_used: 0, status_filter_used: 0,
      funnel_form: 0, funnel_created: 0, funnel_assigned: 0,
      answer: '', correct: '', note: '', error_list: [], events: [],
      stack: [location.hash || '#list'], created: [], saves: [], reports: [], stats_views: []
    };
    S.mode = 'task';
    ev('start', location.hash || '#list');
    save(); draw(); tick();
  }
  let ticking = null, finishing = false;
  function tick() {
    clearInterval(ticking);
    if (S.mode !== 'task') return;
    ticking = setInterval(() => {
      if (S.mode !== 'task' || finishing) return clearInterval(ticking);
      const c = cur();
      if (autoCheck()) return finish('success', true);
      if (now() - c.t0 > PLAN[S.idx].limit * 1000) finish('timeout');
    }, 250);
  }
  async function finish(reason, auto) {
    if (finishing || S.mode !== 'task') return;
    finishing = true;
    const c = cur(), end = now();
    clearInterval(ticking);
    try {
      let verdict;
      if (auto) verdict = { result: 'success', note: '' };
      else if (reason === 'abandon') verdict = { result: 'abandon', note: (await judge('abandon')).note };
      else if (PLAN[S.idx].answer && reason === 'done') {
        let correct = null;
        try { correct = (await api('GET', `/api/stats?from=${NOV.from}&to=${NOV.to}`)).by_status.done; } catch {}
        c.correct = correct == null ? '' : correct;
        const n = parseInt(String(c.answer).replace(/\D+/g, ''), 10);
        verdict = { result: n === correct ? 'success' : 'fail', note: `ответ ${c.answer}, верно ${correct}` };
        if (verdict.result === 'fail') addError('wrong_answer:' + c.answer);
      } else verdict = await judge(reason);
      c.result = verdict.result; c.note = verdict.note;
      c.score = SCORE[c.result];
      c.time_s = Math.round((end - c.t0) / 100) / 10;
      ev('end', `${c.result}${verdict.note ? ' · ' + verdict.note : ''}`);
      S.mode = auto ? 'seq-wait' : 'seq';
      save(); draw();
      if (auto) setTimeout(() => { S.mode = 'seq'; save(); draw(); }, 900);
    } finally { finishing = false; }
  }
  function setSeq(v) {
    const c = cur(); c.seq = v;
    const { stack, created, saves, reports, stats_views, t0, ...rec } = c;
    rec.created_ids = created.join(' ');
    S.session.attempts.push(rec);
    S.cur = null; S.idx++;
    S.mode = S.idx < PLAN.length ? 'brief' : 'survey';
    if (S.mode === 'brief') toList();
    save(); draw(); push();
  }
  function assist() { const c = cur(); if (!c) return; c.assists++; ev('assist', 'подсказка исследователя'); save(); flash('Подсказка учтена'); }
  function manualError() { const r = prompt('Ошибка (отметка исследователя): что произошло?', 'неверное действие'); if (r == null) return; addError('moderator:' + r); flash('Ошибка учтена'); }
  async function abortSession() {
    if (S.session) { S.session.aborted = true; S.session.finished_at = new Date().toISOString(); await push(); }
    S = { mode: 'mod' }; save(); draw(); document.body.classList.remove('ux-task');
  }
  async function push() {
    if (!S.session) return;
    try { await api('POST', '/api/ux/session', S.session); }
    catch (e) { console.warn('ux save', e); }
  }
  async function submitSurvey(sv) {
    S.session.survey = sv;
    S.session.finished_at = new Date().toISOString();
    S.mode = 'thanks';
    save(); draw(); await push();
  }

  // Отрисовка
  let flashTimer = null;
  function flash(t) { const el = root.querySelector('.flash'); if (el) { el.textContent = t; clearTimeout(flashTimer); flashTimer = setTimeout(() => (el.textContent = ''), 1500); } }
  const scale = (name, from, to, val, lo, hi) => `<div class="scw"><div class="sc" data-scale="${name}">${Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .map(n => `<button type="button" data-v="${n}" class="${val === n ? 'on' : ''}" aria-pressed="${val === n}">${n}</button>`).join('')}</div>`
    + (lo ? `<div class="ends"><span>${from} — ${lo}</span><span>${to} — ${hi}</span></div>` : '') + '</div>';

  let sessionsCache = null, sessLoading = false;
  async function loadSessions() { if (sessLoading) return; sessLoading = true; try { sessionsCache = await api('GET', '/api/ux/sessions'); } catch { sessionsCache = []; } sessLoading = false; if (S.mode === 'mod') draw(); }

  function draw() {
    document.body.classList.toggle('ux-task', S.mode === 'task' || S.mode === 'seq-wait');
    let html = `<style>${CSS}</style>`;
    const m = S.mode;
    if (m === 'mod' && !user()) html += `<button class="pill" data-a="mini">UX-тест: войдите под логистом — petrov / logist123</button>`;
    else if (m === 'mini') html += `<button class="pill" data-a="open">UX-тест · панель исследователя</button>`;
    else if (m === 'mod') html += modHtml();
    else if (m === 'intro') html += `<div class="ov"><div class="dlg"><div class="kick">Тестирование интерфейса</div><h2>Спасибо, что помогаете!</h2>
      <p>Мы проверяем <b>не вас, а интерфейс</b> системы «Грузоперевозки». Ошибиться здесь невозможно: любая трудность — ценная находка.</p>
      <ul><li>Вы — логист транспортной компании. Будет 7 коротких заданий, задание всегда видно внизу экрана.</li>
      <li>Пожалуйста, <b>рассуждайте вслух</b>: что ищете, что ожидаете увидеть, что смущает.</li>
      <li>Исследователь не подсказывает. Если задание не получается — нажмите «Не получается», это тоже результат.</li>
      <li>Когда считаете, что задание выполнено, нажмите «Готово». Иногда система сама поймёт, что всё сделано.</li>
      <li>После каждого задания — один вопрос о сложности, в конце — короткая анкета.</li></ul>
      <div class="btns"><button class="btn acc" data-a="go">Понятно, начать</button></div></div></div>`;
    else if (m === 'brief') {
      const sc = PLAN[S.idx];
      html += `<div class="ov"><div class="dlg"><div class="kick">Задание ${S.idx + 1} из ${PLAN.length}</div><h2>${esc(sc.title)}</h2>
        <div class="task">${esc(sc.text)}</div><p class="muted">Прочитайте задание. Время пойдёт после нажатия кнопки, текст останется внизу экрана.</p>
        <div class="btns"><button class="btn acc" data-a="start">Начать задание</button></div></div></div>`;
    }
    else if (m === 'task' || m === 'seq-wait') {
      const sc = PLAN[S.idx];
      html += `<div class="bar"><div class="in"><div><div class="t">Задание ${S.idx + 1} из ${PLAN.length} · ${esc(sc.title)}</div><div class="x">${esc(sc.text)}</div></div>
        <div class="act">${m === 'seq-wait' ? '<b>Задание завершено</b>' : sc.answer
          ? `<input type="text" inputmode="numeric" aria-label="Ваш ответ" placeholder="Ответ" data-in="answer" value="${esc(cur().answer)}"><button class="btn acc" data-a="done">Ответить</button><button class="btn ghost" data-a="giveup">Не получается</button>`
          : `<button class="btn acc" data-a="done">Готово</button><button class="btn ghost" data-a="giveup">Не получается</button>`}</div>
        <div class="mod">Исследователь: <button data-a="assist" title="Alt+Shift+H">+ подсказка</button><button data-a="err" title="Alt+Shift+E">+ ошибка</button><button data-a="abort" title="Alt+Shift+M">прервать сессию</button><span class="flash"></span></div></div></div>`;
    }
    else if (m === 'seq') {
      html += `<div class="ov"><div class="dlg"><div class="kick">Задание ${S.idx + 1} из ${PLAN.length} завершено</div><h2>Насколько легко или сложно было выполнить это задание?</h2>
        <p class="muted">Оцените по шкале от 1 до 7.</p>${scale('seq', 1, 7, null, 'очень сложно', 'очень легко')}</div></div>`;
    }
    else if (m === 'survey') html += surveyHtml();
    else if (m === 'thanks') html += `<div class="ov"><div class="dlg"><div class="kick">Готово</div><h2>Спасибо!</h2><p>Тест завершён, ответы сохранены. Можно вернуть компьютер исследователю.</p>
      <div class="btns"><button class="btn" data-a="tomod">Панель исследователя</button></div></div></div>`;
    root.innerHTML = html;
    if (m === 'task') { const bar = root.querySelector('.bar'); if (bar) document.body.style.setProperty('--ux-bar', bar.offsetHeight + 24 + 'px'); }
    const first = root.querySelector('[data-a="go"],[data-a="start"],input[data-in="answer"],#rcode');
    if (first && m !== 'task') first.focus();
  }

  function modHtml() {
    if (!sessionsCache) loadSessions();
    const list = sessionsCache || [];
    const next = 'R' + (list.filter(s => !s.pilot).length + 1);
    const rows = list.map(s => `<tr><td><b>${esc(s.respondent)}</b>${s.pilot ? ' · пилот' : ''}</td><td>${esc((s.started_at || '').slice(0, 16).replace('T', ' '))}</td>
      <td>${s.attempts} из ${PLAN.length}</td><td>${s.survey ? '<span class="ok">есть</span>' : '<span class="bad">нет</span>'}</td>
      <td style="text-align:right"><button class="btn sm" data-a="del" data-id="${esc(s.id)}">Удалить</button></td></tr>`).join('')
      || '<tr><td colspan="5" class="muted">Сессий пока нет</td></tr>';
    return `<div class="ov"><div class="dlg wide"><div class="kick">UX-тест · ЛР8 · панель исследователя</div><h2>Новая сессия</h2>
      ${canRun() ? '' : '<div class="note bad">Нужна роль логиста или администратора (petrov / logist123).</div>'}
      <div class="grid2"><label class="f">Код респондента<input type="text" id="rcode" value="${esc(next)}" maxlength="20" autocomplete="off"></label>
        <button class="btn acc" data-a="new"${canRun() ? '' : ' disabled'}>Сбросить данные и начать</button></div>
      <label class="chk"><input type="checkbox" id="rpilot">Пилотный прогон (не войдёт в расчёт метрик)</label>
      <div class="note">Перед началом рейсы и справочники возвращаются к исходным — у всех респондентов одинаковые условия. Пользователи и журнал не затрагиваются.
        Во время теста внизу экрана есть кнопки исследователя: «+ подсказка» (Alt+Shift+H), «+ ошибка» (Alt+Shift+E), «прервать» (Alt+Shift+M).</div>
      <h3>Сессии (${list.length})</h3><table><thead><tr><th>Респондент</th><th>Начало</th><th>Задания</th><th>Анкета</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      <h3>Выгрузка данных</h3><div class="btns">
        <a class="btn sm" href="/api/ux/export?kind=tasks" download>Задания · CSV</a><a class="btn sm" href="/api/ux/export?kind=survey" download>Анкеты · CSV</a>
        <a class="btn sm" href="/api/ux/export?kind=events" download>События · CSV</a><a class="btn sm pri" href="/api/ux/export?kind=json" download>Всё · JSON (для отчёта)</a></div>
      <div class="btns"><button class="btn" data-a="mini">Свернуть панель</button><button class="btn" data-a="exit">Выйти из режима теста</button></div></div></div>`;
  }

  let sv = null;
  function surveyHtml() {
    sv = sv || S.survey_draft || { sus: Array(10).fill(null), umux: [null, null], nps: null, ces: null, csat: null, likert: [null, null, null], comment: '' };
    const q = (id, text, body, miss) => `<div class="q${miss ? ' miss' : ''}" id="${id}"><b>${text}</b>${body}</div>`;
    const A = ['совершенно не согласен', 'полностью согласен'];
    const miss = S.survey_miss || [];
    return `<div class="ov"><div class="dlg wide"><div class="kick">Анкета · последний шаг</div><h2>Ваше впечатление от системы</h2>
      <p class="muted">Отвечайте быстро, по первому впечатлению. Правильных ответов нет.</p>
      <h3>Часть 1. Насколько вы согласны с утверждениями?</h3>
      ${SUS.map((t, i) => q('sus' + i, `${i + 1}. ${t}`, scale('sus' + i, 1, 5, sv.sus[i], ...A), miss.includes('sus' + i))).join('')}
      <h3>Часть 2</h3>
      ${UMUX.map((t, i) => q('umux' + i, t, scale('umux' + i, 1, 7, sv.umux[i], ...A), miss.includes('umux' + i))).join('')}
      ${q('nps', 'Насколько вероятно, что вы порекомендуете эту систему знакомому логисту?', scale('nps', 0, 10, sv.nps, 'точно нет', 'обязательно'), miss.includes('nps'))}
      ${q('ces', 'Сколько усилий вам потребовалось, чтобы выполнить задания?', scale('ces', 1, 7, sv.ces, 'очень мало', 'очень много'), miss.includes('ces'))}
      ${q('csat', 'Насколько вы в целом удовлетворены работой с системой?', scale('csat', 1, 5, sv.csat, 'совсем не удовлетворён', 'полностью удовлетворён'), miss.includes('csat'))}
      <h3>Часть 3. Отдельные функции</h3>
      ${LIKERT.map((t, i) => q('lik' + i, t, scale('lik' + i, 1, 5, sv.likert[i], ...A), miss.includes('lik' + i))).join('')}
      ${q('cm', 'Что мешало или раздражало? (необязательно)', `<textarea rows="3" data-in="comment">${esc(sv.comment)}</textarea>`)}
      <div class="btns"><button class="btn acc" data-a="survey">Отправить ответы</button>${miss.length ? `<span class="bad" style="align-self:center">Не отмечено: ${miss.length}</span>` : ''}</div></div></div>`;
  }

  // Обработка действий панели
  root.addEventListener('click', async e => {
    const sb = e.target.closest('[data-scale] button');
    if (sb) {
      const name = sb.parentElement.dataset.scale, v = +sb.dataset.v;
      if (name === 'seq') return setSeq(v);
      if (name.startsWith('sus')) sv.sus[+name.slice(3)] = v;
      else if (name.startsWith('umux')) sv.umux[+name.slice(4)] = v;
      else if (name.startsWith('lik')) sv.likert[+name.slice(3)] = v;
      else sv[name] = v;
      S.survey_draft = sv; S.survey_miss = (S.survey_miss || []).filter(x => x !== name);
      save();
      [...sb.parentElement.children].forEach(b => { b.classList.toggle('on', b === sb); b.setAttribute('aria-pressed', b === sb); });
      const qq = sb.closest('.q'); if (qq) qq.classList.remove('miss');
      return;
    }
    const b = e.target.closest('[data-a]'); if (!b || b.disabled) return;
    const a = b.dataset.a;
    if (a === 'open' || a === 'tomod') { S.mode = 'mod'; if (a === 'tomod') S = { mode: 'mod' }; sessionsCache = null; save(); draw(); }
    else if (a === 'mini') { S.mode = 'mini'; save(); draw(); }
    else if (a === 'exit') { sessionStorage.removeItem(KEY); location.href = location.pathname + location.hash; }
    else if (a === 'new') {
      const code = root.getElementById('rcode').value.trim();
      if (!code) return root.getElementById('rcode').focus();
      if ((sessionsCache || []).some(s => s.respondent === code) && !confirm(`Сессия «${code}» уже есть. Начать ещё одну с тем же кодом?`)) return;
      b.disabled = true;
      await startSession(code, root.getElementById('rpilot').checked);
    }
    else if (a === 'del') { if (confirm('Удалить сессию безвозвратно?')) { await api('DELETE', '/api/ux/sessions/' + b.dataset.id); await loadSessions(); } }
    else if (a === 'go') { S.mode = 'brief'; save(); draw(); }
    else if (a === 'start') startAttempt();
    else if (a === 'done') {
      if (PLAN[S.idx].answer) {
        const inp = root.querySelector('[data-in="answer"]');
        cur().answer = inp.value.trim();
        if (!cur().answer) return inp.focus();
      }
      finish('done');
    }
    else if (a === 'giveup') { if (confirm('Прекратить это задание и перейти к следующему?')) finish('abandon'); }
    else if (a === 'assist') assist();
    else if (a === 'err') manualError();
    else if (a === 'abort') { if (confirm('Прервать сессию? Выполненные попытки сохранятся.')) abortSession(); }
    else if (a === 'survey') {
      const miss = [];
      sv.sus.forEach((v, i) => v == null && miss.push('sus' + i));
      sv.umux.forEach((v, i) => v == null && miss.push('umux' + i));
      ['nps', 'ces', 'csat'].forEach(k => sv[k] == null && miss.push(k));
      sv.likert.forEach((v, i) => v == null && miss.push('lik' + i));
      if (miss.length) { S.survey_miss = miss; save(); draw(); const el = root.getElementById(miss[0]); if (el) el.scrollIntoView({ block: 'center' }); return; }
      const out = { ...sv };
      delete S.survey_draft; delete S.survey_miss; sv = null;
      await submitSurvey(out);
    }
  });
  root.addEventListener('input', e => {
    const k = e.target.dataset.in;
    if (k === 'answer' && cur()) { cur().answer = e.target.value; save(); }
    if (k === 'comment' && sv) { sv.comment = e.target.value; S.survey_draft = sv; save(); }
  });
  root.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.in === 'answer') { e.preventDefault(); root.querySelector('[data-a="done"]').click(); } });

  // панель исследователя ждёт входа логиста; при перезагрузке страницы попытка продолжается с тем же таймером
  let lastUser = !!user();
  setInterval(() => { const u = !!user(); if (u !== lastUser) { lastUser = u; if (S.mode === 'mod') { sessionsCache = null; draw(); } } }, 500);
  draw();
  if (S.mode === 'task') tick();
  if (S.mode === 'seq-wait') { S.mode = 'seq'; save(); draw(); }
})();
