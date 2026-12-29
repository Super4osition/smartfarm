# -*- coding: utf-8 -*-
"""
tools/build_pages.py — 품종 JSON → 읽기용 HTML 페이지 (웹 공개판 + 전자책 공용)

  python tools/build_pages.py <출력 폴더> [품종ID ...]

- library/varieties/*.json 을 읽어 <출력>/v/<ID>.html 과 <출력>/v/book.css 를 만든다.
- 품종 ID를 주면 그 품종만 만든다 (샘플 확인용).
- 자바스크립트 없이 글자·표만으로 된 페이지 → AI 수집 로봇·전자책(EPUB) 단말기에서 그대로 읽힌다.
- 원본 JSON은 읽기만 한다 (고치지 않음).
"""
import hashlib, json, math, os, re, sys, html, shutil
from urllib.parse import quote

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VDIR = os.path.join(ROOT, 'library', 'varieties')
HERE = os.path.dirname(os.path.abspath(__file__))

STAGES = [('germ', '발아·육묘'), ('grow', '생육'), ('harvest', '수확')]
GUIDE = [('tempDay', '주간 온도', '°C'), ('tempNight', '야간 온도', '°C'), ('humidity', '습도', '%'),
         ('ph', 'pH', ''), ('ec', 'EC', 'dS/m'), ('co2', 'CO₂', 'ppm'), ('pf', '토양수분', 'pF'),
         ('waterTemp', '수온', '°C'), ('lux', '광', 'lux')]
DUR = [('germination', '발아', 'amber'), ('seedling', '육묘', 'amber'), ('transplant', '정식·활착', 'emerald'),
       ('growth', '생육·개화', 'emerald'), ('harvest', '수확', 'rose')]
NUTR = [('NO3', 'NO₃-N', 'mM'), ('NH4', 'NH₄-N', 'mM'), ('P', 'P', 'mM'), ('K', 'K', 'mM'), ('Ca', 'Ca', 'mM'),
        ('Mg', 'Mg', 'mM'), ('S', 'S', 'mM'), ('Fe', 'Fe', 'μM'), ('Cu', 'Cu', 'μM'), ('B', 'B', 'μM'),
        ('Mn', 'Mn', 'μM'), ('Zn', 'Zn', 'μM'), ('Mo', 'Mo', 'μM')]
PEST_ORDER = ['병해', '해충', '생리장해']


def e(s):
    return html.escape('' if s is None else str(s))


def num(v):
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return f'{v:,}' if isinstance(v, int) and abs(v) >= 10000 else str(v)


def rng(a):
    if not a:
        return '—'
    lo, hi = a
    return num(lo) if lo == hi else f'{num(lo)}~{num(hi)}'


def days(s):
    try:
        return int(''.join(c for c in str(s) if c.isdigit()) or 0)
    except ValueError:
        return 0


def field(label, value):
    return f'<div class="field"><dt>{e(label)}</dt><dd>{e(value) if value not in (None, "") else "—"}</dd></div>'


YEAR = 360  # 하루 단위 계산: 1개월 = 30일
PART = {'상순': (0, 10), '초': (0, 10), '상중순': (0, 20), '중순': (10, 20), '중하순': (10, 30), '하순': (20, 30), '말': (20, 30)}
FINE = '상중순|중하순|상순|중순|하순|초|말'


def fine_span(desc, a, b):
    """이름 속 "9월 하순~10월 중순" 같은 말을 날짜로 (달 단위 값과 한 달 넘게 다르면 쓰지 않음)"""
    m = re.search(rf'(\d+)월(?: ?({FINE}))?(?:~(\d+)월(?: ?({FINE}))?)?', desc)
    if not m or not (m[2] or m[4]):
        return None
    x = (int(m[1]) - 1) * 30 + (PART[m[2]][0] if m[2] else 0)
    y = (int(m[3] or m[1]) - 1) * 30 + ((PART[m[4]][1] if m[4] else 30) if m[3] else PART[m[2]][1])
    if y <= x:
        y += YEAR
    return (x, y) if abs(x - a) <= 30 and abs(y - b) <= 30 else None


