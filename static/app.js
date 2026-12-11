'use strict';

const STATUS = { plan: 'Запланировано', way: 'В пути', delay: 'Задержка', done: 'Выполнено' };
const TRANSITIONS = { plan: ['way'], way: ['delay', 'done'], delay: ['way', 'done'], done: [] };
const ROLE_NAME = { admin: 'Администратор', logist: 'Логист', manager: 'Руководитель', driver: 'Водитель' };

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pad = n => String(n).padStart(2, '0');
const route = t => `${t.origin} → ${t.destination}`;
const num = v => String(v ?? '').replace('.', ',');

/** «2026-11-03T09:00» → «03.11.2026, 09:00»; «2026-11-01» → «01.11.2026» */
function isoToRu(s) {
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(s);
  if (!m) return s;
  return `${m[3]}.${m[2]}.${m[1]}` + (m[4] ? `, ${m[4]}:${m[5]}` : '');
}
/** «03.11.2026, 09:00» → «2026-11-03T09:00» (null — если дата некорректна) */
function ruToIso(s, withTime = true) {
  const m = (withTime ? /^(\d{2})\.(\d{2})\.(\d{4}),\s*(\d{2}):(\d{2})$/ : /^(\d{2})\.(\d{2})\.(\d{4})$/).exec(String(s || '').trim());
  if (!m) return null;
  const d = new Date(+m[3], m[2] - 1, +m[1], withTime ? +m[4] : 0, withTime ? +m[5] : 0);
  if (d.getDate() !== +m[1] || d.getMonth() !== m[2] - 1 || (withTime && (+m[4] > 23 || +m[5] > 59))) return null;
  return `${m[3]}-${m[2]}-${m[1]}` + (withTime ? `T${m[4]}:${m[5]}` : '');
}
const shortTime = s => isoToRu(s).split(', ')[1] || '';
/* В начале месяца захватываем прошлый месяц, чтобы в отчётах сразу были данные. */
function monthBounds() {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth(), p = new Date(y, m - 1, 1);
  return [`01.${pad(p.getMonth() + 1)}.${p.getFullYear()}`, `${pad(new Date(y, m + 1, 0).getDate())}.${pad(m + 1)}.${y}`];
}
function periodOf(k) {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth() + (k === 'prev' ? -1 : 0);
  const a = new Date(y, m, 1), b = new Date(y, m + 1, 0);
  const ru = x => `${pad(x.getDate())}.${pad(x.getMonth() + 1)}.${x.getFullYear()}`;
  return [ru(a), ru(b)];
}
const quick = act => `<div class="row quick"><span class="lbl">Быстрый выбор периода</span>${btn('Прошлый месяц', act, { id: 'prev' })}${btn('Этот месяц', act, { id: 'cur' })}</div>`;
function download(name, text, mime) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function plural(n, one, few, many) { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; }

class ApiError extends Error { constructor(msg, status, fields) { super(msg); this.status = status; this.fields = fields || {}; } }
async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError('Нет связи с сервером. Проверьте, что сервер запущен.', 0);
  }
  let data = null;
  try { data = await r.json(); } catch {}
  if (r.status === 401 && url !== '/api/login') {
    ui.user = null; Logger.enable(false);
    showLogin('Сеанс завершён. Войдите снова.');
    throw new ApiError('Требуется вход', 401);
  }
  if (!r.ok) throw new ApiError((data && data.error) || `Ошибка ${r.status}`, r.status, data && data.fields);
  return data;
}
const L = (action, opt) => Logger.log(action, opt);

const [M_FROM, M_TO] = monthBounds();
let ui = freshUi();
function freshUi() {
  return {
    user: null, page: 'list', meta: null,
    trips: [], tripId: null, trip: null, mode: 'view', draft: null, errors: {}, msg: null, sideMsg: null,
    query: '', statusSel: 'all', applied: { q: '', status: 'all' },
    res: null,
    st: { from: M_FROM, to: M_TO, shown: null, err: null },
    rep: { from: M_FROM, to: M_TO, ind: { count: true, done: true, delay: true }, err: null, result: null },
    drivers: [], vehicles: [], dEdit: null, vEdit: null,
    users: [], uEdit: null,
    logs: null, logPage: 0, logF: { login: '', action: '', outcome: '' },
    pwd: { old: '', new: '', rep: '' }
  };
}
Logger.setPageProvider(() => ui.page);

const can = {
  edit: () => ['admin', 'logist'].includes(ui.user?.role),
  stats: () => ['admin', 'logist', 'manager'].includes(ui.user?.role),
  refs: () => ['admin', 'logist'].includes(ui.user?.role),
  admin: () => ui.user?.role === 'admin',
  status: t => ['admin', 'logist'].includes(ui.user?.role) || (ui.user?.role === 'driver' && t.driver_id === ui.user.driver_id)
};

const MASK = { dep: 'dt', arr: 'dt', st_from: 'd', st_to: 'd', rep_from: 'd', rep_to: 'd' };
function applyMask(v, kind) {
  const d = v.replace(/\D/g, '').slice(0, kind === 'dt' ? 12 : 8);
  let out = '';
  for (let i = 0; i < d.length; i++) {
    if (i === 2 || i === 4) out += '.';
    if (i === 8) out += ', ';
    if (i === 10) out += ':';
    out += d[i];
  }
  return out;
}
const title = (h, p) => `<div class="page-title"><h2>${h}</h2><p>${p}</p></div>`;
function fld(label, key, val, o = {}) {
  const err = ui.errors[key];
  const mk = MASK[key];
  const errHtml = err ? `<em class="err">${esc(err)}</em>` : mk === 'dt' && !o.dis ? '<em class="tip">Например: 05.12.2026, 08:00</em>' : '';
  let ctl;
  if (mk && !o.area) {
    ctl = `<span class="datebox"><input class="ctl" type="text" inputmode="numeric" name="${key}" data-f="${key}" data-mask="${mk}" value="${esc(val)}" placeholder="${mk === 'dt' ? 'ДД.ММ.ГГГГ, ЧЧ:ММ' : 'ДД.ММ.ГГГГ'}" ${o.dis ? 'disabled' : ''} autocomplete="off">${o.dis ? '' : `<button type="button" class="calbtn" data-cal="${key}" aria-label="Выбрать в календаре" title="Календарь"></button>`}</span>`;
  } else if (o.area) {
    ctl = `<textarea class="ctl" name="${key}" data-f="${key}" ${o.dis ? 'disabled' : ''} placeholder="${esc(o.ph || '')}">${esc(val)}</textarea>`;
  } else {
    ctl = `<input class="ctl" type="${o.type || 'text'}" name="${key}" data-f="${key}" value="${esc(val)}" placeholder="${esc(o.ph || '')}" ${o.dis ? 'disabled' : ''} autocomplete="${o.ac || 'off'}"${o.id ? ` id="${o.id}"` : ''}>`;
  }
  return `<label class="field ${o.cls || ''}${err ? ' bad' : ''}"><span>${label}</span>${ctl}${errHtml}</label>`;
}
function sel(label, key, opts, val, o = {}) {
  const err = ui.errors[key];
  return `<label class="field ${o.cls || ''}${err ? ' bad' : ''}"><span>${label}</span><select class="ctl" name="${key}" data-s="${key}" ${o.dis ? 'disabled' : ''}>${opts.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(val) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>${err ? `<em class="err">${esc(err)}</em>` : ''}</label>`;
}
const chk = (label, key, on) => `<label class="check"><input type="checkbox" name="${key}" data-c="${key}"${on ? ' checked' : ''}>${label}</label>`;
const btn = (t, act, o = {}) => `<button type="${o.submit ? 'submit' : 'button'}" class="btn${o.primary ? ' primary' : ''}${o.on ? ' on' : ''}" data-act="${act}"${o.id != null ? ` data-id="${o.id}"` : ''}${o.dis ? ' disabled' : ''}>${t}</button>`;
const data = (k, v) => `<div class="data"><span>${k}</span><b>${esc(v) || '—'}</b></div>`;
const dataRes = (k, v) => v ? data(k, v) : `<div class="data"><span>${k}</span><b class="warn">не назначен</b></div>`;
const msg = (m = ui.msg) => m ? `<div class="msg ${m.kind || ''}" role="status">${esc(m.text)}</div>` : '';
const tile = (n, t, lead) => `<div class="tile${lead ? ' lead' : ''}"><b>${n}</b><span>${t}</span></div>`;
const badge = s => `<span class="status s-${s}">${STATUS[s]}</span>`;
const noRes = t => t.status !== 'done' && (!t.driver_id || !t.vehicle_id);
function matchStatus(t, st) {
  if (st === 'all') return true;
  if (st === 'active') return t.status === 'way' || t.status === 'delay';
  if (st === 'nores') return noRes(t);
  return t.status === st;
}
const STATUS_FILTER = [['all', 'Все статусы'], ['active', 'Активные (в пути, задержка)'], ['nores', 'Без ресурсов'], ...Object.entries(STATUS)];
const loading = () => `<section class="block plain"><p class="empty is-loading">Загрузка…</p></section>`;
function failBlock(e) { return `<section class="block plain"><div class="msg bad">${esc(e.message)}</div></section>`; }

