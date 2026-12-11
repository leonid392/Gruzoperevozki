#!/usr/bin/env python3
"""Расчёт UX-метрик и построение графиков по JSON-выгрузке сессий."""
import argparse, csv, json, math, os, statistics as st
from collections import Counter, defaultdict

PLAN = [('S1', 1, 'Поиск перевозки'), ('S2', 1, 'Новая перевозка'), ('S3', 1, 'Статус рейса'), ('S2', 2, 'Новая перевозка'),
        ('S4', 1, 'Статистика'), ('S2', 3, 'Новая перевозка'), ('S5', 1, 'Отчёт')]
TASK_LABEL = {('S1', 1): 'S1 Поиск', ('S2', 1): 'S2 Создание · 1', ('S3', 1): 'S3 Статус', ('S2', 2): 'S2 Создание · 2',
              ('S4', 1): 'S4 Статистика', ('S2', 3): 'S2 Создание · 3', ('S5', 1): 'S5 Отчёт'}
SCORE = {'success': 1, 'partial': 0.5, 'fail': 0, 'abandon': 0, 'timeout': 0}

# эталонное время: KLM (Card, Moran, Newell)
# K — нажатие клавиши (0,28 с, средний наборщик), P — наведение мышью (1,1 с), B — нажатие/отпускание кнопки (0,1 с),
# H — перенос руки клавиатура↔мышь (0,4 с), M — мыслительная подготовка (1,35 с)
KLM_T = {'K': .28, 'P': 1.1, 'B': .1, 'H': .4, 'M': 1.35}
def klm(seq):
    return sum(KLM_T[c] for c in seq if c in KLM_T)
def field(n):
    return 'MPBBH' + 'K' * n + 'H'
S2_LEN = {1: (3, 5, 5, 2, 12, 12), 2: (6, 6, 6, 1, 12, 12), 3: (3, 12, 6, 2, 12, 12)}
KLM_SEQ = {
    ('S1', 1): 'M' + 'PBBH' + 'K' * 6 + 'H' + 'M' + 'PBB',                                   # поле поиска, «зерно»+Enter, найти карточку, открыть
    ('S3', 1): 'M' + 'PBB' + 'M' + 'PBB' + 'PBB' + 'PBB',                                     # открыть рейс 104, раскрыть список статусов, выбрать, сохранить
    ('S4', 1): 'M' + 'PBB' + 'PBB' + 'M' + 'PBBH' + 'K' * 2 + 'H',                            # раздел «Статистика», «Показать», прочитать, ввести ответ
    ('S5', 1): 'M' + 'PBB' + field(8) + 'M' + 'PBB' + 'PBB' + 'M' + 'PBB',                   # «Отчёты», дата конца, снять показатель, «Сформировать», «Сохранить»
}
for a, lens in S2_LEN.items():
    KLM_SEQ[('S2', a)] = 'M' + 'PBB' + ''.join(field(n) for n in lens) + 'PBB' + ('M' + 'PBB') * 3 + 'PBB'
KLM_S = {k: round(klm(v), 1) for k, v in KLM_SEQ.items()}

def f(x, d=1):
    if x is None or (isinstance(x, float) and math.isnan(x)): return '—'
    s = f'{x:.{d}f}' if isinstance(x, float) or d else str(x)
    return s.replace('.', ',')
pct = lambda a, b: (a / b * 100) if b else float('nan')
def wald(x, n, z=1.96):
    """Скорректированный интервал Вальда (Agresti–Coull) — рекомендован Sauro & Lewis для малых выборок"""
    if not n: return (float('nan'), float('nan'))
    p = (x + z * z / 2) / (n + z * z); h = z * math.sqrt(p * (1 - p) / (n + z * z))
    return max(0, p - h) * 100, min(1, p + h) * 100
def sus_score(a):
    return sum((v - 1) if i % 2 == 0 else (5 - v) for i, v in enumerate(a)) * 2.5
def umux_score(a):
    return (a[0] + a[1] - 2) * 100 / 12

OK, MID, BAD, NA = 'Соответствует', 'Пограничное', 'Не соответствует', 'Не измерялась'
def grade(v, good, mid=None, higher=True):
    if v is None or (isinstance(v, float) and math.isnan(v)): return NA
    if higher: return OK if v >= good else (MID if mid is not None and v >= mid else BAD)
    return OK if v <= good else (MID if mid is not None and v <= mid else BAD)


