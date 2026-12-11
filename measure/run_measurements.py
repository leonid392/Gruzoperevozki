#!/usr/bin/env python3
"""Замеры производительности интерфейса через Playwright и CDP.

Для запуска нужен работающий сервер на 127.0.0.1:8000.
Установка браузера: pip install playwright && python -m playwright install chromium.
"""
import argparse, asyncio, json, os, re, statistics, time
from playwright.async_api import async_playwright

BASE = 'http://127.0.0.1:8000/'


async def login(page, user='admin', pwd='admin123'):
    await page.goto(BASE + '#login')
    await page.wait_for_selector('#loginName')
    await page.fill('#loginName', user)
    await page.fill('#loginPass', pwd)
    await page.click('button[data-act=login]')
    await page.wait_for_selector('.card, .empty', timeout=10000)


async def wait_tti(page, limit=15):
    for _ in range(limit * 2):
        st = await page.evaluate('PerfLab.ttiTbt()')
        if st['tti'] is not None and not st['pending']:
            return st
        await page.wait_for_timeout(500)
    return st


async def scenario(page):
    """Типовая работа пользователя: меню, карточки, поиск, наведения."""
    for h in ['#stats', '#reports', '#refs', '#list']:
        await page.click(f'#menu a[href="{h}"]')
        await page.wait_for_timeout(400)
    for sel in ['.card:nth-child(1) a.btn', '.card:nth-child(2) a.btn']:
        await page.wait_for_selector('.card')
        await page.click(sel)
        await page.wait_for_selector('.page-title h2:has-text("Карточка")')
        await page.click('#menu a[href="#list"]')
        await page.wait_for_selector('.card')
    await page.fill('[data-f=search_q]', 'Уфа')
    await page.click('button[data-act=search]')
    await page.wait_for_timeout(200)
    await page.click('button[data-act=search_reset]')
    await page.click('button[data-act=toggle_active]')
    await page.click('button[data-act=toggle_active]')
    await page.click('#menu a[href="#stats"]')
    await page.click('button[data-act=stats_show]')
    await page.wait_for_timeout(300)
    await page.click('#menu a[href="#list"]')
    await page.wait_for_selector('.card')
    # полный проход по функциям (нужен для честного Coverage: стили состояний применяются только в этих состояниях)
    await page.click('button[data-act=trip_new]')
    await page.wait_for_selector('button[data-act=trip_create]')
    await page.click('button[data-act=trip_create]')
    await page.click('.calbtn[data-cal=dep]')
    await page.hover('#calPop [data-day="12"]')
    await page.click('#calPop [data-day="12"]')
    await page.click('#calPop [data-cal-ok]')
    await page.click('button[data-act=edit_cancel]')
    await page.wait_for_selector('.card')
    await page.click('.card:has-text("№ 107") a.btn')
    await page.click('a[data-act=res_open]')
    await page.wait_for_selector('.pick')
    await page.hover('.pick[data-pick=driver]:not([disabled])')
    await page.click('.pick[data-pick=driver]:not([disabled])')
    await page.click('.pick[data-pick=vehicle]:not([disabled])')
    await page.click('a[data-act=res_cancel]')
    await page.wait_for_selector('.page-title h2:has-text("Карточка")')
    await page.click('#menu a[href="#reports"]')
    await page.click('button[data-act=report_generate]')
    await page.wait_for_selector('.tbl')
    await page.click('#menu a[href="#refs"]')
    await page.click('button[data-act=driver_new]')
    await page.click('button[data-act=driver_save]')
    await page.hover('.linkbtn')
    await page.click('button[data-act=driver_cancel]')
    await page.click('#menu a[href="#users"]')
    await page.click('button[data-act=user_new]')
    await page.click('button[data-act=user_cancel]')
    await page.click('#menu a[href="#logs"]')
    await page.wait_for_selector('.logt')
    if await page.is_enabled('button[data-act=logs_next]'):
        await page.click('button[data-act=logs_next]')
    await page.click('#btnProfile')
    await page.click('button[data-act=password_save]')
    await page.click('#menu a[href="#list"]')
    await page.wait_for_selector('.card')
    for loc in ['.card >> nth=0', '.card >> nth=1', '.card >> nth=2', '#menu a >> nth=1', '#menu a >> nth=2',
                'button[data-act=search]', 'button[data-act=search_reset]', '.card a.btn >> nth=0', '#btnProfile', '#btnLogout']:
        await page.hover(loc)
        await page.wait_for_timeout(120)