const PAGES = {};

PAGES.login = () => {
  const demo = ui.meta?.demo || [];
  return title('Вход в систему', 'Введите логин и пароль, выданные администратором')
    + `<section class="block main login"><h3>Авторизация</h3>${msg()}
      <form class="row" data-form="login" autocomplete="on">
        ${fld('Логин', 'login', ui.loginName || '', { ac: 'username', id: 'loginName' })}
        ${fld('Пароль', 'password', '', { type: 'password', ac: 'current-password', id: 'loginPass' })}
        ${btn('Войти', 'login', { primary: true, submit: true })}
      </form></section>`
    + (demo.length ? `<section class="block plain demo"><h3>Учётные записи для проверки</h3><p style="color:var(--muted)">Нажмите на строку, чтобы подставить логин и пароль.</p>
      <div class="dwrap"><table class="dtable"><thead><tr><th>Роль</th><th>Пользователь</th><th>Логин</th><th>Пароль</th></tr></thead><tbody>
      ${demo.map(d => `<tr class="pickrow" data-demo="${esc(d.login)}" data-pw="${esc(d.password)}"><td>${esc(d.role)}</td><td>${esc(d.name)}</td><td class="mono">${esc(d.login)}</td><td class="mono">${esc(d.password)}</td></tr>`).join('')}
      </tbody></table></div></section>` : '');
};

PAGES.list = () => {
  const mine = ui.trips;
  const drv = ui.user.role === 'driver';
  const q = ui.applied.q.trim().toLowerCase();
  const list = mine.filter(t => (!q || route(t).toLowerCase().includes(q) || String(t.id).includes(q) || t.cargo.toLowerCase().includes(q)) && matchStatus(t, ui.applied.status));
  const act = ui.applied.status === 'active';
  const active = mine.filter(t => t.status === 'way' || t.status === 'delay').length;
  const empty = !mine.length ? (drv ? 'Вам пока не назначено ни одного рейса.' : 'Перевозки отсутствуют.')
    : act && !list.length ? 'Активные рейсы отсутствуют.'
    : ui.applied.status === 'nores' && !list.length ? 'Все перевозки обеспечены водителями и транспортом.'
    : !list.length ? 'По заданным параметрам ничего не найдено. Измените условия поиска.' : '';
  return title(drv ? 'Мои рейсы' : 'Перевозки', drv ? `Рейсы, назначенные водителю ${esc(ui.user.full_name)}` : 'Поиск, просмотр и планирование рейсов')
    + `<section class="block hero"><div class="row top"><div class="head"><h2>${drv ? 'Назначенные рейсы' : 'Текущие перевозки'}</h2><p>${act ? 'Показаны только активные рейсы: «В пути» и «Задержка»' : ui.applied.status === 'nores' ? 'Показаны перевозки, которым не назначены водитель или транспорт' : 'Основные сведения о рейсах и ходе их выполнения'}</p></div>
        ${drv ? '' : (can.edit() ? btn('Добавить перевозку', 'trip_new', { primary: true }) : '') + btn(act ? 'Все рейсы' : 'Активные рейсы', 'toggle_active', { on: act })}</div>
      <div class="row tiles">${tile(mine.length, 'Всего рейсов', 1)}${tile(active, 'Активных')}${tile(mine.filter(t => t.status === 'delay').length, 'С задержкой')}</div>
      <form class="row rule search" data-form="search"><h3>Найти перевозку</h3><div class="row">
        ${fld('Маршрут, номер или груз', 'search_q', ui.query, { cls: 'f-q', ph: 'Например: Казань' })}
        ${sel('Статус', 'status_filter', STATUS_FILTER, ui.statusSel, { cls: 'f-s' })}
        ${btn('Найти', 'search', { primary: true, submit: true })}${btn('Сбросить', 'search_reset')}
      </div></form>${msg()}</section>`
    + (empty ? `<section class="block plain"><p class="empty">${empty}</p></section>` : `<section class="gallery" aria-label="Карточки перевозок">${list.map(card).join('')}</section>`);
};
function card(t) {
  return `<article class="card s-${t.status}"><div class="card-head"><span class="num">Перевозка № ${t.id}</span>${badge(t.status)}</div><h3>${esc(route(t))}</h3>
    ${data('Груз', t.cargo)}${data('Масса', num(t.mass_t) + ' т')}${t.status === 'done' ? data('Водитель', t.driver_name) : dataRes('Водитель', t.driver_name)}${data('Отправление', isoToRu(t.dep))}
    <a class="btn" href="#trip/${t.id}" data-act="card_open" data-id="${t.id}">${ui.user.role === 'driver' ? 'Открыть рейс' : 'Открыть карточку'}</a></article>`;
}

PAGES.card = () => {
  const create = ui.mode === 'create';
  const t = create ? ui.draft : ui.trip;
  if (!t) return loading();
  const edit = ui.mode !== 'view';
  const d = edit ? ui.draft : { ...t, dep: isoToRu(t.dep), arr: isoToRu(t.arr), mass_t: num(t.mass_t) };
  const dis = !edit;
  let actions;
  if (create) actions = btn('Создать перевозку', 'trip_create', { primary: true }) + btn('Отменить', 'edit_cancel');
  else if (edit) actions = btn('Сохранить', 'trip_save', { primary: true }) + btn('Отменить', 'edit_cancel');
  else actions = (can.edit() && t.status !== 'done' ? btn('Редактировать', 'edit_start', { primary: true }) : '')
    + (can.edit() && t.status === 'plan' ? btn('Удалить', 'trip_delete') : '') + `<a class="btn" href="#list">К списку</a>`;
  const allowed = create ? [] : TRANSITIONS[t.status];
  const statusOpts = create ? [] : [[t.status, STATUS[t.status] + ' (текущий)'], ...allowed.map(s => [s, STATUS[s]])];
  const canStatus = !create && can.status(t);
  const hist = !create && t.history ? `<div class="row rule"><h3>История статусов</h3><div class="hist">${t.history.map(h =>
    `<div><span>${h.old ? `${STATUS[h.old]} → ` : ''}<b>${STATUS[h.new]}</b></span><span>${isoToRu(h.at.slice(0, 16))}${h.user ? ' · ' + esc(h.user) : ''}</span></div>`).join('')}</div></div>` : '';
  return title(create ? 'Новая перевозка' : `Карточка перевозки № ${t.id}`, create ? 'Заполните сведения о грузе, маршруте и времени' : `${esc(route(t))} · ${STATUS[t.status]}`)
    + `<section class="block main"><h3>Данные перевозки</h3>${msg()}<div class="row frm">
      ${fld('Пункт отправления', 'origin', d.origin, { dis, ph: 'Город' })}${fld('Пункт назначения', 'destination', d.destination, { dis, ph: 'Город' })}
      ${fld('Наименование груза', 'cargo', d.cargo, { dis })}${fld('Масса, т', 'mass_t', d.mass_t, { dis, ph: 'от 0,1 до 40' })}
      ${fld('Отправление', 'dep', d.dep, { dis })}${fld('Плановое прибытие', 'arr', d.arr, { dis })}
      ${fld('Примечание', 'note', d.note, { dis, area: 1, cls: 'wide', ph: 'Сведения о перевозке' })}
      </div><div class="row rule">${actions}</div></section>`
    + `<aside class="block side"><h3>Статус рейса</h3>${msg(ui.sideMsg)}
      ${canStatus ? `<div class="row">${sel('Текущий статус', 'status_new', statusOpts, ui.newStatus || t.status, { dis: edit || !allowed.length })}
        ${btn('Изменить статус', 'status_save', { primary: true, dis: edit || !allowed.length })}</div>
        ${!allowed.length ? '<p class="hint">Рейс завершён, изменение статуса заблокировано.</p>' : ''}`
      : create ? '<p class="hint">Статус появится после создания перевозки.</p>' : `<div class="row">${data('Текущий статус', STATUS[t.status])}</div>`}
      <div class="row rule"><h3>Водитель и транспорт</h3>${dataRes('Водитель', create ? '' : t.driver_name)}${dataRes('Транспорт', create ? '' : t.vehicle_name)}
      ${can.edit() && !create && t.status !== 'done' ? `<a class="btn${edit ? ' disabled' : ''}" href="#trip/${t.id}/resources" data-act="res_open">${t.driver_id && t.vehicle_id ? 'Изменить назначение' : 'Назначить ресурсы'}</a>` : ''}</div>${hist}</aside>`;
};

