/*
 * app/library.js — 스마트팜 재배 라이브러리: 품종 자료를 보여 주는 화면
 *
 *   자료: library/all.json (품종 파일을 하나로 모은 것, tools/build_pages.py가 만듦). 읽기만 하고 고치거나 저장하지 않음
 *   화면 틀은 index.html에 있고, 여기서는 고른 품종의 값을 채움
 *   고쳐 쓸 수 있는 칸은 배양액 계산기의 희석 배율과 원액 양뿐. 그 화면에서만 계산하고 저장하지 않음
 */
(() => {
  'use strict';
  const STORAGE_KEY = 'smartfarm_integrated_dashboard_v1'; // 마지막으로 본 품종과 탭만 기억
  const SITE = 'https://super4osition.github.io/smartfarm/';
  const ON_WEB = /^https?:$/.test(location.protocol);

  const $ = id => document.getElementById(id);
  const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const put = (id, v) => { $(id).textContent = String(v ?? '').trim() || '-'; };

  const ALL_CATEGORIES = ['엽채류', '과채류', '근채류', '인경채류', '화채류', '줄기채소류', '허브류', '관엽식물', '화훼류', '과수', '버섯류', '이끼류', '두류', '곡류', '특용작물'];
  const ALL_PURPOSES = ['식용', '향신·약용', '관상용', '교육·실험용'];
  const LIGHT_TRAITS = ['호광성 (강광 선호)', '반음지성 (중광 적응)', '음지성 (약광 적응)'];
  const TEMP_TRAITS = ['호냉성 (15~20°C 선호)', '중간성 (18~25°C 적응)', '호온성 (22~30°C 선호)'];
  const ROOT_TRAITS = ['천근성 (표층 분포)', '중근성 (중간 깊이)', '심근성 (깊은 뿌리)', '해당 없음 (뿌리 없음)'];

  const CULTIVATION_SYSTEMS = ['토양 재배', '고형 배지경', '수경 재배', '분무경(에어로포닉스)', '아쿠아포닉스'];
  const HYDRO_SUBTYPES = ['담액식(DWC)', '박막수경(NFT)', '점적식', '담수·배액식(Ebb&Flow)', '심지식'];
  const GROWING_MEDIA = ['코코피트', '피트모스', '바이오차', '펄라이트', '버미큘라이트', '암면(락울)', '경량점토볼', '모래·자갈', '원예용 상토', '재배용 상토', '톱밥배지', '원목', '매체 없음(수경)'];
  const SOIL_TYPES = ['사토', '사양토', '양토', '식양토', '식토'];

  let crops = [], selected = null, tab = 'tab-variety';
  const getCurrentCrop = () => crops.find(c => c.id === selected);

  // ------------------------------------------------------------------
  // 시작: 품종 전체를 받아 화면을 그림. 인터넷이 없으면 sw.js가 보관해 둔 것을 줌
  // ------------------------------------------------------------------
  async function start() {
    try { const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); selected = s.selectedCropId || null; tab = s.activeTab || tab; } catch (e) { /* 무시 */ }
    if (!$(tab)) tab = 'tab-variety'; // 없어진 탭을 보던 경우
    switchTab(tab);
    const fail = msg => { $('load-fail').innerHTML = msg; $('load-fail').classList.remove('hidden'); document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden')); };
    if (!ON_WEB) return fail(`이 화면은 웹 주소에서 열립니다.<br><a href="${SITE}" class="font-bold underline">${SITE}</a>`);
    try {
      const r = await fetch('../library/all.json', { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status);
      crops = (await r.json()).varieties.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    } catch (e) { console.error(e); return fail('품종 자료를 받지 못했습니다. 인터넷을 확인하고 이 화면을 다시 열어 주세요.'); }
    if (!getCurrentCrop()) selected = crops[0].id;
    render();
  }
  const remember = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ selectedCropId: selected, activeTab: tab })); } catch (e) { /* 무시 */ } };

  function render() {
    const c = getCurrentCrop(); if (!c) return;
    renderCropSelector(); renderVarietyView(c); renderPlanView(c); renderManual(c); renderRefs(c);
  }
  window.selectCrop = function (id) { selected = id; calc = { dil: 100, vol: 1000, match: false }; remember(); render(); };
  function renderCropSelector() { // 작물 (품종) [대분류] · 상태
    $('crop-selector').innerHTML = crops
      .map(c => `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)} [${(c.categories || []).join('·') || '미분류'}]${c.status !== 'verified' ? '  · AI 초안' : ''}</option>`).join('');
  }
  window.switchTab = function (tabId) {
    tab = tabId;
    document.querySelectorAll('.tab-panel').forEach(panel => {
      panel.classList.toggle('hidden', panel.id !== tabId);
    });

    document.querySelectorAll('.tab-btn').forEach(btn => {
      const isActive = btn.id === 'btn-' + tabId;
      if (isActive) {
        btn.classList.add('active', 'border-ivory', 'text-ivory', 'font-bold');
        btn.classList.remove('border-transparent', 'text-emerald-200', 'hover:text-white', 'font-semibold');
      } else {
        btn.classList.remove('active', 'border-ivory', 'text-ivory', 'font-bold');
        btn.classList.add('border-transparent', 'text-emerald-200', 'hover:text-white', 'font-semibold');
      }
    });
    const b = $('btn-' + tabId), nav = b.parentElement; nav.scrollLeft = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2; // 휴대폰에서 고른 탭이 보이게
    remember();
  };

  // ------------------------------------------------------------------
  // 1년 주기: 1년 12개월이 되풀이되는 기준. 화방은 화방마다 한 줄에 꽃눈·꽃·수확을 이어 그리고, 나머지 단계는 한 줄씩
  //   tools/build_pages.py의 year_bars와 같은 계산, 같은 HTML (한쪽을 고치면 다른 쪽도 고칠 것)
  //   하루 단위(1개월 = 30일, 1년 = 360일)로 계산. 표의 첫 달은 막대가 가장 적게 끊기는 달
  // ------------------------------------------------------------------
  const YEAR = 360, PART = { '상순': [0, 10], '초': [0, 10], '상중순': [0, 20], '중순': [10, 20], '중하순': [10, 30], '하순': [20, 30], '말': [20, 30] };
  // 시작 월이 달 단위인 자료는 이름 속 "9월 하순~10월 중순" 같은 말이 더 정확하므로 그 말대로 그림. 달 단위 값과 한 달 넘게 다르면 쓰지 않음
  function fineSpan(desc, a, b) {
    const m = desc.match(/(\d+)월(?: ?(상중순|중하순|상순|중순|하순|초|말))?(?:~(\d+)월(?: ?(상중순|중하순|상순|중순|하순|초|말))?)?/);
    if (!m || !(m[2] || m[4])) return null;
    let x = (m[1] - 1) * 30 + (m[2] ? PART[m[2]][0] : 0), y = ((m[3] || m[1]) - 1) * 30 + (m[3] ? (m[4] ? PART[m[4]][1] : 30) : PART[m[2]][1]);
    if (y <= x) y += YEAR;
    return Math.abs(x - a) <= 30 && Math.abs(y - b) <= 30 ? [x, y] : null;
  }
  // 일정 한 줄을 하루 단위 구간으로. 이름은 "1화방 꽃 (설명)" 꼴이면 줄 이름·막대 글자·설명으로 나눔
  const isCoarse = list => list.every(s => s.startMonth * 2 % 1 === 0 && s.durationMonths * 2 % 1 === 0);
  function spanOf(s, coarse) {
    const desc = (s.name.match(/^.*?\s*\((.*)\)\s*$/) || [])[1] || '';
    const a = Math.floor((s.startMonth - 1) * 30 + 0.5), b = a + Math.min(YEAR, Math.max(5, Math.floor(s.durationMonths * 30 + 0.5)));
    return coarse && fineSpan(desc, a, b) || [a, b];
  }
  // 같은 화방은 한 줄로 묶고, 첫 막대부터 마지막 막대까지 가는 선으로 이음
  function groupRows(items) {
    const rows = [];
    for (const s of items) {
      const n = s.name.match(/^(.*?)\s*\((.*)\)\s*$/), name = n ? n[1] : s.name, g = name.match(/^(\d+화방)\s+(.+)$/), label = g ? g[1] : name;
      let row = g && rows.find(r => r.group && r.label === label);
      if (!row) rows.push(row = { label, group: !!g, segs: [] });
      row.segs.push({ a: s.a, b: s.b, color: s.color, text: g ? g[2] : '', desc: n ? n[2] : '', item: s });
    }
    for (const r of rows) if (r.group) { let end = r.segs[0].a; for (const s of r.segs) { while (s.a < r.segs[0].a) { s.a += YEAR; s.b += YEAR; } end = Math.max(end, s.b); } r.link = [r.segs[0].a, Math.min(end, r.segs[0].a + YEAR)]; }
    return rows;
  }
  // 한 줄의 막대. x0 = 표가 시작하는 날. 표 끝을 넘으면 앞에서 이어짐(›), 겹치는 막대는 아래 칸으로
  function track(r, x0) {
    const pct = d => (d / YEAR * 100).toFixed(2) + '%', lanes = [];
    const parts = (a, b) => { const x = (((a - x0) % YEAR) + YEAR) % YEAR, y = x + b - a; return y > YEAR ? [[x, YEAR, ' out'], [0, y - YEAR, ' in']] : [[x, y, '']]; };
    const bars = r.segs.map(s => {
      let l = lanes.findIndex(x => x.every(([a, b]) => s.b <= a || s.a >= b)); if (l < 0) l = lanes.push([]) - 1;
      lanes[l].push([s.a, s.b]);
      return parts(s.a, s.b).map(([x, y, c]) => `<i class="yb-bar ${s.color}${c}" style="left:${pct(x)};width:${pct(y - x)};top:${(l * 1.5 + 0.25).toFixed(2)}em">${s.text && y - x >= 10 ? `<span${y - x < 25 ? ' class="wide"' : ''}>${esc(s.text)}</span>` : ''}</i>`).join('');
    }).join('');
    const link = r.link ? parts(...r.link).map(([x, y]) => `<i class="yb-link" style="left:${pct(x)};width:${pct(y - x)}"></i>`).join('') : '';
    return `<div class="yb-track" style="height:${(lanes.length * 1.5 + 0.2).toFixed(1)}em">${link}${bars}</div>`;
  }
  const months = m0 => Array.from({ length: 12 }, (_, i) => `<span>${(m0 + i) % 12 + 1}월</span>`).join('');
  function yearBars(schedule) {
    const list = schedule || [], coarse = isCoarse(list);
    const rows = groupRows(list.map(s => { const [a, b] = spanOf(s, coarse); return { name: s.name, color: s.color, a, b }; }));
    for (const r of rows) for (const s of r.segs) {
      const { a, b } = s.item, m1 = Math.floor(a / 30) % 12 + 1, m2 = (Math.ceil(b / 30) - 1) % 12 + 1;
      const when = /\d월/.test(s.desc) ? '' : b - a > 330 ? '연중' : m1 === m2 ? `${m1}월` : `${m1}~${m2}월`;
      s.desc = [when, s.desc].filter(Boolean).join(' · ');
    }
    if (!rows.length) return '';
    // 첫 달: 끊기는 막대가 가장 적은 달. 같으면 1월, 1월이 아니면 첫 단계가 시작하는 달부터 거슬러 올라가며 가까운 달
    const cut = (x, a, b) => (((x - a) % YEAR) + YEAR) % YEAR > 0 && (((x - a) % YEAR) + YEAR) % YEAR < b - a;
    const cuts = x => rows.reduce((n, r) => n + (r.link ? +cut(x, ...r.link) : 0) + r.segs.filter(s => cut(x, s.a, s.b)).length, 0);
    const first = Math.floor(rows[0].segs[0].a / 30) % 12, order = [0, ...Array.from({ length: 12 }, (_, i) => (first - i + 12) % 12)];
    const best = Math.min(...order.map(m => cuts(m * 30))), m0 = order.find(m => cuts(m * 30) === best), x0 = m0 * 30;
    const off = a => (((a - x0) % YEAR) + YEAR) % YEAR;
    // 줄 순서: 자료의 차례를 지키되 표의 첫 달에 가장 가까운 단계부터 (한 바퀴 돌림)
    const at = rows.map(r => off(r.segs[0].a)), k = at.indexOf(Math.min(...at));
    const colors = new Set(list.map(s => s.color)), buds = rows.some(r => r.group);
    const legend = [['amber', buds ? '준비·꽃눈' : '준비·육묘'], ['emerald', buds ? '자람·꽃' : '자람'], ['rose', buds ? '수확' : '꽃·수확']].filter(x => colors.has(x[0]));
    return '<div class="yb"><div class="yb-row yb-head"><b></b><div class="yb-months">' + months(m0) + '</div></div>'
      + [...rows.slice(k), ...rows.slice(0, k)].map(r => {
        const desc = r.segs.filter(s => s.desc).map(s => `<span>${r.group ? `<b>${esc(s.text)}</b> ` : ''}${esc(s.desc)}</span>`).join('');
        return `<div class="yb-row"><b>${esc(r.label)}</b><div>${track(r, x0)}${desc ? `<p class="yb-desc">${desc}</p>` : ''}</div></div>`;
      }).join('')
      + `<p class="yb-legend">${legend.map(([c, t]) => `<span><i class="${c}"></i>${t}</span>`).join('')}<span>1년 12개월 반복 기준${best ? '. ›는 같은 줄 앞에서 이어짐' : ''}</span></p></div>`;
  }

  // 재배 계획서의 막대를 누르면 그 줄 아래에 시기와 매뉴얼의 목표값을 펼침 (한 번에 하나). 인쇄에는 시기 글만 나옴
  // 막대와 매뉴얼 단계는 이름의 낱말로 짝지음 [막대 이름, 단계 이름]. 맞는 단계가 없으면 시기만 보임
  const STAGE_WORDS = [
    [/파종|발아|싹|출아|출현|식재/, /씨 뿌|싹 틀|싹 ?틔울|싹 날|싹이 올라|초록 싹|싹 트고/], [/육묘|모 기르기/, /모 기를|모 굳힐|초록 싹/],
    [/눈 트기|발아|봄순|신초/, /눈 트고|봄순|새순/], [/정식|아주심기|활착|뿌리내림|모내기|삽식/, /심은 뒤|심고|뿌리내/],
    [/생육|생장|자람|(?<!꽃대 |벌브 고르기·)키우기|새끼치기|분얼|덩굴/, /^(?!.*(이삭 자|꽃대|꽃봉오리|열매 자|균사|봄에|다시|꽃 피울)).*(자랄|자라[며고]|자라 |키울|키우기|새끼칠|뻗을)/], [/다시 자람|재생|봄 생육/, /봄에|다시/],
    [/꽃(?!눈|봉오리|대| 몽우리| 수확)|개화|교배/, /꽃 피(?!울|어)|꽃 필|꽃이 필|꽃가루/], [/꽃대[· ](꽃|키우기)|1화방 꽃$/, /꽃대(?! 유도)/], [/꽃대 유도/, /꽃대 유도/], [/꽃눈|화아분화/, /꽃눈/], [/꽃봉오리$|출뢰/, /꽃봉오리/],
    [/비대|굵어짐/, /커질|굵어[질지]|클 때|주춤|열매 자랄/], [/이삭 (패기|나옴)|어린 이삭/, /이삭 (패|나오|자)/], [/여묾|여뭄|등숙/, /여물/], [/겨울나기|월동/, /겨울 ?(나|날)/], [/배양|균사/, /균사/], [/발이/, /틔우/], [/벌브/, /벌브/]
  ];
  function barStages(name, stages) {
    if (/^[2-9]화방 꽃/.test(name)) return []; // 매뉴얼의 꽃 단계는 1화방 기준
    const words = STAGE_WORDS.filter(w => w[0].test(name)).map(w => w[1]), harvest = /수확(?! ?후(?!기))|출하|따기|거두/.test(name);
    return stages.filter(s => words.some(w => w.test(s.name)) || harvest && s.phase === 'harvest' && !(/(잎|뿌리) 수확/.test(name) && /꽃/.test(s.name)));
  }
  function barInfo(bar) { // 같은 줄에서 몇 번째 막대인지로 시기 글을 찾음 (표 끝에서 이어진 막대는 앞 막대와 한 짝)
    const row = bar.closest('.yb-row'), bars = [...row.querySelectorAll('.yb-bar')], label = row.firstElementChild.textContent;
    const i = bars.slice(0, bars.indexOf(bar) + 1).filter(b => !b.matches('.in')).length - 1;
    const desc = row.querySelectorAll('.yb-desc span')[i], part = desc.querySelector('b');
    return { row, pair: bars.filter((b, j) => bars.slice(0, j + 1).filter(x => !x.matches('.in')).length - 1 === i),
      name: part ? `${label} ${part.textContent}` : label, when: desc.textContent.slice(part ? part.textContent.length : 0).trim() };
  }
  function toggleBar(bar) {
    const root = $('p-year-bars'), was = bar.matches('.open'), { row, pair, name, when } = barInfo(bar);
    root.querySelector('.yb-more')?.remove();
    root.querySelectorAll('.open').forEach(b => { b.classList.remove('open'); b.setAttribute('aria-expanded', 'false'); });
    if (was) return;
    pair.forEach(b => { b.classList.add('open'); b.setAttribute('aria-expanded', 'true'); });
    const cell = (t, v) => v ? `<div><small>${t}</small><b>${v}</b></div>` : '';
    row.lastElementChild.insertAdjacentHTML('beforeend', `<div class="yb-more"><p><b>${esc(name)}</b> ${esc(when)}</p>${barStages(name, (getCurrentCrop().manual || {}).stages || []).map(s => `<section><b>${esc(s.name)}</b>
      <div class="yb-vals">${cell('낮 온도', mVal(s.day_temp_c, '℃'))}${cell('밤 온도', mVal(s.night_temp_c, '℃'))}${cell('습도', mVal(s.humidity_pct, '%'))}${cell('EC', mVal(s.ec, ''))}</div>
      ${s.how_change ? `<p>넘어갈 때 바꾸는 법: ${esc(s.how_change)}</p>` : ''}</section>`).join('')}</div>`);
  }
  function renderPlanBars(p) {
    const root = $('p-year-bars'); root.innerHTML = yearBars(p.schedule);
    root.querySelectorAll('.yb-bar').forEach(b => { const { name, when } = barInfo(b); b.setAttribute('role', 'button'); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', `${name} ${when}`); if (!b.matches('.in')) b.tabIndex = 0; });
    root.onclick = e => { // 좁은 막대도 누르기 쉽게: 그 줄에서 가장 가까운 막대
      const t = e.target.closest('.yb-track'); if (!t) return;
      const far = b => { const r = b.getBoundingClientRect(); return Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom)); };
      toggleBar(e.target.closest('.yb-bar') || [...t.querySelectorAll('.yb-bar')].reduce((a, b) => far(b) < far(a) ? b : a));
    };
    root.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.yb-bar')) { e.preventDefault(); toggleBar(e.target); } };
  }

  // ------------------------------------------------------------------
  // 품종 정보서
  // ------------------------------------------------------------------
  // 번식 방식별 3번 칸 이름 (데이터 칸은 같고 이름만 다름)
  const PROP_LABELS = {
    '종자': ['1) 발아율 (%)', '2) 파종 방식', '3) 파종 매체 (배지)', '4) 파종 깊이 (mm)', '5) 발아 광 조건', '6) 발아 소요일', '7) 발아기 수분 관리'],
    '영양번식': ['1) 활착률 (%)', '2) 번식 방법', '3) 육묘 매체', '4) 심는 깊이', '5) 광 조건', '6) 발근 소요일', '7) 육묘기 수분 관리'],
    '접목묘': ['1) 접목묘 활착률', '2) 묘목·대목', '3) 심는 곳 (토양)', '4) 심는 깊이', '5) 광 조건', '6) 눈 트는 시기', '7) 정식 후 수분 관리'],
    '종균': ['1) 균사 활착률', '2) 접종 방법', '3) 배지 재료', '4) 접종량·깊이', '5) 광 조건', '6) 균사 배양 일수', '7) 배양기 수분 관리'],
    '포자': ['1) 자리 잡는 비율 (%)', '2) 번식 방법 (포자·조각 뿌리기)', '3) 뿌리는 바탕 (배지)', '4) 뿌리는 두께', '5) 광 조건', '6) 자리 잡는 소요일', '7) 초기 수분 관리']
  };
  // 예전 파일(번식 방식 칸 없음)은 대분류·글로 짐작해서 보여 줌 (파일은 바꾸지 않음)
  function guessPropagation(c) {
    const cats = c.categories || [], g = c.germination || {};
    if (cats.includes('버섯류')) return '종균';
    if (cats.includes('이끼류')) return '포자';
    if (cats.includes('과수') || /접목/.test(g.method || '')) return '접목묘';
    if (/자묘|런너|삽목|포기나누기/.test((g.method || '') + (g.rate || ''))) return '영양번식';
    return '종자';
  }
  const PHOTO_TRAITS = ['장일성 (긴 낮에 개화·추대)', '단일성 (짧은 낮에 개화)', '중성 (일장 영향 적음)'];
  const PROP_NAME = { '영양번식': '영양번식 (자묘·삽목·포기나누기)', '포자': '포자 (이끼: 포자·조각 뿌리기)', '종균': '종균 (버섯)' };
  const LIGHT_NAME = { '광발아 (복토 얇게/무복토)': '광발아 (빛 필요)', '암발아 (충분한 복토/차광)': '암발아 (빛 억제)', '광 영향 적음 (중간성)': '광 영향 적음' };
  // 예전 모양의 체크 표시 (보기 전용: 눌러도 바뀌지 않음)
  const tick = (type, on, cls) => `<input type="${type}" ${on ? 'checked' : ''} tabindex="-1" onclick="return false" class="${cls}">`;

  function renderVarietyView(c) {
    const ok = c.status === 'verified', lim = c.tempLimit || {}, g = c.germination || {}, d = c.durations || {}, t = c.traits || {}, sp = c.spacing || {};
    $('v-status-badge').innerHTML = ok
      ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-600 text-white" title="승인: ${esc((c.verified && c.verified.date || '').slice(0, 10))}">✔ 검증 완료</span>`
      : '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">AI 초안</span>';
    put('v-crop-name', c.name); put('v-description', c.description);
    put('v-summary-days', d.total);
    put('v-summary-germ-temp', lim.min != null && lim.max != null ? `${lim.min} ~ ${lim.max}°C` : '');
    put('v-summary-region', (c.region || '').split(',')[0]);
    // 1. 분류 · 재배 목적
    const box = (list, have) => list.map(x => `<label class="flex items-center gap-2 p-2.5 rounded-xl border text-xs sm:text-sm font-medium ${have.includes(x) ? 'bg-emerald-50 border-emerald-400 text-emerald-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'}">
        ${tick('checkbox', have.includes(x), 'w-4 h-4 rounded text-emerald-600')}<span>${x}</span></label>`).join('');
    $('v-categories-grid').innerHTML = box(ALL_CATEGORIES, c.categories || []);
    $('v-purposes-grid').innerHTML = box(ALL_PURPOSES, c.purposes || []);
    for (const [id, v] of [['v-cat-etc', c.categoryEtc], ['v-purp-etc', c.purposeEtc]]) { $(id).textContent = v ? '기타: ' + v : ''; $(id).classList.toggle('hidden', !v); }
    // 2. 생리 특성
    for (const [id, k, list, tone] of [['light', 'light', LIGHT_TRAITS, 'text-amber-600'], ['temp', 'temp', TEMP_TRAITS, 'text-rose-600'], ['root', 'root', ROOT_TRAITS, 'text-emerald-600'], ['photo', 'photoperiod', PHOTO_TRAITS, 'text-emerald-600']])
      $('v-trait-' + id).innerHTML = list.map(x => `<label class="flex items-center gap-2 text-xs text-slate-800">${tick('radio', t[k] === x, tone)}<span>${x}</span></label>`).join('');
    put('v-limit-min', lim.min); put('v-limit-max', lim.max);
    // 3. 번식·육묘 기준: 번식 방식에 따라 칸 이름
    const prop = g.propagation || guessPropagation(c);
    put('g-propagation', PROP_NAME[prop] || prop);
    (PROP_LABELS[prop] || PROP_LABELS['종자']).forEach((n, i) => { $('g-l' + (i + 1)).textContent = n; });
    put('g-rate', g.rate); put('g-method', g.method); put('g-media', g.media); put('g-depth', g.depth);
    put('g-light-cond', LIGHT_NAME[g.lightCondition] || g.lightCondition); put('g-temp-days', g.days); put('g-moisture', g.moisture);
    // 4. 생육 기간 · 재식 · 수확 · 지역
    put('d-germ', d.germination); put('d-seedling', d.seedling); put('d-transplant', d.transplant); put('d-growth', d.growth); put('d-harvest', d.harvest); put('d-total', d.total);
    put('v-spacing-plant', sp.plant); put('v-spacing-row', sp.row); put('v-harvest-criteria', (c.harvestInfo || {}).criteria); put('v-region', c.region);
    renderDurations(c); renderPests(c); renderGuide(c);
  }
  // 기간 타임라인: 다섯 단계 일수 비율로 가로 막대
  function renderDurations(c) {
    const d = c.durations || {};
    put('d-note', d.note);
    const parts = [['germination', '발아', 'bg-amber-400'], ['seedling', '육묘', 'bg-amber-600'], ['transplant', '정식', 'bg-emerald-500'], ['growth', '생육', 'bg-emerald-700'], ['harvest', '수확', 'bg-rose-500']]
      .map(([k, n, col]) => [n, dnum(d[k]), col]).filter(x => x[1] > 0);
    const sum = parts.reduce((a, x) => a + x[1], 0);
    $('d-timeline').innerHTML = sum ? parts.map(([n, v, col]) => `<div class="${col} flex items-center justify-center overflow-hidden whitespace-nowrap" style="width:${(v / sum * 100).toFixed(1)}%" title="${n} ${v}일">${v / sum > 0.08 ? `${n} ${v}일` : ''}</div>`).join('') : '';
    $('d-timeline').classList.toggle('hidden', !sum);
  }

  const PEST_TONE = { '병해': 'bg-rose-50 text-rose-800 border-rose-200', '해충': 'bg-amber-50 text-amber-800 border-amber-200', '생리장해': 'bg-sky-50 text-sky-800 border-sky-200' };
  function renderPests(c) {
    const list = c.pests || [];
    const n = t => list.filter(p => p.type === t).length;
    $('pest-count').textContent = list.length ? `병해 ${n('병해')} · 해충 ${n('해충')} · 생리장해 ${n('생리장해')}` : '등록된 항목 없음';
    const txt = v => `<td class="py-1.5 px-1 align-top"><div class="val text-xs text-slate-800 bg-white px-2 py-1 rounded border border-slate-200">${esc(v || '-')}</div></td>`;
    $('pest-tbody').innerHTML = list.length ? list.map(p => `<tr class="border-t border-slate-100">
        <td class="py-1.5 px-1 align-top"><span class="block text-xs font-bold px-1.5 py-1 rounded border ${PEST_TONE[p.type] || 'border-slate-200'}">${esc(p.type)}</span></td>
        <td class="py-1.5 px-1 align-top"><div class="val text-sm font-bold text-slate-900 bg-white px-2 py-1 rounded border border-slate-200">${esc(p.name || '-')}</div></td>
        <td class="look py-1.5 px-1 align-top">${stagesOf(c).map(([k, sn]) => `<label class="flex items-center gap-1 text-[11px] text-slate-700">${tick('checkbox', (p.stages || []).includes(k), 'w-3.5 h-3.5 rounded text-rose-600')}${sn}</label>`).join('')}</td>
        ${txt(p.condition)}${txt(p.symptom)}${txt(p.prevention)}${txt(p.control)}
      </tr>`).join('') : '<tr><td colspan="7" class="py-6 text-center text-sm text-slate-500">등록된 병해충이 없습니다.</td></tr>';
  }
  // ------------------------------------------------------------------
  // 재배 핵심 지표 카드 (guide) — 생애 주기 3단계, 숫자 범위
  //   guide = { ph:{germ:[a,b],grow:[a,b],harvest:[a,b]}, ec, co2, pf, humidity, temp, waterTemp, lux, general:[...] }
  // ------------------------------------------------------------------
  const STAGES = [['germ', '발아·육묘'], ['grow', '생육'], ['harvest', '수확']];
  // 단계 표시 이름: 대분류에 맞게 (데이터 키 germ·grow·harvest는 같음)
  function stagesOf(c) {
    const cats = (c && c.categories) || [];
    const n = cats.includes('과수') ? ['발아·전엽', '개화·비대', '수확'] : cats.includes('버섯류') ? ['접종·배양', '발이·생육', '수확'] : cats.includes('이끼류') ? ['뿌리기·자리 잡기', '덮여 퍼지기', '수확'] : cats.includes('화훼류') ? ['발아·육묘', '생육', '개화'] : ['발아·육묘', '생육', '수확'];
    return STAGES.map(([k], i) => [k, n[i]]);
  }
  // 카드 순서 = 묶음 순서: 공기 → 뿌리·양액 → 광
  const METRICS = [
    ['tempDay', '주간 온도', '°C', '🌡', 'bg-rose-500', '공기'], ['tempNight', '야간 온도', '°C', '🌙', 'bg-indigo-500', '공기'],
    ['temp', '온도 (주·야 미구분)', '°C · 예전 형식', '🌡', 'bg-rose-300', '공기'],
    ['humidity', '습도', '%', '💦', 'bg-cyan-500', '공기'], ['co2', 'CO₂', 'ppm', '🌫', 'bg-violet-500', '공기'],
    ['ph', 'pH', '', '🧪', 'bg-emerald-500', '뿌리·양액'], ['ec', 'EC', 'dS/m', '⚡', 'bg-blue-500', '뿌리·양액'],
    ['pf', '토양수분', 'pF', '💧', 'bg-amber-600', '뿌리·양액'], ['waterTemp', '수온', '°C', '🌊', 'bg-sky-600', '뿌리·양액'],
    ['lux', '광', 'lux', '☀️', 'bg-yellow-400', '광']
  ];
  const GROUP_TONE = { '공기': 'bg-rose-50 text-rose-700', '뿌리·양액': 'bg-emerald-50 text-emerald-700', '광': 'bg-yellow-50 text-yellow-700' };
  const dnum = s => parseInt(String(s || '').match(/\d+/) || [0], 10);
  const fmtR = v => !Array.isArray(v) ? '-' : (v[0] === v[1] ? String(v[0]) : v[0].toLocaleString('ko-KR') + '~' + v[1].toLocaleString('ko-KR'));
  function renderGuide(c) {
    const g = c.guide || {}, d = c.durations || {}, sys = (c.plan && c.plan.systems) || [];
    const days = { germ: dnum(d.germination) + dnum(d.seedling), grow: dnum(d.transplant) + dnum(d.growth), harvest: dnum(d.harvest) };
    const ST = stagesOf(c);
    $('guide-stage-days').textContent = ST.map(([k, n]) => `${n} ${days[k]}일`).join(' · ');
    // 예전 형식(temp 하나)은 주간·야간이 없을 때만 그 카드로 보여 줌. 값이 null(해당 없음)로 적힌 항목은 숨김
    const v2t = !!(g.tempDay || g.tempNight);
    const show = m => g[m] === null ? false : m === 'pf' ? sys.some(x => /토양|배지/.test(x)) : m === 'waterTemp' ? sys.some(x => /수경|분무|아쿠아/.test(x))
      : m === 'temp' ? !v2t && !!g.temp : (m === 'tempDay' || m === 'tempNight') ? (v2t || !g.temp) : true;
    $('guide-cards').innerHTML = METRICS.filter(([m]) => show(m)).map(([m, n, u, ic, bar, grp]) => {
      const row = g[m] || {};
      const gen = (g.general || []).includes(m) ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">일반</span>' : '';
      return `<div class="rounded-2xl border border-slate-200 bg-white card-shadow overflow-hidden flex flex-col">
        <div class="p-4 flex-1">
          <div class="flex items-start justify-between mb-3"><div><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${GROUP_TONE[grp]}">${grp}</span><span class="block text-base font-bold text-slate-900 mt-1">${n}${gen}</span><span class="block text-[11px] text-slate-400">${u || '&nbsp;'}</span></div><span class="text-2xl" aria-hidden="true">${ic}</span></div>
          ${ST.map(([k, sn]) => `<div class="flex items-center justify-between gap-2 py-1 border-t border-slate-100"><span class="text-[11px] text-slate-500 shrink-0">${sn}</span>
            <b class="min-w-0 flex-1 text-right ${m === 'lux' ? 'text-base' : 'text-lg'} text-slate-900 px-1">${fmtR(row[k])}</b></div>`).join('')}
        </div><div class="h-1.5 ${bar}"></div></div>`;
    }).join('');
  }

  // ------------------------------------------------------------------
  // 재배 계획서: 맨 위에 1년 주기 막대, 그 아래 이 품종의 값. 고르는 칸이 없으므로 해당하는 것만 보여 줌
  //   plan.fertilizer = { basal:{N,P,K}, top:{N,P,K}, compost, note }  (kg/10a, P=P₂O₅, K=K₂O)
  // ------------------------------------------------------------------
  function renderPlanView(c) {
    const p = c.plan || {}, sys = p.systems || [], aq = p.aquaponics || {}, f = p.fertilizer || {};
    const inOrder = (all, have) => [...all.filter(x => have.includes(x)), ...have.filter(x => !all.includes(x))];
    const chips = (id, all, have, cls) => { $(id).innerHTML = inOrder(all, have).map(x => `<div class="${cls}">${esc(x)}</div>`).join(''); };
    renderPlanBars(p);
    put('p-region', p.region); put('p-facility', p.facility); put('p-cropping-type', p.croppingType);
    chips('p-systems-grid', CULTIVATION_SYSTEMS, sys, 'p-2.5 rounded-xl border text-xs font-semibold bg-emerald-50 border-emerald-400 text-emerald-900');
    chips('p-hydro-sub-grid', HYDRO_SUBTYPES, p.hydroSubtypes || [], 'p-2 rounded-lg border text-xs bg-white border-emerald-400 text-emerald-900 font-semibold');
    $('p-hydro-block').classList.toggle('hidden', !(p.hydroSubtypes || []).length);
    const soil = sys.includes('토양 재배'), aqua = sys.includes('아쿠아포닉스');
    $('soil-dynamic-panel').classList.toggle('hidden', !soil); $('aquaponics-dynamic-panel').classList.toggle('hidden', !aqua);
    chips('p-soil-types', SOIL_TYPES, [(p.soil || {}).type].filter(Boolean), 'px-3 py-1 rounded-lg text-xs font-semibold border bg-amber-600 text-white border-amber-600');
    put('p-aqua-do', aq.do); put('p-aqua-nh3', aq.ammonia); put('p-aqua-no2', aq.nitrite);
    chips('p-media-grid', GROWING_MEDIA, p.media || [], 'p-2 rounded-lg border text-xs bg-emerald-50 border-emerald-400 text-emerald-900 font-semibold');
    $('p-media-block').classList.toggle('hidden', !sys.some(x => /배지|수경|분무|아쿠아/.test(x)));
    $('p-fert-card').classList.toggle('hidden', !soil);
    $('p-fert-tbody').innerHTML = [['basal', '밑거름'], ['top', '웃거름']].map(([part, n]) => `<tr class="border-t border-slate-100"><td class="py-1.5 px-2 text-xs font-semibold text-slate-600">${n}</td>${['N', 'P', 'K'].map(k =>
      `<td class="py-1.5 px-1"><div class="val text-center text-sm font-bold text-slate-900 bg-white px-2 py-1 rounded border border-slate-200">${esc((f[part] || {})[k] ?? '-')}</div></td>`).join('')}</tr>`).join('');
    put('p-fert-compost', f.compost); put('p-fert-note', f.note);
    renderNutrientCalculator(c);
  }

  // ------------------------------------------------------------------
  // 배양액: 품종 파일 안의 레시피(plan.nutrient)를 읽어 용량·배율 변화만 계산
  //   plan.nutrient = { source, ec, targets: {NO3,NH4,P,K,Ca,Mg,S (mM), Fe,Cu,B,Mn,Zn,Mo (μM)} }
  //                 또는 { none: true, note: '해당 없음 (토양 재배)' }
  // ------------------------------------------------------------------
  let calc = { dil: 100, vol: 1000, match: false }; // 계산 칸의 값. 저장하지 않고, 품종을 바꾸면 처음 값으로
  const NUTRI_MACRO = [['NO3','NO₃-N'],['NH4','NH₄-N'],['P','P'],['K','K'],['Ca','Ca'],['Mg','Mg'],['S','SO₄-S']];
  const NUTRI_MICRO = [['Fe','Fe'],['Cu','Cu'],['B','B'],['Mn','Mn'],['Zn','Zn'],['Mo','Mo']];
  const nutriFmt = (x, dgt) => (Number.isFinite(x) ? x : 0).toLocaleString('ko-KR', {minimumFractionDigits: dgt, maximumFractionDigits: dgt});
  // 목표농도(mM, μM) → 비료 시비량. 몰질량은 기존 프로그램 화면 값 기준
  function computeNutri(T, D, V) {
    const n = k => parseFloat(T[k]) || 0;
    const kg = (mM, mw) => mM * D * V * mw / 1e6;
    const gram = (uM, mw) => uM * D * V / 1e6 * mw;
    const Ca = n('Ca'), NH4 = n('NH4'), P = n('P'), K = n('K'), Mg = n('Mg'), S = n('S'), NO3 = n('NO3');
    const CaN = Ca, NH4P = Math.min(NH4, P), NH4N = Math.max(NH4 - P, 0), KP = Math.max(P - NH4, 0);
    const MgS = Math.min(Mg, S), K2SO4 = Math.max(S - Mg, 0), MgN = Math.max(Mg - S, 0);
    const kRest = K - KP - 2 * K2SO4, KNO3 = Math.max(kRest, 0);
    const no3Calc = 2 * CaN + NH4N + 2 * MgN + KNO3, dNO3 = no3Calc - NO3;
    const HNO3 = dNO3 < -0.02 ? -dNO3 : 0;
    const A = [], B = [], C = [];
    if (CaN > 0) A.push(['질산칼슘', 'Ca(NO₃)₂·4H₂O', kg(CaN, 236.0), 'kg']);
    if (NH4N > 0) A.push(['질산암모늄', 'NH₄NO₃', kg(NH4N, 80.0), 'kg']);
    if (MgN > 0) A.push(['질산마그네슘', 'Mg(NO₃)₂·6H₂O', kg(MgN, 256.4), 'kg']);
    if (KNO3 > 0) { A.push(['질산칼륨 (1/2)', 'KNO₃', kg(KNO3, 101.0) / 2, 'kg']); B.push(['질산칼륨 (1/2)', 'KNO₃', kg(KNO3, 101.0) / 2, 'kg']); }
    if (n('Fe') > 0) A.push(['킬레이트철', 'Fe-EDTA (13%)', gram(n('Fe'), 55.845) / 0.13 / 1000, 'kg']);
    if (NH4P > 0) B.push(['제1인산암모늄', 'NH₄H₂PO₄', kg(NH4P, 115.0), 'kg']);
    if (KP > 0) B.push(['제1인산칼륨', 'KH₂PO₄', kg(KP, 136.0), 'kg']);
    if (K2SO4 > 0) B.push(['황산칼륨', 'K₂SO₄', kg(K2SO4, 174.3), 'kg']);
    if (MgS > 0) B.push(['황산마그네슘', 'MgSO₄·7H₂O', kg(MgS, 247.1), 'kg']);
    [['Cu','황산구리','CuSO₄·5H₂O',249.68],['B','붕산','H₃BO₃',61.8],['Mn','황산망간','MnSO₄·5H₂O',232.0],['Zn','황산아연','ZnSO₄·7H₂O',287.5],['Mo','몰리브덴산나트륨','Na₂MoO₄·2H₂O',241.95]]
      .forEach(([k, nm, f, mw]) => { if (n(k) > 0) B.push([nm, f, gram(n(k), mw), 'g']); });
    // 질산 60% (비중 1.37) 환산: L = mmol/L x 배율 x 용량(L) / 1000 x 63.01 / 822
    if (HNO3 > 0) C.push(['질산 (60%)', 'HNO₃', HNO3 * D * V / 1000 * 63.01 / 822, 'L']);
    const done = {NO3: no3Calc + HNO3, NH4: NH4, P: P, K: K, Ca: Ca, Mg: Mg, S: S};
    const warns = [];
    if (kRest < -0.001) warns.push('칼륨 목표가 인산칼륨·황산칼륨만으로 이미 초과되어 K가 목표보다 ' + nutriFmt(-kRest, 2) + ' mM 많습니다.');
    if (dNO3 > 0.02) warns.push('질산태질소가 목표보다 ' + nutriFmt(dNO3, 2) + ' mM 많게 계산됩니다. 레시피 값의 균형을 확인하세요.');
    if (HNO3 > 0) warns.push('질산태질소 ' + nutriFmt(HNO3, 2) + ' mM이 부족해 질산(C탱크)으로 보충했습니다. 산 투입량은 근사 환산값이니 농도·취급 조건을 확인하세요.');
    return {A, B, C, done, warns};
  }

  const recipeOf = crop => (crop && crop.plan && crop.plan.nutrient) || null;
  function renderNutrientCalculator(crop) {
    $('nutri-dil').value = calc.dil; $('tank-volume-input').value = calc.vol; $('tank-volume-slider').value = calc.vol;
    nutriRenderOut(crop);
  }
  function nutriRenderOut(crop) {
    const r = recipeOf(crop);
    const badge = $('nutrient-recipe-badge');
    const clear = msg => {
      $('nutri-targets').innerHTML = `<p class="p-4 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-600">${msg}</p>`;
      ['tank-a-tbody', 'tank-b-tbody', 'tank-c-tbody'].forEach(id => { $(id).innerHTML = '<tr><td class="py-3 px-3 text-xs text-slate-400">해당 없음</td></tr>'; });
      $('nutri-warn').innerHTML = ''; $('nutri-ec').textContent = ''; $('tank-ratio-display').textContent = '';
    };
    $('nutri-card').classList.toggle('nutri-none', !r || !!r.none || !r.targets);
    if (!r || r.none || !r.targets) {
      const note = (r && r.note) || '이 품종에는 배양액 정보가 없습니다.';
      $('nutri-source').textContent = note;
      badge.textContent = '배양액 해당 없음'; badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-600';
      clear(esc(note));
      return;
    }
    // "목표 EC에 맞추기"를 누르면 모든 성분을 같은 배율로 바꿔 계산 (품종 자료는 그대로)
    const gap = nutriEcGap(crop), k = calc.match && gap ? gap.k : 1, scale = x => k === 1 ? x : Math.round(x * k * 100) / 100;
    const T = Object.fromEntries(Object.entries(r.targets).map(([n, x]) => [n, scale(x)])); T.EC = k === 1 ? r.ec : gap.mid;
    const D = calc.dil, V = calc.vol;
    const R = computeNutri(T, D, V);
    const general = /일반\)/.test(r.source || '');
    $('nutri-source').textContent = r.source || '(출처 없음)';
    badge.textContent = general ? '대표 레시피 (일반)' : '품종 레시피';
    badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold ' + (general ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800');
    $('nutri-ec').textContent = `레시피 EC ${nutriFmt(parseFloat(T.EC), 2)} dS/m`;
    $('tank-ratio-display').textContent = `원액 ${nutriFmt(V, 0)}L씩(A·B 각각) 만들기 → 물 100L마다 A·B 각 ${Number((100 / D).toFixed(2)).toLocaleString('ko-KR')}L씩 넣기 · 최대 ${nutriFmt(V * D, 0)}L까지 사용`;
    const th = 'px-2 py-1.5 text-center text-[11px] font-bold text-slate-500 border-b border-slate-200';
    const num = k => `<span class="inline-block w-16 px-1 py-1 text-center text-sm rounded border border-slate-200 bg-sky-50">${T[k] ?? '-'}</span>`;
    const tb = (title, keys, unit, calc) => `<table class="w-full mb-3"><thead><tr><th class="${th} text-left">${title}</th>${keys.map(k => `<th class="${th}">${k[1]}</th>`).join('')}</tr></thead><tbody>
      <tr><td class="px-2 py-1.5 text-xs font-semibold text-slate-600">설정농도 (${unit})</td>${keys.map(k => `<td class="px-1 text-center">${num(k[0])}</td>`).join('')}</tr>
      ${calc ? `<tr><td class="px-2 py-1.5 text-xs font-semibold text-slate-600">시비농도 (${unit})</td>${keys.map(k => `<td class="px-1 py-1 text-center text-sm font-bold bg-yellow-200 text-slate-900">${nutriFmt(R.done[k[0]], 2)}</td>`).join('')}</tr>` : ''}</tbody></table>`;
    $('nutri-targets').innerHTML = tb('다량원소', NUTRI_MACRO, 'mM', true) + tb('미량원소', NUTRI_MICRO, 'μM', false);
    const rows = (list, color) => list.length ? list.map(([nm, f, amt, u]) => `<tr class="border-t border-slate-100"><td class="py-2 px-3"><span class="block font-medium text-slate-800">${nm}</span><span class="block text-[11px] text-slate-400">${f}</span></td><td class="py-2 px-3 text-right font-bold ${color} whitespace-nowrap">${nutriFmt(amt, u === 'g' ? 1 : 2)} ${u}</td></tr>`).join('') : '<tr><td class="py-3 px-3 text-xs text-slate-400">해당 없음</td></tr>';
    $('tank-a-tbody').innerHTML = rows(R.A, 'text-rose-700');
    $('tank-b-tbody').innerHTML = rows(R.B, 'text-blue-700');
    $('tank-c-tbody').innerHTML = rows(R.C, 'text-amber-700');
    $('nutri-warn').innerHTML = (gap ? `<div class="text-xs p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-sky-900 flex flex-wrap items-center gap-2">
        <span>${calc.match ? `💧 생육기 목표 EC ${gap.mid}에 맞춰 모든 성분을 ${nutriFmt(gap.k, 2)}배로 계산했습니다.` : `💧 이 레시피는 기본 농도(EC ${nutriFmt(gap.ec, 2)})입니다. 재배 핵심 지표의 생육기 목표는 EC ${gap.lo}~${gap.hi} dS/m이므로, 그대로 타면 ${gap.ec < gap.lo ? '묽습니다' : '진합니다'}.`}</span>
        <button onclick="nutriMatchGuideEc()" class="no-print px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700">${calc.match ? '원래 레시피로' : `목표 EC ${gap.mid}에 맞추기 (모든 성분 ×${nutriFmt(gap.k, 2)})`}</button></div>` : '')
      + R.warns.map(w => `<p class="text-xs p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">⚠️ ${w}</p>`).join('');
  }
  // 레시피 EC와 재배 핵심 지표(guide.ec.grow)의 차이: 0.2 넘게 벗어나면 안내
  function nutriEcGap(crop) {
    const r = recipeOf(crop), g = crop && crop.guide && crop.guide.ec && crop.guide.ec.grow;
    const ec = r && parseFloat(r.ec);
    if (!r || !r.targets || !Array.isArray(g) || !(ec > 0)) return null;
    const [lo, hi] = g.map(Number);
    if (!(ec < lo - 0.2 || ec > hi + 0.2)) return null;
    const mid = Math.round((lo + hi) / 2 * 10) / 10;
    return { ec, lo, hi, mid, k: mid / ec };
  }
  window.nutriMatchGuideEc = function () { calc.match = !calc.match; nutriRenderOut(getCurrentCrop()); };
  window.nutriSetDil = function (v) { const x = parseFloat(v); if (!(x >= 1)) return; calc.dil = x; nutriRenderOut(getCurrentCrop()); };
  window.updateTankVolume = function (v) {
    const x = parseFloat(v); if (!(x > 0)) return; calc.vol = x;
    for (const id of ['tank-volume-input', 'tank-volume-slider']) if (document.activeElement !== $(id)) $(id).value = x;
    nutriRenderOut(getCurrentCrop());
  };

  function renderRefs(c) {
    const refs = c.references || [];
    $('refs-meta').textContent = `${c.name} · 작성 기준일 ${c.writtenDate || '-'}`;
    $('refs-list').innerHTML = refs.length ? refs.map((r, i) => `<li class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-sm"><span class="text-slate-400 mr-2">${i + 1}.</span>${r.url ? `<a href="${r.url}" target="_blank" rel="noopener" class="text-emerald-700 font-semibold hover:underline">${esc(r.title)} ↗</a>` : esc(r.title)}</li>`).join('')
      : `<li class="text-sm text-slate-500">등록된 참고 자료가 없습니다.${c.source ? ' (이전 출처 기록: ' + esc(c.source) + ')' : ''}</li>`;
  }
  // ===== 재배 매뉴얼 (docs/09 6절, v4) — 단계별 맞출 값. 숫자 칸 {target,min,max}, null = 자료 없음, "off" = 하지 않음 =====
  let manualStage = {};
  function mVal(x, unit) {
    if (x == null) return null;
    if (x.steps) { const { steps, ...rest } = x; const v = mVal(rest, unit); return v + `<small class="block text-xs font-normal text-slate-600">시간표: ${steps.map(t => t.hours.replace(/:00/g, '시').replace('-', '~') + ' ' + t.temp_c + unit).join(' → ')}</small>`; }
    const u = x.uncertain ? '<span class="ml-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 align-middle">⚠ 부정확</span>' : '';
    const sm = t => `<small class="block text-xs font-normal text-slate-500">${t}</small>`;
    const lo = x.min != null, hi = x.max != null;
    if (x.target == null) return lo && hi ? `${x.min}~${x.max}${unit}${u}` : hi ? `${x.max}${unit} 이하${u}${sm('이 위로 올라가지 않게')}` : lo ? `${x.min}${unit} 이상${u}${sm('이 아래로 내려가지 않게')}` : null;
    if (lo && hi) return `${x.target}${unit}${u}${sm(`${x.min}~${x.max}${unit}면 괜찮음`)}`;
    if (lo) return `${x.target}${unit}${u}${sm(x.min === x.target ? '이 아래로 내려가지 않게' : `${x.min}${unit} 이상이면 괜찮음`)}`;
    if (hi) return `${x.target}${unit}${u}${sm(`${x.max}${unit} 이하면 괜찮음`)}`;
    return `${x.target}${unit}${u}${sm('괜찮은 범위: 자료 없음')}`;
  }
  const mOff = t => `<span class="text-sm font-semibold text-slate-600">${esc(t)}</span>`;
  function mLight(L) {
    if (L == null) return null;
    if (L === 'off') return mOff('켜지 않음');
    const unit = L.unit === 'lux' ? ' lux' : ' µmol';
    const hrs = typeof L.hours === 'number' ? `하루 ${L.hours}시간` : L.hours ? L.hours.replace('-', '~') : '';
    const bo = L.blackout_hours ? `<small class="block text-xs font-normal text-slate-500">빛 가림(검은 막): ${L.blackout_hours.replace('-', '~')}</small>` : '';
    if (L.target == null && L.min == null && bo) return `빛 가림${bo}`;
    if (L.fill_when_below) return `${L.min}${unit} 이상<small class="block text-xs font-normal text-slate-500">${hrs}. 햇빛이 이보다 약하면 LED가 켜져 채움</small>${bo}`;
    const v = mVal(L, unit); return v ? v.replace('<small class="block text-xs font-normal text-slate-500">', `<small class="block text-xs font-normal text-slate-500">${hrs ? hrs + ' 켜기 · ' : ''}`) + bo : null;
  }
  function mCo2(x) {
    if (x == null) return null;
    if (x === 'off') return mOff('주지 않음');
    const v = mVal(x, 'ppm');
    const extra = [x.hours ? x.hours.replace('-', '~') : '', x.only_when_closed ? '하우스를 닫았을 때만' : '', x.until ? x.until + '까지' : ''].filter(Boolean).join(', ');
    return extra ? v.replace('<small class="block text-xs font-normal text-slate-500">', `<small class="block text-xs font-normal text-slate-500">${extra} · `) : v;
  }
  function mNight(n) {
    if (n == null) return null;
    if (n === 'off') return mOff('켜지 않음');
    const t = Array.isArray(n.times_per_night) ? (n.note || n.times_per_night.join('→') + '번') : `하룻밤 ${n.times_per_night}번`;
    return `${esc(t)}<small class="block text-xs font-normal text-slate-500">1시간마다 ${n.minutes_each}분 켜기${n.lux ? ', ' + n.lux + ' lux' : ''}</small>`;
  }
  function manualJson(c) {
    const m = c.manual; const strip = o => { const r = {}; for (const k in o) if (k !== 'src' && !k.endsWith('_note')) r[k] = o[k]; return r; };
    return { crop: c.name, basis: m.basis, goal: m.goal, stages: (m.stages || []).map(strip), water: m.water ? strip(m.water) : null,
      alarms: (m.alarms || []).map(a => ({ rule: a.rule, message: a.do })) };
  }
  window.downloadManualJson = function () {
    const c = getCurrentCrop(); if (!c || !c.manual) return;
    const blob = new Blob([JSON.stringify(manualJson(c), null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (c.id || c.name) + '.json'; a.click();
  };
  window.pickManualStage = function (i) { const c = getCurrentCrop(); manualStage[c.id] = i; renderManual(c); };
  function renderManual(c, all) { // all = 인쇄: 모든 단계의 값을 차례로
    const root = $('manual-root'); if (!root) return;
    const m = c.manual;
    const card = 'bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 card-shadow';
    const row = (label, html) => `<tr class="border-b border-slate-100"><td class="py-2.5 pr-3 w-36 font-bold text-slate-800 align-top">${label}</td>${html ? `<td class="py-2.5 text-[15px] font-bold text-emerald-800">${html}</td>` : '<td class="py-2.5 text-sm font-semibold text-slate-400">자료 없음</td>'}</tr>`;
    const env = (c.plan || {}).env || {}, lightCard = `<div class="${card}"><h3 class="font-bold text-slate-900">💡 빛 <span class="text-xs font-normal text-slate-500">— 모든 단계 공통</span></h3>
        <table class="w-full mt-2 text-sm">${row('보광·LED 광량 PPFD (µmol/m²/s)', esc(env.ppfd))}${row('일장 (명기/암기 h)', esc(env.photoperiod))}${row('광 스펙트럼 <span class="whitespace-nowrap">(적색:청색)</span>', esc(env.spectrum))}</table></div>`;
    if (!m || !(m.stages || []).length) {
      root.innerHTML = `<div class="bg-white rounded-2xl p-6 border border-slate-200 card-shadow text-sm text-slate-500"><span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700">재배 매뉴얼</span>
        <p class="mt-3">${esc(c.name)}은(는) 아직 재배 매뉴얼이 없습니다.</p></div>${lightCard}`;
      return;
    }
    const st = m.stages; let i = manualStage[c.id] ?? 0; if (i >= st.length) i = 0;
    const stageCard = s => { const water = s.water || m.water; return `<div class="${card}"><h3 class="font-bold text-slate-900">${st.indexOf(s) + 1}. ${esc(s.name)}${s.year ? ` (${s.year}년째)` : ''} — 맞출 값${all && s.when_start ? ` <span class="text-xs font-normal text-slate-500">${esc(s.when_start)}</span>` : ''}</h3>
        <table class="w-full mt-2 text-sm">
          ${row('낮 온도', mVal(s.day_temp_c, '℃'))}${row('밤 온도', mVal(s.night_temp_c, '℃'))}${row('습도', mVal(s.humidity_pct, '%'))}
          ${row('빛', mLight(s.light))}${row('탄산가스', mCo2(s.co2_ppm))}${s.night_light !== undefined ? row('밤 전등', mNight(s.night_light)) : ''}
          ${s.ec !== undefined ? row('양액 농도 (EC)', mVal(s.ec, '')) : ''}${s.ph !== undefined ? row('양액 산도 (pH)', mVal(s.ph, '')) : ''}
          ${row('물 주기', water === 'off' ? mOff('주지 않음') : water ? esc(water.text || '') : null)}
        </table>
        <div class="mt-3 rounded-xl bg-slate-100 p-3 text-sm text-slate-700 space-y-0.5">
          <div><b>얼마나:</b> ${esc(s.expected_days || '자료 없음')}</div>
          <div><b>다음 단계로 넘어가는 때:</b> ${esc(s.next_when || '-')}</div>
          <div><b>넘어갈 때 바꾸는 법:</b> ${esc(s.how_change || '-')}</div></div>
        <div class="mt-3 text-xs text-slate-500">📚 근거<br>${(s.src || []).map(x => '· ' + esc(x)).join('<br>')}${water && water !== 'off' && water.src ? '<br>· 물 주기: ' + esc(water.src) : ''}</div></div>`; };
    root.innerHTML = `
      <div class="${card}"><span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">재배 매뉴얼</span>
        <h2 class="text-lg sm:text-xl font-bold text-slate-900 mt-1">${esc(c.name)} 키우기 — 핵심</h2>
        <p class="text-xs text-slate-500 mt-0.5">기준: ${esc(m.basis || '-')} · 목표: ${esc(m.goal || '-')}</p>
        <ul class="mt-3 space-y-1.5 list-disc pl-5 text-sm text-slate-700">${(m.summary || []).map(x => `<li><b class="text-slate-900">${esc(x.title)}</b> ${esc(x.text)}</li>`).join('')}</ul></div>
      <div class="${card} no-print"><h3 class="font-bold text-slate-900">단계 <span class="text-xs font-normal text-slate-500">— 누르면 그 단계의 값이 아래에 나옵니다</span></h3>
        <div class="mt-3 flex gap-2 overflow-x-auto">${st.map((t, j) => `<button onclick="pickManualStage(${j})" class="flex-1 min-w-[150px] text-left rounded-xl px-3 py-2.5 border ${j === i ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-emerald-50 border-emerald-100 text-slate-800 hover:bg-emerald-100'}"><b class="block text-sm">${j + 1}. ${esc(t.name)}${t.year ? ` <span class="font-normal opacity-80">(${t.year}년째)</span>` : ''}</b><span class="block text-xs opacity-80 mt-0.5">${esc(t.when_start || '')}</span></button>`).join('')}</div></div>
      ${(all ? st : [st[i]]).map(stageCard).join('')}
      ${lightCard}
      ${(m.alarms || []).length ? `<div class="${card}"><h3 class="font-bold text-slate-900">⚠️ 위험 알림 <span class="text-xs font-normal text-slate-500">— 모든 단계 공통</span></h3>
        <table class="w-full mt-2 text-sm">${m.alarms.map(a => `<tr class="border-b border-slate-100"><td class="py-2 font-bold">${esc(a.if)}</td><td class="py-2"><span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 whitespace-nowrap">위험</span></td><td class="py-2">${esc(a.do)}</td></tr>`).join('')}</table></div>` : ''}
      <div class="text-right pt-2 no-print"><button onclick="downloadManualJson()" class="px-4 py-2 rounded-lg border border-emerald-600 text-emerald-700 font-bold text-sm bg-white hover:bg-emerald-50">⬇ AI용 JSON 코드 내려받기</button></div>`;
  }

  // ------------------------------------------------------------------
  // 품종 라이브러리 창: 전체 품종 조회 · 분류별 검색
  // ------------------------------------------------------------------
  window.openLibraryManager = function () {
    if (!crops.length) return;
    const cats = [...new Set(crops.flatMap(c => c.categories || []))];
    $('lib-cat').innerHTML = '<option value="ALL">전체 대분류</option>' + ALL_CATEGORIES.map(c => `<option value="${c}">${c}${cats.includes(c) ? '' : ' (없음)'}</option>`).join('') + '<option value="NONE">미분류</option>';
    renderLibraryManager();
    const m = $('add-crop-modal'); m.classList.remove('hidden'); m.classList.add('flex');
    setTimeout(() => $('lib-q').focus(), 50);
  };
  window.renderLibraryManager = function () {
    const q = $('lib-q').value.trim().toLowerCase(), cat = $('lib-cat').value, st = $('lib-status').value;
    const list = crops.filter(c => {
      const cs = c.categories || [];
      if (cat === 'NONE' ? cs.length : (cat !== 'ALL' && !cs.includes(cat))) return false;
      if (st !== 'ALL' && (c.status === 'verified' ? 'verified' : 'draft') !== st) return false;
      return !q || [c.name, c.id, ...(c.aliases || [])].join(' ').toLowerCase().includes(q);
    });
    $('lib-count').textContent = `전체 ${crops.length}개 중 ${list.length}개`;
    $('lib-tbody').innerHTML = list.length ? list.map(c => {
      const ok = c.status === 'verified';
      return `<tr class="border-t border-slate-100 hover:bg-slate-50">
        <td class="py-2 px-2"><span class="font-semibold text-slate-900">${esc(c.name)}</span><span class="block text-[11px] text-slate-400">${esc(c.id)}.json</span></td>
        <td class="py-2 px-2">${(c.categories || []).map(x => `<span class="px-2 py-0.5 mr-1 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-800">${x}</span>`).join('') || '<span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-100 text-rose-700">미분류</span>'}</td>
        <td class="py-2 px-2 hidden sm:table-cell text-xs text-slate-600">${(c.purposes || []).join(', ')}</td>
        <td class="py-2 px-2">${ok ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-600 text-white">검증 완료</span>' : '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">AI 초안</span>'}</td>
        <td class="py-2 px-2 text-right whitespace-nowrap">
          <button type="button" onclick="openFromLibrary('${c.id}')" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">열기</button>
        </td></tr>`;
    }).join('') : '<tr><td colspan="5" class="py-8 text-center text-sm text-slate-500">조건에 맞는 품종이 없습니다.</td></tr>';
  };
  window.closeAddCropModal = () => { const m = $('add-crop-modal'); m.classList.add('hidden'); m.classList.remove('flex'); };
  window.openFromLibrary = id => { closeAddCropModal(); selectCrop(id); };

  // 공유: 고른 품종의 읽기 페이지(v/<품종>.html) 주소를 보낸다. 휴대폰은 공유 창, PC는 링크 복사.
  window.shareCrop = async function () {
    const c = getCurrentCrop();
    if (!c) { showToast('먼저 품종을 골라 주세요.', 'error'); return; }
    const url = SITE + 'v/' + encodeURIComponent(c.id) + '.html';
    try {
      const r = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
      if (!r.ok) { showToast(`'${c.name}'은(는) 웹에 없는 품종이라 공유할 수 없습니다.`, 'error'); return; }
    } catch (e) { showToast('웹에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.', 'error'); return; }
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title: c.name + ' 재배 정보', url }); return; }
      catch (e) { if (e.name === 'AbortError') return; /* 공유 창이 안 열리면 링크 복사 */ }
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast(`'${c.name}' 링크를 복사했습니다. 카카오톡이나 문자에 붙여 넣으세요.`, 'success');
    } catch (e) { window.prompt('아래 주소를 복사해 보내세요.', url); }
  };
  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const styles = {
      success: 'bg-emerald-800 text-white border-emerald-600',
      error: 'bg-rose-800 text-white border-rose-600',
      info: 'bg-slate-800 text-white border-slate-600'
    };
    const icons = {
      success: 'fa-circle-check text-emerald-300',
      error: 'fa-circle-xmark text-rose-300',
      info: 'fa-circle-info text-sky-300'
    };

    const toast = document.createElement('div');
    toast.className = `px-4 py-3 rounded-xl border shadow-lg text-xs sm:text-sm font-medium flex items-center gap-2.5 transition-all duration-300 ${styles[type] || styles.info}`;
    toast.innerHTML = `<span class="${icons[type] || icons.info} not-italic leading-none" aria-hidden="true">•</span><span>${message}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      setTimeout(() => toast.remove(), 300);
    }, 3200);
  }


  // ------------------------------------------------------------------
  // 인쇄: 품종 정보서 + 재배 계획서 + 재배 매뉴얼. 계산 칸은 글자로 바꿔 찍음
  // ------------------------------------------------------------------
  let printTitleBackup = null;
  function preparePrint() {
    cleanupPrint();
    const cur = getCurrentCrop(); if (!cur) return;
    document.body.classList.add('print-docs'); renderManual(cur, true);
    $('print-crop-title').textContent = `대상 품종: ${cur.name} [${(cur.categories || []).join('·')}]`;
    $('print-date').textContent = `출력일: ${new Date().toLocaleDateString('ko-KR')}`;
    // PDF로 저장할 때 파일 이름 = 문서 제목 → 작물_품종_대분류 (예: 딸기_설향_과채류)
    printTitleBackup = document.title;
    document.title = [cur.id, ...(cur.categories || [])].join('_').replace(/[\\/:*?"<>|]/g, '');
    document.querySelectorAll('main input[type="number"]').forEach(el => {
      const span = document.createElement('span'); span.className = 'print-value'; span.textContent = el.value || '—';
      el.classList.add('pv-src'); el.after(span);
    });
  }
  function cleanupPrint() {
    if (printTitleBackup !== null) { document.title = printTitleBackup; printTitleBackup = null; }
    if (document.body.classList.contains('print-docs')) renderManual(getCurrentCrop());
    document.body.classList.remove('print-docs');
    document.querySelectorAll('.print-value').forEach(s => s.remove());
    document.querySelectorAll('.pv-src').forEach(el => el.classList.remove('pv-src'));
  }
  // 좁은 화면: 위쪽 메뉴에서 탭 줄만 남기고 나머지는 함께 올라가게 함 (메뉴가 화면을 많이 가리지 않게)
  const header = document.querySelector('header'), nav = header.querySelector('nav');
  const stick = () => { header.style.top = innerWidth < 640 ? `${nav.offsetHeight - header.offsetHeight}px` : ''; };
  new ResizeObserver(stick).observe(header); window.addEventListener('resize', stick);

  // 한 번 연 뒤에는 인터넷 없이도 열리게 함 (웹 공개판에만 있는 sw.js)
  if (ON_WEB && 'serviceWorker' in navigator) navigator.serviceWorker.register('../sw.js').catch(e => console.warn('sw', e));

  window.addEventListener('beforeprint', preparePrint);
  window.addEventListener('afterprint', cleanupPrint);

  window.SFLibrary = { yearBars }; // 시험에서 씀 (build_pages.py와 같은지)
  start();
})();
