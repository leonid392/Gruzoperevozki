#!/usr/bin/env python3
"""Размер клиентских файлов и их разделов до и после сжатия."""
import gzip, html, json, os, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(ROOT, 'static')
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
FILES = ['app.js', 'logger.js', 'style.css', 'index.html', 'logo.svg']   # то, что загружает приложение (perf.js — инструмент ЛР7, не входит)

gz = lambda b: len(gzip.compress(b, 9))


def minify(text, css):
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    if not css:
        text = re.sub(r'(?m)^\s*//.*$', '', text)
    text = re.sub(r'\s+', ' ', text)
    text = re.sub(r'\s*([{}:;,>()=+\-*/<!&|?])\s*' if css else r'\s*([{};,=()<>+\-*/!&|?:])\s*', r'\1', text)
    return text


def sections(text):
    """Делит файл на разделы по заголовкам вида /* ===== Название ===== */ или /* ---------- Название ---------- */"""
    marks = [(m.start(), re.sub(r'[=\-\s]+$', '', re.sub(r'^[=\-\s]+', '', m.group(1))).strip()[:60])
             for m in re.finditer(r'/\*\s*([=\-]{3,}[^*]*?)\*/', text)]
    marks = [(p, n) for p, n in marks if n]
    if not marks:
        return [('весь файл', text)]
    out = [('заголовок файла', text[:marks[0][0]])] if marks[0][0] > 0 else []
    for i, (p, n) in enumerate(marks):
        out.append((n, text[p: marks[i + 1][0] if i + 1 < len(marks) else len(text)]))
    return [(n, t) for n, t in out if t.strip()]