def year_bars(schedule):
    """1년 주기 막대. app/library.js의 yearBars와 같은 계산, 같은 HTML (한쪽을 고치면 다른 쪽도 고칠 것)"""
    sched = schedule or []
    coarse = all(s['startMonth'] * 2 % 1 == 0 and s['durationMonths'] * 2 % 1 == 0 for s in sched)
    rows = []
    for s in sched:
        n = re.match(r'^(.*?)\s*\((.*)\)\s*$', s['name'])
        name, desc = (n[1], n[2]) if n else (s['name'], '')
        a = math.floor((s['startMonth'] - 1) * 30 + 0.5)
        b = a + min(YEAR, max(5, math.floor(s['durationMonths'] * 30 + 0.5)))
        if coarse:
            a, b = fine_span(desc, a, b) or (a, b)
        g = re.match(r'^(\d+화방)\s+(.+)$', name)
        label = g[1] if g else name
        row = next((r for r in rows if r['group'] and r['label'] == label), None) if g else None
        if not row:
            row = {'label': label, 'group': bool(g), 'segs': [], 'link': None}
            rows.append(row)
        m1, m2 = a // 30 % 12 + 1, (-(-b // 30) - 1) % 12 + 1
        when = '' if re.search(r'\d월', desc) else '연중' if b - a > 330 else f'{m1}월' if m1 == m2 else f'{m1}~{m2}월'
        row['segs'].append({'a': a, 'b': b, 'color': s['color'], 'text': g[2] if g else '',
                            'desc': ' · '.join(x for x in (when, desc) if x)})
    if not rows:
        return ''
    for r in rows:  # 화방 줄은 첫 막대부터 마지막 막대까지 가는 선으로 이음
        if r['group']:
            a0 = end = r['segs'][0]['a']
            for s in r['segs']:
                while s['a'] < a0:
                    s['a'] += YEAR
                    s['b'] += YEAR
                end = max(end, s['b'])
            r['link'] = (a0, min(end, a0 + YEAR))
    # 표의 첫 달: 끊기는 막대가 가장 적은 달. 같으면 1월, 1월이 아니면 첫 단계가 시작하는 달부터 거슬러 올라가며 가까운 달
    cut = lambda x, a, b: 0 < (x - a) % YEAR < b - a
    cuts = lambda x: sum((bool(r['link']) and cut(x, *r['link'])) + sum(cut(x, s['a'], s['b']) for s in r['segs']) for r in rows)
    first = rows[0]['segs'][0]['a'] // 30 % 12
    order = [0] + [(first - i) % 12 for i in range(12)]
    best = min(cuts(m * 30) for m in order)
    m0 = next(m for m in order if cuts(m * 30) == best)
    off = lambda a: (a - m0 * 30) % YEAR
    # 줄 순서: 자료의 차례를 지키되 표의 첫 달에 가장 가까운 단계부터 (한 바퀴 돌림)
    at = [off(r['segs'][0]['a']) for r in rows]
    k = at.index(min(at))
    pct = lambda d: f'{d / YEAR * 100:.2f}%'

    def parts(a, b):
        x = off(a)
        y = x + b - a
        return [(x, YEAR, ' out'), (0, y - YEAR, ' in')] if y > YEAR else [(x, y, '')]
    out = ['<div class="yb"><div class="yb-row yb-head"><b></b><div class="yb-months">'
           + ''.join(f'<span>{(m0 + i) % 12 + 1}월</span>' for i in range(12)) + '</div></div>']
    for r in rows[k:] + rows[:k]:
        lanes, bars = [], ''  # 같은 줄에서 겹치는 막대는 아래 칸으로
        for s in r['segs']:
            i = next((i for i, x in enumerate(lanes) if all(s['b'] <= a or s['a'] >= b for a, b in x)), len(lanes))
            if i == len(lanes):
                lanes.append([])
            lanes[i].append((s['a'], s['b']))
            for x, y, c in parts(s['a'], s['b']):
                wide = ' class="wide"' if y - x < 25 else ''
                text = f'<span{wide}>{e(s["text"])}</span>' if s['text'] and y - x >= 10 else ''
                bars += f'<i class="yb-bar {s["color"]}{c}" style="left:{pct(x)};width:{pct(y - x)};top:{i * 1.5 + 0.25:.2f}em">{text}</i>'
        link = ''.join(f'<i class="yb-link" style="left:{pct(x)};width:{pct(y - x)}"></i>' for x, y, _ in parts(*r['link'])) if r['link'] else ''
        desc = ''.join('<span>' + (f'<b>{e(s["text"])}</b> ' if r['group'] else '') + e(s['desc']) + '</span>' for s in r['segs'] if s['desc'])
        out.append(f'<div class="yb-row"><b>{e(r["label"])}</b><div><div class="yb-track" style="height:{len(lanes) * 1.5 + 0.2:.1f}em">{link}{bars}</div>'
                   + (f'<p class="yb-desc">{desc}</p>' if desc else '') + '</div></div>')
    buds, colors = any(r['group'] for r in rows), {s['color'] for s in sched}
    legend = [('amber', '준비·꽃눈' if buds else '준비·육묘'), ('emerald', '자람·꽃' if buds else '자람'), ('rose', '수확' if buds else '꽃·수확')]
    out.append('<p class="yb-legend">' + ''.join(f'<span><i class="{c}"></i>{t}</span>' for c, t in legend if c in colors)
               + f'<span>1년 12개월 반복 기준{". ›는 같은 줄 앞에서 이어짐" if best else ""}</span></p></div>')
    return ''.join(out)