PAGES.resources = () => {
  const r = ui.res;
  if (!r) return loading();
  const t = r.trip;
  const dSel = r.drivers.find(x => x.id === r.driver), vSel = r.vehicles.find(x => x.id === r.vehicle);
  const ok = dSel && vSel && !dSel.busy && !vSel.busy && !vSel.small;
  const box = !r.driver && !r.vehicle ? 'Выберите свободного водителя и подходящий транспорт'
    : !r.driver ? 'Выберите водителя' : !r.vehicle ? 'Выберите транспорт'
    : ok ? `Доступность проверена: ${dSel.name} и ${vSel.name} свободны ${isoToRu(t.dep)} — ${shortTime(t.arr)}` : 'Выбранный ресурс недоступен';
  const pickD = r.drivers.map(x => {
    const on = r.driver === x.id;
    return `<button type="button" class="pick${on ? ' on' : ''}${x.busy ? ' busy' : ''}" data-pick="driver" data-id="${x.id}"${x.busy ? ' disabled' : ''} aria-pressed="${on}"><b>${esc(x.name)}</b><span class="tag ${x.busy ? 'busy' : 'free'}">${x.busy ? `Занят · рейс № ${x.busy}` : `Свободен${x.license ? ' · кат. ' + esc(x.license) : ''}`}</span></button>`;
  }).join('');
  const pickV = r.vehicles.map(x => {
    const on = r.vehicle === x.id, off = x.busy || x.small;
    const tag = x.busy ? `Занят · рейс № ${x.busy}` : x.small ? `Мало: ${num(x.capacity)} т < ${num(t.mass_t)} т` : `Свободен · ${num(x.capacity)} т`;
    return `<button type="button" class="pick${on ? ' on' : ''}${off ? ' busy' : ''}" data-pick="vehicle" data-id="${x.id}"${off ? ' disabled' : ''} aria-pressed="${on}"><b>${esc(x.name)}</b><span class="tag ${off ? 'busy' : 'free'}">${tag}</span></button>`;
  }).join('');
  return title('Назначение ресурсов', `Перевозка № ${t.id} · ${esc(route(t))} · ${isoToRu(t.dep)} — ${shortTime(t.arr)}`)
    + `<section class="block main"><h3>Выбор водителя и транспорта</h3>${msg()}
      <div class="row picks"><h4 class="step">Шаг 1. Водитель</h4>${pickD}</div>
      <div class="row picks rule"><h4 class="step">Шаг 2. Транспорт</h4>${pickV}</div>
      <div class="state"${r.driver && r.vehicle ? ` style="color:var(--${ok ? 'done' : 'delay'});font-weight:600"` : ''}>${esc(box)}</div>
      <div class="row rule">${btn('Сохранить', 'res_save', { primary: true, dis: !ok })}<a class="btn" href="#trip/${t.id}" data-act="res_cancel">Отменить</a></div></section>`
    + `<aside class="block side"><h3>Параметры рейса</h3><div class="row">${data('Отправление', isoToRu(t.dep))}${data('Прибытие', isoToRu(t.arr))}${data('Груз', `${t.cargo} · ${num(t.mass_t)} т`)}</div></aside>`;
};

PAGES.stats = () => {
  const s = ui.st, r = s.shown;
  let res = '<p class="empty">Задайте период и нажмите «Показать».</p>';
  if (r) {
    const n = r.total, by = r.by_status;
    res = n ? `<div class="row tiles">${tile(by.done, 'Выполнено', 1)}${tile(by.delay, 'С задержкой')}${tile(n, 'Всего за период (все статусы)')}</div>
      <div class="row rule"><h3>Распределение по статусам</h3><div class="bars">${Object.keys(STATUS).map(k =>
        `<div class="bar s-${k}" style="--p:${(by[k] / n * 100).toFixed(2)}%"><span>${STATUS[k]}</span><i></i><b>${by[k]}</b></div>`).join('')}</div></div>`
      : '<p class="empty">За выбранный период данных нет.</p>';
  }
  return title('Статистика перевозок', r ? `Показатели за период ${isoToRu(r.from)} — ${isoToRu(r.to)}` : 'Показатели за выбранный период')
    + `<section class="block filter"><h3>Период</h3>${s.err ? `<div class="msg bad">${esc(s.err)}</div>` : ''}<div class="row">
      ${fld('Начало периода', 'st_from', s.from)}${fld('Конец периода', 'st_to', s.to)}${btn('Показать', 'stats_show', { primary: true })}</div>${quick('st_period')}</section>`
    + `<section class="block results"><h3>Основные показатели</h3>${res}</section>`;
};

PAGES.reports = () => {
  const p = ui.rep;
  const ind = [['count', 'Количество перевозок'], ['done', 'Выполненные рейсы'], ['delay', 'Рейсы с задержкой']];
  return title('Параметры отчёта', 'Период и показатели для формирования отчёта')
    + `<section class="block main"><h3>Параметры</h3>${p.err ? `<div class="msg bad">${esc(p.err)}</div>` : ''}<div class="row">
      ${fld('Начало периода', 'rep_from', p.from)}${fld('Конец периода', 'rep_to', p.to)}</div>${quick('rep_period')}
      <div class="row rule"><h3>Показатели отчёта</h3><div class="checks">${ind.map(([k, t]) =>
        `<label class="check"><input type="checkbox" name="ind_${k}" data-ind="${k}"${p.ind[k] ? ' checked' : ''}>${t}</label>`).join('')}</div></div>
      <div class="row rule">${btn('Сформировать', 'report_generate', { primary: true })}<a class="btn" href="#list">Отменить</a></div></section>`
    + `<aside class="block side"><h3>Состав отчёта</h3><div class="row">${data('Сводка', 'Выбранные показатели')}${data('Список', 'Таблица перевозок за период')}</div></aside>`;
};
PAGES.report = () => {
  const r = ui.rep.result;
  if (!r) { location.hash = '#reports'; return loading(); }
  const by = r.by_status;
  const tl = [r.ind.done && [by.done, 'Выполнено'], r.ind.delay && [by.delay, 'С задержкой'], r.ind.count && [r.trips.length, 'Всего за период (все статусы)']].filter(Boolean);
  const tiles = tl.map(([n, t], i) => tile(n, t, i === 0)).join('');
  return title('Сформированный отчёт', `Перевозки за период с ${isoToRu(r.from)} по ${isoToRu(r.to)}`)
    + `<section class="block main"><h3>Результаты за период</h3>${msg()}<div class="row tiles">${tiles}</div>
      <div class="tbl" role="table" aria-label="Таблица перевозок"><div class="tr th" role="row"><div class="c" role="columnheader">№</div><div class="c" role="columnheader">Маршрут</div><div class="c" role="columnheader">Отправление</div><div class="c" role="columnheader">Статус</div></div>
      ${r.trips.map(t => `<div class="tr" role="row"><div class="c" role="cell">${t.id}</div><div class="c" role="cell">${esc(route(t))}</div><div class="c" role="cell">${isoToRu(t.dep).split(',')[0]}</div><div class="c" role="cell">${badge(t.status)}</div></div>`).join('')}</div></section>`
    + `<aside class="block side"><h3>Действия с отчётом</h3><div class="row">${btn('Сохранить', 'report_save', { primary: true })}${btn('Печать', 'report_print')}<a class="btn" href="#reports">К параметрам</a></div>
      <div class="row">${data('Период', `${isoToRu(r.from)} — ${isoToRu(r.to)}`)}${data('Количество рейсов', r.trips.length)}</div></aside>`;
};