def load(path, include_pilot=False):
    data = json.load(open(path, encoding='utf-8'))
    ses = [s for s in data if include_pilot or not s.get('pilot')]
    # если респондент проходил дважды — берём последнюю полную сессию
    by = {}
    for s in sorted(ses, key=lambda s: s.get('started_at', '')):
        if s.get('attempts'): by[s['respondent']] = s
    return list(by.values())


def analyse(sessions):
    A = []
    for s in sessions:
        for a in s['attempts']:
            a = dict(a); a['respondent'] = s['respondent']; A.append(a)
    R = [s['respondent'] for s in sessions]
    n_att = len(A)
    M = []
    def add(group, name, formula, data, value, bench, status, concl, num=None):
        M.append({'group': group, 'metric': name, 'formula': formula, 'data': data, 'value': value, 'benchmark': bench,
                  'status': status, 'conclusion': concl, 'num': num})

    G = 'Эффективность (время и успех)'
    succ = sum(a['result'] == 'success' for a in A)
    tsr = pct(succ, n_att); lo, hi = wald(succ, n_att)
    by_task = defaultdict(list)
    for a in A: by_task[(a['scenario'], a['attempt'])].append(a)
    worst = min(by_task, key=lambda k: sum(x['result'] == 'success' for x in by_task[k]) / len(by_task[k])) if by_task else None
    wtsr = pct(sum(x['result'] == 'success' for x in by_task[worst]), len(by_task[worst])) if worst else float('nan')
    add(G, 'Task Success Rate (TSR)', 'успешные / все попытки × 100 %', f'{succ} из {n_att} попыток ({len(R)} респ. × {len(PLAN)} заданий)',
        f'{f(tsr)} %', '≥ 78 % (NN/g)', grade(tsr, 78, 70),
        f'95 % ДИ (скорр. Вальд): {f(lo, 0)}–{f(hi, 0)} %. Наименьший успех — {TASK_LABEL.get(worst, worst)}: {f(wtsr, 0)} %.', tsr)

    times = {k: [x['time_s'] for x in v if x['result'] == 'success'] for k, v in by_task.items()}
    med = {k: (st.median(v) if v else float('nan')) for k, v in times.items()}
    ratio = {k: med[k] / KLM_S[k] for k in med if not math.isnan(med[k])}
    over = [k for k, r in ratio.items() if r > 3]
    over2 = [k for k, r in ratio.items() if 2 < r <= 3]
    t_txt = '; '.join(f'{TASK_LABEL[k]}: {f(med[k])} с (KLM {f(KLM_S[k])} с)' for k in sorted(med, key=lambda k: list(TASK_LABEL).index(k)))
    add(G, 'Time on Task (медиана)', 'медиана времени успешных попыток по заданию; эталон — модель KLM (опытный пользователь)',
        t_txt, f'{f(st.median([x["time_s"] for x in A if x["result"] == "success"]) if succ else float("nan"))} с (все успешные)',
        'медиана ≤ 2 × KLM (новичок); ≤ 3 × — пограничное', BAD if over else (MID if over2 else OK),
        ('Дольше всего относительно эталона: ' + ', '.join(f'{TASK_LABEL[k]} ({f(ratio[k])} × KLM)' for k in sorted(ratio, key=ratio.get, reverse=True)[:2]) + '.') if ratio else '',
        None)

    comp = sum(SCORE[a['result']] for a in A) / n_att if n_att else float('nan')
    part = sum(a['result'] == 'partial' for a in A)
    add(G, 'Completion rate (с частичным успехом)', 'Σ(успех = 1; частично = 0,5; неуспех = 0) / все попытки', f'успех {succ}, частично {part}, неуспех {n_att - succ - part}',
        f(comp, 2), '≥ 0,78', grade(comp, .78, .70), 'Частичный успех — рейс создан с одной-двумя неточностями или отчёт не с теми параметрами.', comp)

    s2 = {k[1]: med.get(('S2', k[1])) for k in by_task if k[0] == 'S2'}
    t1, t3 = s2.get(1), s2.get(3)
    learn = (t1 - t3) / t1 * 100 if t1 and t3 and not math.isnan(t1) and not math.isnan(t3) else float('nan')
    per_r = []
    for r in R:
        tt = {a['attempt']: a['time_s'] for a in A if a['respondent'] == r and a['scenario'] == 'S2'}
        if 1 in tt and 3 in tt and tt[1]: per_r.append((tt[1] - tt[3]) / tt[1] * 100)
    add(G, 'Learnability (кривая обучения)', '(T₁ − T₃) / T₁ × 100 %, S2 «Новая перевозка», медианы времени попыток 1 и 3',
        f'T₁ = {f(t1)} с, T₂ = {f(s2.get(2))} с, T₃ = {f(t3)} с', f'{f(learn)} %', 'снижение ≥ 30–50 %', grade(learn, 30, 20),
        f'По респондентам: {", ".join(f(x, 0) + " %" for x in per_r)}.' if per_r else '', learn)

    ab = sum(a['result'] == 'abandon' for a in A); to = sum(a['result'] == 'timeout' for a in A)
    abr = pct(ab, n_att)
    add(G, 'Abandonment rate', 'брошено / начатых × 100 %', f'брошено {ab} из {n_att}; истекло время {to}', f'{f(abr)} %', '≤ 20 %', grade(abr, 20, 25, False),
        'Брошенным считается нажатие «Не получается»; превышение лимита времени учтено отдельно как неуспех.', abr)

    ef = sum(a['errors'] == 0 for a in A); efr = pct(ef, n_att)
    add(G, 'Error-free rate', 'попытки без ошибок / все попытки × 100 %', f'{ef} из {n_att}', f'{f(efr)} %', '≥ 80 %', grade(efr, 80, 70), '', efr)

    G = 'Ошибки и затраты'
    errs = sum(a['errors'] for a in A)
    actions = sum(sum(1 for e in a.get('events', []) if e['type'] in ('click', 'misclick', 'input', 'date')) for a in A)
    er = pct(errs, n_att)
    kinds = Counter(e.split(':')[0] for a in A for e in a.get('error_list') or [])
    KN = {'search_zero': 'пустой поиск', 'wrong_card': 'не та карточка', 'wrong_section': 'не тот раздел', 'trip_create_check': 'не прошла проверка формы',
          'trip_save_check': 'не прошла проверка формы', 'stats_check': 'неверный период', 'stats_empty': 'пустая статистика', 'report_check': 'не выбраны показатели',
          'wrong_status': 'неверный статус', 'unneeded_assign': 'лишнее назначение', 'trip_deleted': 'удаление рейса', 'wrong_answer': 'неверный ответ',
          'moderator': 'отмечено исследователем'}
    top = ', '.join(f'{KN.get(k, k)} — {v}' for k, v in kinds.most_common(4))
    add(G, 'Error rate', 'ошибки / все попытки × 100 % (ошибка — действие, ведущее от цели)', f'{errs} ошибок на {n_att} попыток',
        f'{f(er)} %', '≤ 10–15 %', grade(er, 10, 15, False), f'Чаще всего: {top}.' if top else 'Ошибок не зафиксировано.', er)
    ept = errs / n_att if n_att else float('nan')
    add(G, 'Errors per task', 'Σ ошибок / число попыток', f'{errs} / {n_att}', f(ept, 2), '≤ 0,5–1', grade(ept, .5, 1, False), '', ept)
    clicks = sum(a['clicks'] for a in A); mis = sum(a['misclicks'] for a in A); mr = pct(mis, clicks)
    mt = Counter()
    for a in A:
        for e in a.get('events', []):
            if e['type'] == 'misclick': mt[e['detail'].split(' «')[0]] += 1
    add(G, 'Misclick rate', 'ложные клики / все клики × 100 % (клик мимо элемента управления или по недоступному)', f'{mis} из {clicks}',
        f'{f(mr)} %', '≤ 5 %', grade(mr, 5, 8, False), ('Куда кликали мимо: ' + ', '.join(f'{k} — {v}' for k, v in mt.most_common(3)) + '.') if mt else '', mr)
    bt = sum(a['backtracks'] for a in A); nv = sum(a['navigations'] for a in A); br = pct(bt, nv)
    add(G, 'Backtracking rate', 'возвраты назад / все переходы × 100 % (A → B → A без сохранения, «Отменить»)', f'{bt} из {nv} переходов',
        f'{f(br)} %', 'минимум (принято: ≤ 10 %, ≤ 20 % — пограничное)', grade(br, 10, 20, False), '', br)
    asn = sum(a['assists'] > 0 for a in A); asr = pct(asn, n_att)
    add(G, 'Assistance rate', 'попытки с помощью исследователя / все попытки × 100 %', f'{asn} из {n_att}', f'{f(asr)} %', '0 % в формальном тесте',
        OK if asn == 0 else (MID if asr <= 5 else BAD), '', asr)

    G = 'Субъективные шкалы'
    SV = [(s['respondent'], s['survey']) for s in sessions if s.get('survey')]
    sus = [sus_score(v['sus']) for _, v in SV]; um = [umux_score(v['umux']) for _, v in SV]
    sm = st.mean(sus) if sus else float('nan')
    add(G, 'SUS', 'Σ(нечётные: оценка − 1; чётные: 5 − оценка) × 2,5', 'по респондентам: ' + ', '.join(f(x) for x in sus), f(sm),
        '≥ 68 — норма, ≥ 80 — отлично', grade(sm, 68, 60) if sm < 80 else OK,
        ('Отлично (≥ 80). ' if sm >= 80 else '') + f'Разброс {f(min(sus))}–{f(max(sus))}.' if sus else '', sm)
    umm = st.mean(um) if um else float('nan')
    add(G, 'UMUX-LITE', '(u₁ + u₂ − 2) × 100 / 12, шкала 1–7', 'по респондентам: ' + ', '.join(f(x) for x in um), f(umm), '≥ 68', grade(umm, 68, 60),
        f'Расхождение с SUS: {f(umm - sm)} балла.' if sus else '', umm)
    seqs = [a['seq'] for a in A if a.get('seq') is not None]
    seq_by = {k: st.mean([x['seq'] for x in v if x.get('seq') is not None]) for k, v in by_task.items()}
    low = [k for k, v in seq_by.items() if v < 5.5]
    seqm = st.mean(seqs) if seqs else float('nan')
    add(G, 'SEQ', 'среднее по шкале 1–7 после каждого задания', '; '.join(f'{TASK_LABEL[k]}: {f(seq_by[k])}' for k in sorted(seq_by, key=lambda k: list(TASK_LABEL).index(k))),
        f(seqm), '≥ 5,5', grade(seqm, 5.5, 5), ('Ниже 5,5: ' + ', '.join(TASK_LABEL[k] for k in low) + '.') if low else 'Все задания не ниже 5,5.', seqm)
    nps_v = [v['nps'] for _, v in SV]
    pro = sum(x >= 9 for x in nps_v); det = sum(x <= 6 for x in nps_v)
    nps = pct(pro, len(nps_v)) - pct(det, len(nps_v)) if nps_v else float('nan')
    add(G, 'NPS', '% промоутеров (9–10) − % критиков (0–6)', f'оценки {", ".join(map(str, nps_v))}: промоутеров {pro}, нейтральных {len(nps_v) - pro - det}, критиков {det}',
        f(nps, 0), '> 0 — хорошо, > 30 — отлично', OK if nps > 0 else (MID if nps == 0 else BAD),
        f'При {len(nps_v)} респондентах один ответ меняет NPS примерно на {100 / len(nps_v):.0f} пунктов — показатель ориентировочный.' if nps_v else '', nps)
    cs = [v['csat'] for _, v in SV]; csat = st.mean(cs) / 5 * 100 if cs else float('nan')
    add(G, 'CSAT', 'среднее (1–5) / 5 × 100 %', f'оценки {", ".join(map(str, cs))}', f'{f(csat)} %', '≥ 80 %', grade(csat, 80, 70), '', csat)
    ce = [v['ces'] for _, v in SV]; cesm = st.mean(ce) if ce else float('nan')
    add(G, 'CES', 'среднее по шкале 1–7 (1 — очень мало усилий)', f'оценки {", ".join(map(str, ce))}', f(cesm), '≤ 2', grade(cesm, 2, 3, False), '', cesm)
    LK = ['Статусы понятны', 'Ввод дат удобен', 'Назначение ресурсов удобно']
    lk = [st.mean(v['likert'][i] for _, v in SV) for i in range(3)] if SV else []
    lkm = st.mean(lk) if lk else float('nan')
    add(G, 'Likert (ad-hoc)', 'среднее по 3 утверждениям, шкала 1–5', '; '.join(f'{LK[i]}: {f(lk[i])}' for i in range(len(lk))), f(lkm),
        'калибровка: ≥ 4,0 — хорошо, ≥ 3,5 — пограничное', grade(lkm, 4, 3.5),
        (f'Слабее всего: «{LK[lk.index(min(lk))]}» ({f(min(lk))}).') if lk else '', lkm)

    G = 'Поведенческие показатели'
    S2A = [a for a in A if a['scenario'] == 'S2']
    fo = sum(a.get('funnel_form', 0) for a in S2A); fc = sum(a.get('funnel_created', 0) for a in S2A)
    fa = sum(a.get('funnel_assigned', 0) for a in S2A); fs = sum(a['result'] == 'success' for a in S2A)
    conv = pct(fs, len(S2A))
    add(G, 'Conversion rate', 'целевые действия / визиты × 100 %: рейс оформлен верно и с ресурсами / попытки S2',
        f'воронка: начато {len(S2A)} → форма открыта {fo} → рейс создан {fc} → ресурсы назначены {fa} → всё верно {fs}', f'{f(conv)} %',
        'по нише; принято ≥ 78 % (как TSR)', grade(conv, 78, 70),
        f'Наибольшие потери: {min([("открытие формы", len(S2A) - fo), ("создание рейса", fo - fc), ("назначение ресурсов", fc - fa), ("точность данных", fa - fs)], key=lambda x: -x[1])[0]}.' if S2A else '', conv)
    pv = bounce = 0
    for a in A:
        ev = a.get('events', [])
        idx = [i for i, e in enumerate(ev) if e['type'] in ('start', 'nav')]
        for j, i in enumerate(idx[:-1]):          # последний экран закрыт концом задания, а не уходом — не считаем
            seg = ev[i + 1: idx[j + 1]]
            # действие на экране — ввод, поиск, нажатие кнопки или выбор элемента; уход через меню, «К списку» или «Назад» действием не считается
            acted = any(e['type'] in ('input', 'date', 'search') or (e['type'] == 'click' and not e['detail'].startswith(('a[#', 'button[profile]')))
                        or (e['type'] == 'app' and not e['detail'].startswith(('page_open', 'card_open', 'resources_open', 'resources_cancel', 'edit_cancel'))) for e in seg)
            pv += 1; bounce += not acted
    bnr = pct(bounce, pv)
    add(G, 'Bounce rate (лабораторный аналог)', 'просмотры экрана без действий до ухода / все просмотры с уходом × 100 %', f'{bounce} из {pv} просмотров',
        f'{f(bnr)} %', '≤ 40–60 %', grade(bnr, 40, 60, False), 'Классический bounce (визит из одной страницы) в лабораторном тесте неприменим: сессия задаётся заданием.', bnr)
    add(G, 'Retention (D1/D7)', 'вернувшиеся через 1/7 дней / новые пользователи × 100 %', 'однократная лабораторная сессия', '—', 'по продукту', NA,
        'Требует повторных визитов: измеряется по журналу входов после внедрения (уникальные пользователи в день 1 и 7).', None)
    users = {r: [a for a in A if a['respondent'] == r] for r in R}
    def adopt(cond): return pct(sum(any(cond(a) for a in v) for v in users.values()), len(users))
    fa_cal = adopt(lambda a: a.get('calendar_used', 0) > 0)
    fa_srch = adopt(lambda a: a.get('searches', 0) > 0)
    fa_flt = adopt(lambda a: a.get('active_filter_used', 0) > 0 or a.get('status_filter_used', 0) > 0)
    add(G, 'Feature adoption', 'использовавших функцию / все респонденты × 100 %',
        f'календарь {f(fa_cal, 0)} %, поиск {f(fa_srch, 0)} %, фильтр статусов/«Активные рейсы» {f(fa_flt, 0)} %', f'календарь {f(fa_cal, 0)} %',
        'по продукту; принято ≥ 50 % для вспомогательных функций', grade(fa_cal, 50, 30),
        'Даты в S2 можно ввести вручную или выбрать в календаре — доля показывает, находят ли календарь.', fa_cal)
    sr = sum(a.get('searches', 0) for a in A); ss = sum(a.get('search_successes', 0) for a in A); sz = sum(a.get('zero_searches', 0) for a in A)
    q0 = [e['detail'] for a in A for e in a.get('events', []) if e['type'] == 'search' and '→ 0' in e['detail']]
    ssr = pct(ss, sr)
    add(G, 'Search success rate', 'поиски с нужным результатом / все поиски × 100 %', f'{ss} из {sr}', f'{f(ssr)} %', '≥ 80 %', grade(ssr, 80, 70), '', ssr)
    zr = pct(sz, sr)
    add(G, 'Zero results rate', 'поиски без результатов / все поиски × 100 %', f'{sz} из {sr}', f'{f(zr)} %', '≤ 5–10 %', grade(zr, 5, 10, False),
        ('Пустые запросы: ' + ', '.join(q.split(' →')[0] for q in q0[:5]) + '.') if q0 else '', zr)

    extra = {'respondents': R, 'n_attempts': n_att, 'klm': {TASK_LABEL[k]: v for k, v in KLM_S.items()}, 'median_time': {TASK_LABEL[k]: v for k, v in med.items()},
             'seq_by_task': {TASK_LABEL[k]: v for k, v in seq_by.items()}, 'sus': dict(zip([r for r, _ in SV], sus)), 'umux': dict(zip([r for r, _ in SV], um)),
             'learn_per_respondent': per_r, 'funnel': [len(S2A), fo, fc, fa, fs], 'error_kinds': dict(kinds), 'misclick_targets': dict(mt),
             'outcomes': {TASK_LABEL[k]: Counter(x['result'] for x in v) for k, v in by_task.items()}}
    return M, A, SV, extra, by_task