def share_card(title, desc, path):
    """링크를 보냈을 때 나오는 카드 (카카오톡·문자 등)와 브라우저 탭 아이콘"""
    return '\n'.join([
        '<link rel="icon" type="image/png" href="../app/favicon.png">',
        '<meta property="og:type" content="article">',
        '<meta property="og:site_name" content="스마트팜 재배 라이브러리">',
        f'<meta property="og:title" content="{e(title)}">',
        f'<meta property="og:description" content="{e(desc)}">',
        f'<meta property="og:url" content="{BASE}v/{quote(path)}">',
        f'<meta property="og:image" content="{BASE}app/share.png">',
        '<meta property="og:image:width" content="1200">',
        '<meta property="og:image:height" content="600">',
        '<meta name="twitter:card" content="summary_large_image">'])


def page(v):
    g, gu, p = v['germination'], v['guide'], v['plan']
    general = set(gu.get('general') or [])
    draft = v.get('status') != 'verified'
    title = v['name']
    desc = v['description']
    out = []
    w = out.append

    w('<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">')
    w('<meta name="viewport" content="width=device-width, initial-scale=1">')
    w(f'<title>{e(title)} 재배 정보 — 스마트팜 재배 라이브러리</title>')
    w(f'<meta name="description" content="{e(desc)}">')
    w(share_card(title + ' 재배 정보', desc, v['id'] + '.html'))
    w(f'<link rel="alternate" type="application/json" href="../library/varieties/{e(v["id"])}.json">')
    w('<link rel="stylesheet" href="book.css">\n</head>\n<body>\n<article class="variety">')

    # 머리
    w('<header class="head">')
    w(f'<p class="badge">품종 정보서 · {e(", ".join(v["categories"]))}</p>')
    w(f'<h1>{e(title)}</h1>')
    if v.get('aliases'):
        w(f'<p class="aliases">다른 이름: {e(", ".join(v["aliases"]))}</p>')
    w(f'<p class="lead">{e(desc)}</p>')
    w('</header>')
    if draft:
        w('<aside class="notice"><strong>AI 초안 · 검증 전</strong> 이 자료는 농촌진흥청 표준영농교본 등을 근거로 AI가 정리한 초안입니다. '
          '실제 재배 전 지역 농업기술센터 기준과 함께 확인하세요.</aside>')

    # 요약
    w('<dl class="summary">')
    w(field('총 재배 기간', v['durations'].get('total')))
    w(field('생육 한계 온도', f'{v["tempLimit"]["min"]}~{v["tempLimit"]["max"]}°C'))
    w(field('주요 재배 지역', v.get('region')))
    w(field('재배 목적', ', '.join(v.get('purposes') or [])))
    w('</dl>')

    # 1. 1년 주기
    bars = year_bars(p.get('schedule'))
    if bars:
        w('<section><h2><span>1</span>1년 주기</h2>')
        if p.get('croppingType'):
            w(f'<p class="sub">{e(p["croppingType"])}</p>')
        w(bars + '</section>')

    # 2. 생리 특성
    w('<section><h2><span>2</span>작물 생리 특성</h2><div class="traits">')
    for key, label, tone in [('light', '광 특성', 'amber'), ('temp', '온도 적응', 'rose'),
                             ('root', '뿌리 발달', 'emerald'), ('photoperiod', '일장 반응', 'sky')]:
        w(f'<div class="trait {tone}"><h3>{label}</h3><p>{e(v["traits"].get(key))}</p></div>')
    w('</div></section>')

    # 3. 번식·육묘
    w('<section><h2><span>3</span>번식·육묘 기준</h2><dl class="grid2">')
    for k, label in [('propagation', '번식 방식'), ('rate', '발아율·활착률'), ('method', '파종·번식 방법'),
                     ('media', '파종 매체'), ('depth', '파종 깊이'), ('lightCondition', '발아 광 조건'),
                     ('days', '발아 소요일')]:
        w(field(label, g.get(k)))
    w('</dl>')
    w(f'<p class="tip"><b>수분 관리</b> {e(g.get("moisture"))}</p></section>')

    # 4. 생육 기간
    total = sum(days(v['durations'].get(k)) for k, _, _ in DUR) or 1
    w('<section><h2><span>4</span>단계별 생육 기간</h2>')
    w('<div class="timeline" role="img" aria-label="단계별 생육 기간 막대">')
    for k, label, tone in DUR:
        d = days(v['durations'].get(k))
        if d:
            w(f'<div class="seg {tone}" style="flex:{d}"><span>{label}</span></div>')
    w('</div><table class="plain"><thead><tr>')
    w(''.join(f'<th>{label}</th>' for _, label, _ in DUR) + '<th>합계</th></tr></thead><tbody><tr>')
    w(''.join(f'<td>{e(v["durations"].get(k))}</td>' for k, _, _ in DUR) + f'<td><b>{e(v["durations"].get("total"))}</b></td>')
    w('</tr></tbody></table>')
    if v['durations'].get('note'):
        w(f'<p class="tip">{e(v["durations"]["note"])}</p>')
    w(f'<dl class="grid2">{field("포기 간격", (v["spacing"].get("plant") or "") + " cm")}'
      f'{field("줄 간격", (v["spacing"].get("row") or "") + " cm")}'
      f'{field("수확 기준", v["harvestInfo"].get("criteria"))}</dl></section>')

    # 5. 재배 핵심 지표
    w('<section><h2><span>5</span>재배 핵심 지표</h2>')
    w('<p class="sub">생육 단계별 목표 범위입니다. <i class="gen">일반</i> 표시는 작물 고유 자료가 없어 엽채류·시설원예 일반값을 쓴 항목입니다.</p>')
    w('<table class="guide"><thead><tr><th>항목</th>' + ''.join(f'<th>{s}</th>' for _, s in STAGES) + '</tr></thead><tbody>')
    for k, label, unit in GUIDE:
        val = gu.get(k)
        if not val:
            continue
        tag = ' <i class="gen">일반</i>' if k in general else ''
        u = f' <small>{unit}</small>' if unit else ''
        w(f'<tr><th scope="row">{label}{u}{tag}</th>' + ''.join(f'<td data-stage="{s}">{rng(val.get(sk))}</td>' for sk, s in STAGES) + '</tr>')
    w('</tbody></table></section>')

    # 6. 병해충
    w('<section><h2><span>6</span>병해충·생리장해</h2>')
    stage_name = dict(STAGES)
    for t in PEST_ORDER:
        items = [x for x in v.get('pests') or [] if x.get('type') == t]
        if not items:
            continue
        w(f'<h3 class="ptype">{t} <small>{len(items)}</small></h3><div class="pests">')
        for x in items:
            st = ' · '.join(stage_name.get(s, s) for s in x.get('stages') or [])
            w(f'<div class="pest {"d" if t == "병해" else "i" if t == "해충" else "p"}">'
              f'<h4>{e(x["name"])}<small>{e(st)}</small></h4><dl>'
              f'{field("발생 조건", x.get("condition"))}{field("증상", x.get("symptom"))}'
              f'{field("예방", x.get("prevention"))}{field("방제", x.get("control"))}</dl></div>')
        w('</div>')
    w('</section>')

    # 7. 재배계획 기본값
    w('<section><h2><span>7</span>재배계획 기본값</h2>')
    w('<p class="sub">대표 작형 기준 예시입니다. 지역·시설에 맞춰 조정하세요.</p><dl class="grid2">')
    w(field('대표 작형', p.get('croppingType')) + field('시설', p.get('facility')) + field('지역', p.get('region'))
      + field('재배 방식', ', '.join(p.get('systems') or [])) + field('재배 매체', ', '.join(p.get('media') or []))
      + field('광 설정', p['env'].get('ppfd')))
    w('</dl>')
    fz = p.get('fertilizer') or {}
    if fz.get('basal'):
        w('<h3>토양 시비량 <small>kg/10a · 성분량</small></h3><table class="plain"><thead><tr><th></th><th>질소(N)</th><th>인산(P₂O₅)</th><th>칼리(K₂O)</th></tr></thead><tbody>')
        for key, label in [('basal', '밑거름'), ('top', '웃거름')]:
            r = fz.get(key) or {}
            w(f'<tr><th scope="row">{label}</th>' + ''.join(f'<td>{num(r.get(c, 0))}</td>' for c in 'NPK') + '</tr>')
        w(f'</tbody></table><p class="tip"><b>퇴비</b> {num(fz.get("compost"))} kg/10a · {e(fz.get("note"))}</p>')
    nu = p.get('nutrient') or {}
    w('<h3>배양액</h3>')
    if nu.get('none'):
        w(f'<p class="muted">{e(nu.get("note"))}</p>')
    elif nu.get('targets'):
        w(f'<p class="sub">{e(nu.get("source"))} · EC {e(nu.get("ec"))} dS/m</p><table class="nutr"><tbody><tr>')
        w(''.join(f'<th>{lbl}<small>{u}</small></th>' for _, lbl, u in NUTR) + '</tr><tr>')
        w(''.join(f'<td>{num(nu["targets"].get(k))}</td>' for k, _, _ in NUTR) + '</tr></tbody></table>')
    w('</section>')

    # 8. 참고 자료
    w('<section><h2><span>8</span>참고 자료</h2><ol class="refs">')
    for r in v.get('references') or []:
        t = e(r.get('title'))
        w(f'<li><a href="{e(r["url"])}">{t}</a></li>' if r.get('url') else f'<li>{t}</li>')
    w('</ol></section>')

    w(f'<footer class="foot"><span>스마트팜 재배 라이브러리 · 작성 {e(v.get("writtenDate"))} · {"AI 초안" if draft else "검증 완료"}</span>'
      f'<a href="../library/varieties/{e(v["id"])}.json">원본 데이터(JSON)</a></footer>')
    w('</article>\n</body>\n</html>\n')
    return '\n'.join(out)