async def panel_click(page, act):
    await page.evaluate(f"""() => {{ const r = document.getElementById('perf-host').shadowRoot;
        if (r.querySelector('.pn').hidden) r.querySelector('.tg').click(); }}""")
    await page.wait_for_timeout(100)
    box = await page.evaluate(f"""() => {{ const b = document.getElementById('perf-host').shadowRoot.querySelector('[data-a="{act}"]');
        b.scrollIntoView({{block:'center'}}); const r = b.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; }}""")
    await page.mouse.click(*box)


async def mouse_gestures(page):
    """Тест жестов мышью (Pointer Events) в зоне панели — заполняет строку Gesture accuracy в панели."""
    await panel_click(page, 'gest')
    await page.wait_for_timeout(200)
    for g in ['left', 'right', 'up', 'down', 'tap', 'left', 'right', 'up', 'down', 'tap', 'drag', 'drag']:
        z = await page.evaluate("""() => { const r = document.getElementById('perf-host').shadowRoot; const z = r.querySelector('[data-zone]');
            z.scrollIntoView({block:'center'}); const a = z.getBoundingClientRect(), c = r.querySelector('[data-chip]').getBoundingClientRect(), t = r.querySelector('.target').getBoundingClientRect();
            return {x: a.x, y: a.y, w: a.width, h: a.height, cx: c.x + c.width/2, cy: c.y + c.height/2, tx: t.x + t.width/2, ty: t.y + t.height/2}; }""")
        mx, my = z['x'] + z['w'] / 2, z['y'] + z['h'] / 2
        (x0, y0), (x1, y1) = {'left': ((mx + 80, my), (mx - 80, my)), 'right': ((mx - 80, my), (mx + 80, my)),
                              'up': ((mx, my + 50), (mx, my - 50)), 'down': ((mx, my - 50), (mx, my + 50)),
                              'tap': ((mx, my), (mx + 1, my)), 'drag': ((z['cx'], z['cy']), (z['tx'], z['ty']))}[g]
        await page.mouse.move(x0, y0); await page.mouse.down()
        await page.mouse.move(x1, y1, steps=1 if g == 'tap' else 10); await page.mouse.up()
        await page.wait_for_timeout(200)


async def panel_shots(page, out, cpu):
    """Скриншоты панели: группа 1, группа 2, группа 3 (для отчёта)."""
    for name, sel in [('panel_g1', 'h2'), ('panel_g2', 'h3:nth-of-type(2)'), ('panel_g3', 'h3:nth-of-type(3)')]:
        await page.evaluate(f"""() => {{ const r = document.getElementById('perf-host').shadowRoot; const pn = r.querySelector('.pn');
            const h = r.querySelector('{sel}'); pn.scrollTop = h.offsetTop - 16; }}""")
        await page.wait_for_timeout(200)
        await page.screenshot(path=os.path.join(out, f'{name}_cpu{cpu}.png'))


async def gestures(browser, out):
    """Тач-эмуляция (как Device Mode DevTools): 12 жестов в зоне панели."""
    ctx = await browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    page = await ctx.new_page()
    await login(page)
    await page.goto(BASE + '?perf=1#list')
    await page.wait_for_selector('.card')
    cdp = await ctx.new_cdp_session(page)
    await panel_click(page, 'gest')
    await page.wait_for_timeout(200)
    plan = ['left', 'right', 'up', 'down', 'tap', 'left', 'right', 'up', 'down', 'tap', 'drag', 'drag']
    for g in plan:
        z = await page.evaluate("""() => { const r = document.getElementById('perf-host').shadowRoot; const z = r.querySelector('[data-zone]');
            z.scrollIntoView({block:'center'}); const a = z.getBoundingClientRect(), c = r.querySelector('[data-chip]').getBoundingClientRect(), t = r.querySelector('.target').getBoundingClientRect();
            return {x: a.x, y: a.y, w: a.width, h: a.height, cx: c.x + c.width/2, cy: c.y + c.height/2, tx: t.x + t.width/2, ty: t.y + t.height/2}; }""")
        mx, my = z['x'] + z['w'] / 2, z['y'] + z['h'] / 2
        path = {'left': ((mx + 80, my), (mx - 80, my)), 'right': ((mx - 80, my), (mx + 80, my)),
                'up': ((mx, my + 60), (mx, my - 60)), 'down': ((mx, my - 60), (mx, my + 60)),
                'tap': ((mx, my), (mx + 2, my + 1)), 'drag': ((z['cx'], z['cy']), (z['tx'], z['ty']))}[g]
        (x0, y0), (x1, y1) = path
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y0}]})
        steps = 1 if g == 'tap' else 10
        for i in range(1, steps + 1):
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x0 + (x1 - x0) * i / steps, 'y': y0 + (y1 - y0) * i / steps}]})
            await page.wait_for_timeout(16)
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        await page.wait_for_timeout(250)
    res = await page.evaluate('({gest: PerfLab.raw.gest, dtap: PerfLab.audit().dtap})')
    await page.screenshot(path=os.path.join(out, 'gestures_mobile.png'))
    await ctx.close()
    return res