PAGES.refs = () => {
  const de = ui.dEdit, ve = ui.vEdit;
  const dRows = ui.drivers.map(d => `<tr${d.active ? '' : ' class="off"'}><td>${esc(d.full_name)}</td><td>${esc(d.phone)}</td><td>${esc(d.license)}</td><td class="n">${d.open_trips}</td><td>${d.active ? 'Работает' : 'Отключён'}</td><td class="n"><button type="button" class="linkbtn" data-act="driver_edit" data-id="${d.id}">Изменить</button></td></tr>`).join('');
  const vRows = ui.vehicles.map(v => `<tr${v.active ? '' : ' class="off"'}><td>${esc(v.model)}</td><td class="mono">${esc(v.plate)}</td><td class="n">${num(v.capacity_t)}</td><td class="n">${v.open_trips}</td><td>${v.active ? 'В работе' : 'Отключён'}</td><td class="n"><button type="button" class="linkbtn" data-act="vehicle_edit" data-id="${v.id}">Изменить</button></td></tr>`).join('');
  return title('Справочники', 'Водители и транспорт, доступные для назначения на рейсы')
    + `<section class="block plain" id="drivers"><h3>Водители</h3>${de ? '' : msg(ui.dMsg)}
      <div class="dwrap"><table class="dtable"><thead><tr><th>ФИО</th><th>Телефон</th><th>Категории</th><th class="n">Открытых рейсов</th><th>Статус</th><th></th></tr></thead><tbody>${dRows}</tbody></table></div>
      ${de ? `<div class="row rule"><h3>${de.id ? 'Изменение водителя' : 'Новый водитель'}</h3>${msg(ui.dMsg)}</div><div class="row">
        ${fld('ФИО', 'd_full_name', de.full_name)}${fld('Телефон', 'd_phone', de.phone, { ph: '+7 900 000-00-00' })}${fld('Категории прав', 'd_license', de.license, { ph: 'C, CE' })}
        <div class="field">${chk('Работает (доступен для назначения)', 'd_active', de.active)}</div></div>
        <div class="row">${btn('Сохранить', 'driver_save', { primary: true })}${btn('Отменить', 'driver_cancel')}</div>`
      : `<div class="row">${btn('Добавить водителя', 'driver_new', { primary: true })}</div>`}</section>`
    + `<section class="block plain" id="vehicles"><h3>Транспорт</h3>${ve ? '' : msg(ui.vMsg)}
      <div class="dwrap"><table class="dtable"><thead><tr><th>Марка</th><th>Госномер</th><th class="n">Грузоподъёмность, т</th><th class="n">Открытых рейсов</th><th>Статус</th><th></th></tr></thead><tbody>${vRows}</tbody></table></div>
      ${ve ? `<div class="row rule"><h3>${ve.id ? 'Изменение транспорта' : 'Новый транспорт'}</h3>${msg(ui.vMsg)}</div><div class="row">
        ${fld('Марка', 'v_model', ve.model, { ph: 'КамАЗ' })}${fld('Госномер', 'v_plate', ve.plate, { ph: 'А000АА 02' })}${fld('Грузоподъёмность, т', 'v_capacity_t', ve.capacity_t, { ph: '15' })}
        <div class="field">${chk('В работе (доступен для назначения)', 'v_active', ve.active)}</div></div>
        <div class="row">${btn('Сохранить', 'vehicle_save', { primary: true })}${btn('Отменить', 'vehicle_cancel')}</div>`
      : `<div class="row">${btn('Добавить транспорт', 'vehicle_new', { primary: true })}</div>`}</section>`;
};

PAGES.users = () => {
  const ue = ui.uEdit;
  const rows = ui.users.map(u => `<tr${u.active ? '' : ' class="off"'}><td class="mono">${esc(u.login)}</td><td>${esc(u.full_name)}</td><td>${u.role_name}</td><td>${esc(u.driver_name || '')}</td><td>${u.active ? 'Активен' : 'Заблокирован'}</td><td class="n"><button type="button" class="linkbtn" data-act="user_edit" data-id="${u.id}">Изменить</button></td></tr>`).join('');
  return title('Пользователи', 'Учётные записи и роли сотрудников')
    + `<section class="block plain"><h3>Учётные записи</h3>${ue ? '' : msg()}
      <div class="dwrap"><table class="dtable"><thead><tr><th>Логин</th><th>ФИО</th><th>Роль</th><th>Водитель</th><th>Статус</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      ${ue ? `<div class="row rule"><h3>${ue.id ? `Изменение: ${esc(ue.login)}` : 'Новый пользователь'}</h3>${msg()}</div><div class="row">
        ${ue.id ? data('Логин', ue.login) : fld('Логин', 'u_login', ue.login, { ph: 'латиницей' })}
        ${fld('ФИО', 'u_full_name', ue.full_name, { ph: 'И. И. Иванов' })}
        ${sel('Роль', 'u_role', Object.entries(ROLE_NAME), ue.role)}
        ${ue.role === 'driver' ? sel('Водитель в справочнике', 'u_driver_id', [['', 'Выберите водителя'], ...ui.drivers.map(d => [d.id, d.full_name])], ue.driver_id || '') : ''}
        ${fld(ue.id ? 'Новый пароль (если нужно сменить)' : 'Пароль', 'u_password', ue.password || '', { type: 'password', ac: 'new-password', ph: 'не короче 6 символов' })}
        <div class="field">${chk('Учётная запись активна', 'u_active', ue.active)}</div></div>
        <div class="row">${btn('Сохранить', 'user_save', { primary: true })}${btn('Отменить', 'user_cancel')}</div>`
      : `<div class="row">${btn('Добавить пользователя', 'user_new', { primary: true })}</div>`}</section>`;
};