BASE = 'https://super4osition.github.io/smartfarm/'
CAT_ORDER = ['엽채류', '과채류', '근채류', '인경채류', '화채류', '줄기채소류', '허브류', '두류', '곡류', '특용작물', '과수', '관엽식물', '화훼류', '버섯류', '이끼류']
INTRO = ('스마트팜 재배 라이브러리는 작물·품종별 재배 기준(발아·육묘 조건, 생육 단계별 온도·습도·pH·EC·CO₂·광, '
         '병해충·생리장해, 시비량·배양액, 연간 재배 일정)을 농촌진흥청 표준영농교본(농업기술길잡이) 등 공공 자료 근거와 함께 정리한 무료 자료집입니다.')


def by_category(vs):
    groups = {}
    for v in vs:
        groups.setdefault(v['categories'][0], []).append(v)
    return sorted(groups.items(), key=lambda kv: CAT_ORDER.index(kv[0]) if kv[0] in CAT_ORDER else 99)


def index_page(vs):
    out = ['<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">',
           '<meta name="viewport" content="width=device-width, initial-scale=1">',
           '<title>품종 목록 — 스마트팜 재배 라이브러리</title>',
           f'<meta name="description" content="{e(INTRO)}">',
           share_card('스마트팜 재배 라이브러리 품종 목록', '작물·품종별 재배 기준 자료집', 'index.html'),
           '<link rel="stylesheet" href="book.css">\n</head>\n<body>\n<article class="variety">',
           '<header class="head"><p class="badge">스마트팜 재배 라이브러리</p><h1>품종 목록</h1>',
           f'<p class="lead">{e(INTRO)}</p></header>',
           f'<aside class="notice"><strong>{len(vs)}개 품종</strong> 대부분 AI가 교본을 근거로 정리한 초안(검증 전)입니다. '
           '대화형 화면은 <a href="../app/index.html">재배 라이브러리 앱</a>에서 볼 수 있습니다.</aside>']
    for cat, items in by_category(vs):
        out.append(f'<section><h2>{e(cat)} <small class="muted">{len(items)}</small></h2><ul class="vlist">')
        for v in sorted(items, key=lambda x: x['name']):
            out.append(f'<li><a href="{e(v["id"])}.html">{e(v["name"])}</a><span>{e(v["description"][:60])}…</span></li>')
        out.append('</ul></section>')
    out.append('<footer class="foot"><span>스마트팜 재배 라이브러리</span><a href="../llms.txt">AI용 안내(llms.txt)</a></footer>')
    out.append('</article>\n</body>\n</html>\n')
    return '\n'.join(out)