# графики
def charts(out, A, SV, extra, by_task):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    fam = 'Inter' if any('Inter' == f.name for f in font_manager.fontManager.ttflist) else 'DejaVu Sans'
    INK, MUTED, GRID = '#15191e', '#646b73', '#e3e0d8'
    C1, C2, C3, C4 = '#257de0', '#f47230', '#00b894', '#f2a600'
    plt.rcParams.update({'font.family': fam, 'font.size': 11, 'axes.edgecolor': GRID, 'axes.labelcolor': MUTED, 'xtick.color': MUTED, 'ytick.color': MUTED,
                         'axes.spines.top': False, 'axes.spines.right': False, 'axes.grid': True, 'grid.color': GRID, 'grid.linewidth': .8, 'axes.axisbelow': True,
                         'figure.dpi': 150, 'savefig.bbox': 'tight', 'savefig.facecolor': 'white'})
    order = [k for k in TASK_LABEL if k in by_task]
    labels = [TASK_LABEL[k] for k in order]
    fmt = lambda v: f'{v:g}'.replace('.', ',')

    fig, ax = plt.subplots(figsize=(9, 3.9))
    cats = [('success', 'Успех', C1), ('partial', 'Частично', C3), ('fail', 'Неуспех', C2), ('abandon', 'Брошено', C4), ('timeout', 'Время вышло', '#8a8f96')]
    left = [0] * len(order)
    for key, name, col in cats:
        vals = [sum(x['result'] == key for x in by_task[k]) / len(by_task[k]) * 100 for k in order]
        if not any(vals): continue
        ax.barh(range(len(order)), vals, left=left, color=col, label=name, height=.6, edgecolor='white', linewidth=2)
        for i, v in enumerate(vals):
            if v >= 12: ax.text(left[i] + v / 2, i, f'{v:.0f} %', ha='center', va='center', color='white', fontsize=10, fontweight='bold')
        left = [l + v for l, v in zip(left, vals)]
    ax.axvline(78, color=INK, lw=1.2, ls=(0, (4, 3))); ax.text(78, -0.75, 'норма TSR 78 %', fontsize=9, color=INK, ha='center')
    ax.set_yticks(range(len(order)), labels); ax.invert_yaxis(); ax.set_xlim(0, 100); ax.set_xlabel('доля попыток, %'); ax.grid(axis='y', visible=False)
    ax.legend(ncol=5, loc='upper center', bbox_to_anchor=(.5, -0.18), frameon=False, fontsize=10)
    fig.savefig(os.path.join(out, 'fig_ux_outcomes.png')); plt.close(fig)

    fig, ax = plt.subplots(figsize=(9, 4.2))
    for i, k in enumerate(order):
        pts = by_task[k]
        for x in pts:
            ok = x['result'] == 'success'
            ax.scatter(x['time_s'], i, s=46, color=C1 if ok else 'white', edgecolor=C1 if ok else C2, linewidth=1.6, zorder=3)
        ts = [x['time_s'] for x in pts if x['result'] == 'success']
        if ts: ax.plot([st.median(ts)] * 2, [i - .3, i + .3], color=INK, lw=2.4, zorder=4)
        kl = KLM_S[k]
        ax.plot([kl, 2 * kl], [i, i], color=GRID, lw=6, zorder=1, solid_capstyle='butt')
    ax.set_yticks(range(len(order)), labels); ax.invert_yaxis(); ax.set_xlabel('время, с'); ax.grid(axis='y', visible=False); ax.set_xlim(left=0)
    from matplotlib.lines import Line2D
    ax.legend(handles=[Line2D([], [], marker='o', ls='', color=C1, label='успех'), Line2D([], [], marker='o', ls='', mfc='white', mec=C2, label='не успех'),
                       Line2D([], [], color=INK, lw=2.4, label='медиана успешных'), Line2D([], [], color=GRID, lw=6, label='эталон: от KLM до 2 × KLM')],
              ncol=4, loc='upper center', bbox_to_anchor=(.5, -0.14), frameon=False, fontsize=10)
    fig.savefig(os.path.join(out, 'fig_ux_time.png')); plt.close(fig)

    fig, ax = plt.subplots(figsize=(7, 4))
    R = sorted({a['respondent'] for a in A})
    for r in R:
        tt = {a['attempt']: a['time_s'] for a in A if a['respondent'] == r and a['scenario'] == 'S2'}
        xs = sorted(tt); ax.plot(xs, [tt[x] for x in xs], color='#b8b4ab', lw=1.2, marker='o', ms=4, zorder=2)
        if xs: ax.text(xs[-1] + .06, tt[xs[-1]], r, fontsize=9, color=MUTED, va='center')
    # медиана — по успешным попыткам, как и в расчёте Learnability; неуспешные попытки показаны пустыми точками
    for r in R:
        for x in A:
            if x['respondent'] == r and x['scenario'] == 'S2' and x['result'] != 'success':
                ax.scatter(x['attempt'], x['time_s'], s=30, color='white', edgecolor=C2, linewidth=1.4, zorder=3)
    meds = [st.median([a['time_s'] for a in A if a['scenario'] == 'S2' and a['attempt'] == n and a['result'] == 'success'] or [float('nan')]) for n in (1, 2, 3)]
    ax.plot(range(1, len(meds) + 1), meds, color=C1, lw=2.6, marker='o', ms=8, zorder=4, label='медиана успешных')
    for n, m in enumerate(meds, 1):
        if math.isnan(m): continue
        ax.annotate(f'{fmt(round(m, 1))} с', (n, m), textcoords='offset points', xytext=(0, 10), ha='center', color=INK, fontweight='bold', fontsize=10)
    if len(meds) == 3 and not any(math.isnan(m) for m in meds): ax.set_title(f'Снижение времени от 1-й к 3-й попытке: {fmt(round((meds[0] - meds[2]) / meds[0] * 100, 1))} %', fontsize=11, color=INK, loc='left')
    ax.set_xticks([1, 2, 3], ['попытка 1\n(Уфа → Пермь)', 'попытка 2\n(Казань → Москва)', 'попытка 3\n(Уфа → Екатеринбург)'])
    ax.set_xlim(.7, 3.4); ax.set_ylim(bottom=0); ax.set_ylabel('время, с'); ax.grid(axis='x', visible=False)
    ax.legend(frameon=False, loc='upper right')
    fig.savefig(os.path.join(out, 'fig_ux_learn.png')); plt.close(fig)

    if SV:
        fig, ax = plt.subplots(figsize=(8, 3.8))
        rs = [r for r, _ in SV]; x = range(len(rs)); w = .36
        su = [sus_score(v['sus']) for _, v in SV]; um = [umux_score(v['umux']) for _, v in SV]
        ax.bar([i - w / 2 - .01 for i in x], su, w, color=C1, label='SUS')
        ax.bar([i + w / 2 + .01 for i in x], um, w, color=C2, label='UMUX-LITE')
        for i in x:
            ax.text(i - w / 2 - .01, su[i] + 1.5, fmt(round(su[i], 1)), ha='center', fontsize=9, color=INK)
            ax.text(i + w / 2 + .01, um[i] + 1.5, fmt(round(um[i], 1)), ha='center', fontsize=9, color=INK)
        for y, t in ((68, 'норма 68'), (80, 'отлично 80')):
            ax.axhline(y, color=INK, lw=1, ls=(0, (4, 3))); ax.text(len(rs) - .5, y + 1, t, fontsize=9, ha='right', color=INK)
        ax.set_xticks(list(x), rs); ax.set_ylim(0, 105); ax.grid(axis='x', visible=False); ax.set_ylabel('баллы, 0–100')
        ax.legend(frameon=False, ncol=2, loc='upper center', bbox_to_anchor=(.5, -0.1))
        fig.savefig(os.path.join(out, 'fig_ux_sus.png')); plt.close(fig)

    fig, ax = plt.subplots(figsize=(9, 3.6))
    means = [st.mean([x['seq'] for x in by_task[k] if x.get('seq') is not None]) for k in order]
    ax.barh(range(len(order)), means, color=C1, height=.55)
    for i, m in enumerate(means): ax.text(m + .08, i, fmt(round(m, 1)), va='center', fontsize=10, color=INK)
    ax.axvline(5.5, color=INK, lw=1.2, ls=(0, (4, 3))); ax.text(5.5, -0.7, 'норма 5,5', fontsize=9, ha='center', color=INK)
    ax.set_yticks(range(len(order)), labels); ax.invert_yaxis(); ax.set_xlim(1, 7.4); ax.set_xticks(range(1, 8)); ax.grid(axis='y', visible=False)
    ax.set_xlabel('SEQ, среднее (1 — очень сложно, 7 — очень легко)')
    fig.savefig(os.path.join(out, 'fig_ux_seq.png')); plt.close(fig)

    fn = extra['funnel']
    if fn[0]:
        fig, ax = plt.subplots(figsize=(8, 3.2))
        names = ['Задание начато', 'Форма открыта', 'Рейс создан', 'Ресурсы назначены', 'Всё верно']
        vals = [v / fn[0] * 100 for v in fn]
        ax.barh(range(5), vals, color=C1, height=.55)
        for i, (v, n) in enumerate(zip(vals, fn)): ax.text(v + 1, i, f'{fmt(round(v, 1))} % ({n})', va='center', fontsize=10, color=INK)
        ax.set_yticks(range(5), names); ax.invert_yaxis(); ax.set_xlim(0, 118); ax.set_xlabel('доля попыток S2, %'); ax.grid(axis='y', visible=False)
        fig.savefig(os.path.join(out, 'fig_ux_funnel.png')); plt.close(fig)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('json'); ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results', 'ux'))
    ap.add_argument('--include-pilot', action='store_true'); ap.add_argument('--no-charts', action='store_true')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    ses = load(a.json, a.include_pilot)
    if not ses: raise SystemExit('Нет сессий для расчёта (пилотные исключены; для отладки --include-pilot).')
    M, A, SV, extra, by_task = analyse(ses)
    json.dump({'metrics': M, 'extra': extra}, open(os.path.join(a.out, 'ux_metrics.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1, default=str)
    with open(os.path.join(a.out, 'ux_metrics.csv'), 'w', encoding='utf-8-sig', newline='') as fh:
        w = csv.writer(fh, delimiter=';'); w.writerow(['Группа', 'Метрика', 'Формула', 'Исходные данные', 'Значение', 'Эталон', 'Статус', 'Вывод'])
        for m in M: w.writerow([m['group'], m['metric'], m['formula'], m['data'], m['value'], m['benchmark'], m['status'], m['conclusion']])
    cols = ['respondent', 'order', 'scenario', 'attempt', 'title', 'result', 'score', 'time_s', 'clicks', 'misclicks', 'errors', 'backtracks', 'navigations', 'assists', 'seq',
            'calendar_used', 'dates_typed', 'searches', 'zero_searches', 'search_successes', 'active_filter_used', 'status_filter_used',
            'funnel_form', 'funnel_created', 'funnel_assigned', 'answer', 'correct', 'note', 'error_list']
    with open(os.path.join(a.out, 'ux_data_tasks.csv'), 'w', encoding='utf-8-sig', newline='') as fh:
        w = csv.writer(fh, delimiter=';'); w.writerow(cols)
        for x in A: w.writerow([(' | '.join(x.get(c) or []) if c == 'error_list' else str(x.get(c, '')).replace('.', ',') if isinstance(x.get(c), float) else x.get(c, '')) for c in cols])
    with open(os.path.join(a.out, 'ux_data_survey.csv'), 'w', encoding='utf-8-sig', newline='') as fh:
        w = csv.writer(fh, delimiter=';')
        w.writerow(['respondent'] + [f'sus{i}' for i in range(1, 11)] + ['SUS', 'umux1', 'umux2', 'UMUX-LITE', 'NPS (0–10)', 'CES (1–7)', 'CSAT (1–5)', 'likert1', 'likert2', 'likert3', 'comment'])
        for r, v in SV:
            w.writerow([r] + v['sus'] + [f(sus_score(v['sus']))] + v['umux'] + [f(umux_score(v['umux']))] + [v['nps'], v['ces'], v['csat']] + v['likert'] + [v.get('comment', '')])
    if not a.no_charts: charts(a.out, A, SV, extra, by_task)
    for m in M: print(f"{m['metric']:<38} {m['value']:<22} {m['status']:<17} {m['data'][:70]}")
    print('KLM, с:', extra['klm'])


if __name__ == '__main__':
    main()