PAGES.logs = () => {
  const L_ = ui.logs, f = ui.logF;
  if (!L_) return loading();
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const rows = L_.entries.map(e => {
    const c = e.context || {};
    const det = [c.error && `ошибка: ${c.error}`, e.changes && Object.entries(e.changes).filter(([, v]) => v).map(([k, v]) => typeof v === 'object' ? `${k}: ${v.old ?? ''} → ${v.new ?? ''}` : `${k}: ${v}`).join('; ')].filter(Boolean).join(' · ');
    const t = new Date(e.timestamp);
    return `<tr><td class="mono">${isNaN(t) ? esc(e.timestamp) : `${pad(t.getDate())}.${pad(t.getMonth() + 1)} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`}</td><td>${esc(e.actor.id)}</td><td>${esc(ROLE_NAME[e.actor.role] || e.actor.role)}</td><td><code>${esc(e.action)}</code></td><td>${esc(e.object.type)}${e.object.id ? ':' + esc(e.object.id) : ''}</td><td class="${e.outcome === 'success' ? 'ok' : 'fail'}">${e.outcome === 'success' ? 'успех' : 'отказ'}</td><td class="det">${esc(det)}</td></tr>`;
  }).join('') || '<tr><td colspan="7">Записей нет</td></tr>';
  return title('Журнал событий', 'Действия пользователей в интерфейсе и операции с данными')
    + `<section class="block plain"><h3>Отбор записей</h3>${msg()}<div class="row">
      ${sel('Пользователь', 'lf_login', [['', 'Все'], ...L_.logins.map(l => [l, l])], f.login)}
      ${fld('Действие содержит', 'lf_action', f.action, { ph: 'например, login' })}
      ${sel('Результат', 'lf_outcome', [['', 'Все'], ['success', 'Успех'], ['failure', 'Отказ']], f.outcome)}
      ${btn('Показать', 'logs_load', { primary: true })}</div>
      <div class="row tiles">${tile(L_.total, plural(L_.total, 'запись', 'записи', 'записей'), 1)}</div>
      <div class="row">
        <a class="btn" href="/api/logs/export?format=jsonl${qs ? '&' + qs : ''}" download>Скачать JSONL</a>
        <a class="btn" href="/api/logs/export?format=csv${qs ? '&' + qs : ''}" download>Скачать CSV</a>
        <a class="btn" href="/api/logs/export?format=txt${qs ? '&' + qs : ''}" download>Скачать TXT</a>
        ${btn('Очистить журнал', 'logs_clear')}</div>
      <div class="row">${btn('← Новее', 'logs_prev', { dis: !ui.logPage })}${btn('Старее →', 'logs_next', { dis: (ui.logPage + 1) * LOG_PAGE >= L_.total })}</div>
      <p class="hint">Записи ${L_.total ? ui.logPage * LOG_PAGE + 1 : 0}–${ui.logPage * LOG_PAGE + L_.entries.length} из ${L_.total}, новые сверху. Выгрузка содержит все записи по заданному отбору.</p>
      <div class="dwrap"><table class="dtable logt"><thead><tr><th>Время</th><th>Пользователь</th><th>Роль</th><th>Действие</th><th>Объект</th><th>Результат</th><th>Подробности</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
};

PAGES.profile = () => {
  const u = ui.user;
  return title('Профиль', 'Сведения об учётной записи и смена пароля')
    + `<section class="block main"><h3>Смена пароля</h3>${msg()}<div class="row">
      ${fld('Текущий пароль', 'p_old', ui.pwd.old, { type: 'password', ac: 'current-password' })}
      ${fld('Новый пароль', 'p_new', ui.pwd.new, { type: 'password', ac: 'new-password', ph: 'не короче 6 символов' })}
      ${fld('Повторите новый пароль', 'p_rep', ui.pwd.rep, { type: 'password', ac: 'new-password' })}</div>
      <div class="row rule">${btn('Сменить пароль', 'password_save', { primary: true })}</div></section>`
    + `<aside class="block side"><h3>Учётная запись</h3><div class="row">${data('Пользователь', u.full_name)}${data('Логин', u.login)}${data('Роль', u.role_name)}</div></aside>`;
};

function tabsFor(role) {
  if (role === 'driver') return [['list', 'Мои рейсы']];
  const t = [['list', 'Перевозки'], ['stats', 'Статистика'], ['reports', 'Отчёты']];
  if (can.refs()) t.push(['refs', 'Справочники']);
  if (role === 'admin') t.push(['users', 'Пользователи'], ['logs', 'Журнал']);
  return t;
}
const SECTION = { card: 'list', resources: 'list', report: 'reports' };
const ACCESS = {
  stats: () => can.stats(), reports: () => can.stats(), report: () => can.stats(),
  refs: () => can.refs(), users: () => can.admin(), logs: () => can.admin(), resources: () => can.edit()
};

function renderChrome() {
  const u = ui.user;
  $('#hdrUser').hidden = $('#btnProfile').hidden = $('#btnLogout').hidden = !u;
  document.body.classList.toggle('anon', !u);
  if (u) $('#userBox').textContent = `${u.full_name} · ${u.role_name}`;
  const sec = SECTION[ui.page] || ui.page;
  $('#menu').innerHTML = u ? tabsFor(u.role).map(([p, n]) => `<a href="#${p}" data-nav="${p}"${p === sec ? ' class="active" aria-current="page"' : ''}>${n}</a>`).join('') : '';
  $('#btnProfile').classList.toggle('on', ui.page === 'profile');
}
function render() {
  calClose();
  renderChrome();
  const app = $('#app');
  app.dataset.page = ui.page;
  patch(app, (PAGES[ui.page] || PAGES.list)());
  document.title = 'Грузоперевозки — ' + ((app.querySelector('.page-title h2') || {}).textContent || '');
  // первый показ — только когда страница готова, иначе появление меню и данных сдвинет макет (CLS)
  if (document.body.classList.contains('booting') && !app.querySelector('.is-loading')) document.body.classList.remove('booting');
}

/* Новая разметка сравнивается с текущим DOM, меняются только отличающиеся узлы, атрибуты и тексты:
   браузер не перестраивает DOM, стили и макет всей страницы на каждое действие. */
function patch(root, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  morphChildren(root, tpl.content);
}
function morphChildren(a, b) {
  const an = [...a.childNodes], bn = [...b.childNodes];
  bn.forEach((y, i) => {
    const x = an[i];
    if (!x) a.appendChild(y);
    else if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName || (x.nodeType === 1 && x.getAttribute('type') !== y.getAttribute('type'))) a.replaceChild(y, x);
    else if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; }
    else morphEl(x, y);
  });
  for (let i = an.length - 1; i >= bn.length; i--) an[i].remove();
}
function morphEl(x, y) {
  for (const { name } of [...x.attributes]) if (!y.hasAttribute(name)) x.removeAttribute(name);
  for (const { name, value } of y.attributes) if (x.getAttribute(name) !== value) x.setAttribute(name, value);
  const tag = x.tagName;
  if (tag === 'TEXTAREA') { if (x.value !== y.value) x.value = y.value; return; }
  morphChildren(x, y);
  // свойства форм синхронизируем с атрибутами, как при создании элемента заново
  if (tag === 'INPUT') {
    if (x.type === 'checkbox' || x.type === 'radio') x.checked = y.hasAttribute('checked');
    else { const v = y.getAttribute('value') ?? ''; if (x.value !== v) x.value = v; }
  } else if (tag === 'SELECT') {
    const opt = [...x.options].find(o => o.hasAttribute('selected')) || x.options[0];
    if (opt && !opt.selected) opt.selected = true;
  }
}
function showLogin(text) {
  ui = Object.assign(freshUi(), { meta: ui.meta, msg: text ? { kind: 'info', text } : null });
  ui.page = 'login';
  if (location.hash && location.hash !== '#login') ui.after = location.hash;
  history.replaceState(null, '', '#login');
  render();
  setTimeout(() => { const el = $('#loginName'); if (el) el.focus(); }, 0);
}

async function router() {
  if (!ui.user) return;
  const h = location.hash.replace(/^#/, '') || 'list';
  const parts = h.split('/');
  let page = parts[0];
  if (page === 'trip') page = parts[2] === 'resources' ? 'resources' : 'card';
  if (!PAGES[page] || page === 'login') page = 'list';
  if (ACCESS[page] && !ACCESS[page]()) { ui.page = 'list'; ui.msg = { kind: 'bad', text: 'Недостаточно прав для этого раздела.' }; history.replaceState(null, '', '#list'); await loadList(); return render(); }
  if (ui.mode !== 'view' && ui.page === 'card' && !(page === 'card' && (parts[1] === 'new' ? ui.mode === 'create' : +parts[1] === ui.tripId))) {
    L('edit_cancel', { type: 'trip', id: ui.tripId || 'new', extra: { reason: 'navigation' } });
    ui.mode = 'view'; ui.draft = null;
  }
  const changed = page !== ui.page || (parts[1] && +parts[1] !== ui.tripId);
  ui.page = page; ui.errors = {};
  if (changed) { ui.msg = ui.keepMsg || null; ui.sideMsg = ui.keepSide || null; ui.newStatus = null; }
  ui.keepMsg = ui.keepSide = null;
  if (changed) L('page_open', { type: 'page', id: h });
  try {
    if (page === 'list') { await loadList(); }
    else if (page === 'card') {
      if (parts[1] === 'new') {
        if (!can.edit()) return (location.hash = '#list');
        if (ui.mode !== 'create') { ui.mode = 'create'; ui.tripId = null; ui.trip = null; ui.draft = { origin: '', destination: '', cargo: '', mass_t: '', dep: '', arr: '', note: '', status: 'plan' }; }
      } else {
        const id = +parts[1];
        if (ui.mode === 'view' || id !== ui.tripId) { ui.mode = 'view'; ui.draft = null; }
        ui.tripId = id; ui.trip = null;
        const sp = spinner();
        try { ui.trip = await api('GET', `/api/trips/${id}`); } finally { clearTimeout(sp); }
      }
    } else if (page === 'resources') {
      ui.tripId = +parts[1]; ui.res = null;
      const sp = spinner();
      let r;
      try { r = await api('GET', `/api/trips/${ui.tripId}/resources`); } finally { clearTimeout(sp); }
      const dOk = r.drivers.find(x => x.id === r.trip.driver_id && !x.busy), vOk = r.vehicles.find(x => x.id === r.trip.vehicle_id && !x.busy && !x.small);
      ui.res = { ...r, driver: dOk ? dOk.id : null, vehicle: vOk ? vOk.id : null };
      L('resources_open', { type: 'trip', id: ui.tripId });
    } else if (page === 'refs') { await loadRefs(); }
    else if (page === 'users') { const [u, d] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/drivers')]); ui.users = u; ui.drivers = d; }
    else if (page === 'logs') { if (changed) ui.logPage = 0; await loadLogs(); }
  } catch (e) {
    if (e.status === 401) return;
    ui.msg = { kind: 'bad', text: e.message };
    if (page === 'card' || page === 'resources') { ui.page = 'list'; history.replaceState(null, '', '#list'); try { await loadList(); } catch {} }
  }
  // прокрутка — до обновления DOM: макет ещё актуален, браузеру не нужен принудительный пересчёт (forced reflow)
  if (changed) window.scrollTo(0, 0);
  render();
}
/** «Загрузка…» показывается, только если сервер отвечает дольше 300 мс: при быстром ответе
    страница меняется один раз, без промежуточной заглушки и лишней перерисовки */
const spinner = () => setTimeout(render, 300);
async function loadList() { ui.trips = await api('GET', '/api/trips'); }
async function loadRefs() { const [d, v] = await Promise.all([api('GET', '/api/drivers'), api('GET', '/api/vehicles')]); ui.drivers = d; ui.vehicles = v; }
const LOG_PAGE = 25;   // 25 строк на страницу ограничивают размер DOM журнала.
async function loadLogs() {
  const qs = new URLSearchParams(Object.entries(ui.logF).filter(([, v]) => v));
  qs.set('limit', LOG_PAGE); qs.set('offset', (ui.logPage || 0) * LOG_PAGE);
  ui.logs = await api('GET', '/api/logs?' + qs.toString());
}
function go(hash) { if (location.hash === hash) router(); else location.hash = hash; }
window.addEventListener('hashchange', router);

function validateTrip(d) {
  const e = {};
  if (!d.origin.trim()) e.origin = 'Укажите пункт отправления';
  if (!d.destination.trim()) e.destination = 'Укажите пункт назначения';
  else if (d.origin.trim().toLowerCase() === d.destination.trim().toLowerCase()) e.destination = 'Совпадает с пунктом отправления';
  if (!d.cargo.trim()) e.cargo = 'Укажите наименование груза';
  const m = +String(d.mass_t).replace(',', '.');
  if (!String(d.mass_t).trim() || !(m > 0) || m > 40) e.mass_t = 'Число от 0,1 до 40';
  const a = ruToIso(d.dep), b = ruToIso(d.arr);
  if (!a) e.dep = 'Формат: ДД.ММ.ГГГГ, ЧЧ:ММ';
  if (!b) e.arr = 'Формат: ДД.ММ.ГГГГ, ЧЧ:ММ';
  else if (a && b <= a) e.arr = 'Прибытие позже отправления';
  return e;
}
const tripPayload = d => ({ origin: d.origin, destination: d.destination, cargo: d.cargo, mass_t: String(d.mass_t).replace(',', '.'), dep: ruToIso(d.dep), arr: ruToIso(d.arr), note: d.note });
function periodIso(f, t) {
  const a = ruToIso(f, false), b = ruToIso(t, false);
  if (!a || !b) return { err: 'Некорректная дата. Формат: ДД.ММ.ГГГГ' };
  if (a > b) return { err: 'Начало периода позже его окончания. Исправьте даты.' };
  return { a, b };
}

const ACT = {
  async login() {
    const login = ($('#loginName') || {}).value || '', password = ($('#loginPass') || {}).value || '';
    ui.loginName = login;
    if (!login.trim() || !password) { ui.msg = { kind: 'bad', text: 'Введите логин и пароль.' }; return render(); }
    try {
      ui.user = await api('POST', '/api/login', { login, password });
      Logger.enable(true);
      ui.msg = null;
      const target = ui.after && ui.after !== '#login' ? ui.after : '#list';
      ui.after = null; ui.page = '';
      go(target);
    } catch (e) { ui.msg = { kind: 'bad', text: e.message }; render(); const p = $('#loginPass'); if (p) p.focus(); }
  },
  async logout() {
    L('logout_click', { type: 'user', id: ui.user.login });
    await Logger.flush();
    try { await api('POST', '/api/logout'); } catch {}
    Logger.enable(false);
    history.replaceState(null, '', '#login');
    showLogin('Вы вышли из системы.');
  },
  search() {
    const old = { ...ui.applied };
    ui.applied = { q: ui.query, status: ui.statusSel };
    L('search_submit', { type: 'trip_list', id: 'search', changes: { query: { old: old.q, new: ui.applied.q } } });
    render();
  },
  search_reset() { ui.query = ''; ui.statusSel = 'all'; ui.applied = { q: '', status: 'all' }; L('search_reset', { type: 'trip_list', id: 'search' }); render(); },
  toggle_active() {
    const on = ui.applied.status !== 'active';
    ui.applied.status = ui.statusSel = on ? 'active' : 'all';
    L(on ? 'filter_active' : 'filter_all', { type: 'trip_list', id: 'active' }); render();
  },
  card_open(el) { L('card_open', { type: 'trip', id: el.dataset.id }); },
  trip_new() { L('trip_create_start', { type: 'trip', id: 'new' }); ui.mode = 'view'; go('#trip/new'); },
  edit_start() {
    const t = ui.trip;
    ui.draft = { ...t, dep: isoToRu(t.dep), arr: isoToRu(t.arr), mass_t: num(t.mass_t) };
    ui.mode = 'edit'; ui.msg = null; ui.sideMsg = null;
    L('card_edit_start', { type: 'trip', id: t.id }); render();
  },
  edit_cancel() {
    L('edit_cancel', { type: 'trip', id: ui.tripId || 'new' });
    const wasCreate = ui.mode === 'create';
    ui.mode = 'view'; ui.errors = {}; ui.draft = null;
    if (wasCreate) go('#list'); else { ui.msg = { kind: 'info', text: 'Изменения отменены, прежние данные сохранены.' }; render(); }
  },
  async trip_save() {
    ui.errors = validateTrip(ui.draft);
    if (Object.keys(ui.errors).length) { ui.msg = { kind: 'bad', text: 'Проверьте выделенные поля.' }; L('trip_save_check', { type: 'trip', id: ui.tripId, outcome: 'failure', extra: { fields: Object.keys(ui.errors).join(',') } }); return render(); }
    try {
      const r = await api('PUT', `/api/trips/${ui.tripId}`, tripPayload(ui.draft));
      ui.trip = await api('GET', `/api/trips/${ui.tripId}`);
      ui.mode = 'view'; ui.draft = null; ui.msg = { kind: '', text: r.changed ? 'Изменения сохранены.' : 'Данные не изменились.' };
    } catch (e) { ui.errors = e.fields; ui.msg = { kind: 'bad', text: e.message }; }
    render();
  },
  async trip_create() {
    ui.errors = validateTrip(ui.draft);
    if (Object.keys(ui.errors).length) { ui.msg = { kind: 'bad', text: 'Заполните обязательные поля корректно.' }; L('trip_create_check', { type: 'trip', id: 'new', outcome: 'failure', extra: { fields: Object.keys(ui.errors).join(',') } }); return render(); }
    try {
      const t = await api('POST', '/api/trips', tripPayload(ui.draft));
      ui.mode = 'view'; ui.draft = null;
      ui.keepMsg = { kind: '', text: `Перевозка № ${t.id} создана. Назначьте водителя и транспорт.` };
      go(`#trip/${t.id}`);
    } catch (e) { ui.errors = e.fields; ui.msg = { kind: 'bad', text: e.message }; render(); }
  },
  async trip_delete() {
    const t = ui.trip;
    if (!confirm(`Удалить перевозку № ${t.id} «${route(t)}»?`)) return;
    try { await api('DELETE', `/api/trips/${t.id}`); ui.keepMsg = { kind: 'info', text: `Перевозка № ${t.id} удалена.` }; go('#list'); }
    catch (e) { ui.msg = { kind: 'bad', text: e.message }; render(); }
  },
  res_open() {},
  res_cancel() { L('resources_cancel', { type: 'trip', id: ui.tripId }); },
  async res_save() {
    const r = ui.res;
    try {
      await api('POST', `/api/trips/${r.trip.id}/assign`, { driver_id: r.driver, vehicle_id: r.vehicle });
      ui.keepSide = { kind: '', text: 'Назначение сохранено.' };
      go(`#trip/${r.trip.id}`);
    } catch (e) {
      ui.msg = { kind: 'bad', text: e.message };
      try { const fresh = await api('GET', `/api/trips/${r.trip.id}/resources`); Object.assign(r, fresh); } catch {}
      render();
    }
  },
  async status_save() {
    const t = ui.trip, ns = ui.newStatus || t.status;
    if (ns === t.status) { ui.sideMsg = { kind: 'bad', text: 'Выберите новый статус.' }; return render(); }
    try {
      await api('POST', `/api/trips/${t.id}/status`, { status: ns });
      ui.trip = await api('GET', `/api/trips/${t.id}`); ui.newStatus = null;
      ui.sideMsg = { kind: '', text: `Статус изменён: «${STATUS[ns]}». Сведения доступны логисту и руководителю.` };
    } catch (e) { ui.sideMsg = { kind: 'bad', text: e.message }; }
    render();
  },
  st_period(a) {
    const [f, t] = periodOf(a.dataset.id); ui.st.from = f; ui.st.to = t;
    L('period_quick', { type: 'stats', id: a.dataset.id, changes: { period: { old: '', new: `${f}–${t}` } } });
    return ACT.stats_show();
  },
  rep_period(a) {
    const [f, t] = periodOf(a.dataset.id); ui.rep.from = f; ui.rep.to = t; ui.rep.err = null;
    L('period_quick', { type: 'report', id: a.dataset.id, changes: { period: { old: '', new: `${f}–${t}` } } });
    render();
  },
  async stats_show() {
    const p = periodIso(ui.st.from, ui.st.to);
    if (p.err) { ui.st.err = p.err; ui.st.shown = null; L('stats_check', { type: 'stats', id: 'period', outcome: 'failure', extra: { error: 'invalid_period' } }); return render(); }
    try { ui.st.err = null; ui.st.shown = await api('GET', `/api/stats?from=${p.a}&to=${p.b}`); }
    catch (e) { ui.st.err = e.message; ui.st.shown = null; }
    render();
  },
  async report_generate() {
    const r = ui.rep, p = periodIso(r.from, r.to);
    if (p.err) { r.err = p.err; return render(); }
    if (!Object.values(r.ind).some(Boolean)) { r.err = 'Выберите хотя бы один показатель.'; L('report_check', { type: 'report', id: 'indicators', outcome: 'failure', extra: { error: 'no_indicators' } }); return render(); }
    try {
      const ind = Object.keys(r.ind).filter(k => r.ind[k]).join(',');
      const res = await api('GET', `/api/report?from=${p.a}&to=${p.b}&ind=${ind}`);
      r.err = null; r.result = { ...res, ind: { ...r.ind } };
      go('#report');
    } catch (e) { r.err = e.message; render(); }
  },
  report_save() {
    const r = ui.rep.result;
    const rows = [['№', 'Маршрут', 'Груз', 'Масса, т', 'Отправление', 'Прибытие', 'Водитель', 'Транспорт', 'Статус'],
      ...r.trips.map(t => [t.id, route(t), t.cargo, num(t.mass_t), isoToRu(t.dep), isoToRu(t.arr), t.driver_name || '', t.vehicle_name || '', STATUS[t.status]])];
    download(`otchet_${isoToRu(r.from)}-${isoToRu(r.to)}.csv`, '﻿' + rows.map(x => x.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n'), 'text/csv');
    L('report_save', { type: 'report', id: `${r.from}..${r.to}`, extra: { format: 'csv' } });
    ui.msg = { kind: '', text: 'Отчёт сохранён в файл CSV.' }; render();
  },
  report_print() { const r = ui.rep.result; L('report_print', { type: 'report', id: `${r.from}..${r.to}` }); Logger.flush(); setTimeout(() => window.print(), 50); },

  driver_new() { ui.dEdit = { full_name: '', phone: '', license: '', active: true }; ui.dMsg = null; ui.errors = {}; render(); requestAnimationFrame(() => $('#drivers').scrollIntoView({ block: 'start' })); },
  driver_edit(el) { const d = ui.drivers.find(x => x.id === +el.dataset.id); ui.dEdit = { ...d, active: !!d.active }; ui.dMsg = null; ui.errors = {}; render(); requestAnimationFrame(() => $('#drivers .row.rule').scrollIntoView({ block: 'center' })); },
  driver_cancel() { ui.dEdit = null; ui.errors = {}; ui.dMsg = null; render(); },
  async driver_save() {
    const d = ui.dEdit;
    try {
      await api(d.id ? 'PUT' : 'POST', d.id ? `/api/drivers/${d.id}` : '/api/drivers', d);
      ui.dEdit = null; ui.errors = {}; ui.dMsg = { kind: '', text: 'Сведения о водителе сохранены.' }; await loadRefs();
    } catch (e) { ui.errors = prefix(e.fields, 'd_'); ui.dMsg = { kind: 'bad', text: e.message }; }
    render();
  },
  vehicle_new() { ui.vEdit = { model: '', plate: '', capacity_t: '', active: true }; ui.vMsg = null; ui.errors = {}; render(); requestAnimationFrame(() => $('#vehicles').scrollIntoView({ block: 'start' })); },
  vehicle_edit(el) { const v = ui.vehicles.find(x => x.id === +el.dataset.id); ui.vEdit = { ...v, capacity_t: num(v.capacity_t), active: !!v.active }; ui.vMsg = null; ui.errors = {}; render(); requestAnimationFrame(() => $('#vehicles .row.rule').scrollIntoView({ block: 'center' })); },
  vehicle_cancel() { ui.vEdit = null; ui.errors = {}; ui.vMsg = null; render(); },
  async vehicle_save() {
    const v = ui.vEdit;
    try {
      await api(v.id ? 'PUT' : 'POST', v.id ? `/api/vehicles/${v.id}` : '/api/vehicles', v);
      ui.vEdit = null; ui.errors = {}; ui.vMsg = { kind: '', text: 'Сведения о транспорте сохранены.' }; await loadRefs();
    } catch (e) { ui.errors = prefix(e.fields, 'v_'); ui.vMsg = { kind: 'bad', text: e.message }; }
    render();
  },

  user_new() { ui.uEdit = { login: '', full_name: '', role: 'logist', driver_id: '', active: true, password: '' }; ui.msg = null; ui.errors = {}; render(); },
  user_edit(el) { const u = ui.users.find(x => x.id === +el.dataset.id); ui.uEdit = { ...u, active: !!u.active, password: '', driver_id: u.driver_id || '' }; ui.msg = null; ui.errors = {}; render(); requestAnimationFrame(() => $('.row.rule').scrollIntoView({ block: 'center' })); },
  user_cancel() { ui.uEdit = null; ui.errors = {}; ui.msg = null; render(); },
  async user_save() {
    const u = ui.uEdit;
    try {
      await api(u.id ? 'PUT' : 'POST', u.id ? `/api/users/${u.id}` : '/api/users', u);
      ui.uEdit = null; ui.errors = {}; ui.msg = { kind: '', text: 'Учётная запись сохранена.' };
      ui.users = await api('GET', '/api/users');
    } catch (e) { ui.errors = prefix(e.fields, 'u_'); ui.msg = { kind: 'bad', text: e.message }; }
    render();
  },

  async logs_load() { ui.logPage = 0; try { await loadLogs(); ui.msg = null; } catch (e) { ui.msg = { kind: 'bad', text: e.message }; } render(); },
  async logs_prev() { ui.logPage = Math.max(0, ui.logPage - 1); try { await loadLogs(); } catch (e) { ui.msg = { kind: 'bad', text: e.message }; } render(); },
  async logs_next() { ui.logPage++; try { await loadLogs(); } catch (e) { ui.msg = { kind: 'bad', text: e.message }; } render(); },
  async logs_clear() {
    if (!confirm('Удалить все записи журнала событий? Перед удалением рекомендуется скачать журнал.')) return;
    try { const r = await api('DELETE', '/api/logs'); ui.logF = { login: '', action: '', outcome: '' }; ui.logPage = 0; await loadLogs(); ui.msg = { kind: 'info', text: `Удалено записей: ${r.deleted}.` }; }
    catch (e) { ui.msg = { kind: 'bad', text: e.message }; }
    render();
  },

  async password_save() {
    const p = ui.pwd; ui.errors = {};
    if (!p.old) ui.errors.p_old = 'Введите текущий пароль';
    if (p.new.length < 6) ui.errors.p_new = 'Не короче 6 символов';
    else if (p.new !== p.rep) ui.errors.p_rep = 'Пароли не совпадают';
    if (Object.keys(ui.errors).length) { ui.msg = null; return render(); }
    try { await api('POST', '/api/me/password', { old: p.old, new: p.new }); ui.pwd = { old: '', new: '', rep: '' }; ui.msg = { kind: '', text: 'Пароль изменён. Другие сеансы этой учётной записи завершены.' }; }
    catch (e) { ui.errors = prefix(e.fields, 'p_'); ui.msg = { kind: 'bad', text: e.message }; }
    render();
  }
};
const prefix = (f, p) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [p + k, v]));

