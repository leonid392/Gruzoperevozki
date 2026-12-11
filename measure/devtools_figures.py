#!/usr/bin/env python3
"""Графики и скриншоты по данным Chrome DevTools Protocol."""
import argparse, asyncio, base64, html, json, os, re
from playwright.async_api import async_playwright
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from run_measurements import scenario

BASE = 'http://127.0.0.1:8000/'
INK, MUTED, GRID, SURF = '#15191e', '#646b73', '#e3e0d8', '#ffffff'
C_SCRIPT, C_STYLE, C_PAINT, C_PARSE = '#257de0', '#f47230', '#00b894', '#f2a600'
C_BLOCK = '#c0392b'
FONT = '"Segoe UI", Roboto, Arial, sans-serif'


def page_html(svg, title, sub, w=1200):
    return f'''<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{{margin:0;background:{SURF};font-family:{FONT};color:{INK}}} .wrap{{padding:28px 36px;width:{w}px}}
h1{{font-size:22px;margin:0 0 4px}} p{{margin:0 0 18px;color:{MUTED};font-size:15px}}
svg text{{font-family:{FONT}}}</style></head><body><div class="wrap"><h1>{html.escape(title)}</h1><p>{html.escape(sub)}</p>{svg}</div></body></html>'''


async def shoot(browser, content, path, w=1272, h=None):
    pg = await browser.new_page(viewport={'width': w, 'height': h or 700}, device_scale_factor=2)
    await pg.set_content(content)
    await pg.wait_for_timeout(200)
    box = await pg.evaluate("(() => { const r = document.querySelector('.wrap').getBoundingClientRect(); return [r.width, r.height]; })()")
    await pg.screenshot(path=path, clip={'x': 0, 'y': 0, 'width': box[0], 'height': box[1]})
    await pg.close()


async def login(pg, user='admin', pwd='admin123'):
    await pg.goto(BASE + '#login')
    await pg.fill('#loginName', user); await pg.fill('#loginPass', pwd)
    await pg.click('button[data-act=login]')
    await pg.wait_for_selector('.card')


def shadow(js):
    return f"(() => {{ const r = document.getElementById('perf-host').shadowRoot; {js} }})()"


CAT = {'Скрипт': ('EvaluateScript', 'FunctionCall', 'TimerFire', 'EventDispatch', 'v8.compile', 'FireAnimationFrame', 'RunMicrotasks', 'v8.run'),
       'Разбор HTML': ('ParseHTML',),
       'Стили и макет': ('UpdateLayoutTree', 'Layout', 'RecalculateStyles', 'ScheduleStyleRecalculation'),
       'Отрисовка': ('Paint', 'PrePaint', 'Layerize', 'Commit', 'CompositeLayers', 'UpdateLayer')}
CAT_COLOR = {'Скрипт': C_SCRIPT, 'Стили и макет': C_STYLE, 'Отрисовка': C_PAINT, 'Разбор HTML': C_PARSE}


def main_thread(ev, url_part):
    """Главный поток рендерера: где была навигация, иначе — где самая длинная задача."""
    names = {(e['pid'], e['tid']): e['args']['name'] for e in ev if e.get('ph') == 'M' and e.get('name') == 'thread_name'}
    cands = [k for k, v in names.items() if v == 'CrRendererMain']
    navs = [e for e in ev if e.get('name') == 'navigationStart']
    if navs:
        pid = max(navs, key=lambda e: e['ts'])['pid']
        for k in cands:
            if k[0] == pid: return k
    return max(cands, key=lambda k: max([e.get('dur', 0) for e in ev if (e.get('pid'), e.get('tid')) == k and e.get('name') == 'RunTask'] or [0]))


def tasks_and_parts(ev, key, t0, t1):
    top = [e for e in ev if (e.get('pid'), e.get('tid')) == key and e.get('name') == 'RunTask' and e.get('ph') == 'X' and t0 <= e['ts'] <= t1]
    parts = []
    for cat, names in CAT.items():
        for e in ev:
            if (e.get('pid'), e.get('tid')) == key and e.get('ph') == 'X' and e.get('name') in names and t0 <= e['ts'] <= t1 and e.get('dur', 0) > 300:
                parts.append((cat, e['ts'], e['dur']))
    return top, parts