async def run(cpu, out):
    os.makedirs(out, exist_ok=True)
    async with async_playwright() as p:
        exe = '/usr/bin/google-chrome' if os.path.exists('/usr/bin/google-chrome') else None
        browser = await p.chromium.launch(executable_path=exe, args=['--no-sandbox', '--enable-precise-memory-info'])

        # Прогон 1 (чистый): метрики производительности без Coverage и трассировки — они сами замедляют рендеринг
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 900})
        page = await ctx.new_page()
        await login(page)
        cdp = await ctx.new_cdp_session(page)
        await cdp.send('Performance.enable')
        if cpu > 1:
            await cdp.send('Emulation.setCPUThrottlingRate', {'rate': cpu})
        await page.goto(BASE + '?perf=1#list')
        await page.wait_for_selector('.card')
        tti = await wait_tti(page)
        load_metrics = {m['name']: m['value'] for m in (await cdp.send('Performance.getMetrics'))['metrics']}
        await scenario(page)
        await page.evaluate('PerfLab.syntheticStart()')   # программные переходы — не пользовательский ввод, в CLS не считаем
        dom_pages = {}
        for h in ['#users', '#logs', '#profile', '#trip/107/resources', '#trip/new', '#reports', '#stats', '#refs', '#trip/104', '#list', '#logs']:
            await page.evaluate(f'location.hash = "{h}"')
            await page.wait_for_timeout(700)
            dom_pages[h] = await page.evaluate('PerfLab.dom()')
        await page.wait_for_selector('.logt')
        await page.evaluate('PerfLab.syntheticEnd()')
        await page.wait_for_timeout(500)
        fps = await page.evaluate('PerfLab.scrollTest()')
        await page.evaluate('PerfLab.syntheticStart()')
        await page.evaluate('location.hash = "#list"')
        await page.wait_for_selector('.card')
        await page.wait_for_timeout(500)
        await page.evaluate('PerfLab.syntheticEnd()')
        anim = await page.evaluate('PerfLab.animTest()')
        inp_before = await page.evaluate('PerfLab.inp()')
        await panel_click(page, 'long')
        await page.wait_for_timeout(800)
        audit = await page.evaluate('PerfLab.audit()')
        await panel_click(page, 'tour')                        # память: сценарий навигации ~50 с, сэмплы каждые 5 с
        await page.wait_for_timeout(1500)
        for _ in range(60):
            busy = await page.evaluate("document.getElementById('perf-host').shadowRoot.querySelector('[data-a=tour]').disabled")
            if not busy:
                break
            await page.wait_for_timeout(1000)
        await page.wait_for_timeout(5500)
        await page.evaluate("location.hash='#logs'")
        await page.wait_for_selector('.logt')
        await page.evaluate("""() => { const r = document.getElementById('perf-host').shadowRoot; if (!r.querySelector('.pn').hidden) r.querySelector('.tg').click(); }""")
        await page.wait_for_timeout(400)
        await page.evaluate("document.querySelector('.logt').scrollIntoView({block: 'end'})")
        await page.wait_for_timeout(300)
        await page.screenshot(path=os.path.join(out, f'logs_cpu{cpu}.png'))
        await page.evaluate("location.hash='#list'")
        await page.wait_for_timeout(800)
        await page.evaluate("window.scrollTo(0, 0)")
        await mouse_gestures(page)
        await page.evaluate("PerfLab.audit()")
        report = await page.evaluate('PerfLab.report()')
        await panel_shots(page, out, cpu)
        await page.screenshot(path=os.path.join(out, f'panel_cpu{cpu}.png'))
        await ctx.close()

        # Прогон 2 (инструментальный): Coverage, трасса, счётчики Layout/RecalcStyle на том же сценарии
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 900})
        page = await ctx.new_page()
        await login(page)
        cdp = await ctx.new_cdp_session(page)
        await cdp.send('Performance.enable')
        if cpu > 1:
            await cdp.send('Emulation.setCPUThrottlingRate', {'rate': cpu})
        await page.goto(BASE + '#list')
        await page.wait_for_selector('.card')
        sheets = {}
        cdp.on('CSS.styleSheetAdded', lambda e: sheets.__setitem__(e['header']['styleSheetId'], e['header'].get('sourceURL', '')))
        await cdp.send('DOM.enable')
        await cdp.send('CSS.enable')
        await cdp.send('CSS.startRuleUsageTracking')
        await browser.start_tracing(page=page, categories=['devtools.timeline'])
        before = {m['name']: m['value'] for m in (await cdp.send('Performance.getMetrics'))['metrics']}
        await scenario(page)
        after = {m['name']: m['value'] for m in (await cdp.send('Performance.getMetrics'))['metrics']}
        trace = json.loads(await browser.stop_tracing())
        ev = trace['traceEvents'] if isinstance(trace, dict) else trace
        counts = {n: sum(1 for e in ev if e.get('name') == n and e.get('ph') in ('X', 'B', 'I', 'i')) for n in ('Layout', 'Paint', 'UpdateLayoutTree', 'PrePaint', 'Layerize')}
        actions = await page.evaluate("performance.getEntriesByType('event').length")
        for h in ['#users', '#logs', '#profile', '#trip/107/resources', '#trip/new', '#reports', '#stats', '#refs', '#trip/104', '#list']:
            await page.evaluate(f'location.hash = "{h}"')
            await page.wait_for_timeout(500)
        usage = (await cdp.send('CSS.stopRuleUsageTracking'))['ruleUsage']
        css_cov = []
        for sid, url in sheets.items():
            if not url.endswith('.css'):
                continue
            text = (await cdp.send('CSS.getStyleSheetText', {'styleSheetId': sid}))['text']
            used = sum(u['endOffset'] - u['startOffset'] for u in usage if u['styleSheetId'] == sid and u['used'])
            css_cov.append({'url': url, 'bytes': len(text), 'used': used, 'unused_share': 1 - used / len(text)})
        await ctx.close()

        gest = await gestures(browser, out) if cpu == 1 else None
        version = browser.version
        await browser.close()

    result = {
        'chrome': version, 'cpu_throttling': cpu, 'tti': tti, 'load_metrics': {k: load_metrics.get(k) for k in ('LayoutCount', 'RecalcStyleCount', 'Nodes', 'JSHeapUsedSize', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration')},
        'scenario_delta': {k: after.get(k, 0) - before.get(k, 0) for k in ('LayoutCount', 'RecalcStyleCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration')},
        'trace_counts': counts, 'dom_pages': dom_pages, 'css_coverage': css_cov, 'fps': fps, 'anim_fps': anim, 'inp_before_longtask': inp_before,
        'audit': audit, 'gestures': gest, 'report': report,
    }
    with open(os.path.join(out, f'results_cpu{cpu}.json'), 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(f'\n=== Chrome {version}, CPU x{cpu} ===')
    for r in report['rows']:
        print(f"{r['grp']} {r['name']:34} {r['value'][:90]:90} {r['status']}")
    print('DOM по страницам:', {h: (d['nodes'], d['depth']) for h, d in dom_pages.items()})
    print('Coverage:', [(os.path.basename(c['url']), round(c['unused_share'] * 100, 1)) for c in css_cov])
    print('Сценарий: LayoutCount +%d, RecalcStyleCount +%d; трасса: %s' % (result['scenario_delta']['LayoutCount'], result['scenario_delta']['RecalcStyleCount'], counts))
    if gest:
        print('Жесты:', gest['gest'])
    return result


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--cpu', type=int, default=1, help='замедление CPU (как в DevTools Performance), 1 = без замедления')
    ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results'))
    a = ap.parse_args()
    asyncio.run(run(a.cpu, a.out))