const focusOld = new WeakMap();
document.addEventListener('focusin', e => {
  if (!e.target.matches('.ctl')) return;
  focusOld.set(e.target, e.target.value);
  if (e.target.dataset.mask) { e.target.select(); e.target._fresh = true; }
});
document.addEventListener('mouseup', e => { if (e.target._fresh) { e.preventDefault(); e.target._fresh = false; } });
document.addEventListener('keydown', e => { if (e.target._fresh) e.target._fresh = false; }, true);

const SETTERS = {
  search_q: v => (ui.query = v),
  st_from: v => (ui.st.from = v), st_to: v => (ui.st.to = v), rep_from: v => (ui.rep.from = v), rep_to: v => (ui.rep.to = v),
  p_old: v => (ui.pwd.old = v), p_new: v => (ui.pwd.new = v), p_rep: v => (ui.pwd.rep = v),
  lf_action: v => (ui.logF.action = v)
};
document.addEventListener('input', e => {
  const f = e.target.dataset.f; if (!f) return;
  if (e.target.dataset.mask) { const m = applyMask(e.target.value, e.target.dataset.mask); if (m !== e.target.value) e.target.value = m; }
  const v = e.target.value;
  if (SETTERS[f]) SETTERS[f](v);
  else if (f.startsWith('d_') && ui.dEdit) ui.dEdit[f.slice(2)] = v;
  else if (f.startsWith('v_') && ui.vEdit) ui.vEdit[f.slice(2)] = v;
  else if (f.startsWith('u_') && ui.uEdit) ui.uEdit[f.slice(2)] = v;
  else if (ui.draft && f in ui.draft) ui.draft[f] = v;
});
const NO_LOG = /^(p_|u_password|login|password)/;     // пароли и учётные данные в журнал не пишутся
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.f) {
    const old = focusOld.get(el) ?? '';
    if (old !== el.value && !NO_LOG.test(el.dataset.f)) L('field_change', { type: 'field', id: el.dataset.f, changes: { [el.dataset.f]: { old, new: el.value } }, extra: ui.tripId ? { trip: ui.tripId } : {} });
    focusOld.set(el, el.value);
    if ((el.dataset.f === 'dep' || el.dataset.f === 'arr') && ui.draft) {
      const er = validateTrip(ui.draft);
      for (const k of ['dep', 'arr']) { if (String(ui.draft[k]).trim() && er[k]) ui.errors[k] = er[k]; else delete ui.errors[k]; }
      if (ui.errors.dep || ui.errors.arr) L('date_check', { type: 'field', id: el.dataset.f, outcome: 'failure', extra: { error: ui.errors[el.dataset.f] || '' } });
      render();
    }
    return;
  }
  const s = el.dataset.s;
  if (s) {
    const v = el.value;
    if (s === 'status_filter') {
      const old = ui.applied.status; ui.statusSel = v; ui.applied.status = v;
      L(v === 'active' ? 'filter_active' : 'filter_status', { type: 'trip_list', id: v, changes: { status_filter: { old, new: v } } });
      render();
    } else if (s === 'status_new') { L('status_select', { type: 'trip', id: ui.tripId, changes: { status: { old: ui.trip.status, new: v } } }); ui.newStatus = v; }
    else if (s === 'u_role' && ui.uEdit) { ui.uEdit.role = v; render(); }
    else if (s === 'u_driver_id' && ui.uEdit) ui.uEdit.driver_id = v;
    else if (s.startsWith('lf_')) ui.logF[s.slice(3)] = v;
    return;
  }
  if (el.dataset.ind) {
    ui.rep.ind[el.dataset.ind] = el.checked;
    L('report_indicator_toggle', { type: 'indicator', id: el.dataset.ind, changes: { [el.dataset.ind]: { old: !el.checked, new: el.checked } } });
    return;
  }
  const c = el.dataset.c;
  if (c) {
    const [obj, key] = c.startsWith('d_') ? [ui.dEdit, c.slice(2)] : c.startsWith('v_') ? [ui.vEdit, c.slice(2)] : [ui.uEdit, c.slice(2)];
    if (obj) obj[key] = el.checked;
  }
});
document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target.dataset.form;
  if (f === 'search') ACT.search();
  else if (f === 'login') ACT.login();
});
document.addEventListener('click', e => {
  const demo = e.target.closest('[data-demo]');
  if (demo) { $('#loginName').value = demo.dataset.demo; $('#loginPass').value = demo.dataset.pw; $('#loginPass').focus(); return; }
  const pk = e.target.closest('[data-pick]');
  if (pk && !pk.disabled && ui.res && ui.page === 'resources') {
    const kind = pk.dataset.pick, v = +pk.dataset.id, list = kind === 'driver' ? ui.res.drivers : ui.res.vehicles;
    if (ui.res[kind] !== v) {
      const old = list.find(x => x.id === ui.res[kind]), cur = list.find(x => x.id === v);
      L(kind === 'driver' ? 'driver_select' : 'vehicle_select', { type: kind, id: v, changes: { [kind]: { old: old ? old.name : '', new: cur.name } } });
      ui.res[kind] = v; ui.msg = null;
      if (ui.res.driver && ui.res.vehicle) L('availability_check', { type: 'trip', id: ui.res.trip.id, extra: { driver: ui.res.driver, vehicle: ui.res.vehicle, mode: 'auto' } });
      render();
    }
    return;
  }
  const a = e.target.closest('[data-act]');
  if (a && !a.disabled && !a.classList.contains('disabled') && ACT[a.dataset.act] && !(a.type === 'submit')) {
    if (a.tagName !== 'A') e.preventDefault();
    ACT[a.dataset.act](a);
    return;
  }
  const nav = e.target.closest('button[data-nav]');
  if (nav) go('#' + nav.dataset.nav);
});