def timeline_svg(top, parts, t0, span_ms, marks, width=1128, highlight_long=True, tick=100):
    """Две дорожки: задачи главного потока (серые, часть сверх 50 мс — красная) и их состав по категориям."""
    L, R, rowh = 150, 20, 34
    W = width - L - R
    x = lambda us: L + (us - t0) / 1000 / span_ms * W
    y1, y2 = 40, 40 + rowh + 18
    out = [f'<svg width="{width}" height="{y2 + rowh + 96}" viewBox="0 -14 {width} {y2 + rowh + 96}" xmlns="http://www.w3.org/2000/svg">']
    for ms_ in range(0, int(span_ms) + 1, tick):
        xx = L + ms_ / span_ms * W
        out.append(f'<line x1="{xx:.1f}" y1="30" x2="{xx:.1f}" y2="{y2 + rowh + 8}" stroke="{GRID}"/>')
        out.append(f'<text x="{xx:.1f}" y="{y2 + rowh + 26}" font-size="13" fill="{MUTED}" text-anchor="middle">{ms_} мс</text>')
    out.append(f'<text x="0" y="{y1 + 22}" font-size="14" fill="{INK}">Задачи потока</text>')
    out.append(f'<text x="0" y="{y2 + 22}" font-size="14" fill="{INK}">Состав работы</text>')
    for e in top:
        dur = e['dur'] / 1000
        if dur < 0.4: continue
        xs, xe = x(e['ts']), x(e['ts'] + e['dur'])
        out.append(f'<rect x="{xs:.1f}" y="{y1}" width="{max(1.5, xe - xs):.1f}" height="{rowh}" fill="#b8bcc2"><title>Задача {dur:.1f} мс</title></rect>')
        if highlight_long and dur > 50:
            xb = x(e['ts'] + 50000)
            out.append(f'<rect x="{xb:.1f}" y="{y1}" width="{xe - xb:.1f}" height="{rowh}" fill="{C_BLOCK}"/>')
            out.append(f'<text x="{(xs + xe) / 2:.1f}" y="{y1 - 8}" font-size="14" font-weight="700" fill="{INK}" text-anchor="middle">Long task {dur:.0f} мс (блокировка {dur - 50:.0f} мс сверх 50 мс)</text>')
    for cat, ts, dur in parts:
        xs, xe = x(ts), x(ts + dur)
        out.append(f'<rect x="{xs:.1f}" y="{y2}" width="{max(1.2, xe - xs):.1f}" height="{rowh}" fill="{CAT_COLOR[cat]}"/>')
    prev_x, level = -1e9, 0
    for label, ts in marks:                       # близкие подписи разносим по высоте, чтобы не налезали
        xx = x(ts)
        level = (level + 1) % 2 if xx - prev_x < 120 else 0
        ty = 24 - level * 17
        prev_x = xx
        out.append(f'<line x1="{xx:.1f}" y1="{ty + 4}" x2="{xx:.1f}" y2="{y2 + rowh + 6}" stroke="{INK}" stroke-width="2" stroke-dasharray="4 3"/>')
        out.append(f'<text x="{xx + 4:.1f}" y="{ty}" font-size="13" font-weight="700" fill="{INK}">{label}</text>')
    lx, ly = L, y2 + rowh + 56
    items = [('Задача (до 50 мс)', '#b8bcc2')] + ([('Сверх 50 мс (Long task)', C_BLOCK)] if highlight_long else []) + [(k, CAT_COLOR[k]) for k in CAT]
    for name, col in items:
        out.append(f'<rect x="{lx}" y="{ly - 12}" width="14" height="14" rx="2" fill="{col}"/><text x="{lx + 20}" y="{ly}" font-size="13" fill="{INK}">{name}</text>')
        lx += 30 + len(name) * 7.4
    out.append('</svg>')
    return ''.join(out)


