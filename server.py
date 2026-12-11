#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Локальный HTTP-сервер приложения «Грузоперевозки»."""
import argparse
import csv
import gzip
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
import webbrowser
from datetime import datetime, timedelta, timezone
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

BASE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(BASE, 'static')
DB_PATH = os.path.join(BASE, 'gruzoperevozki.db')

SESSION_HOURS = 8
PBKDF2_ITER = 200_000
LOGIN_MAX_FAILS = 5
LOGIN_LOCK_MIN = 5

ROLES = {'admin': 'Администратор', 'logist': 'Логист', 'manager': 'Руководитель', 'driver': 'Водитель'}
STATUS = {'plan': 'Запланировано', 'way': 'В пути', 'delay': 'Задержка', 'done': 'Выполнено'}
TRANSITIONS = {'plan': ['way'], 'way': ['delay', 'done'], 'delay': ['way', 'done'], 'done': []}

CAN_EDIT_TRIPS = {'admin', 'logist'}
CAN_VIEW_STATS = {'admin', 'logist', 'manager'}
CAN_EDIT_REFS = {'admin', 'logist'}
CAN_CHANGE_STATUS = {'admin', 'logist', 'driver'}

# База данных
SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS drivers (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  phone     TEXT NOT NULL DEFAULT '',
  license   TEXT NOT NULL DEFAULT '',
  active    INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS vehicles (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  model      TEXT NOT NULL,
  plate      TEXT NOT NULL UNIQUE,
  capacity_t REAL NOT NULL CHECK (capacity_t > 0),
  active     INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  login      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash  TEXT NOT NULL,
  salt       TEXT NOT NULL,
  full_name  TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('admin','logist','manager','driver')),
  driver_id  INTEGER REFERENCES drivers(id),
  active     INTEGER NOT NULL DEFAULT 1,
  fails      INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token    TEXT PRIMARY KEY,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created  TEXT NOT NULL,
  expires  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trips (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  origin      TEXT NOT NULL,
  destination TEXT NOT NULL,
  cargo       TEXT NOT NULL,
  mass_t      REAL NOT NULL CHECK (mass_t > 0 AND mass_t <= 40),
  dep         TEXT NOT NULL,          -- ГГГГ-ММ-ДДTЧЧ:ММ
  arr         TEXT NOT NULL,
  driver_id   INTEGER REFERENCES drivers(id),
  vehicle_id  INTEGER REFERENCES vehicles(id),
  status      TEXT NOT NULL DEFAULT 'plan' CHECK (status IN ('plan','way','delay','done')),
  note        TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  CHECK (arr > dep)
);
CREATE TABLE IF NOT EXISTS status_history (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id   INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  old       TEXT,
  new       TEXT NOT NULL,
  user_id   INTEGER REFERENCES users(id),
  at        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL,
  user_id     INTEGER,
  login       TEXT,
  role        TEXT,
  action      TEXT NOT NULL,
  object_type TEXT NOT NULL DEFAULT '',
  object_id   TEXT NOT NULL DEFAULT '',
  outcome     TEXT NOT NULL DEFAULT 'success',
  changes     TEXT,
  context     TEXT
);
CREATE TABLE IF NOT EXISTS ux_sessions (
  id          TEXT PRIMARY KEY,
  respondent  TEXT NOT NULL,
  pilot       INTEGER NOT NULL DEFAULT 0,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_trips_dep ON trips(dep);
CREATE INDEX IF NOT EXISTS ix_logs_ts ON logs(ts);
"""


def now_iso():
    return datetime.now().strftime('%Y-%m-%dT%H:%M:%S')


def db():
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA foreign_keys = ON')
    return con


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), PBKDF2_ITER).hex()
    return h, salt


def check_password(password, pass_hash, salt):
    h, _ = hash_password(password, salt)
    return hmac.compare_digest(h, pass_hash)


DEMO_USERS = [
    ('admin', 'admin123', 'Администратор системы', 'admin', None),
    ('petrov', 'logist123', 'П. П. Петров', 'logist', None),
    ('sidorov', 'manager123', 'А. А. Сидоров', 'manager', None),
    ('ivanov', 'driver123', 'И. И. Иванов', 'driver', 1),
    ('orlov', 'driver123', 'П. Н. Орлов', 'driver', 2),
]


SEED_TRIPS = [
    (101, 'Уфа', 'Челябинск', 'Металлопрокат', 15, '2026-10-28T08:00', '2026-10-28T16:00', 3, 4, 'done', ''),
    (102, 'Уфа', 'Самара', 'Мебель', 6, '2026-11-01T07:00', '2026-11-01T17:00', 2, 2, 'done', ''),
    (103, 'Казань', 'Уфа', 'Химическая продукция', 9, '2026-11-02T06:00', '2026-11-02T15:00', 1, 1, 'done', ''),
    (104, 'Уфа', 'Казань', 'Оборудование', 8, '2026-11-03T09:00', '2026-11-03T19:00', 1, 1, 'way', ''),
    (105, 'Самара', 'Уфа', 'Стройматериалы', 12, '2026-11-03T08:00', '2026-11-03T18:00', 2, 2, 'delay', 'Затор на трассе М-5'),
    (106, 'Уфа', 'Оренбург', 'Продукты', 5, '2026-11-03T06:00', '2026-11-03T11:00', 3, 3, 'done', ''),
    (107, 'Казань', 'Самара', 'Электроника', 4, '2026-11-03T12:00', '2026-11-03T22:00', None, None, 'plan', ''),
    (108, 'Оренбург', 'Уфа', 'Зерно', 20, '2026-11-10T07:00', '2026-11-10T13:00', 4, 4, 'plan', ''),
]


def seed_data(con, with_users=False):
    """Исходные данные системы. Без пользователей — для сброса перед каждым респондентом UX-теста."""
    t = now_iso()
    con.executemany('''INSERT INTO drivers(id, full_name, phone, license) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                       full_name=excluded.full_name, phone=excluded.phone, license=excluded.license''', [
        (1, 'И. И. Иванов', '+7 917 400-11-22', 'C, CE'),
        (2, 'П. Н. Орлов', '+7 917 400-33-44', 'C, CE'),
        (3, 'С. А. Волков', '+7 917 400-55-66', 'C'),
        (4, 'Д. В. Кузнецов', '+7 917 400-77-88', 'C, CE'),
    ])
    con.executemany('''INSERT INTO vehicles(id, model, plate, capacity_t) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                       model=excluded.model, plate=excluded.plate, capacity_t=excluded.capacity_t''', [
        (1, 'КамАЗ', 'А123АА 02', 15), (2, 'МАЗ', 'В456ВВ 02', 20),
        (3, 'ГАЗон', 'С789СС 02', 5), (4, 'Volvo', 'Е321ЕЕ 02', 25),
    ])
    if with_users:
        for login, pwd, name, role, drv in DEMO_USERS:
            h, s = hash_password(pwd)
            con.execute('INSERT INTO users(login, pass_hash, salt, full_name, role, driver_id) VALUES (?,?,?,?,?,?)',
                        (login, h, s, name, role, drv))
    for tr in SEED_TRIPS:
        con.execute('''INSERT INTO trips(id, origin, destination, cargo, mass_t, dep, arr, driver_id, vehicle_id, status, note,
                       created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,2,?,?)''', (*tr, t, t))
        con.execute('INSERT INTO status_history(trip_id, old, new, user_id, at) VALUES (?,?,?,?,?)', (tr[0], None, tr[9], 2, t))


def init_db(reset=False):
    if reset and os.path.exists(DB_PATH):
        os.remove(DB_PATH)
    fresh = not os.path.exists(DB_PATH)
    con = db()
    con.executescript(SCHEMA)
    if fresh:
        seed_data(con, with_users=True)
        con.commit()
    con.close()
    return fresh


# Журнал событий (серверная часть)
def write_log(con, user, action, obj_type='', obj_id='', outcome='success', changes=None, context=None, ts=None):
    con.execute('''INSERT INTO logs(ts, user_id, login, role, action, object_type, object_id, outcome, changes, context)
                   VALUES (?,?,?,?,?,?,?,?,?,?)''',
                (ts or datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z',
                 user['id'] if user else None, user['login'] if user else None, user['role'] if user else None,
                 action, obj_type, str(obj_id), outcome,
                 json.dumps(changes, ensure_ascii=False) if changes else None,
                 json.dumps(context or {}, ensure_ascii=False)))


def log_row_to_entry(r):
    ctx = json.loads(r['context'] or '{}')
    e = {'timestamp': r['ts']}
    for k in ('elapsed_ms', 'sequence'):
        if k in ctx:
            e[k] = ctx.pop(k)
    e.update({'actor': {'id': r['login'] or 'anonymous', 'role': r['role'] or 'unknown'}, 'action': r['action'],
              'object': {'type': r['object_type'], 'id': r['object_id']}, 'outcome': r['outcome']})
    if r['changes']:
        e['changes'] = json.loads(r['changes'])
    e['context'] = ctx
    return e


# Проверки данных
DT_RE = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$')
D_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def valid_dt(s):
    if not isinstance(s, str) or not DT_RE.match(s):
        return False
    try:
        datetime.strptime(s, '%Y-%m-%dT%H:%M')
        return True
    except ValueError:
        return False


def valid_d(s):
    if not isinstance(s, str) or not D_RE.match(s):
        return False
    try:
        datetime.strptime(s, '%Y-%m-%d')
        return True
    except ValueError:
        return False


def clean_str(v, maxlen=200):
    return str(v or '').strip()[:maxlen]


def validate_trip(d):
    """Возвращает (данные, ошибки по полям)"""
    out, err = {}, {}
    out['origin'] = clean_str(d.get('origin'), 100)
    out['destination'] = clean_str(d.get('destination'), 100)
    out['cargo'] = clean_str(d.get('cargo'), 150)
    out['note'] = clean_str(d.get('note'), 1000)
    if not out['origin']:
        err['origin'] = 'Укажите пункт отправления'
    if not out['destination']:
        err['destination'] = 'Укажите пункт назначения'
    elif out['origin'].lower() == out['destination'].lower():
        err['destination'] = 'Совпадает с пунктом отправления'
    if not out['cargo']:
        err['cargo'] = 'Укажите наименование груза'
    try:
        m = float(str(d.get('mass_t', '')).replace(',', '.'))
        if not (0 < m <= 40):
            raise ValueError
        out['mass_t'] = round(m, 2)
    except (ValueError, TypeError):
        err['mass_t'] = 'Число от 0,1 до 40'
    out['dep'], out['arr'] = d.get('dep'), d.get('arr')
    if not valid_dt(out['dep']):
        err['dep'] = 'Формат: ДД.ММ.ГГГГ, ЧЧ:ММ'
    if not valid_dt(out['arr']):
        err['arr'] = 'Формат: ДД.ММ.ГГГГ, ЧЧ:ММ'
    elif 'dep' not in err and out['arr'] <= out['dep']:
        err['arr'] = 'Прибытие позже отправления'
    return out, err


def find_busy(con, kind, res_id, dep, arr, exclude_trip):
    """Незавершённый рейс, пересекающийся по времени с [dep, arr] для водителя/транспорта"""
    col = 'driver_id' if kind == 'driver' else 'vehicle_id'
    return con.execute(f'''SELECT id FROM trips WHERE {col}=? AND id<>? AND status<>'done' AND dep<? AND arr>? ORDER BY dep LIMIT 1''',
                       (res_id, exclude_trip or 0, arr, dep)).fetchone()


# HTTP
class ApiError(Exception):
    def __init__(self, status, message, extra=None):
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra or {}


ROUTES = []
STATIC_CACHE = {}
COMPRESSIBLE = {'text/html', 'text/css', 'application/javascript', 'text/javascript', 'image/svg+xml'}


def route(method, pattern, roles=None):
    """roles=None — без авторизации; '*' — любой вошедший пользователь; множество — перечисленные роли"""
    rx = re.compile('^' + pattern + '$')

    def deco(fn):
        ROUTES.append((method, rx, roles, fn))
        return fn
    return deco


def trip_row(r):
    return {'id': r['id'], 'origin': r['origin'], 'destination': r['destination'], 'cargo': r['cargo'],
            'mass_t': r['mass_t'], 'dep': r['dep'], 'arr': r['arr'], 'driver_id': r['driver_id'],
            'vehicle_id': r['vehicle_id'], 'status': r['status'], 'note': r['note'],
            'driver_name': r['driver_name'], 'vehicle_name': r['vehicle_name'], 'updated_at': r['updated_at']}


TRIP_SELECT = '''SELECT t.*, d.full_name AS driver_name, v.model || ' · ' || v.plate AS vehicle_name
                 FROM trips t LEFT JOIN drivers d ON d.id=t.driver_id LEFT JOIN vehicles v ON v.id=t.vehicle_id'''


def get_trip(con, user, trip_id):
    r = con.execute(TRIP_SELECT + ' WHERE t.id=?', (trip_id,)).fetchone()
    if not r:
        raise ApiError(404, 'Перевозка не найдена')
    if user['role'] == 'driver' and r['driver_id'] != user['driver_id']:
        raise ApiError(403, 'Рейс не назначен вам')
    return r


@route('POST', '/api/login')
def api_login(h, con, user, body, q):
    login, pwd = clean_str(body.get('login'), 50), str(body.get('password') or '')
    u = con.execute('SELECT * FROM users WHERE login=?', (login,)).fetchone()
    ctx = {'login_attempt': login}
    if u and u['locked_until'] and u['locked_until'] > now_iso():
        write_log(con, None, 'login', 'user', login, 'failure', context={**ctx, 'error': 'locked'}); con.commit()
        raise ApiError(429, f'Слишком много неудачных попыток. Повторите после {u["locked_until"][11:16]}.')
    if not u or not check_password(pwd, u['pass_hash'], u['salt']):
        if u:
            fails = u['fails'] + 1
            lock = (datetime.now() + timedelta(minutes=LOGIN_LOCK_MIN)).strftime('%Y-%m-%dT%H:%M:%S') if fails >= LOGIN_MAX_FAILS else None
            con.execute('UPDATE users SET fails=?, locked_until=? WHERE id=?', (0 if lock else fails, lock, u['id']))
        write_log(con, None, 'login', 'user', login, 'failure', context={**ctx, 'error': 'bad_credentials'}); con.commit()
        raise ApiError(401, 'Неверный логин или пароль')
    if not u['active']:
        write_log(con, None, 'login', 'user', login, 'failure', context={**ctx, 'error': 'inactive'}); con.commit()
        raise ApiError(403, 'Учётная запись заблокирована. Обратитесь к администратору.')
    token = secrets.token_urlsafe(32)
    exp = (datetime.now() + timedelta(hours=SESSION_HOURS)).strftime('%Y-%m-%dT%H:%M:%S')
    con.execute('INSERT INTO sessions(token, user_id, created, expires) VALUES (?,?,?,?)', (token, u['id'], now_iso(), exp))
    con.execute('UPDATE users SET fails=0, locked_until=NULL WHERE id=?', (u['id'],))
    write_log(con, u, 'login', 'user', u['login'], context={'session': token[:8]})
    con.commit()
    h.set_cookie = f'sid={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_HOURS * 3600}'
    return user_public(u)


@route('POST', '/api/logout', '*')
def api_logout(h, con, user, body, q):
    con.execute('DELETE FROM sessions WHERE token=?', (h.session_token,))
    write_log(con, user, 'logout', 'user', user['login'])
    con.commit()
    h.set_cookie = 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
    return {'ok': True}


def user_public(u):
    return {'id': u['id'], 'login': u['login'], 'full_name': u['full_name'], 'role': u['role'],
            'role_name': ROLES[u['role']], 'driver_id': u['driver_id']}


@route('GET', '/api/me', None)
def api_me(h, con, user, body, q):
    return user_public(user) if user else None


@route('POST', '/api/me/password', '*')
def api_password(h, con, user, body, q):
    old, new = str(body.get('old') or ''), str(body.get('new') or '')
    if not check_password(old, user['pass_hash'], user['salt']):
        write_log(con, user, 'password_change', 'user', user['login'], 'failure', context={'error': 'bad_old'}); con.commit()
        raise ApiError(400, 'Текущий пароль указан неверно', {'fields': {'old': 'Неверный пароль'}})
    if len(new) < 6:
        raise ApiError(400, 'Новый пароль — не короче 6 символов', {'fields': {'new': 'Не короче 6 символов'}})
    hsh, salt = hash_password(new)
    con.execute('UPDATE users SET pass_hash=?, salt=? WHERE id=?', (hsh, salt, user['id']))
    con.execute('DELETE FROM sessions WHERE user_id=? AND token<>?', (user['id'], h.session_token))
    write_log(con, user, 'password_change', 'user', user['login'])
    con.commit()
    return {'ok': True}


@route('GET', '/api/trips', '*')
def api_trips(h, con, user, body, q):
    sql, args = TRIP_SELECT, []
    if user['role'] == 'driver':
        sql += ' WHERE t.driver_id=?'
        args.append(user['driver_id'] or -1)
    rows = [trip_row(r) for r in con.execute(sql + ' ORDER BY t.id DESC', args)]
    return rows


@route('GET', r'/api/trips/(\d+)', '*')
def api_trip(h, con, user, body, q, tid):
    r = get_trip(con, user, int(tid))
    hist = [dict(x) for x in con.execute('''SELECT s.old, s.new, s.at, u.full_name AS user FROM status_history s
                                            LEFT JOIN users u ON u.id=s.user_id WHERE trip_id=? ORDER BY s.id''', (tid,))]
    return {**trip_row(r), 'history': hist}


@route('POST', '/api/trips', CAN_EDIT_TRIPS)
def api_trip_create(h, con, user, body, q):
    d, err = validate_trip(body)
    if err:
        write_log(con, user, 'trip_create', 'trip', 'new', 'failure', context={'error': 'validation', 'fields': ','.join(err)}); con.commit()
        raise ApiError(400, 'Проверьте выделенные поля', {'fields': err})
    t = now_iso()
    cur = con.execute('''INSERT INTO trips(origin, destination, cargo, mass_t, dep, arr, note, status, created_by, created_at, updated_at)
                         VALUES (?,?,?,?,?,?,?,'plan',?,?,?)''',
                      (d['origin'], d['destination'], d['cargo'], d['mass_t'], d['dep'], d['arr'], d['note'], user['id'], t, t))
    tid = cur.lastrowid
    con.execute('INSERT INTO status_history(trip_id, old, new, user_id, at) VALUES (?,?,?,?,?)', (tid, None, 'plan', user['id'], t))
    write_log(con, user, 'trip_create', 'trip', tid, changes={k: {'new': d[k]} for k in ('origin', 'destination', 'cargo', 'mass_t', 'dep', 'arr')})
    con.commit()
    return trip_row(get_trip(con, user, tid))


@route('PUT', r'/api/trips/(\d+)', CAN_EDIT_TRIPS)
def api_trip_update(h, con, user, body, q, tid):
    old = get_trip(con, user, int(tid))
    if old['status'] == 'done':
        raise ApiError(409, 'Выполненный рейс изменить нельзя')
    d, err = validate_trip(body)
    if err:
        write_log(con, user, 'trip_save', 'trip', tid, 'failure', context={'error': 'validation', 'fields': ','.join(err)}); con.commit()
        raise ApiError(400, 'Проверьте выделенные поля', {'fields': err})
    # новое время не должно пересекаться с другими рейсами назначенных ресурсов
    for kind, col, name in (('driver', 'driver_id', 'водитель'), ('vehicle', 'vehicle_id', 'транспорт')):
        if old[col]:
            b = find_busy(con, kind, old[col], d['dep'], d['arr'], old['id'])
            if b:
                write_log(con, user, 'trip_save', 'trip', tid, 'failure', context={'error': 'resource_busy', kind: old[col]}); con.commit()
                raise ApiError(409, f'В новое время назначенный {name} занят на перевозке № {b["id"]}', {'fields': {'dep': 'Пересечение с рейсом № %d' % b['id']}})
            if kind == 'vehicle':
                cap = con.execute('SELECT capacity_t FROM vehicles WHERE id=?', (old[col],)).fetchone()['capacity_t']
                if d['mass_t'] > cap:
                    write_log(con, user, 'trip_save', 'trip', tid, 'failure', context={'error': 'over_capacity', 'vehicle': old[col]}); con.commit()
                    raise ApiError(409, f'Масса превышает грузоподъёмность назначенного транспорта ({cap:g} т)', {'fields': {'mass_t': f'Не более {cap:g} т'}})
    changes = {k: {'old': old[k], 'new': d[k]} for k in ('origin', 'destination', 'cargo', 'mass_t', 'dep', 'arr', 'note') if old[k] != d[k]}
    if changes:
        con.execute('''UPDATE trips SET origin=?, destination=?, cargo=?, mass_t=?, dep=?, arr=?, note=?, updated_at=? WHERE id=?''',
                    (d['origin'], d['destination'], d['cargo'], d['mass_t'], d['dep'], d['arr'], d['note'], now_iso(), tid))
    write_log(con, user, 'trip_save', 'trip', tid, changes=changes)
    con.commit()
    return {**trip_row(get_trip(con, user, int(tid))), 'changed': bool(changes)}


@route('DELETE', r'/api/trips/(\d+)', CAN_EDIT_TRIPS)
def api_trip_delete(h, con, user, body, q, tid):
    t = get_trip(con, user, int(tid))
    if t['status'] != 'plan':
        raise ApiError(409, 'Удалить можно только запланированную перевозку')
    con.execute('DELETE FROM trips WHERE id=?', (tid,))
    write_log(con, user, 'trip_delete', 'trip', tid, changes={'route': {'old': f"{t['origin']} → {t['destination']}"}})
    con.commit()
    return {'ok': True}


@route('GET', r'/api/trips/(\d+)/resources', CAN_EDIT_TRIPS)
def api_trip_resources(h, con, user, body, q, tid):
    t = get_trip(con, user, int(tid))
    drivers = []
    for d in con.execute('SELECT * FROM drivers WHERE active=1 OR id=? ORDER BY full_name', (t['driver_id'] or 0,)):
        b = find_busy(con, 'driver', d['id'], t['dep'], t['arr'], t['id'])
        drivers.append({'id': d['id'], 'name': d['full_name'], 'license': d['license'], 'busy': b['id'] if b else None, 'active': d['active']})
    vehicles = []
    for v in con.execute('SELECT * FROM vehicles WHERE active=1 OR id=? ORDER BY model', (t['vehicle_id'] or 0,)):
        b = find_busy(con, 'vehicle', v['id'], t['dep'], t['arr'], t['id'])
        vehicles.append({'id': v['id'], 'name': f"{v['model']} · {v['plate']}", 'capacity': v['capacity_t'],
                         'busy': b['id'] if b else None, 'small': v['capacity_t'] < t['mass_t'], 'active': v['active']})
    return {'trip': trip_row(t), 'drivers': drivers, 'vehicles': vehicles}


@route('POST', r'/api/trips/(\d+)/assign', CAN_EDIT_TRIPS)
def api_trip_assign(h, con, user, body, q, tid):
    t = get_trip(con, user, int(tid))
    if t['status'] == 'done':
        raise ApiError(409, 'Рейс выполнен, назначение изменить нельзя')
    try:
        did, vid = int(body.get('driver_id')), int(body.get('vehicle_id'))
    except (TypeError, ValueError):
        raise ApiError(400, 'Выберите водителя и транспорт')
    d = con.execute('SELECT * FROM drivers WHERE id=? AND active=1', (did,)).fetchone()
    v = con.execute('SELECT * FROM vehicles WHERE id=? AND active=1', (vid,)).fetchone()
    if not d or not v:
        raise ApiError(400, 'Водитель или транспорт не найдены')
    problems = []
    bd, bv = find_busy(con, 'driver', did, t['dep'], t['arr'], t['id']), find_busy(con, 'vehicle', vid, t['dep'], t['arr'], t['id'])
    if bd:
        problems.append(f'водитель {d["full_name"]} занят на перевозке № {bd["id"]}')
    if bv:
        problems.append(f'транспорт {v["model"]} · {v["plate"]} занят на перевозке № {bv["id"]}')
    if v['capacity_t'] < t['mass_t']:
        problems.append(f'грузоподъёмность {v["model"]} ({v["capacity_t"]:g} т) меньше массы груза ({t["mass_t"]:g} т)')
    if problems:
        write_log(con, user, 'resources_save', 'trip', tid, 'failure', context={'error': 'resource_unavailable', 'driver': did, 'vehicle': vid}); con.commit()
        raise ApiError(409, 'Назначение невозможно: ' + '; '.join(problems) + '.')
    con.execute('UPDATE trips SET driver_id=?, vehicle_id=?, updated_at=? WHERE id=?', (did, vid, now_iso(), tid))
    write_log(con, user, 'resources_save', 'trip', tid, changes={
        'driver': {'old': t['driver_name'], 'new': d['full_name']},
        'vehicle': {'old': t['vehicle_name'], 'new': f"{v['model']} · {v['plate']}"}})
    con.commit()
    return trip_row(get_trip(con, user, int(tid)))


@route('POST', r'/api/trips/(\d+)/status', CAN_CHANGE_STATUS)
def api_trip_status(h, con, user, body, q, tid):
    t = get_trip(con, user, int(tid))
    ns = body.get('status')
    err = None
    if ns not in STATUS:
        err = ('bad_status', 'Неизвестный статус')
    elif t['status'] == 'done':
        err = ('trip_completed', 'Рейс завершён, изменение статуса заблокировано')
    elif ns == t['status']:
        err = ('no_change', 'Выберите новый статус')
    elif ns not in TRANSITIONS[t['status']]:
        err = ('invalid_transition', f'Недопустимый переход: «{STATUS[t["status"]]}» → «{STATUS[ns]}»')
    elif ns == 'way' and (not t['driver_id'] or not t['vehicle_id']):
        err = ('no_resources', 'Сначала назначьте водителя и транспорт')
    if err:
        write_log(con, user, 'status_save', 'trip', tid, 'failure', context={'error': err[0], 'requested': ns}); con.commit()
        raise ApiError(409, err[1])
    con.execute('UPDATE trips SET status=?, updated_at=? WHERE id=?', (ns, now_iso(), tid))
    con.execute('INSERT INTO status_history(trip_id, old, new, user_id, at) VALUES (?,?,?,?,?)', (tid, t['status'], ns, user['id'], now_iso()))
    write_log(con, user, 'status_save', 'trip', tid, changes={'status': {'old': t['status'], 'new': ns}})
    con.commit()
    return trip_row(get_trip(con, user, int(tid)))


def period(q):
    f, t = (q.get('from') or [''])[0], (q.get('to') or [''])[0]
    if not valid_d(f) or not valid_d(t):
        raise ApiError(400, 'Некорректная дата. Формат: ДД.ММ.ГГГГ')
    if f > t:
        raise ApiError(400, 'Начало периода позже его окончания. Исправьте даты.')
    return f, t


def trips_in_period(con, f, t):
    return [trip_row(r) for r in con.execute(TRIP_SELECT + ' WHERE substr(t.dep,1,10) BETWEEN ? AND ? ORDER BY t.dep, t.id', (f, t))]


@route('GET', '/api/stats', CAN_VIEW_STATS)
def api_stats(h, con, user, body, q):
    f, t = period(q)
    rows = trips_in_period(con, f, t)
    by = {k: sum(1 for r in rows if r['status'] == k) for k in STATUS}
    write_log(con, user, 'stats_show', 'stats', f'{f}..{t}', 'success' if rows else 'failure',
              context={'total': len(rows)} if rows else {'error': 'no_data'})
    con.commit()
    return {'from': f, 'to': t, 'total': len(rows), 'by_status': by}


@route('GET', '/api/report', CAN_VIEW_STATS)
def api_report(h, con, user, body, q):
    f, t = period(q)
    rows = trips_in_period(con, f, t)
    if not rows:
        write_log(con, user, 'report_generate', 'report', f'{f}..{t}', 'failure', context={'error': 'no_data'}); con.commit()
        raise ApiError(404, 'За выбранный период данных нет')
    ind = (q.get('ind') or [''])[0]
    write_log(con, user, 'report_generate', 'report', f'{f}..{t}', context={'rows': len(rows), 'indicators': ind})
    con.commit()
    return {'from': f, 'to': t, 'trips': rows, 'by_status': {k: sum(1 for r in rows if r['status'] == k) for k in STATUS}}


@route('GET', '/api/drivers', CAN_EDIT_REFS)
def api_drivers(h, con, user, body, q):
    return [dict(r) for r in con.execute('''SELECT d.*, (SELECT COUNT(*) FROM trips t WHERE t.driver_id=d.id AND t.status<>'done') AS open_trips
                                            FROM drivers d ORDER BY d.active DESC, d.full_name''')]


def save_driver(con, user, body, did=None):
    name, phone, lic = clean_str(body.get('full_name'), 100), clean_str(body.get('phone'), 30), clean_str(body.get('license'), 30)
    active = 1 if body.get('active', True) else 0
    err = {}
    if not name:
        err['full_name'] = 'Укажите ФИО'
    if phone and not re.match(r'^[\d\s()+\-]{6,20}$', phone):
        err['phone'] = 'Некорректный телефон'
    if err:
        raise ApiError(400, 'Проверьте выделенные поля', {'fields': err})
    if did:
        if not active and con.execute("SELECT 1 FROM trips WHERE driver_id=? AND status<>'done'", (did,)).fetchone():
            raise ApiError(409, 'У водителя есть незавершённые рейсы — отключить нельзя')
        con.execute('UPDATE drivers SET full_name=?, phone=?, license=?, active=? WHERE id=?', (name, phone, lic, active, did))
    else:
        did = con.execute('INSERT INTO drivers(full_name, phone, license, active) VALUES (?,?,?,?)', (name, phone, lic, active)).lastrowid
    write_log(con, user, 'driver_save', 'driver', did, changes={'full_name': {'new': name}, 'active': {'new': active}})
    con.commit()
    return dict(con.execute('SELECT * FROM drivers WHERE id=?', (did,)).fetchone())


@route('POST', '/api/drivers', CAN_EDIT_REFS)
def api_driver_new(h, con, user, body, q):
    return save_driver(con, user, body)


@route('PUT', r'/api/drivers/(\d+)', CAN_EDIT_REFS)
def api_driver_edit(h, con, user, body, q, did):
    if not con.execute('SELECT 1 FROM drivers WHERE id=?', (did,)).fetchone():
        raise ApiError(404, 'Водитель не найден')
    return save_driver(con, user, body, int(did))


@route('GET', '/api/vehicles', CAN_EDIT_REFS)
def api_vehicles(h, con, user, body, q):
    return [dict(r) for r in con.execute('''SELECT v.*, (SELECT COUNT(*) FROM trips t WHERE t.vehicle_id=v.id AND t.status<>'done') AS open_trips
                                            FROM vehicles v ORDER BY v.active DESC, v.model''')]


def save_vehicle(con, user, body, vid=None):
    model, plate = clean_str(body.get('model'), 60), clean_str(body.get('plate'), 20).upper()
    active = 1 if body.get('active', True) else 0
    err = {}
    if not model:
        err['model'] = 'Укажите марку'
    if not plate:
        err['plate'] = 'Укажите госномер'
    try:
        cap = float(str(body.get('capacity_t', '')).replace(',', '.'))
        if not (0 < cap <= 60):
            raise ValueError
    except (TypeError, ValueError):
        err['capacity_t'] = 'Число от 0,1 до 60'
    if not err and con.execute('SELECT 1 FROM vehicles WHERE plate=? AND id<>?', (plate, vid or 0)).fetchone():
        err['plate'] = 'Такой госномер уже есть'
    if err:
        raise ApiError(400, 'Проверьте выделенные поля', {'fields': err})
    if vid:
        if not active and con.execute("SELECT 1 FROM trips WHERE vehicle_id=? AND status<>'done'", (vid,)).fetchone():
            raise ApiError(409, 'Транспорт назначен на незавершённые рейсы — отключить нельзя')
        con.execute('UPDATE vehicles SET model=?, plate=?, capacity_t=?, active=? WHERE id=?', (model, plate, cap, active, vid))
    else:
        vid = con.execute('INSERT INTO vehicles(model, plate, capacity_t, active) VALUES (?,?,?,?)', (model, plate, cap, active)).lastrowid
    write_log(con, user, 'vehicle_save', 'vehicle', vid, changes={'plate': {'new': plate}, 'active': {'new': active}})
    con.commit()
    return dict(con.execute('SELECT * FROM vehicles WHERE id=?', (vid,)).fetchone())


@route('POST', '/api/vehicles', CAN_EDIT_REFS)
def api_vehicle_new(h, con, user, body, q):
    return save_vehicle(con, user, body)


@route('PUT', r'/api/vehicles/(\d+)', CAN_EDIT_REFS)
def api_vehicle_edit(h, con, user, body, q, vid):
    if not con.execute('SELECT 1 FROM vehicles WHERE id=?', (vid,)).fetchone():
        raise ApiError(404, 'Транспорт не найден')
    return save_vehicle(con, user, body, int(vid))


@route('GET', '/api/users', {'admin'})
def api_users(h, con, user, body, q):
    return [{**user_public(r), 'active': r['active'], 'driver_name': r['driver_name']} for r in
            con.execute('SELECT u.*, d.full_name AS driver_name FROM users u LEFT JOIN drivers d ON d.id=u.driver_id ORDER BY u.active DESC, u.role, u.login')]


def save_user(con, user, body, uid=None):
    login = clean_str(body.get('login'), 50)
    name, role = clean_str(body.get('full_name'), 100), body.get('role')
    pwd = str(body.get('password') or '')
    active = 1 if body.get('active', True) else 0
    drv = body.get('driver_id') or None
    err = {}
    if not uid:
        if not re.match(r'^[A-Za-z0-9_.-]{3,30}$', login):
            err['login'] = 'Латиница, цифры, _ . - (3–30)'
        elif con.execute('SELECT 1 FROM users WHERE login=?', (login,)).fetchone():
            err['login'] = 'Логин занят'
        if len(pwd) < 6:
            err['password'] = 'Не короче 6 символов'
    elif pwd and len(pwd) < 6:
        err['password'] = 'Не короче 6 символов'
    if not name:
        err['full_name'] = 'Укажите ФИО'
    if role not in ROLES:
        err['role'] = 'Выберите роль'
    if role == 'driver':
        try:
            drv = int(drv)
            if not con.execute('SELECT 1 FROM drivers WHERE id=?', (drv,)).fetchone():
                raise ValueError
        except (TypeError, ValueError):
            err['driver_id'] = 'Выберите водителя из справочника'
    else:
        drv = None
    if uid and uid == user['id'] and (role != 'admin' or not active):
        err['role'] = 'Нельзя снять права администратора или заблокировать себя'
    if err:
        raise ApiError(400, 'Проверьте выделенные поля', {'fields': err})
    if uid:
        con.execute('UPDATE users SET full_name=?, role=?, driver_id=?, active=? WHERE id=?', (name, role, drv, active, uid))
        if pwd:
            hsh, salt = hash_password(pwd)
            con.execute('UPDATE users SET pass_hash=?, salt=?, fails=0, locked_until=NULL WHERE id=?', (hsh, salt, uid))
        if pwd or not active:
            con.execute('DELETE FROM sessions WHERE user_id=?', (uid,))
    else:
        hsh, salt = hash_password(pwd)
        uid = con.execute('INSERT INTO users(login, pass_hash, salt, full_name, role, driver_id, active) VALUES (?,?,?,?,?,?,?)',
                          (login, hsh, salt, name, role, drv, active)).lastrowid
    write_log(con, user, 'user_save', 'user', uid, changes={'role': {'new': role}, 'active': {'new': active}, 'password': {'new': '***'} if pwd else None})
    con.commit()
    r = con.execute('SELECT * FROM users WHERE id=?', (uid,)).fetchone()
    return {**user_public(r), 'active': r['active']}


@route('POST', '/api/users', {'admin'})
def api_user_new(h, con, user, body, q):
    return save_user(con, user, body)


@route('PUT', r'/api/users/(\d+)', {'admin'})
def api_user_edit(h, con, user, body, q, uid):
    if not con.execute('SELECT 1 FROM users WHERE id=?', (uid,)).fetchone():
        raise ApiError(404, 'Пользователь не найден')
    return save_user(con, user, body, int(uid))


@route('POST', '/api/log', '*')
def api_log_post(h, con, user, body, q):
    """Пакет событий интерфейса от logger.js. Пользователь и роль берутся из сессии, а не от клиента."""
    items = body.get('events')
    items = [e for e in items[:200] if isinstance(e, dict)] if isinstance(items, list) else []
    for e in items:
        ctx = e.get('context') if isinstance(e.get('context'), dict) else {}
        ctx = {k: v for k, v in ctx.items() if k not in ('ip',)}
        for k in ('elapsed_ms', 'sequence'):
            if k in e:
                ctx[k] = e[k]
        ctx['ip'] = h.client_address[0]
        ctx['user_agent'] = h.headers.get('User-Agent', '')[:200]
        ctx['source'] = 'ui'
        ts = e.get('timestamp') if isinstance(e.get('timestamp'), str) and len(e['timestamp']) <= 30 else None
        obj = e.get('object') if isinstance(e.get('object'), dict) else {}
        write_log(con, user, clean_str(e.get('action'), 60) or 'ui_event', clean_str(obj.get('type'), 40), clean_str(obj.get('id'), 80),
                  'failure' if e.get('outcome') == 'failure' else 'success',
                  e.get('changes') if isinstance(e.get('changes'), dict) else None, ctx, ts)
    con.commit()
    return {'saved': len(items)}


def log_query(con, q):
    sql, args = 'SELECT * FROM logs WHERE 1=1', []
    if (q.get('login') or [''])[0]:
        sql += ' AND login=?'; args.append(q['login'][0])
    if (q.get('action') or [''])[0]:
        sql += ' AND action LIKE ?'; args.append('%' + q['action'][0] + '%')
    if (q.get('outcome') or [''])[0] in ('success', 'failure'):
        sql += ' AND outcome=?'; args.append(q['outcome'][0])
    if (q.get('source') or [''])[0] == 'server':
        sql += " AND (context NOT LIKE '%\"source\": \"ui\"%')"
    return sql, args


@route('GET', '/api/logs', {'admin'})
def api_logs(h, con, user, body, q):
    sql, args = log_query(con, q)
    total = con.execute(sql.replace('SELECT *', 'SELECT COUNT(*)'), args).fetchone()[0]
    try:
        limit = max(1, min(int((q.get('limit') or ['200'])[0] or 200), 1000))
    except ValueError:
        limit = 200
    try:
        offset = max(0, int((q.get('offset') or ['0'])[0] or 0))
    except ValueError:
        offset = 0
    rows = [log_row_to_entry(r) for r in con.execute(sql + ' ORDER BY id DESC LIMIT ? OFFSET ?', args + [limit, offset])]
    logins = [r[0] for r in con.execute('SELECT DISTINCT login FROM logs WHERE login IS NOT NULL ORDER BY login')]
    return {'total': total, 'offset': offset, 'entries': rows, 'logins': logins}


@route('GET', '/api/logs/export', {'admin'})
def api_logs_export(h, con, user, body, q):
    fmt = (q.get('format') or ['jsonl'])[0]
    sql, args = log_query(con, q)
    entries = [log_row_to_entry(r) for r in con.execute(sql + ' ORDER BY id', args)]
    stamp = datetime.now().strftime('%Y%m%d_%H%M')
    if fmt == 'csv':
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(['timestamp', 'actor_id', 'actor_role', 'action', 'object_type', 'object_id', 'outcome', 'changes', 'context'])
        for e in entries:
            w.writerow([e['timestamp'], e['actor']['id'], e['actor']['role'], e['action'], e['object']['type'], e['object']['id'],
                        e['outcome'], json.dumps(e.get('changes'), ensure_ascii=False) if e.get('changes') else '',
                        json.dumps(e['context'], ensure_ascii=False)])
        data, mime = '﻿' + buf.getvalue(), 'text/csv'
    elif fmt == 'txt':
        lines = []
        for e in entries:
            c = e['context']
            s = f"{e['timestamp']}  actor={e['actor']['id']}  role={e['actor']['role']}  action={e['action']}  object={e['object']['type']}:{e['object']['id']}  outcome={e['outcome']}  ip={c.get('ip', '')}"
            for k, v in (e.get('changes') or {}).items():
                if isinstance(v, dict):
                    s += f'  change.{k}="{v.get("old", "")}->{v.get("new", "")}"'
            if c.get('error'):
                s += f"  error={c['error']}"
            lines.append(s)
        data, mime = '\n'.join(lines) + '\n', 'text/plain'
    else:
        fmt = 'jsonl'
        data, mime = ''.join(json.dumps(e, ensure_ascii=False) + '\n' for e in entries), 'application/x-ndjson'
    write_log(con, user, 'log_export', 'log', fmt, context={'records': len(entries)})
    con.commit()
    h.raw_response = (data.encode('utf-8'), mime + '; charset=utf-8', f'gruzoperevozki_log_{stamp}.{fmt}')
    return None


@route('DELETE', '/api/logs', {'admin'})
def api_logs_clear(h, con, user, body, q):
    n = con.execute('SELECT COUNT(*) FROM logs').fetchone()[0]
    con.execute('DELETE FROM logs')
    write_log(con, user, 'log_clear', 'log', 'all', context={'deleted': n})
    con.commit()
    return {'deleted': n}


@route('GET', '/api/meta', None)
def api_meta(h, con, user, body, q):
    return {'roles': ROLES, 'status': STATUS, 'transitions': TRANSITIONS,
            'demo': [{'login': u[0], 'password': u[1], 'role': ROLES[u[3]], 'name': u[2]} for u in DEMO_USERS]}


# UX-тест (ЛР8): сессии респондентов, сброс данных, выгрузка
UX_ROLES = {'admin', 'logist'}


@route('POST', '/api/ux/reset', UX_ROLES)
def api_ux_reset(h, con, user, body, q):
    """Вернуть рейсы и справочники к исходным — каждый респондент начинает с одинакового состояния."""
    con.execute('DELETE FROM status_history'); con.execute('DELETE FROM trips')
    con.execute('UPDATE users SET driver_id = NULL WHERE driver_id > 4')
    con.execute('DELETE FROM drivers WHERE id > 4'); con.execute('DELETE FROM vehicles WHERE id > 4')
    con.execute("DELETE FROM sqlite_sequence WHERE name IN ('trips','drivers','vehicles')") if con.execute(
        "SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'").fetchone() else None
    seed_data(con)
    write_log(con, user, 'ux_reset', 'ux', body.get('respondent', ''))
    con.commit()
    return {'ok': True, 'max_trip_id': max(t[0] for t in SEED_TRIPS)}


@route('POST', '/api/ux/session', UX_ROLES)
def api_ux_save(h, con, user, body, q):
    sid, resp = clean_str(body.get('id'), 64), clean_str(body.get('respondent'), 40)
    if not sid or not resp:
        raise ApiError(400, 'Нет идентификатора сессии или кода респондента')
    con.execute('''INSERT INTO ux_sessions(id, respondent, pilot, started_at, finished_at, data) VALUES (?,?,?,?,?,?)
                   ON CONFLICT(id) DO UPDATE SET respondent=excluded.respondent, pilot=excluded.pilot,
                   finished_at=excluded.finished_at, data=excluded.data''',
                (sid, resp, 1 if body.get('pilot') else 0, clean_str(body.get('started_at'), 40) or now_iso(),
                 clean_str(body.get('finished_at'), 40) or None, json.dumps(body, ensure_ascii=False)))
    con.commit()
    return {'ok': True}


@route('GET', '/api/ux/sessions', UX_ROLES)
def api_ux_list(h, con, user, body, q):
    out = []
    for r in con.execute('SELECT * FROM ux_sessions ORDER BY started_at'):
        d = json.loads(r['data'])
        out.append({'id': r['id'], 'respondent': r['respondent'], 'pilot': bool(r['pilot']), 'started_at': r['started_at'],
                    'finished_at': r['finished_at'], 'attempts': len(d.get('attempts') or []), 'survey': bool(d.get('survey'))})
    return out


@route('DELETE', r'/api/ux/sessions/([\w-]+)', UX_ROLES)
def api_ux_delete(h, con, user, body, q, sid):
    con.execute('DELETE FROM ux_sessions WHERE id = ?', (sid,)); con.commit()
    return {'ok': True}


UX_TASK_COLS = ['respondent', 'pilot', 'order', 'scenario', 'attempt', 'title', 'result', 'score', 'time_s', 'clicks', 'misclicks',
                'errors', 'backtracks', 'navigations', 'assists', 'seq', 'calendar_used', 'dates_typed', 'searches', 'zero_searches',
                'search_successes', 'active_filter_used', 'status_filter_used', 'funnel_form', 'funnel_created', 'funnel_assigned',
                'answer', 'correct', 'limit_s', 'started_at', 'note', 'error_list']
UX_SURVEY_COLS = (['respondent', 'pilot'] + [f'sus{i}' for i in range(1, 11)] + ['sus_score', 'umux1', 'umux2', 'umux_score', 'nps', 'ces', 'csat']
                  + ['likert1', 'likert2', 'likert3', 'comment'])


def ux_rows(con, kind):
    rows = []
    for r in con.execute('SELECT * FROM ux_sessions ORDER BY started_at'):
        d = json.loads(r['data'])
        if kind == 'tasks':
            for a in d.get('attempts') or []:
                rows.append([d['respondent'], int(bool(d.get('pilot')))] + [a.get(k, '') if not isinstance(a.get(k), list) else ' | '.join(map(str, a[k]))
                                                                            for k in UX_TASK_COLS[2:]])
        elif kind == 'survey' and d.get('survey'):
            sv = d['survey']; sus = sv.get('sus') or []; um = sv.get('umux') or []; lk = sv.get('likert') or []
            sus_score = (sum((v - 1) if i % 2 == 0 else (5 - v) for i, v in enumerate(sus)) * 2.5) if len(sus) == 10 else ''
            umux_score = round((sum(um) - 2) * 100 / 12, 1) if len(um) == 2 else ''
            rows.append([d['respondent'], int(bool(d.get('pilot')))] + (sus + [''] * 10)[:10] + [sus_score] + (um + ['', ''])[:2]
                        + [umux_score, sv.get('nps', ''), sv.get('ces', ''), sv.get('csat', '')] + (lk + ['', '', ''])[:3] + [sv.get('comment', '')])
        elif kind == 'events':
            for a in d.get('attempts') or []:
                for e in a.get('events') or []:
                    rows.append([d['respondent'], int(bool(d.get('pilot'))), a.get('scenario'), a.get('attempt'), e.get('t'), e.get('type'), e.get('detail', '')])
    return rows


@route('GET', '/api/ux/export', UX_ROLES)
def api_ux_export(h, con, user, body, q):
    kind = (q.get('kind') or ['tasks'])[0]
    stamp = datetime.now().strftime('%Y%m%d_%H%M')
    if kind == 'json':
        data = json.dumps([json.loads(r['data']) for r in con.execute('SELECT data FROM ux_sessions ORDER BY started_at')], ensure_ascii=False, indent=1)
        h.raw_response = (data.encode('utf-8'), 'application/json; charset=utf-8', f'ux_sessions_{stamp}.json')
        return None
    head = {'tasks': UX_TASK_COLS, 'survey': UX_SURVEY_COLS, 'events': ['respondent', 'pilot', 'scenario', 'attempt', 't_ms', 'type', 'detail']}.get(kind)
    if not head:
        raise ApiError(400, 'kind: tasks | survey | events | json')
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=';')
    w.writerow(head)
    for row in ux_rows(con, kind):
        w.writerow([str(v).replace('.', ',') if isinstance(v, float) else v for v in row])
    h.raw_response = (('\ufeff' + buf.getvalue()).encode('utf-8'), 'text/csv; charset=utf-8', f'ux_{kind}_{stamp}.csv')
    return None


# Обработчик запросов
class Handler(BaseHTTPRequestHandler):
    server_version = 'Gruzoperevozki/1.0'

    def log_message(self, fmt, *args):
        if '/api/' in (args[0] if args else ''):
            sys.stderr.write('%s  %s\n' % (self.log_date_time_string(), fmt % args))

    def _session_user(self, con):
        self.session_token = None
        c = cookies.SimpleCookie(self.headers.get('Cookie', ''))
        if 'sid' not in c:
            return None
        tok = c['sid'].value
        r = con.execute('''SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
                           WHERE s.token=? AND s.expires>? AND u.active=1''', (tok, now_iso())).fetchone()
        if r:
            self.session_token = tok
        return r

    def _send(self, status, payload=None, ctype='application/json; charset=utf-8', filename=None, raw=None, headers=None):
        body = raw if raw is not None else json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        for k, v in (headers or {'Cache-Control': 'no-store'}).items():
            self.send_header(k, v)
        self.send_header('X-Content-Type-Options', 'nosniff')
        if filename:
            self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
        if getattr(self, 'set_cookie', None):
            self.send_header('Set-Cookie', self.set_cookie)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def _api(self, method):
        url = urlparse(self.path)
        q = parse_qs(url.query)
        self.set_cookie = None
        self.raw_response = None
        con = db()
        try:
            for m, rx, roles, fn in ROUTES:
                mt = rx.match(url.path)
                if m != method or not mt:
                    continue
                user = self._session_user(con)
                if roles is not None:
                    if not user:
                        raise ApiError(401, 'Требуется вход в систему')
                    if roles != '*' and user['role'] not in roles:
                        write_log(con, user, 'access_denied', 'api', f'{method} {url.path}', 'failure', context={'error': 'forbidden'}); con.commit()
                        raise ApiError(403, 'Недостаточно прав для этого действия')
                body = {}
                if method in ('POST', 'PUT', 'DELETE'):
                    n = int(self.headers.get('Content-Length') or 0)
                    if n > 1_000_000:
                        raise ApiError(413, 'Слишком большой запрос')
                    if n:
                        try:
                            body = json.loads(self.rfile.read(n).decode('utf-8'))
                        except (ValueError, UnicodeDecodeError):
                            raise ApiError(400, 'Некорректный JSON')
                    if not isinstance(body, dict):
                        raise ApiError(400, 'Некорректный JSON')
                res = fn(self, con, user, body, q, *mt.groups())
                if self.raw_response:
                    data, ctype, fname = self.raw_response
                    return self._send(200, ctype=ctype, filename=fname, raw=data)
                return self._send(200, res)
            raise ApiError(404, 'Метод API не найден')
        except ApiError as e:
            self._send(e.status, {'error': e.message, **e.extra})
        except sqlite3.IntegrityError as e:
            self._send(409, {'error': 'Нарушение целостности данных: ' + str(e)})
        except Exception as e:      # noqa
            import traceback
            traceback.print_exc()
            self._send(500, {'error': 'Внутренняя ошибка сервера'})
        finally:
            con.close()

    def _static(self):
        path = urlparse(self.path).path
        if path in ('', '/'):
            path = '/index.html'
        full = os.path.normpath(os.path.join(STATIC, path.lstrip('/')))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            full = os.path.join(STATIC, 'index.html')
        st = os.stat(full)
        etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
        ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
        if ctype.startswith('text/') or ctype in ('application/javascript',):
            ctype += '; charset=utf-8'
        # кеш с проверкой: браузер хранит файл и спрашивает «не изменился ли» (ETag → 304 без тела)
        headers = {'Cache-Control': 'no-cache', 'ETag': etag, 'Vary': 'Accept-Encoding'}
        self.set_cookie = None
        if self.headers.get('If-None-Match') == etag:
            self.send_response(304)
            for k, v in headers.items():
                self.send_header(k, v)
            self.end_headers()
            return
        data = STATIC_CACHE.get((full, etag))
        if data is None:
            with open(full, 'rb') as f:
                raw = f.read()
            gz = gzip.compress(raw, 9) if ctype.split(';')[0] in COMPRESSIBLE else None
            data = STATIC_CACHE[(full, etag)] = (raw, gz)
        raw, gz = data
        if gz and 'gzip' in self.headers.get('Accept-Encoding', ''):
            headers['Content-Encoding'] = 'gzip'
            raw = gz
        self._send(200, ctype=ctype, raw=raw, headers=headers)

    def do_GET(self):
        if self.path.startswith('/api/'):
            return self._api('GET')
        self._static()

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        self._api('POST')

    def do_PUT(self):
        self._api('PUT')

    def do_DELETE(self):
        self._api('DELETE')


def cleanup_sessions():
    while True:
        try:
            con = db()
            con.execute('DELETE FROM sessions WHERE expires<?', (now_iso(),))
            con.commit()
            con.close()
        except sqlite3.Error:
            pass
        time.sleep(600)


def main():
    ap = argparse.ArgumentParser(description='Грузоперевозки — локальный сервер')
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=8000)
    ap.add_argument('--reset', action='store_true', help='пересоздать базу данных с начальными данными')
    ap.add_argument('--no-browser', action='store_true')
    a = ap.parse_args()
    mimetypes.add_type('application/javascript', '.js')
    mimetypes.add_type('text/css', '.css')
    fresh = init_db(a.reset)
    threading.Thread(target=cleanup_sessions, daemon=True).start()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    url = f'http://{"127.0.0.1" if a.host in ("0.0.0.0", "") else a.host}:{a.port}/'
    print('=' * 60)
    print(' Грузоперевозки — сервер запущен')
    print(f' Адрес:        {url}')
    print(f' База данных:  {DB_PATH}' + ('  (создана)' if fresh else ''))
    print(' Остановить:   Ctrl+C')
    print('=' * 60)
    if not a.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\nСервер остановлен')


if __name__ == '__main__':
    main()