const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
let cal = null;
function calClose() { const p = $('#calPop'); if (p) p.remove(); cal = null; }
function calOpen(key) {
  const input = document.querySelector(`[data-f="${key}"]`); if (!input) return;
  const kind = input.dataset.mask;
  const iso = ruToIso(input.value, kind === 'dt');
  const base = iso ? new Date(iso.length > 10 ? iso : iso + 'T00:00') : new Date();
  if (!iso) base.setHours(8, 0);
  cal = { key, kind, input, old: input.value, y: base.getFullYear(), m: base.getMonth(), d: iso ? base.getDate() : null, hh: base.getHours(), mm: base.getMinutes() - base.getMinutes() % 5 };
  L('calendar_open', { type: 'field', id: key });
  calDraw();
}
function calDraw() {
  // геометрию поля читаем до изменения DOM, чтобы не вызывать принудительный пересчёт макета
  const r = cal.input.getBoundingClientRect(), sx = scrollX, sy = scrollY, cw = document.documentElement.clientWidth;
  let p = $('#calPop');
  if (!p) { p = document.createElement('div'); p.id = 'calPop'; p.className = 'cal'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Календарь'); document.body.appendChild(p); }
  const first = (new Date(cal.y, cal.m, 1).getDay() + 6) % 7, days = new Date(cal.y, cal.m + 1, 0).getDate();
  let cells = '';
  for (let i = 0; i < first; i++) cells += '<span></span>';
  for (let d = 1; d <= days; d++) cells += `<button type="button" data-day="${d}"${d === cal.d ? ' class="on"' : ''}>${d}</button>`;
  const opt = (n, step, v) => Array.from({ length: n / step }, (_, i) => i * step).map(x => `<option value="${x}"${x === v ? ' selected' : ''}>${pad(x)}</option>`).join('');
  p.innerHTML = `<div class="cal-head"><button type="button" data-mon="-1" aria-label="Предыдущий месяц">‹</button><b>${MONTHS[cal.m]} ${cal.y}</b><button type="button" data-mon="1" aria-label="Следующий месяц">›</button></div>
    <div class="cal-grid"><i>Пн</i><i>Вт</i><i>Ср</i><i>Чт</i><i>Пт</i><i>Сб</i><i>Вс</i>${cells}</div>
    ${cal.kind === 'dt' ? `<div class="cal-time"><span>Время</span><select name="cal_hour" aria-label="Часы" data-cal-h>${opt(24, 1, cal.hh)}</select><b>:</b><select name="cal_min" aria-label="Минуты" data-cal-m>${opt(60, 5, cal.mm)}</select></div>` : ''}
    <div class="cal-foot"><button type="button" class="btn primary" data-cal-ok${cal.d ? '' : ' disabled'}>Готово</button><button type="button" class="btn" data-cal-x>Отмена</button></div>`;
  p.style.left = Math.max(8, Math.min(r.left + sx, sx + cw - 288 - 8)) + 'px';
  p.style.top = (r.bottom + sy + 8) + 'px';
}
function calApply() {
  const d = `${pad(cal.d)}.${pad(cal.m + 1)}.${cal.y}`, v = cal.kind === 'dt' ? `${d}, ${pad(cal.hh)}:${pad(cal.mm)}` : d;
  const el = cal.input, old = cal.old, key = cal.key;
  el.value = v; el.dispatchEvent(new Event('input', { bubbles: true }));
  calClose();
  if (old !== v) L('field_change', { type: 'field', id: key, changes: { [key]: { old, new: v } }, extra: { method: 'calendar' } });
  focusOld.set(el, v);
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-cal]');
  if (b) { e.preventDefault(); e.stopPropagation(); if (cal && cal.key === b.dataset.cal) calClose(); else { calClose(); calOpen(b.dataset.cal); } return; }
  const p = e.target.closest('#calPop');
  if (!p) { if (cal) calClose(); return; }
  e.stopPropagation();
  const mon = e.target.closest('[data-mon]');
  if (mon) { cal.m += +mon.dataset.mon; if (cal.m < 0) { cal.m = 11; cal.y--; } if (cal.m > 11) { cal.m = 0; cal.y++; } cal.d = null; return calDraw(); }
  const day = e.target.closest('[data-day]');
  if (day) { cal.d = +day.dataset.day; if (cal.kind === 'd') return calApply(); return calDraw(); }
  if (e.target.closest('[data-cal-ok]') && cal.d) return calApply();
  if (e.target.closest('[data-cal-x]')) return calClose();
}, true);
document.addEventListener('change', e => {
  if (!cal) return;
  if (e.target.matches('[data-cal-h]')) { cal.hh = +e.target.value; e.stopImmediatePropagation(); }
  if (e.target.matches('[data-cal-m]')) { cal.mm = +e.target.value; e.stopImmediatePropagation(); }
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && cal) calClose(); });
addEventListener('resize', () => { if (cal) calDraw(); });

try {
  if (/[?&]ux=1\b/.test(location.search) || sessionStorage.getItem('ux_state_v1')) {
    const s = document.createElement('script'); s.src = '/ux.js'; document.body.appendChild(s);
  }
} catch {}
setTimeout(() => document.body.classList.remove('booting'), 3000);
(async function start() {
  try { ui.meta = await api('GET', '/api/meta'); } catch {}
  try {
    const me = await api('GET', '/api/me');
    if (me) { ui.user = me; Logger.enable(true); ui.page = ''; if (!location.hash || location.hash === '#login') history.replaceState(null, '', '#list'); return router(); }
  } catch {}
  showLogin(null);
})();