def llms_txt(vs):
    L = ['# 스마트팜 재배 라이브러리', '', f'> {INTRO}', '',
         '- 품종마다 사람이 읽는 페이지(HTML)와 원본 데이터(JSON)가 있습니다. 숫자 단위: °C, %, dS/m, ppm, pF, lux, kg/10a, mM·μM.',
         '- status가 "draft"인 자료는 AI가 교본을 근거로 정리한 초안(사람 검증 전)이고, "verified"는 사람이 검증한 자료입니다.',
         '- 각 품종의 references 항목에 근거 교본 이름과 쪽 번호가 있습니다.', '',
         '## 목록', f'- [품종 목록]({BASE}v/index.html)', f'- [품종 ID 목록 JSON]({BASE}library/index.json)', '']
    for cat, items in by_category(vs):
        L.append(f'## {cat}')
        for v in sorted(items, key=lambda x: x['name']):
            L.append(f'- [{v["name"]}]({BASE}v/{v["id"]}.html): {v["description"][:80]} '
                     f'(데이터: {BASE}library/varieties/{v["id"]}.json)')
        L.append('')
    return '\n'.join(L)


def app_files(site, vs):
    """앱(app/index.html)이 쓰는 파일: 품종 전체를 한 파일로, 앱 파일 주소에 내용 지문, 오프라인용 sw.js"""
    json.dump({'varieties': vs}, open(os.path.join(site, 'library', 'all.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, separators=(',', ':'))
    shutil.copy(os.path.join(HERE, 'sw.js'), os.path.join(site, 'sw.js'))
    path = os.path.join(site, 'app', 'index.html')

    def stamp(m):
        f = os.path.join(site, 'app', m[2])
        return f'{m[1]}="{m[2]}?v={hashlib.sha256(open(f, "rb").read()).hexdigest()[:10]}"'
    text = open(path, encoding='utf-8', newline='').read()
    text, n = re.subn(r'\b(src|href)="((?:\.\./shared/|)[\w./-]+\.(?:js|svg|png))"', stamp, text)
    assert n >= 4, '앱 파일 주소를 찾지 못함'
    open(path, 'w', encoding='utf-8', newline='').write(text)


def main():
    if len(sys.argv) < 2:
        print(__doc__); sys.exit(1)
    site = sys.argv[1]
    dest = os.path.join(site, 'v')
    os.makedirs(dest, exist_ok=True)
    only = set(sys.argv[2:])
    ids = sorted(f[:-5] for f in os.listdir(VDIR) if f.endswith('.json'))
    vs = []
    for i in ids:
        if only and i not in only:
            continue
        v = json.load(open(os.path.join(VDIR, i + '.json'), encoding='utf-8'))
        open(os.path.join(dest, i + '.html'), 'w', encoding='utf-8').write(page(v))
        vs.append(v)
    shutil.copy(os.path.join(HERE, 'book.css'), os.path.join(dest, 'book.css'))
    if not only:  # 전체 생성 때만 목록·안내·앱 파일
        app_files(site, vs)
        open(os.path.join(dest, 'index.html'), 'w', encoding='utf-8').write(index_page(vs))
        open(os.path.join(site, 'llms.txt'), 'w', encoding='utf-8').write(llms_txt(vs))
        urls = [BASE, BASE + 'v/index.html'] + [BASE + 'v/' + v['id'] + '.html' for v in vs]
        today = vs and max(v.get('writtenDate', '') for v in vs)
        sm = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
        sm += [f'<url><loc>{html.escape(u)}</loc><lastmod>{today}</lastmod></url>' for u in urls]
        open(os.path.join(site, 'sitemap.xml'), 'w', encoding='utf-8').write('\n'.join(sm + ['</urlset>', '']))
        # robots.txt는 도메인 맨 위에 있어야 효력이 있다 (도메인 연결 후 유효)
        open(os.path.join(site, 'robots.txt'), 'w', encoding='utf-8').write(
            f'User-agent: *\nAllow: /\n\nSitemap: {BASE}sitemap.xml\n')
    print(len(vs), 'pages ->', dest)


if __name__ == '__main__':
    main()