def line_svg(xs, ys, width, height, ylabel, yfmt, color=C_SCRIPT, ymin=None, ymax=None, xlabel='с'):
    L, R, T, B = 70, 20, 16, 36
    W, H = width - L - R, height - T - B
    lo = ymin if ymin is not None else min(ys); hi = ymax if ymax is not None else max(ys)
    if hi == lo: hi = lo + 1
    import math
    raw = (hi - lo) / 4; mag = 10 ** math.floor(math.log10(raw)); step_y = min((m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= raw))
    hi = lo + step_y * 4
    X = lambda v: L + (v - xs[0]) / ((xs[-1] - xs[0]) or 1) * W
    Y = lambda v: T + H - (v - lo) / (hi - lo) * H
    out = [f'<svg width="{width}" height="{height}" viewBox="0 0 {width} {height}" xmlns="http://www.w3.org/2000/svg">']
    for k in range(5):
        v = lo + (hi - lo) * k / 4
        out.append(f'<line x1="{L}" y1="{Y(v):.1f}" x2="{L + W}" y2="{Y(v):.1f}" stroke="{GRID}"/><text x="{L - 8}" y="{Y(v) + 4:.1f}" font-size="12" fill="{MUTED}" text-anchor="end">{yfmt(v)}</text>')
    step = 10
    for t in range(0, int(xs[-1] - xs[0]) + 1, step):
        out.append(f'<text x="{X(xs[0] + t):.1f}" y="{T + H + 22}" font-size="12" fill="{MUTED}" text-anchor="middle">{t} {xlabel}</text>')
    pts = ' '.join(f'{X(a):.1f},{Y(b):.1f}' for a, b in zip(xs, ys))
    out.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2" stroke-linejoin="round"/>')
    out.append(f'<text x="{L}" y="{T - 2}" font-size="13" fill="{INK}" font-weight="600">{ylabel}</text>')
    out.append('</svg>')
    return ''.join(out)