def main():
    os.makedirs(OUT, exist_ok=True)
    rep = []
    for f in FILES:
        path = os.path.join(STATIC, f)
        raw = open(path, 'rb').read()
        txt = raw.decode('utf-8')
        css = f.endswith('.css')
        mn = minify(txt, css).encode('utf-8') if f.endswith(('.js', '.css')) else raw
        secs = [{'name': n, 'raw': len(t.encode('utf-8')), 'gzip': gz(t.encode('utf-8'))} for n, t in (sections(txt) if f.endswith(('.js', '.css')) else [('весь файл', txt)])]
        rep.append({'file': f, 'raw': len(raw), 'gzip': gz(raw), 'min': len(mn), 'min_gzip': gz(mn), 'sections': secs})
    tot = {k: sum(r[k] for r in rep) for k in ('raw', 'gzip', 'min', 'min_gzip')}
    js = {k: sum(r[k] for r in rep if r['file'].endswith('.js')) for k in ('raw', 'gzip', 'min', 'min_gzip')}
    cssz = {k: sum(r[k] for r in rep if r['file'].endswith('.css')) for k in ('raw', 'gzip', 'min', 'min_gzip')}
    json.dump({'files': rep, 'total': tot, 'js': js, 'css': cssz}, open(os.path.join(OUT, 'bundle_report.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    kb = lambda b: f'{b / 1024:.1f}'.replace('.', ',') + ' КБ'
    colors = {'.js': '#2563c9', '.css': '#f05a28', '.html': '#23824f', '.svg': '#b86e00'}
    blocks = ''.join(
        f'<div class="f" style="flex:{r["raw"]};background:{colors[os.path.splitext(r["file"])[1]]}"><b>{r["file"]}</b><span>{kb(r["raw"])}</span>'
        f'<div class="secs">' + ''.join(f'<i style="flex:{s["raw"]}" title="{html.escape(s["name"])}: {kb(s["raw"])}"><em>{html.escape(s["name"])}</em></i>' for s in r['sections']) + '</div></div>'
        for r in rep)
    rows = ''.join(f'<tr><td><b>{r["file"]}</b></td><td>{kb(r["raw"])}</td><td>{kb(r["gzip"])}</td><td>{kb(r["min"])}</td><td>{kb(r["min_gzip"])}</td><td>{100 - r["min_gzip"] / r["raw"] * 100:.0f} %</td></tr>' for r in rep)
    secrows = ''.join(f'<tr><td>{r["file"]}</td><td>{html.escape(s["name"])}</td><td>{kb(s["raw"])}</td><td>{f"{s['raw'] / r['raw'] * 100:.1f}".replace('.', ',')} %</td></tr>'
                      for r in rep if len(r['sections']) > 1 for s in sorted(r['sections'], key=lambda s: -s['raw'])[:8])
    page = f'''<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>Bundle report — Грузоперевозки</title><style>
body{{font:14px/22px "Segoe UI",Roboto,Arial,sans-serif;margin:24px;color:#15191e;background:#f5f4f0}}h1{{font-size:22px;margin:0 0 4px}}h2{{font-size:16px;margin:28px 0 8px}}
.map{{display:flex;height:360px;gap:2px;background:#15191e;padding:2px}}.f{{display:flex;flex-direction:column;color:#fff;min-width:0;overflow:hidden}}.f>b,.f>span{{padding:0 8px;white-space:nowrap}}.f>b{{padding-top:6px}}
.secs{{flex:1;display:flex;flex-direction:column;gap:1px;margin:6px 2px 2px}}.secs i{{display:block;min-height:0;background:rgba(255,255,255,.18);overflow:hidden}}.secs em{{font:11px/14px inherit;padding:0 4px;white-space:nowrap}}
table{{border-collapse:collapse;background:#fff}}td,th{{padding:6px 14px;border-bottom:1px solid #ddd;text-align:left}}th{{font-size:12px;color:#646b73}}.tot td{{font-weight:700}}</style></head><body>
<h1>Разбор размера клиентской части (bundle report)</h1><p>Проект без сборщика: в браузер уходят файлы static/ как есть. Сервер сжимает их gzip и отдаёт с <code>ETag</code> и <code>Cache-Control: no-cache</code> (повторная загрузка — ответ 304 без тела).</p>
<h2>Карта размеров (площадь ∝ исходному размеру)</h2><div class="map">{blocks}</div>
<h2>Размеры файлов</h2><table><tr><th>Файл</th><th>Исходный</th><th>gzip (передаётся сейчас)</th><th>минификация</th><th>мин. + gzip</th><th>экономия</th></tr>{rows}
<tr class="tot"><td>Итого</td><td>{kb(tot["raw"])}</td><td>{kb(tot["gzip"])}</td><td>{kb(tot["min"])}</td><td>{kb(tot["min_gzip"])}</td><td>{100 - tot["min_gzip"] / tot["raw"] * 100:.0f} %</td></tr>
<tr><td>в т. ч. JS</td><td>{kb(js["raw"])}</td><td>{kb(js["gzip"])}</td><td>{kb(js["min"])}</td><td>{kb(js["min_gzip"])}</td><td></td></tr>
<tr><td>в т. ч. CSS</td><td>{kb(cssz["raw"])}</td><td>{kb(cssz["gzip"])}</td><td>{kb(cssz["min"])}</td><td>{kb(cssz["min_gzip"])}</td><td></td></tr></table>
<h2>Крупнейшие разделы файлов</h2><table><tr><th>Файл</th><th>Раздел</th><th>Размер</th><th>Доля файла</th></tr>{secrows}</table></body></html>'''
    open(os.path.join(OUT, 'bundle_report.html'), 'w', encoding='utf-8').write(page)
    print(f'JS: {kb(js["raw"])} (gzip {kb(js["gzip"])}, мин.+gzip {kb(js["min_gzip"])}); CSS: {kb(cssz["raw"])} (gzip {kb(cssz["gzip"])}); всего {kb(tot["raw"])} → {kb(tot["min_gzip"])}')
    print('Отчёт:', os.path.join(OUT, 'bundle_report.html'))


if __name__ == '__main__':
    main()