async def run(out):
    os.makedirs(out, exist_ok=True)
    async with async_playwright() as p:
        exe = '/usr/bin/google-chrome' if os.path.exists('/usr/bin/google-chrome') else None
        browser = await p.chromium.launch(executable_path=exe, args=['--no-sandbox', '--enable-precise-memory-info'])
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 800})
        pg = await ctx.new_page()
        await login(pg)
        cdp = await ctx.new_cdp_session(pg)
        await cdp.send('Performance.enable')

        # Coverage: тот же сценарий, что в run_measurements.py (реальные клики, ввод и наведение мыши)
        sheets = {}
        cdp.on('CSS.styleSheetAdded', lambda e: sheets.__setitem__(e['header']['styleSheetId'], e['header'].get('sourceURL', '')))
        await pg.goto(BASE + '#list'); await pg.wait_for_selector('.card')
        await cdp.send('DOM.enable'); await cdp.send('CSS.enable')
        await cdp.send('CSS.startRuleUsageTracking')
        await scenario(pg)
        for h in ['#users', '#logs', '#profile', '#trip/107/resources', '#trip/new', '#reports', '#stats', '#refs', '#trip/104', '#list']:
            await pg.evaluate(f'location.hash = "{h}"'); await pg.wait_for_timeout(500)
        usage = (await cdp.send('CSS.stopRuleUsageTracking'))['ruleUsage']
        sid = next(k for k, v in sheets.items() if v.endswith('style.css'))
        text = (await cdp.send('CSS.getStyleSheetText', {'styleSheetId': sid}))['text']
        used = [(u['startOffset'], u['endOffset']) for u in usage if u['styleSheetId'] == sid and u['used']]
        mask = bytearray(len(text))
        for a, b in used: mask[a:b] = b'\x01' * (b - a)
        used_b = sum(mask); total = len(text); share = 1 - used_b / total

        # Память (как Performance monitor): метрики каждые 0,5 с во время сценария панели «проход по функциям»
        await pg.goto(BASE + '?perf=1#list'); await pg.wait_for_selector('.card')
        await pg.evaluate(shadow("r.querySelector('.tg').click();"))
        await pg.wait_for_timeout(300)
        await pg.evaluate(shadow("r.querySelector('[data-a=tour]').click();"))
        samples, t_start = [], None
        for _ in range(160):
            m = {x['name']: x['value'] for x in (await cdp.send('Performance.getMetrics'))['metrics']}
            t_start = t_start or m['Timestamp']
            samples.append((m['Timestamp'] - t_start, m['JSHeapUsedSize'] / 1048576, m['Nodes']))
            await pg.wait_for_timeout(500)
            busy = await pg.evaluate(shadow("return r.querySelector('[data-a=tour]').disabled;"))
            if not busy and len(samples) > 10: break

        # состав неиспользованных байт: каждый байт относим к @media-блоку, правилу, комментарию или пробелу
        ranges = []
        for m_ in re.finditer(r'@media([^{]*)\{', text):
            k = m_.end() - 1; depth = 0
            for j in range(k, len(text)):
                if text[j] == '{': depth += 1
                elif text[j] == '}':
                    depth -= 1
                    if depth == 0: ranges.append((m_.start(), j + 1, m_.group(1).strip())); break
        kind = bytearray(len(text))                       # 1 — комментарий
        for m_ in re.finditer(r'/\*.*?\*/', text, re.S): kind[m_.start():m_.end()] = b'\x01' * (m_.end() - m_.start())
        def media_at(pos):
            inner = [r_ for r_ in ranges if r_[0] <= pos < r_[1]]
            return inner[-1][2] if inner else ''
        def rule_at(pos):
            a_ = text.rfind('}', 0, pos) + 1; b_ = text.find('}', pos)
            return text[a_:b_ + 1]
        cats = {}
        for i in range(total):
            if mask[i]: continue
            ch = text[i]
            if kind[i] or ch.isspace(): c = 'Комментарии и пробелы'
            else:
                cond = media_at(i)
                if 'print' in cond: c = 'Печать (@media print)'
                elif 'reduced-motion' in cond: c = 'Режим без анимаций'
                elif 'max-width' in cond or 'min-width' in cond: c = 'Вёрстка для планшета и телефона'
                else:
                    r_ = rule_at(i)
                    if 'login' in r_ or 'anon' in r_: c = 'Страница входа'
                    elif '@keyframes' in text[max(0, text.rfind('@', 0, i)):i + 1] and '}' not in text[text.rfind('@', 0, i):i]: c = 'Ключевые кадры анимаций'
                    else: c = 'Прочие состояния и правила'
            cats[c] = cats.get(c, 0) + 1
        cats = dict(sorted(cats.items(), key=lambda kv: -kv[1]))

        # Рис.: Layout Shift Regions (оверлей DevTools) после перезагрузки + строка CLS
        await cdp.send('Overlay.enable')
        await cdp.send('Overlay.setShowLayoutShiftRegions', {'result': True})
        await pg.evaluate("location.hash = '#list'"); await pg.wait_for_selector('.card')
        await pg.reload(); await pg.wait_for_selector('.card')
        await pg.wait_for_timeout(5800)                                   # TTI: 5 с без длинных задач
        await pg.evaluate(shadow("if (r.querySelector('.pn').hidden) r.querySelector('.tg').click();"))
        await pg.wait_for_function("!document.getElementById('perf-host').shadowRoot.querySelector('.pn').hidden")
        await pg.wait_for_timeout(600)
        await pg.screenshot(path=os.path.join(out, 'fig_rendering_lsr.png'))
        cls_val = await pg.evaluate("PerfLab.rows().find(r => r.k === 'cls').value")
        await cdp.send('Overlay.setShowLayoutShiftRegions', {'result': False})

        # Рис.: Paint flashing + Frame Rendering Stats при прокрутке журнала
        await cdp.send('Overlay.setShowPaintRects', {'result': True})
        await cdp.send('Overlay.setShowFPSCounter', {'show': True})
        await pg.evaluate(shadow("const pn = r.querySelector('.pn'); if (!pn.hidden) r.querySelector('.tg').click();"))
        await pg.evaluate("location.hash = '#logs'"); await pg.wait_for_selector('.logt'); await pg.wait_for_timeout(500)
        await pg.mouse.move(5, 300)
        await pg.evaluate("window.__st = PerfLab.scrollTest()")
        await pg.wait_for_timeout(2600)
        await pg.screenshot(path=os.path.join(out, 'fig_rendering_paint.png'))
        await pg.evaluate("window.__st")
        await cdp.send('Overlay.setShowPaintRects', {'result': False})
        await cdp.send('Overlay.setShowFPSCounter', {'show': False})

        # Рис.: трасса загрузки (как «Start profiling and reload page»)
        await pg.evaluate("location.hash = '#list'"); await pg.wait_for_selector('.card')
        await browser.start_tracing(page=pg, categories=['devtools.timeline', 'disabled-by-default-devtools.timeline', 'loading', 'blink.user_timing', 'v8.execute'])
        await pg.reload(); await pg.wait_for_selector('.card'); await pg.wait_for_timeout(1200)
        ev = json.loads(await browser.stop_tracing())['traceEvents']
        key = main_thread(ev, '127.0.0.1')
        nav = max(e['ts'] for e in ev if e.get('name') == 'navigationStart' and e.get('pid') == key[0])
        def mark(name):
            xs = [e['ts'] for e in ev if e.get('name') == name and e.get('pid') == key[0] and e['ts'] >= nav]
            return (max(xs) if name.startswith('largest') else min(xs)) if xs else None
        fp, fcp, lcp = mark('firstPaint'), mark('firstContentfulPaint'), mark('largestContentfulPaint::Candidate')
        span = max(400, int(((lcp or nav) - nav) / 1000 // 100 * 100 + 300))
        top, parts = tasks_and_parts(ev, key, nav, nav + span * 1000)
        marks = [(f'FP {round((fp - nav) / 1000)} мс', fp)] if fp else []
        if fcp and fp and abs(fcp - fp) > 8000: marks.append((f'FCP {round((fcp - nav) / 1000)} мс', fcp))
        elif fcp and marks: marks[0] = (f'FP = FCP {round((fcp - nav) / 1000)} мс', fp)
        if lcp: marks.append((f'LCP {round((lcp - nav) / 1000)} мс', lcp))
        long_load = [e for e in top if e['dur'] > 50000]
        svg = timeline_svg(top, parts, nav, span, marks, tick=50 if span <= 500 else 100)
        await shoot(browser, page_html(svg, 'Трасса загрузки страницы «Перевозки»',
                    f'Главный поток от начала навигации; длинных задач (> 50 мс): {len(long_load)}. Данные: трассировка devtools.timeline (вкладка Performance)'),
                    os.path.join(out, 'fig_perf_load.png'))

        # Рис.: искусственная длинная задача (кнопка панели)
        await pg.evaluate(shadow("if (r.querySelector('.pn').hidden) r.querySelector('.tg').click();")); await pg.wait_for_timeout(500)
        box = await pg.evaluate(shadow("const b = r.querySelector('[data-a=long]').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2];"))
        await browser.start_tracing(page=pg, categories=['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8.execute'])
        await pg.wait_for_timeout(300)
        await pg.mouse.click(*box)
        await pg.wait_for_timeout(700)
        ev = json.loads(await browser.stop_tracing())['traceEvents']
        key = main_thread(ev, '127.0.0.1')
        lt = max((e for e in ev if (e.get('pid'), e.get('tid')) == key and e.get('name') == 'RunTask' and e.get('ph') == 'X'), key=lambda e: e['dur'])
        t0 = lt['ts'] - 150000
        top, parts = tasks_and_parts(ev, key, t0, t0 + 700000)
        svg = timeline_svg(top, parts, t0, 700, [], tick=50)
        await shoot(browser, page_html(svg, 'Длинная задача по кнопке «Длинная задача ~300 мс»',
                    f'Окно 700 мс вокруг нажатия; задача {lt["dur"] / 1000:.0f} мс, из них {lt["dur"] / 1000 - 50:.0f} мс сверх порога 50 мс. Данные: трассировка devtools.timeline (вкладка Performance)'),
                    os.path.join(out, 'fig_perf_longtask.png'))

        f1 = lambda v: f'{v:.1f}'.replace('.', ',')
        rows = ''.join(f'<tr><td>{html.escape(k)}</td><td class="n">{f1(v / 1024)} КБ</td><td class="n">{f1(v / total * 100)} %</td>'
                       f'<td><div class="bar" style="width:{v / max(cats.values()) * 360:.0f}px"></div></td></tr>' for k, v in cats.items() if v > 0)
        cov_html = f'''<div style="display:flex;gap:48px;align-items:flex-start">
          <div><div style="font-size:64px;font-weight:700;line-height:1">{f1(share * 100)} %</div><div style="color:{MUTED};margin-top:6px">не использовано байт style.css</div>
          <div style="margin-top:22px;font-size:15px">Размер файла: <b>{f1(total / 1024)} КБ</b><br>Использовано: <b>{f1(used_b / 1024)} КБ</b><br>Не использовано: <b>{f1((total - used_b) / 1024)} КБ</b></div>
          <div style="margin-top:14px;font-size:15px">Порог: ≤ 20 % — <b style="color:#1e7a47">Good</b></div></div>
          <table style="border-collapse:collapse;font-size:15px"><tr style="color:{MUTED};font-size:13px"><td>Из чего состоят неиспользованные байты</td><td class="n">Объём</td><td class="n">Доля файла</td><td></td></tr>{rows}</table></div>
          <style>td{{padding:7px 12px;border-bottom:1px solid {GRID}}} td.n{{text-align:right;white-space:nowrap}} .bar{{height:14px;border-radius:0 4px 4px 0;background:{C_SCRIPT}}}</style>'''
        await shoot(browser, page_html(cov_html, 'Покрытие CSS: style.css',
                    'Запись во время полного прохода: 39 действий во всех разделах и состояниях, наведение и ввод. Данные: CSS.startRuleUsageTracking — механизм вкладки Coverage'),
                    os.path.join(out, 'fig_coverage.png'))

        xs = [s[0] for s in samples]
        heap = line_svg(xs, [s[1] for s in samples], 1128, 250, 'Размер кучи JS, МБ', lambda v: f'{v:g}'.replace('.', ','), ymin=0)
        nodes = line_svg(xs, [s[2] for s in samples], 1128, 210, 'Узлы DOM', lambda v: f'{v:,.0f}'.replace(',', ' '), color=C_SCRIPT, ymin=0)
        mem_html = heap + '<div style="height:14px"></div>' + nodes
        h0, h1 = samples[0][1], samples[-1][1]
        await shoot(browser, page_html(mem_html, 'Память во время сценария «проход по функциям»',
                    (f'Метрики каждые 0,5 с, {xs[-1]:.0f} с; куча JS {min(s[1] for s in samples):.1f}–{max(s[1] for s in samples):.1f} МБ, в начале {h0:.1f}, в конце {h1:.1f} МБ; провалы — сборка мусора. Данные: Performance.getMetrics (источник Performance monitor)').replace('.', ',').replace('Performance,getMetrics', 'Performance.getMetrics')),
                    os.path.join(out, 'fig_memory.png'))
        await browser.close()

    res = {'coverage_unused_share': share, 'coverage_total': total, 'coverage_used': used_b, 'coverage_parts': cats, 'cls': cls_val,
           'load': {'fp': (fp - nav) / 1000 if fp else None, 'fcp': (fcp - nav) / 1000 if fcp else None, 'lcp': (lcp - nav) / 1000 if lcp else None, 'long': len(long_load)},
           'longtask_ms': lt['dur'] / 1000, 'memory': {'min': min(s[1] for s in samples), 'max': max(s[1] for s in samples), 'start': h0, 'end': h1, 'dur': xs[-1]}}
    json.dump(res, open(os.path.join(out, 'devtools_figures.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(json.dumps(res, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results'))
    asyncio.run(run(ap.parse_args().out))
