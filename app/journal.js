/*
 * app/journal.js — 재배 포트폴리오 탭 (일지 게시판)
 *
 * Grow Log(github.com/Super4osition/GrowLog)의 일지 코드를 옮긴 것. 함수 이름을 같게 두어, Grow Log가 좋아지면 같은 자리를 옮기면 된다.
 * Grow Log와 다른 점
 *   - 작물은 위쪽에서 고른 품종. 글은 journal/portfolios/<작물_품종>.json, 사진은 journal/photos/<작물_품종>/
 *   - 생육 단계는 품종의 번식 방식에 맞춘 목록에서 고름
 *   - 그래프 뒤에 품종 자료(guide)의 목표 범위 띠
 *   - 작물 만들기, 브라우저 안 저장은 없음
 *   - Sync는 드라이브의 다른 폴더(smartfarm)를 씀. 직접 고친 품종도 함께 맞춤(library.js의 syncVarieties). Grow Log 기록은 '가져오기'로 복사만 함
 * 고치기 전 내용은 backup/, 지운 것은 backup/deleted/ (영구 삭제 없음)
 * 일지 파일은 이 파일에서만 쓴다. library.js는 window.Journal 로만 부른다.
 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n, k = 2) => String(n).padStart(k, '0');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const stamp = () => SF.storage.fileStamp();
  const POST_DIR = 'journal/portfolios', PHOTO_DIR = 'journal/photos';
  const MAX_PHOTOS = 30, MAX_EDGE = 1920, JPG_Q = 0.85, PF_PER = 10;
  const RED = '#e11d48'; // 그래프에서 목표 범위를 벗어난 값
  const toast = (message, type) => showToast(esc(message), type);
  const confirmBox = (title, message, onOk) => openConfirmModal(title, message, onOk);
  const shown = () => !$('tab-portfolio').classList.contains('hidden');

  // ------------------------------------------------------------------
  // 저장소 도구: 연결한 폴더, 그리고 쓰던 글·미리보기 사진을 두는 브라우저 안(IndexedDB)
  // ------------------------------------------------------------------
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('smartfarm-journal', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('handles');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbDo(store, mode, fn) {
    const db = await idb();
    return new Promise((res, rej) => {
      const tx = db.transaction(store, mode); const q = fn(tx.objectStore(store));
      tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error);
    });
  }
  const isNotFound = e => e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError');
  const split = p => { const ps = p.split('/').filter(Boolean); return [ps.slice(0, -1), ps[ps.length - 1]]; };

  const FolderStore = root => ({
    async dir(ps, create) { let d = root; for (const p of ps) d = await d.getDirectoryHandle(p, { create }); return d; },
    async file(path, create) { const [ps, n] = split(path); return (await this.dir(ps, create)).getFileHandle(n, { create }); },
    async read(path) { try { return await (await this.file(path, false)).getFile(); } catch (e) { if (isNotFound(e)) return null; throw e; } },
    async write(path, data) { const w = await (await this.file(path, true)).createWritable(); await w.write(data); await w.close(); },
    async list(dirPath) {
      let d; try { d = await this.dir(dirPath.split('/').filter(Boolean), false); } catch (e) { if (isNotFound(e)) return []; throw e; }
      const out = []; for await (const [n, h] of d.entries()) if (h.kind === 'file') out.push(n); return out.sort();
    },
    async remove(path) { const [ps, n] = split(path); await (await this.dir(ps, false)).removeEntry(n); }
  });

  let store = null, dataHandle = null;
  let cur = null, turn = 0;                 // cur: 고른 품종의 일지 {id, name, posts, crop: 품종 자료}
  const written = new Map(), backedUp = new Set();
  let writeChain = Promise.resolve();
  const photoUrl = {};                      // "품종id/파일명" → 화면용 주소
  let pfPhotos = [], pfViewId = null, pfEditId = null, pfPage = 1;

  async function readJSON(path) { const f = await store.read(path); return f ? JSON.parse((await f.text()).replace(/^\uFEFF/, '')) : null; }
  async function moveToDeleted(path) {
    try {
      const f = await store.read(path); if (!f) return;
      await store.write('backup/deleted/' + path.replace(/\.([^./]+)$/, '__' + stamp() + '.$1'), f);
      await store.remove(path);
    } catch (e) { console.error('보관함 이동 실패', path, e); }
  }

  // ------------------------------------------------------------------
  // 폴더·품종 연결 (library.js가 부름)
  // ------------------------------------------------------------------
  async function connect(handle) { // handle이 없으면 연결 해제
    if (store && !await leaveForm()) closeForm(); // 쓰던 글은 앞 폴더에 저장. 못 하면 임시 보관만
    await writeChain;
    dataHandle = handle; store = handle ? FolderStore(handle) : null;
    turn++; cur = null; pfViewId = null; written.clear(); backedUp.clear(); thumbOk.clear();
    for (const o of [photoUrl, photoFile, thumbUrl]) for (const k of Object.keys(o)) { if (o !== photoFile && o[k]) URL.revokeObjectURL(o[k]); delete o[k]; }
    index.clear(); if (store) await loadAll();
    render(); renderCropSelector(); showPending();
  }
  async function open(crop) { // 고른 품종의 일지를 엶. 이미 연 품종이면 폴더에서 다시 읽음
    const my = ++turn, same = !!(cur && crop && cur.id === crop.id);
    if (!same) { cur = null; pfViewId = null; pfPage = 1; render(); }
    if (!store || !crop) return;
    const c = same ? cur : { id: crop.id, posts: [], dels: {} }; c.crop = crop; c.name = crop.name;
    try { await readPosts(c); } catch (e) { console.error(e); toast(`'${crop.name}'의 일지 파일을 읽지 못했습니다. 파일은 그대로 두었습니다.`, 'error'); }
    if (my !== turn) return;
    for (const k of Object.keys(photoUrl)) if (!photoUrl[k]) delete photoUrl[k]; // 없던 사진은 다시 찾아봄
    cur = c; await show();
  }
  async function show() { // 포트폴리오 탭이 보일 때
    if (!shown()) return;
    render(); loadRest(cur); await resumeDraft();
  }
  // 오래 다른 앱에 갔다 오면 크롬이 폴더 허용을 거둬 감 → 단추를 누른 김에 다시 물어봄
  async function access() {
    if (!dataHandle.queryPermission || await dataHandle.queryPermission({ mode: 'readwrite' }) === 'granted') return;
    let ok = false; try { ok = await dataHandle.requestPermission({ mode: 'readwrite' }) === 'granted'; } catch (e) { console.error(e); }
    if (!ok) throw new Error('폴더 사용을 허용해야 합니다. 한 번 더 누르고 “허용”을 골라 주세요. 쓰던 내용은 그대로 있습니다.');
  }

  // ------------------------------------------------------------------
  // 읽기·저장
  // ------------------------------------------------------------------
  // dels: 지운 글 번호와 지운 때 — 다음 Sync에서 다른 기기에도 "지웠음"을 알리기 위해 적어 둠
  const postJson = c => JSON.stringify(Object.assign({ cropId: c.id, name: c.name, posts: c.posts }, Object.keys(c.dels || {}).length ? { dels: c.dels } : {}), null, 2);
  async function readPosts(c) {
    const path = `${POST_DIR}/${c.id}.json`, j = await readJSON(path);
    if (!j) { c.posts = []; c.dels = {}; written.delete(path); return; }
    if (!Array.isArray(j.posts)) throw new Error('형식');
    c.posts = j.posts; c.dels = j.dels || {}; written.set(path, postJson(c));
    for (const e of c.posts) if (oldPhoto(e)) { // 예전 형식 사진 → 화면용
      const k = `${c.id}/${photoNames(e)[0]}`; if (photoFile[k]) continue;
      try { photoFile[k] = await (await fetch(e.photo)).blob(); photoUrl[k] = URL.createObjectURL(photoFile[k]); } catch (err) { console.error(err); }
    }
  }
  // 저장·삭제 직전에 폴더의 최신 기록을 다시 읽음 — 다른 탭에서 쓴 글을 덮어쓰지 않기 위해
  async function refresh(c) {
    await access(); await writeChain;
    try { await readPosts(c); }
    catch (e) { console.error(e); throw new Error('기록 파일을 읽지 못해 멈췄습니다. 쓰던 내용은 그대로 있으니 잠시 뒤 다시 눌러 주세요.'); }
  }
  function save(c = cur) { // 저장했으면 true
    if (!c) return writeChain;
    writeChain = writeChain.then(async () => {
      const path = `${POST_DIR}/${c.id}.json`, text = postJson(c);
      if (written.get(path) === text) return;
      if (!backedUp.has(path)) { // 이번에 처음 고칠 때 한 번 이전 내용 보관
        const old = await store.read(path);
        if (old) await store.write(`backup/${POST_DIR}/${c.id}/${stamp()}.json`, old);
        backedUp.add(path);
      }
      await store.write(path, text + '\n'); written.set(path, text); note(c); renderCropSelector(); showPending();
    }).catch(e => { console.error(e); toast('저장하지 못했습니다: ' + e.message, 'error'); return false; }).then(ok => ok !== false);
    return writeChain;
  }

  // ------------------------------------------------------------------
  // 사진: 고르기·끌어놓기·붙여넣기 → 줄이기(긴 변 1920px JPG) → 미리보기
  // ------------------------------------------------------------------
  // 예전 형식은 사진 한 장이 글 안에 들어 있음(photo). 이름을 지어 다른 사진처럼 다룸
  const oldPhoto = e => !!e.photo && !(e.photos || []).length;
  const photoNames = e => oldPhoto(e) ? ['글 안의 사진/' + e.id] : e.photos || [];
  async function pool(list, fn) { // 한 번에 4개씩
    let i = 0; const work = async () => { while (i < list.length) await fn(list[i++]); };
    await Promise.all([1, 2, 3, 4].map(work));
  }
  let adding = Promise.resolve(), formNo = 0; // formNo: 양식을 열고 닫을 때마다 바뀜 → 사진을 줄이는 사이 다른 글로 넘어가면 멈춤
  window.handlePhotoFiles = files => { const no = formNo, list = [...files]; return adding = adding.then(() => addPhotos(list, no)).catch(e => console.error(e)); };
  async function addPhotos(files, no) {
    for (const f of files.filter(Boolean)) {
      if (no !== formNo) return;
      if (pfPhotos.length >= MAX_PHOTOS) { toast(`사진은 글 하나에 ${MAX_PHOTOS}장까지입니다.`, 'info'); break; }
      if (!/^image\//.test(f.type || '') && !/\.(heic|heif)$/i.test(f.name || '')) { toast(`'${f.name}'은(는) 사진 파일이 아닙니다.`, 'error'); continue; }
      try { const blob = await shrinkImage(f); if (no !== formNo) return; pfPhotos.push({ blob, url: URL.createObjectURL(blob) }); renderPhotoGrid(); putDraft(); } // 한 장마다 바로 보관
      catch (e) {
        toast(/heic|heif/i.test((f.name || '') + (f.type || ''))
          ? '아이폰 HEIC 사진은 브라우저가 열 수 없습니다. 아이폰 설정 → 카메라 → 포맷 → “높은 호환성”으로 찍거나 JPG로 바꿔 올려 주세요.'
          : `'${f.name}' 사진을 읽지 못했습니다.`, 'error');
      }
    }
  }
  async function shrinkImage(file, edge = MAX_EDGE) {
    let src, w, h, close = () => {};
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; close = () => src.close(); }
    catch (e) {
      src = await new Promise((res, rej) => { const img = new Image(); const u = URL.createObjectURL(file); img.onload = () => { URL.revokeObjectURL(u); res(img); }; img.onerror = () => rej(new Error('decode')); img.src = u; });
      w = src.naturalWidth; h = src.naturalHeight;
    }
    const k = Math.min(1, edge / Math.max(w, h));
    const cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(src, 0, 0, cv.width, cv.height); close();
    return new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('encode')), 'image/jpeg', JPG_Q)); // 위치정보 등은 이 과정에서 빠짐
  }
  function renderPhotoGrid() {
    $('pf-photo-grid').innerHTML = pfPhotos.map((p, i) => `
      <div class="relative rounded-lg overflow-hidden border ${i === 0 ? 'border-emerald-400 ring-2 ring-emerald-200' : 'border-slate-200'} bg-white">
        <img src="${p.url}" class="w-full h-20 object-contain bg-slate-100" alt="">
        ${i === 0 ? '<span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">대표</span>' : ''}
        <div class="absolute bottom-0 inset-x-0 flex justify-between bg-slate-900/60 text-white text-[11px]">
          <button type="button" onclick="movePhoto(${i},-1)" class="px-1.5" title="앞으로">◀</button>
          <button type="button" onclick="removePhoto(${i})" class="px-1.5" title="빼기">✕</button>
          <button type="button" onclick="movePhoto(${i},1)" class="px-1.5" title="뒤로">▶</button>
        </div>
      </div>`).join('');
    $('log-photo-placeholder').querySelector('p').textContent = pfPhotos.length ? `사진 ${pfPhotos.length}장 · 더 끌어다 놓거나 클릭해서 추가` : '사진을 끌어다 놓거나 클릭해서 고르기 (여러 장 가능)';
  }
  window.movePhoto = (i, d) => { const j = i + d; if (j < 0 || j >= pfPhotos.length) return; [pfPhotos[i], pfPhotos[j]] = [pfPhotos[j], pfPhotos[i]]; renderPhotoGrid(); touchDraft(); };
  window.removePhoto = i => { pfPhotos.splice(i, 1); renderPhotoGrid(); touchDraft(); };
  // 사진은 화면을 먼저 띄운 뒤에 읽음: 보이는 것부터(render), 나머지는 뒤에서(loadPhotos). 다 읽은 사진은 그 자리에 끼워 넣음
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', picWait = {}, photoFile = {};
  function readPhoto(c, n) {
    const k = c.id + '/' + n; if (k in photoUrl) return;
    return picWait[k] || (picWait[k] = store.read(`${PHOTO_DIR}/${k}`).then(f => { photoFile[k] = f; photoUrl[k] = f ? URL.createObjectURL(f) : ''; showPhoto(k); }).catch(e => console.error(e)).finally(() => { delete picWait[k]; }));
  }
  async function loadPhotos(c, posts = c ? c.posts : [], go = () => true) {
    const list = posts.flatMap(photoNames); let i = 0;
    const work = async () => { while (i < list.length && go()) await readPhoto(c, list[i++]); };
    await Promise.all([1, 2, 3, 4, 5, 6].map(work));
  }
  const loadRest = c => { if (c) loadPhotos(c, c.posts, () => cur === c); };
  // 작은 칸에는 미리보기 사진(긴 변 480px)을 씀. 처음 볼 때 만들어 이 브라우저 안(IndexedDB thumb/…)에만 둠. 지워져도 다시 만들면 됨
  const THUMB = 480, thumbUrl = {}, thumbOk = new Set();
  const setThumb = (k, b) => { const was = thumbUrl[k]; thumbUrl[k] = URL.createObjectURL(b); showPhoto(k); if (was) URL.revokeObjectURL(was); };
  async function loadThumbs(c, names) {
    const size = {};
    await Promise.all(names.map(async n => { // 만들어 둔 것은 바로 보여 줌
      const k = c.id + '/' + n; if (thumbOk.has(k)) return;
      try { const t = await idbDo('handles', 'readonly', s => s.get('thumb/' + k)); if (t) { size[k] = t.size; if (!thumbUrl[k]) setThumb(k, t.b); } } catch (e) { /* 새로 만듦 */ }
    }));
    await pool(names, async n => { // 없거나 파일이 바뀌었으면 만듦
      const k = c.id + '/' + n; if (thumbOk.has(k)) return;
      await readPhoto(c, n); const f = photoFile[k]; if (!f || thumbOk.has(k)) return;
      thumbOk.add(k); if (size[k] === f.size) return;
      try {
        const b = await shrinkImage(f, THUMB); if (photoFile[k] !== f) return;
        setThumb(k, b); await idbDo('handles', 'readwrite', s => s.put({ b, size: f.size }, 'thumb/' + k));
      } catch (e) { console.error(e); if (!thumbUrl[k]) setThumb(k, f); }
    });
  }
  const srcOf = (k, big) => (big ? photoUrl[k] || thumbUrl[k] : thumbUrl[k]) || BLANK;
  function showPhoto(k) {
    const at = [...document.querySelectorAll('#pf-list img[data-k]')].filter(x => x.dataset.k === k);
    if (at.length && photoUrl[k] === '') render(); else at.forEach(x => { const u = srcOf(k, x.dataset.big); if (x.src !== u) x.src = u; }); // 없는 파일이면 자리를 뺌
    if (viewer.list[viewer.i] === k) stepPhotoViewer(0);
  }
  const photoKeys = (c, e) => photoNames(e).map(n => c.id + '/' + n).filter(k => photoUrl[k] !== '');
  const bigPhotos = n => n === 1 || (n <= 4 && window.innerWidth >= 640); // 칸이 커서 원래 사진을 써야 하는 경우

  // ------------------------------------------------------------------
  // 글쓰기·저장·삭제
  // ------------------------------------------------------------------
  const FIELDS = ['log-task', 'log-memo', 'log-issue', 'log-day-start', 'log-day-end', 'log-temp', 'log-wtemp', 'log-humidity', 'log-ec', 'log-ph', 'log-light', 'log-light-unit', 'log-co2', 'log-harvest', 'log-harvest-unit'];
  // 일장: 시작~끝 시각으로 총 시간 계산 (끝이 시작보다 이르면 다음 날로 봄)
  function dayHours(a, b) {
    if (!a || !b) return '';
    const m = t => { const [h, mi] = t.split(':').map(Number); return h * 60 + mi; };
    let d = m(b) - m(a); if (d <= 0) d += 1440;
    return String(Math.round(d / 6) / 10);
  }
  const hoursText = h => { if (!h) return ''; const t = Math.round(parseFloat(h) * 60); return `${Math.floor(t / 60)}시간${t % 60 ? ` ${t % 60}분` : ''}`; };
  window.updateDayHours = () => { $('log-day-hours').textContent = hoursText(dayHours($('log-day-start').value, $('log-day-end').value)); };
  // g: 품종 자료(guide)의 목표 범위 이름 → 그래프 뒤의 초록 띠
  // 그래프·표시용 측정 항목 (순서 = 화면 순서: 변동성이 크고 중요한 값부터, 일장은 거의 안 바뀌므로 맨 아래)
  const METRICS = [
    { k: 'temp', n: '온도', u: '°C', c: '#b45309', g: 'tempDay' }, { k: 'humidity', n: '습도', u: '%', c: '#3b82f6', g: 'humidity' }, { k: 'ec', n: 'EC', u: 'dS/m', c: '#8b5cf6', g: 'ec' }, { k: 'ph', n: 'pH', u: '', c: '#4C7264', g: 'ph' },
    { k: 'co2', n: 'CO₂', u: 'ppm', c: '#64748b', g: 'co2' }, { k: 'lux', n: '광량', u: 'lux', c: '#eab308', g: 'lux' }, { k: 'ppfd', n: '광량', u: 'PPFD', c: '#db2777' }, { k: 'waterTemp', n: '수온', u: '°C', c: '#0ea5e9', g: 'waterTemp' }, { k: 'dayHours', n: '일장', u: '시간', c: '#f59e0b' },
    { k: 'cutG', n: '수확량 (하루)', u: 'g', c: '#ea580c' }, { k: 'cutGsum', n: '수확량 (누적)', u: 'g', c: '#c2410c' }, { k: 'cutN', n: '수확 개수 (하루)', u: '개', c: '#ea580c' }, { k: 'cutNsum', n: '수확 개수 (누적)', u: '개', c: '#c2410c' }]; // 수확량은 가끔 적으므로 맨 아래. 적은 작물에서만 보임. g·kg은 합치고 개수는 따로
  const GROUPS = [['temp', 'waterTemp', 'humidity', 'ec', 'ph'], ['dayHours', 'lux', 'ppfd', 'co2'], ['harvest']]; // 글 보기·출력의 줄 (입력 양식과 같음). 수확량은 적은 글에만 나옴
  // 생육 단계 목록: 품종의 번식 방식에 맞춘 목록(library.js) + 예전 글에 쓴 단계
  function stageList() {
    const list = cur ? SFLibrary.stagesFor(cur.crop) : [];
    (cur ? cur.posts : []).forEach(p => { if (p.stage && !list.includes(p.stage)) list.push(p.stage); });
    return list;
  }
  // 쓰던 글 보관: 저장 전에 창이 닫혀도 이 브라우저 안(IndexedDB)에 남겼다가 이어 쓰게 함. 저장하거나 취소하면 지움
  let draftTimer = null; const resumed = new Set(); // 이어 쓰기를 이미 물은 품종
  const formOpen = () => !$('pf-form-card').classList.contains('hidden');
  const draftKey = (c, id) => `draft/${c.id}/${id || 'new'}`;
  // 사진은 무거우므로 글과 따로, 한 장에 한 번만 보관 (draftpic/…/번호)
  const picRange = key => IDBKeyRange.bound(`draftpic/${key}/`, `draftpic/${key}/\uffff`);
  const dropDraft = key => { clearTimeout(draftTimer); draftTimer = null; return idbDo('handles', 'readwrite', s => { s.delete(picRange(key)); return s.delete(key); }).catch(() => {}); };
  // 양식을 막 열었을 때와 달라졌는지 (이전 글에서 가져온 값만 있으면 안 쓴 것)
  let blank = '';
  const formText = () => JSON.stringify([...['log-date', 'log-stage', ...FIELDS].map(id => $(id).value), ...pfPhotos.map(p => p.name || '새 사진')]);
  const changed = () => formText() !== blank;
  function putDraft() {
    clearTimeout(draftTimer); draftTimer = null; if (!cur || !formOpen() || saving) return;
    if (!changed()) { pfPhotos.forEach(p => { p.kept = ''; }); dropDraft(draftKey(cur, pfEditId)); return; }
    const old = pfEditId && cur.posts.find(p => p.id === pfEditId);
    const d = { at: Date.now(), editId: pfEditId, u: (old && old.u) || 0, f: Object.fromEntries(['log-date', 'log-stage', ...FIELDS].map(id => [id, $(id).value])), carried: FIELDS.filter(id => $(id).classList.contains('carried')), photos: pfPhotos.map(p => p.name ? { name: p.name } : { pic: p.pic || (p.pic = Math.random().toString(36).slice(2)) }) };
    const key = draftKey(cur, pfEditId), add = pfPhotos.filter(p => p.blob && p.kept !== key); add.forEach(p => { p.kept = key; });
    idbDo('handles', 'readwrite', s => { for (const p of add) s.put(p.blob, `draftpic/${key}/${p.pic}`); return s.put(d, key); }).catch(() => add.forEach(p => { p.kept = ''; }));
  }
  const touchDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(putDraft, 300); };
  async function restoreDraft() {
    const c = cur, id = pfEditId; let d = null;
    try { d = await idbDo('handles', 'readonly', s => s.get(draftKey(c, id))); } catch (e) { /* 보관된 글 없음 */ }
    const pics = {}; for (const p of (d && d.photos) || []) if (p.pic) try { pics[p.pic] = await idbDo('handles', 'readonly', s => s.get(`draftpic/${draftKey(c, id)}/${p.pic}`)); } catch (e) { /* 사진만 빠짐 */ }
    if (!d || cur !== c || pfEditId !== id || !formOpen() || draftTimer) return;
    const old = id && c.posts.find(p => p.id === id);
    for (const [k, x] of Object.entries(d.f)) { $(k).value = x; $(k).classList.toggle('carried', (d.carried || []).includes(k)); }
    pfPhotos = d.photos.map(p => p.pic ? { blob: pics[p.pic], pic: p.pic, kept: draftKey(c, id) } : p).filter(p => p.blob || (old && (old.photos || []).includes(p.name))).map(p => p.blob ? Object.assign(p, { url: URL.createObjectURL(p.blob) }) : { name: p.name, url: photoUrl[c.id + '/' + p.name] || '' });
    if ($('log-harvest').value) $('harvest-box').open = true;
    updateDayHours(); renderPhotoGrid();
    toast(old && (old.u || 0) !== d.u ? '쓰던 내용을 이어서 엽니다. 그 사이 이 글이 바뀌었으니 확인해 주세요.' : '쓰던 글을 이어서 엽니다. 필요 없으면 [취소]를 누르세요.', 'info');
  }
  async function resumeDraft() { // 그 품종의 포트폴리오를 처음 볼 때 한 번: 쓰던 글이 있으면 양식을 엶
    if (!cur || !shown() || resumed.has(cur.id)) return; resumed.add(cur.id);
    const c = cur, pre = `draft/${c.id}/`;
    try {
      let best = null;
      for (const k of await idbDo('handles', 'readonly', s => s.getAllKeys())) if (String(k).startsWith(pre)) { const d = await idbDo('handles', 'readonly', s => s.get(k)); if (d && (!best || d.at > best.at)) best = d; }
      if (!best || cur !== c || formOpen()) return;
      if (best.editId && !c.posts.some(p => p.id === best.editId)) { // 고치던 글이 지워졌으면 새 글로
        const from = pre + best.editId, keep = best.photos.filter(p => p.pic);
        for (const p of keep) { const b = await idbDo('handles', 'readonly', s => s.get(`draftpic/${from}/${p.pic}`)); if (b) await idbDo('handles', 'readwrite', s => s.put(b, `draftpic/${pre}new/${p.pic}`)); }
        await idbDo('handles', 'readwrite', s => s.put(Object.assign({}, best, { editId: null, photos: keep }), pre + 'new')); await dropDraft(from); best.editId = null;
      }
      await openForm(best.editId);
    } catch (e) { console.error(e); }
  }
  window.cancelForm = function () { if (cur) dropDraft(draftKey(cur, pfEditId)); closeForm(); };
  // 양식을 연 채 다른 곳을 누르면 자동 저장. 바뀐 것이 없으면 그냥 닫음. 저장할 수 없으면 false → 양식에 머묾
  async function leaveForm() {
    if (savingNow) await savingNow;
    if (!formOpen()) return true;
    await waitPhotos();
    if (!changed()) { cancelForm(); return true; }
    const v = pfViewId;
    if (!await savePost()) { $('pf-form-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); return false; }
    pfViewId = v; render(); return true;
  }
  window.viewPost = async function (id) { if (await leaveForm()) { pfViewId = id; render(); } };
  window.openForm = async function (editId) {
    if (!await leaveForm()) return;
    if (cur && editId) await loadPhotos(cur, cur.posts.filter(p => p.id === editId));
    if (!store) await connectLocalDirectory(); // 폴더를 아직 안 정했으면 폴더 고르는 창부터
    if (!store) return;
    if (!cur) return;
    const stages = stageList(), recent = cur.posts.slice().sort((a, b) => (b.no || 0) - (a.no || 0));
    $('log-stage').innerHTML = stages.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    FIELDS.forEach(id => { $(id).value = ''; $(id).classList.remove('carried'); });
    pfPhotos = []; pfEditId = null;
    const e = editId && cur.posts.find(p => p.id === editId);
    if (e) {
      pfEditId = e.id; const m = e.metrics || {};
      $('log-date').value = e.date || ''; $('log-stage').value = e.stage || ''; $('log-task').value = e.task || ''; $('log-memo').value = e.memo || ''; $('log-issue').value = e.issue || '';
      $('log-day-start').value = m.dayStart || ''; $('log-day-end').value = m.dayEnd || ''; $('log-wtemp').value = m.waterTemp || ''; $('log-temp').value = m.temp || ''; $('log-humidity').value = m.humidity || ''; $('log-ec').value = m.ec || ''; $('log-ph').value = m.ph || ''; $('log-light').value = m.ppfd || m.lux || ''; $('log-light-unit').value = m.ppfd ? 'ppfd' : 'lux'; $('log-co2').value = m.co2 || ''; $('log-harvest').value = m.harvest || ''; $('log-harvest-unit').value = m.harvestUnit || 'g';
      (e.photos || []).forEach(n => pfPhotos.push({ name: n, url: photoUrl[cur.id + '/' + n] || '' }));
      if (oldPhoto(e)) { const k = `${cur.id}/${photoNames(e)[0]}`; if (photoFile[k]) pfPhotos.push({ blob: photoFile[k], url: photoUrl[k] }); } // 저장하면 사진 파일로 바뀜
    } else {
      $('log-date').value = today();
      $('log-stage').value = recent.length && stages.includes(recent[0].stage) ? recent[0].stage : stages[0]; // 최근 글의 단계를 이어서
      // 일장은 자주 안 바뀌므로 가장 최근에 쓴 글(번호가 가장 큰 글)의 값을 그대로 가져옴. 바꾸면 그 값이 다음 글로 이어짐
      const lastDay = cur.posts.filter(p => p.metrics && p.metrics.dayStart && p.metrics.dayEnd).sort((a, b) => (b.no || 0) - (a.no || 0))[0];
      const carry = (id, x) => { $(id).value = x; $(id).classList.add('carried'); };
      if (lastDay) { carry('log-day-start', lastDay.metrics.dayStart); carry('log-day-end', lastDay.metrics.dayEnd); }
      // 나머지 측정값도 항목마다 그 값이 적힌 가장 최근 글에서 가져옴
      for (const [id, k] of [['log-temp', 'temp'], ['log-wtemp', 'waterTemp'], ['log-humidity', 'humidity'], ['log-ec', 'ec'], ['log-ph', 'ph'], ['log-co2', 'co2']]) {
        const p = recent.find(x => x.metrics && x.metrics[k]); if (p) carry(id, p.metrics[k]);
      }
      const lit = recent.find(x => x.metrics && (x.metrics.lux || x.metrics.ppfd)), unit = lit && lit.metrics.ppfd ? 'ppfd' : 'lux';
      $('log-light-unit').value = unit; if (lit) carry('log-light', lit.metrics[unit]);
      const cut = recent.find(x => x.metrics && x.metrics.harvest); $('log-harvest-unit').value = cut ? cut.metrics.harvestUnit : 'g'; // 수확량은 단위만 이어받음 (값까지 이어지면 합계가 틀어짐)
    }
    $('harvest-box').open = !!$('log-harvest').value || (!e && !!(cur.posts.length && sorted(cur.posts)[0].metrics || {}).harvest); // 평소엔 접어 두고, 바로 앞 글에 수확량이 있으면(수확기) 펼침
    updateDayHours(); blank = formText(); formNo++;
    $('pf-form-title').textContent = pfEditId ? '게시글 수정' : '새 재배 활동 일지 작성';
    renderPhotoGrid();
    const card = $('pf-form-card'); card.classList.remove('hidden'); card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return restoreDraft();
  };
  window.closeForm = function () { if (draftTimer) putDraft(); formNo++; pfEditId = null; pfPhotos = []; renderPhotoGrid(); $('pf-form-card').classList.add('hidden'); };

  // 작업명을 비우면 붙이는 이름: L-기록날짜-그날의 순번 (예: L-20261225-01)
  function autoTask(c, date, but) {
    const head = `L-${date.replace(/-/g, '')}-`;
    return head + pad(c.posts.reduce((m, p) => p !== but && (p.task || '').startsWith(head) ? Math.max(m, parseInt(p.task.slice(head.length), 10) || 0) : m, 0) + 1, 2);
  }
  const LIMITS = [['log-temp', '온도', -30, 60], ['log-wtemp', '수온', -5, 60], ['log-humidity', '습도', 0, 100], ['log-ec', 'EC', 0, 20], ['log-ph', 'pH', 0, 14], ['log-light', '광량', 0, 200000], ['log-co2', 'CO₂', 0, 10000], ['log-harvest', '수확량', 0, 1000000]];
  function badMetric() { // 있을 수 없는 측정값이면 알리고 그 칸으로
    for (let [id, n, lo, hi] of LIMITS) {
      if (id === 'log-light' && $('log-light-unit').value === 'ppfd') hi = 5000;
      const el = $(id), x = el.value.trim();
      if (!el.validity.badInput && (x === '' || (Number(x) >= lo && Number(x) <= hi))) continue;
      toast(x === '' ? `${n} 값을 숫자로 적어 주세요.` : `${n} 값 ${x}을(를) 확인해 주세요. ${lo}~${hi} 사이만 저장됩니다.`, 'error'); if (id === 'log-harvest') $('harvest-box').open = true; el.focus(); return true;
    }
    return false;
  }
  let saving = false, savingNow = null; // 완료를 두 번 눌러도 한 번만
  const waitPhotos = async () => { let a; do { a = adding; await a; } while (a !== adding); };
  window.savePost = () => savingNow || (savingNow = writePost().finally(() => { savingNow = null; })); // 저장했으면 true
  async function writePost() {
    const c = cur; if (!c) return false;
    try { await access(); } catch (e) { toast(e.message, 'error'); return false; }
    await waitPhotos(); // 줄이고 있는 사진까지 넣고 저장
    if (cur !== c || !formOpen()) return false;
    const v = id => $(id).value.trim();
    const date = v('log-date') || today(), stage = v('log-stage'), task = v('log-task'), memo = v('log-memo'), issue = v('log-issue');
    if (!stage) { toast('현재 생육 단계를 골라 주세요.', 'error'); $('log-stage').focus(); return false; }
    if (badMetric()) return false;
    const dayStart = v('log-day-start'), dayEnd = v('log-day-end');
    const metrics = { dayStart, dayEnd, dayHours: dayHours(dayStart, dayEnd), temp: v('log-temp'), waterTemp: v('log-wtemp'), humidity: v('log-humidity'), ec: v('log-ec'), ph: v('log-ph'), [v('log-light-unit')]: v('log-light'), co2: v('log-co2') };
    if (Number(v('log-harvest'))) Object.assign(metrics, { harvest: v('log-harvest'), harvestUnit: v('log-harvest-unit') });
    const dk = draftKey(c, pfEditId); saving = true;
    try {
      await refresh(c);
      const old = pfEditId ? c.posts.find(p => p.id === pfEditId) : null, before = c.posts.slice();
      if (pfEditId && !old) { // 고치는 사이 다른 탭에서 지운 글
        dropDraft(dk); pfEditId = null; pfPhotos = pfPhotos.filter(p => !p.name); renderPhotoGrid(); $('pf-form-title').textContent = '새 재배 활동 일지 작성';
        toast('다른 화면에서 지운 글입니다. 완료를 한 번 더 누르면 새 글로 저장합니다.', 'info'); return false;
      }
      const no = old ? (old.no || 0) : c.posts.reduce((m, p) => Math.max(m, p.no || 0), 0) + 1;
      const names = [];
      for (let i = 0; i < pfPhotos.length; i++) {
        const p = pfPhotos[i];
        if (p.name) { if ((old.photos || []).includes(p.name)) names.push(p.name); continue; }
        let name = `${date}_${pad(no, 3)}_${i + 1}.jpg`, n = 2;
        while (nameUsed(c, name) || await store.read(`${PHOTO_DIR}/${c.id}/${name}`)) name = `${date}_${pad(no, 3)}_${i + 1}-${n++}.jpg`;
        await store.write(`${PHOTO_DIR}/${c.id}/${name}`, p.blob);
        const k = c.id + '/' + name; photoUrl[k] = p.url; photoFile[k] = p.blob; delete thumbUrl[k]; thumbOk.delete(k); names.push(name);
      }
      const entry = { id: old ? old.id : `pf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, no, date, stage, task: task || autoTask(c, date, old), metrics, memo, issue, photos: names, u: Math.max(Date.now(), old ? (old.u || 0) + 1 : 0) }; // u: 고친 때
      if (old) c.posts[c.posts.indexOf(old)] = entry; else c.posts.unshift(entry);
      if (!await save(c)) { c.posts = before; return false; } // 저장 못 했으면 쓰던 글을 그대로 둠
      if (old) for (const n of old.photos || []) if (!names.includes(n)) await dropPhoto(c, n, old); // 수정하면서 뺀 사진은 보관함으로
      await dropDraft(dk);
      formNo++; pfEditId = null; pfPhotos = []; pfViewId = entry.id;
      $('pf-form-card').classList.add('hidden');
      render();
      toast(old ? '게시글을 수정했습니다.' : `게시글 No.${pad(no, 3)}을(를) 저장했습니다.`, 'success');
      return true;
    } catch (e) { console.error(e); toast('저장하지 못했습니다: ' + e.message, 'error'); return false; }
    finally { saving = false; if (formOpen()) putDraft(); }
  }

  const nameUsed = (c, n, but) => c.posts.some(p => p !== but && (p.photos || []).includes(n));
  async function dropPhoto(c, n, e) { if (!nameUsed(c, n, e)) { await moveToDeleted(`${PHOTO_DIR}/${c.id}/${n}`); idbDo('handles', 'readwrite', s => s.delete(`thumb/${c.id}/${n}`)).catch(() => {}); } }
  const keepPost = (c, e) => store.write(`backup/deleted/${POST_DIR}/${c.id}__${e.id}.json`, JSON.stringify(e, null, 2) + '\n');
  async function keepDeleted(c, e) { // 지우는 글과 사진을 보관함에 남김
    await keepPost(c, e);
    for (const n of e.photos || []) await dropPhoto(c, n, e);
  }
  window.deletePost = function (id) {
    confirmBox('게시글 삭제', '이 게시글을 삭제할까요? 글과 사진은 영구 삭제되지 않고 backup/deleted/ 폴더로 옮겨집니다.', async () => {
      const c = cur; if (!c) return;
      try { await refresh(c); } catch (err) { toast(err.message, 'error'); return; }
      const e = c.posts.find(p => p.id === id);
      if (!e) { pfViewId = null; render(); toast('다른 화면에서 이미 지운 글입니다.', 'info'); return; }
      // 글을 먼저 지워 저장하고 사진은 그 뒤에 옮김 → 도중에 창이 닫혀도 사진 빠진 글이 남지 않음
      try { await keepPost(c, e); } catch (err) { console.error(err); toast('삭제하지 못했습니다: ' + err.message, 'error'); return; }
      const before = c.posts;
      c.posts = c.posts.filter(p => p.id !== id); c.dels[id] = Date.now();
      if (!await save(c)) { c.posts = before; delete c.dels[id]; return; }
      pfViewId = null; dropDraft(draftKey(c, id)); if (pfEditId === id) cancelForm(); render();
      for (const n of e.photos || []) await dropPhoto(c, n, e);
      render();
      toast('게시글을 삭제했습니다 (backup/deleted로 이동).', 'info');
    });
  };

  // ------------------------------------------------------------------
  // 게시판 목록·글 보기
  // ------------------------------------------------------------------
  function filtered() {
    const stage = $('stage-filter').value || 'ALL', q = $('search-input').value.trim().toLowerCase();
    return (cur ? cur.posts : []).filter(e => (stage === 'ALL' || e.stage === stage) &&
      (!q || [e.task, e.memo, e.issue, e.date].some(x => (x || '').toLowerCase().includes(q))));
  }
  const sorted = l => l.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.no || 0) - (a.no || 0)); // 최근 글부터
  function nearPost(id, d) { // d: 1 다음 날짜 글, -1 이전 날짜 글 (목록에서 고른 단계·검색 안에서)
    let l = sorted(filtered()); if (!l.some(p => p.id === id)) l = sorted(cur.posts);
    return l[l.findIndex(p => p.id === id) - d];
  }
  window.stepPost = async function (d) {
    if (!await leaveForm()) return;
    const e = cur && nearPost(pfViewId, d); if (!e) return;
    pfViewId = e.id; render();
    const gap = $('pf-list').getBoundingClientRect().top - document.querySelector('header').getBoundingClientRect().bottom - 12;
    if (gap < 0) window.scrollBy(0, gap); // 아래쪽을 보다가 넘기면 새 글의 맨 위부터
  };
  // 글 한 건의 모양. 화면(글 보기)과 출력이 함께 씀. photo: 사진 한 장을 그리는 함수
  const dot = d => esc((d || '').replace(/-/g, '.'));
  function postBody(e, photo) {
    const m = e.metrics || {}, imgs = photoKeys(cur, e);
    const cell = k => {
      if (k === 'dayHours') return m.dayStart && m.dayEnd ? `<div><small>일장 ${esc(m.dayStart)}~${esc(m.dayEnd)}</small><b>${esc(hoursText(m.dayHours))}</b></div>` : '';
      if (k === 'harvest') return m.harvest ? `<div><small>수확량</small><b>${esc(m.harvest)}</b><i>${esc(m.harvestUnit)}</i></div>` : '';
      const x = METRICS.find(y => y.k === k); return m[k] ? `<div><small>${x.n}</small><b>${esc(m[k])}</b>${x.u ? `<i>${x.u}</i>` : ''}</div>` : '';
    };
    const meas = GROUPS.map(g => g.map(cell).join('')).filter(Boolean).map(g => `<section>${g}</section>`);
    return `<div class="pr-head">${e.no ? `<span class="pr-no">No.${pad(e.no, 3)}</span>` : ''}<h2>${esc(e.task)}</h2><span class="pr-stage">${esc(e.stage)}</span><span class="pr-date">${dot(e.date)}</span></div>
      ${meas.length ? `<div class="pr-meas">${meas.join('')}</div>` : ''}
      ${e.memo ? `<div class="pr-text"><b>생육 관찰</b><p>${esc(e.memo)}</p></div>` : ''}
      ${e.issue ? `<div class="pr-text issue"><b>특이사항 · 조치</b><p>${esc(e.issue)}</p></div>` : ''}
      ${imgs.length ? `<div class="pr-photos c${imgs.length === 1 ? 1 : imgs.length <= 4 ? 2 : 3}">${imgs.map(photo).join('')}</div>` : ''}`;
  }
  const cutOf = (m, k) => !m || !m.harvest || /^cutN/.test(k) !== (m.harvestUnit === '개') ? NaN : Number(m.harvest) * (m.harvestUnit === 'kg' ? 1000 : 1); // 그날 거둔 양
  function harvestSum(posts) { // g·kg은 합치고 개수는 따로
    let g = 0, n = 0;
    for (const { metrics: m } of posts) if (m && m.harvest) { const x = Number(m.harvest) || 0; if (m.harvestUnit === '개') n += x; else g += m.harvestUnit === 'kg' ? x * 1000 : x; }
    const t = x => (Math.round(x * 100) / 100).toLocaleString('ko-KR');
    return [g && (g >= 10000 ? t(g / 1000) + 'kg' : t(g) + 'g'), n && t(n) + '개'].filter(Boolean).join(' · ');
  }
  function detail(e) {
    const big = bigPhotos(photoKeys(cur, e).length);
    const step = (d, t) => `<button type="button" onclick="stepPost(${d})" ${nearPost(e.id, d) ? '' : 'disabled'} class="px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none">${t}</button>`;
    return `<article class="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 card-shadow space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2 no-print">
        <div class="flex flex-wrap gap-2">
          <button type="button" onclick="viewPost(null)" class="px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50">← 목록으로</button>
          ${step(-1, '‹ 이전 글')}${step(1, '다음 글 ›')}
        </div>
        <div class="flex gap-2">
          <button type="button" onclick="openForm('${e.id}')" class="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-700 hover:bg-emerald-100">✏️ 수정</button>
          <button type="button" onclick="deletePost('${e.id}')" class="px-3 py-1.5 rounded-xl border border-slate-200 text-xs text-slate-500 hover:text-rose-600 hover:bg-rose-50">🗑 삭제</button>
        </div>
      </div>
      <div class="pr-view">${postBody(e, (k, i) => `<button type="button" onclick="openPhotoViewer('${e.id}',${i})" title="크게 보기"><img src="${srcOf(k, big)}" data-k="${esc(k)}"${big ? ' data-big="1"' : ''} loading="lazy" alt=""></button>`)}</div>
    </article>`;
  }
  window.render = function () {
    if (!shown()) return; // 다른 탭을 보는 동안은 그리지 않음 (탭을 열 때 그림)
    const box = $('pf-list'), all = cur ? cur.posts : [];
    $('count-badge').textContent = `${all.length}건`;
    const hv = harvestSum(all); $('harvest-sum').textContent = hv && `🧺 수확량 (누적) ${hv}`; $('harvest-sum').classList.toggle('hidden', !hv);
    renderChart();
    const f = $('stage-filter'), fv = f.value, used = stageList();
    f.innerHTML = '<option value="ALL">전체 생육 단계</option>' + used.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    f.value = used.includes(fv) ? fv : 'ALL';
    if (pfViewId) { const e = all.find(p => p.id === pfViewId); if (e) { box.innerHTML = detail(e); if (bigPhotos(photoKeys(cur, e).length)) loadPhotos(cur, [e]); else loadThumbs(cur, photoNames(e)); return; } pfViewId = null; }
    const list = sorted(filtered());
    if (!list.length) {
      box.innerHTML = `<div class="bg-white rounded-2xl p-10 border border-slate-200 text-center text-slate-500"><span class="text-3xl" aria-hidden="true">🌱</span><p class="text-sm font-semibold text-slate-700 mt-2">${all.length ? '검색 결과가 없습니다.' : '등록된 게시글이 없습니다.'}</p><p class="text-xs text-slate-400 mt-1">${store ? '[글쓰기]로 첫 일지를 남겨 보세요.' : '폴더를 연결하면 글을 쓰고 볼 수 있습니다.'}</p></div>`;
      return;
    }
    const pages = Math.ceil(list.length / PF_PER); pfPage = Math.min(Math.max(pfPage, 1), pages);
    const start = (pfPage - 1) * PF_PER;
    const rows = list.slice(start, start + PF_PER).map((e, i) => {
      const src = photoKeys(cur, e)[0], np = photoNames(e).length;
      const title = `<span class="font-semibold text-slate-900">${esc(e.task)}</span>${np > 1 ? ` <span class="text-[11px] text-slate-400">📷 ${np}</span>` : ''}<span class="block text-xs text-slate-400 truncate max-w-[26rem] md:hidden">${esc((e.memo || '').slice(0, 40))}</span>`;
      return `<tr onclick="viewPost('${e.id}')" class="border-t border-slate-100 hover:bg-emerald-50/50 cursor-pointer">
        <td class="py-3 px-3 text-center text-xs text-slate-400">${e.no ? pad(e.no, 3) : list.length - start - i}</td>
        <td class="py-3 px-3 text-xs text-slate-600 whitespace-nowrap">${esc(e.date)}</td>
        <td class="py-3 px-3 hidden sm:table-cell"><span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-100 text-emerald-800 whitespace-nowrap">${esc(e.stage)}</span></td>
        <td class="py-3 px-3">${src ? `<div class="flex items-center gap-2.5"><img src="${srcOf(src)}" data-k="${esc(src)}" alt="" class="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"><div class="min-w-0">${title}</div></div>` : title}</td>
        <td class="py-3 px-3 hidden md:table-cell text-xs text-slate-500 truncate max-w-[22rem]">${esc((e.memo || '').slice(0, 60))}</td>
      </tr>`;
    }).join('');
    loadThumbs(cur, list.slice(start, start + PF_PER).map(e => photoNames(e)[0]).filter(Boolean));
    const pager = pages > 1 ? `<div class="flex justify-center gap-1.5 p-3 border-t border-slate-100 no-print">${Array.from({ length: pages }, (_, k) => `<button type="button" onclick="goPage(${k + 1})" class="w-8 h-8 rounded-lg text-xs font-semibold ${k + 1 === pfPage ? 'bg-emerald-600 text-white' : 'border border-slate-200 text-slate-600 hover:bg-slate-50'}">${k + 1}</button>`).join('')}</div>` : '';
    box.innerHTML = `<div class="bg-white rounded-2xl border border-slate-200 card-shadow overflow-hidden"><table class="w-full text-sm"><thead class="bg-slate-50 text-xs text-slate-500"><tr><th class="py-2.5 px-3 w-14">번호</th><th class="py-2.5 px-3 text-left w-28">날짜</th><th class="py-2.5 px-3 text-left hidden sm:table-cell w-40">생육 단계</th><th class="py-2.5 px-3 text-left">제목</th><th class="py-2.5 px-3 text-left hidden md:table-cell">관찰 요약</th></tr></thead><tbody>${rows}</tbody></table>${pager}</div>`;
  };
  window.goPage = n => { pfPage = n; render(); };
  window.searchPosts = () => { pfPage = 1; render(); };

  // ------------------------------------------------------------------
  // 현장 실측 누적 그래프 + 품종 목표 범위 띠 (외부 라이브러리 없이 SVG로 그림)
  // ------------------------------------------------------------------
  function rangeOf(g, stage) { // 그 글의 생육 단계에 맞는 목표 범위 [최저, 최고]
    const ph = g && SFLibrary.phaseOf(stage), x = ph && ((cur.crop.guide || {})[g] || {})[ph];
    return Array.isArray(x) && x.length === 2 && x.every(v => typeof v === 'number' && isFinite(v)) ? x : null;
  }
  window.renderChart = function () {
    if (!shown()) return; // 숨은 화면에서는 폭을 알 수 없음. 탭을 열 때 그림
    const sel = $('chart-metric'), box = $('pf-chart');
    const has = k => cur && cur.posts.some(p => p.metrics && (/^cut/.test(k) ? cutOf(p.metrics, k) : p.metrics[k])), old = sel.value; // 광량은 쓰는 단위만 보임
    const show = METRICS.filter(x => x.k === 'lux' ? has('lux') || !has('ppfd') : !/^(ppfd|cut)/.test(x.k) || has(x.k));
    sel.innerHTML = show.map(x => `<option value="${x.k}">${x.n}${x.u && !/^cut/.test(x.k) ? ` (${x.u})` : ''}</option>`).join('');
    if (show.some(x => x.k === old)) sel.value = old;
    let mt = METRICS.find(x => x.k === sel.value) || METRICS[0]; const cut = /^cut/.test(mt.k), type = $('chart-type').value;
    let pts = (cur ? cur.posts : []).map(e => ({ d: e.date || '', no: e.no || 0, st: e.stage || '', r: rangeOf(mt.g, e.stage), v: cut ? cutOf(e.metrics, mt.k) : parseFloat((e.metrics || {})[mt.k]) }))
      .filter(p => p.d && isFinite(p.v)).sort((a, b) => a.d.localeCompare(b.d) || a.no - b.no);
    if (!pts.length) { box.innerHTML = `<p class="text-sm text-slate-400 text-center py-10">${mt.n} 값이 입력된 게시글이 아직 없습니다.</p>`; return; }
    const r2 = v => Math.round(v * 100) / 100;
    if (cut) { // 같은 날 거둔 것은 합치고, 누적이면 날짜순으로 더해 감
      const day = {}; pts.forEach(p => { day[p.d] = (day[p.d] || 0) + p.v; });
      let t = 0; pts = Object.entries(day).map(([d, v]) => ({ d, v: /sum$/.test(mt.k) ? t += v : v }));
      const kg = /^cutG/.test(mt.k) && Math.max(...pts.map(p => p.v)) >= 10000; if (kg) mt = Object.assign({}, mt, { u: 'kg' });
      pts.forEach(p => { p.v = r2(kg ? p.v / 1000 : p.v); });
    }
    const W = Math.min(800, box.clientWidth || 800), H = W < 500 ? 220 : 260, // 좁은 화면에서는 줄여 그리지 않고 폭에 맞춰 그림 → 글자가 작아지지 않음
      L = 48, Rm = 16, T = 16, B = 40;
    const all = pts.flatMap(p => p.r ? [p.v, ...p.r] : [p.v]), one = p => p.r && p.r[0] === p.r[1], out = p => p.r && !one(p) && (p.v < p.r[0] || p.v > p.r[1]); // one: 목표가 범위가 아니라 값 하나 → 선만 긋고 벗어남은 세지 않음
    let lo = Math.min(...all), hi = Math.max(...all);
    if (type === 'bar' || cut) lo = Math.min(0, lo);
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.1; if (!cut && type !== 'bar' || lo < 0) lo -= pad; hi += pad;
    const n = pts.length, step = (W - L - Rm) / n;
    const X = i => L + step * (i + 0.5), Y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
    const fmt = v => Math.abs(hi - lo) >= 20 ? Math.round(v) : Math.round(v * 10) / 10;
    let g = '';
    for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4, y = Y(v); g += `<line x1="${L}" x2="${W - Rm}" y1="${y}" y2="${y}" stroke="#e2e8f0"/><text x="${L - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748b">${fmt(v)}</text>`; }
    // 목표 범위 띠 (그 글의 생육 단계 기준)
    pts.forEach((p, i) => { if (one(p)) g += `<line class="band" x1="${X(i) - step / 2}" x2="${X(i) + step / 2}" y1="${Y(p.r[0])}" y2="${Y(p.r[0])}" stroke="#4C7264" stroke-width="2" stroke-dasharray="6 4"/>`; else if (p.r) g += `<rect class="band" x="${X(i) - step / 2}" y="${Y(p.r[1])}" width="${step}" height="${Math.max(1, Y(p.r[0]) - Y(p.r[1]))}" fill="#4C7264" fill-opacity=".13"/>`; });
    const every = Math.max(1, Math.ceil(n / Math.min(8, Math.floor((W - L - Rm) / 48))));
    pts.forEach((p, i) => { if (i === n - 1 || (i % every === 0 && n - 1 - i >= every)) g += `<text x="${X(i)}" y="${H - B + 19}" text-anchor="middle" font-size="11" fill="#64748b">${p.d.slice(5)}</text>`; });
    const tip = p => `<title>${esc(p.d)}${p.st ? ' · ' + esc(p.st) : ''} · ${mt.n} ${p.v}${mt.u ? ' ' + mt.u : ''}${p.r ? ` (목표 ${one(p) ? p.r[0] : p.r.join('~')})` : ''}</title>`;
    if (type === 'bar') {
      const bw = Math.max(4, Math.min(40, step * 0.6)), y0 = Y(Math.max(lo, 0));
      pts.forEach((p, i) => { const y = Y(p.v); g += `<rect x="${X(i) - bw / 2}" y="${Math.min(y, y0)}" width="${bw}" height="${Math.max(1, Math.abs(y0 - y))}" rx="3" fill="${out(p) ? RED : mt.c}" opacity=".85">${tip(p)}</rect>`; });
    } else {
      if (type === 'line' && n > 1) g += `<polyline fill="none" stroke="${mt.c}" stroke-width="2.5" stroke-linejoin="round" points="${pts.map((p, i) => `${X(i)},${Y(p.v)}`).join(' ')}"/>`;
      pts.forEach((p, i) => { g += `<circle cx="${X(i)}" cy="${Y(p.v)}" r="${step < 11 ? 2.5 : type === 'dot' ? 5 : 4}" fill="${out(p) ? RED : '#fff'}" stroke="${out(p) ? RED : mt.c}" stroke-width="${step < 11 ? 1.5 : 2.5}">${tip(p)}</circle>`; });
    }
    const vals = pts.map(p => p.v), avg = vals.reduce((a, b) => a + b, 0) / n;
    const withR = pts.filter(p => p.r && !one(p)), outN = withR.filter(out).length;
    const band = withR.length ? `<br><span class="inline-block w-3 h-3 align-middle rounded-sm bg-emerald-500/20 border border-emerald-300"></span> 품종 목표 범위${mt.g === 'tempDay' ? '(주간)' : ''} · 범위 밖 <b class="${outN ? 'text-rose-600' : 'text-emerald-700'}">${outN}건</b>/${withR.length}건`
      : pts.some(one) ? '<br><span class="text-emerald-700 font-bold">- -</span> 품종 목표 값 (범위가 아니라 값 하나라서 벗어난 건수는 세지 않습니다)'
      : mt.k === 'ppfd' ? '<br>목표 범위는 lux로 적은 값만 비교합니다' : mt.g && !(cur.crop.guide || {})[mt.g] ? '<br>이 품종에는 목표 범위 자료가 없습니다' : '';
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="${mt.n} 누적 그래프">${g}</svg>
      <p class="text-xs text-slate-500 mt-1 text-right">${cut ? `수확한 날 ${n}일 · ` + (/sum$/.test(mt.k) ? `합계 ${vals[n - 1].toLocaleString('ko-KR')}${mt.u}` : `하루 평균 ${r2(avg).toLocaleString('ko-KR')}${mt.u} · 가장 많은 날 ${Math.max(...vals).toLocaleString('ko-KR')}${mt.u}`) : `${n}건 · 최저 ${Math.min(...vals)} · 평균 ${Math.round(avg * 10) / 10} · 최고 ${Math.max(...vals)}${mt.u ? ' ' + mt.u : ''}`}${band}</p>`;
  };

  let chartW = innerWidth; addEventListener('resize', () => { if (innerWidth !== chartW) { chartW = innerWidth; renderChart(); } }); // 휴대폰을 돌리면 다시 그림

  // ------------------------------------------------------------------
  // 사진 크게 보기, 옆으로 밀어 넘기기
  // ------------------------------------------------------------------
  let viewer = { list: [], i: 0 };
  window.openPhotoViewer = function (id, i) {
    const e = cur.posts.find(p => p.id === id); if (!e) return;
    viewer = { list: photoKeys(cur, e), i }; loadPhotos(cur, [e]);
    const v = $('photo-viewer'); v.classList.remove('hidden'); v.classList.add('flex'); stepPhotoViewer(0);
  };
  window.stepPhotoViewer = function (d) {
    const n = viewer.list.length; if (!n) return;
    viewer.i = Math.min(Math.max(viewer.i + d, 0), n - 1); // 처음과 끝에서 멈춤
    $('photo-prev').classList.toggle('invisible', viewer.i === 0);
    $('photo-next').classList.toggle('invisible', viewer.i === n - 1);
    $('photo-viewer-img').src = srcOf(viewer.list[viewer.i], true);
    $('photo-viewer-count').textContent = `${viewer.i + 1} / ${viewer.list.length}`;
  };
  window.closePhotoViewer = function () { const v = $('photo-viewer'); v.classList.add('hidden'); v.classList.remove('flex'); };

  // 옆으로 밀어 넘기기 (손가락 터치만). 위아래 스크롤, 두 손가락 확대, 확대한 채 움직이기, 글자 선택은 건드리지 않음
  function swipe(area, target, can, step) {
    let s = null, busy = false;
    const move = (el, x, ms) => { el.style.transition = ms ? `transform ${ms}ms ease-out` : 'none'; el.style.transform = x ? `translateX(${x}px)` : ''; };
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const back = () => { if (s && s.on) move(s.el, 0, 150); s = null; };
    area.addEventListener('touchstart', ev => {
      if (ev.touches.length > 1) return back();
      const el = target(), z = window.visualViewport ? visualViewport.scale : 1;
      s = el && !busy && z < 1.05 ? { el, x: ev.touches[0].clientX, y: ev.touches[0].clientY, t: ev.timeStamp, dx: 0, on: false } : null;
    }, { passive: true });
    area.addEventListener('touchmove', ev => {
      if (!s) return;
      const dx = ev.touches[0].clientX - s.x, dy = ev.touches[0].clientY - s.y;
      if (!s.on) {
        if (Math.hypot(dx, dy) < 8) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.5 || !ev.cancelable || String(getSelection())) { s = null; return; }
        s.on = true;
      }
      if (ev.cancelable) ev.preventDefault();
      s.dx = dx; move(s.el, can(dx < 0 ? 1 : -1) ? dx : dx / 4, 0); // 끝에서는 조금만 끌려옴
    }, { passive: false });
    area.addEventListener('touchcancel', back);
    area.addEventListener('touchend', async ev => {
      if (!s || !s.on) { s = null; return; }
      const { el, dx, t } = s, d = dx < 0 ? 1 : -1, w = window.innerWidth;
      if (!can(d) || !(Math.abs(dx) > w * 0.25 || (Math.abs(dx) > 40 && ev.timeStamp - t < 300))) return back();
      s = null; busy = true;
      try {
        move(el, -d * w, 120); await wait(120);
        if (target() !== el) return; // 넘어가는 사이에 화면이 바뀜
        await step(d);
        const el2 = target(); if (!el2) return;
        move(el2, d * w / 3, 0); el2.getBoundingClientRect(); move(el2, 0, 150);
      } finally { busy = false; if (target() !== el) move(el, 0, 0); }
    });
  }
  swipe($('photo-viewer'), () => $('photo-viewer').classList.contains('hidden') ? null : $('photo-viewer-img'), d => !!viewer.list[viewer.i + d], d => stepPhotoViewer(d));
  swipe($('pf-list'), () => pfViewId ? $('pf-list').querySelector('article') : null, d => !!nearPost(pfViewId, d), d => stepPost(d));

  // ------------------------------------------------------------------
  // 인쇄: 글을 열어 보고 있으면 그 글 1건, 목록이면 단계 필터·검색에 맞는 글 전체 (날짜 오름차순)
  //   사진은 1장이면 크게, 2~4장은 2열, 5장부터 3열. 모양은 index.html의 pr-… 에 있음
  // ------------------------------------------------------------------
  function buildPrint() {
    const opened = pfViewId && cur ? cur.posts.filter(e => e.id === pfViewId) : [];
    const posts = (opened.length ? opened : filtered()).slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.no || 0) - (b.no || 0));
    const first = posts.length ? posts[0].date : '', last = posts.length ? posts[posts.length - 1].date : '';
    $('pf-print-title').textContent = cur ? cur.name : '';
    $('print-range').textContent = posts.length ? (first === last ? dot(first) : `${dot(first)} ~ ${dot(last)}`) : '';
    $('pf-print-date').textContent = `기록 ${posts.length}건 · 출력일 ${dot(today())}`;
    $('pf-print-all').innerHTML = posts.length ? posts.map(e => {
      return `<article class="pr-post">${postBody(e, k => `<img src="${srcOf(k, true)}" alt="">`)}</article>`;
    }).join('') : '<p class="pr-post">조회된 게시글이 없습니다.</p>';
  }
  async function preparePrint() { // 사진을 다 읽은 뒤에 인쇄 창을 엶. 쓰던 글을 저장하지 못했으면 false
    if (!await leaveForm()) return false;
    if (cur) await loadPhotos(cur);
    buildPrint();
    await Promise.all([...document.querySelectorAll('#pf-print-all img, #pf-print-head img')].map(i => i.decode().catch(() => {})));
    return true;
  }

  // ------------------------------------------------------------------
  // Sync: 구글 드라이브와 맞추기 (버튼을 누를 때만, 웹 주소로 열었을 때만)
  //   내 드라이브/smartfarm/{portfolios, photos, varieties, deleted}  — 글 1건, 사진 1장, 고친 품종 1개 = 파일 1개
  //   권한 drive.file: 이 앱이 만든 파일만 볼 수 있음. 로그인 열쇠는 저장하지 않음(창을 닫으면 사라짐)
  //   규칙: 양쪽을 합침 · 같은 글은 나중에 고친 것(u) · 고친 때가 같은데 내용이 다르면 둘 다 남김
  //         지운 글은 다른 쪽에서도 보관함으로 · 글 번호가 겹치면 뒤의 것을 새 번호로
  //   appProperties: app=smartfarm, k=dir|post|photo|variety, n=폴더 이름|글 id|품종 id의 지문, u=고친 때, h=내용 지문, no=글 번호, del=1(지움)
  //   Grow Log와는 폴더도 표시(app)도 달라 서로 섞이지 않음. 구글 등록 번호는 Grow Log와 같은 것을 씀
  //         → 그래야 'Grow Log 기록 가져오기'가 Grow Log가 만든 파일(app=growlog)을 읽을 수 있음. 읽기만 하고 고치지 않음
  // ------------------------------------------------------------------
  const GOOGLE_CLIENT_ID = '359679472602-9obkf0c40scku509ia3860s4uhs303ol.apps.googleusercontent.com'; // 구글에 앱을 등록하면 받는 번호 (비밀 아님)
  const GSI = 'https://accounts.google.com/gsi/client', DRIVE = 'https://www.googleapis.com';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file', SYNC_KEY = 'smartfarm-sync', APP = 'smartfarm';
  let token = null, syncing = false; // token: { value, exp }

  const syncMemo = () => { try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; } catch (e) { return {}; } };
  function showSyncInfo() {
    const m = syncMemo(); if (!m.at) return;
    $('sync-info').textContent = `☁️ 마지막 Sync: ${m.at} · ${m.email}`; $('sync-info').classList.remove('hidden');
  }
  // 마지막 Sync 때 맞춘 글의 고친 때(seen)와 지금을 견주어, 아직 안 올린 글(새 글·고친 글·지운 글) 수를 버튼에 표시. Sync를 안 쓰면 표시 안 함
  const index = new Map(); // 품종 id → { posts: { 글 id: 고친 때 }, dels }. 연결한 폴더의 모든 일지
  const note = c => { index.set(c.id, { posts: Object.fromEntries(c.posts.map(p => [p.id, p.u || 0])), dels: Object.assign({}, c.dels) }); };
  const count = id => Object.keys((index.get(id) || { posts: {} }).posts).length;
  const nowSeen = () => Object.assign({}, ...[...index.values()].map(x => x.posts));
  const pendingCount = m => { const now = nowSeen(), seen = m.seen || {}; return Object.keys(now).filter(k => now[k] !== seen[k]).length + [...index.values()].flatMap(x => Object.keys(x.dels)).filter(id => id in seen).length; };
  function showPending() {
    const m = syncMemo(), on = !!(m.at && store), n = on ? pendingCount(m) + SFLibrary.unsynced() : 0, b = $('sync-n');
    b.textContent = n; b.classList.toggle('hidden', !n); $('sync-ok').classList.toggle('hidden', !on || !!n);
    $('sync-btn').setAttribute('aria-label', n ? `Sync, 안 맞춘 것 ${n}건` : 'Sync');
  }
  const ask = (title, msg) => new Promise(res => { confirmBox(title, msg, () => res(true)); $('confirm-cancel').onclick = () => { closeConfirmModal(); res(false); }; });

  function loadGoogle() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = GSI; s.onload = res;
      s.onerror = () => { s.remove(); rej(new Error('구글에 연결하지 못했습니다. 인터넷을 확인해 주세요.')); };
      document.head.appendChild(s);
    });
  }
  async function login() {
    if (token && token.exp > Date.now() + 60000) return;
    await loadGoogle();
    await new Promise((res, rej) => google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: SCOPE, login_hint: syncMemo().email || undefined,
      callback: r => {
        if (r.error) return rej(new Error('구글 로그인을 마치지 못했습니다.'));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return rej(new Error('구글 드라이브 사용을 허용하지 않았습니다. 다시 눌러 허용해 주세요.'));
        token = { value: r.access_token, exp: Date.now() + Number(r.expires_in || 3600) * 1000 }; res();
      },
      error_callback: e => rej(new Error(e.type === 'popup_failed_to_open' ? '로그인 창이 막혔습니다. 이 사이트의 팝업을 허용하고 다시 눌러 주세요.' : '로그인 창이 닫혔습니다.'))
    }).requestAccessToken());
  }

  async function gfetch(path, opt = {}) {
    for (let i = 0; ; i++) {
      let r;
      try { r = await fetch(DRIVE + path, Object.assign({}, opt, { headers: Object.assign({ Authorization: 'Bearer ' + token.value }, opt.headers) })); }
      catch (e) { throw new Error('인터넷이 끊겼습니다. 다시 누르면 이어서 합니다.'); }
      if (r.ok) return r;
      if (r.status === 401) { token = null; throw new Error('구글 로그인이 풀렸습니다. 다시 누르면 이어서 합니다.'); }
      const j = await r.json().catch(() => ({})), why = (((j.error || {}).errors || [])[0] || {}).reason || '';
      if (why === 'storageQuotaExceeded') throw new Error('구글 드라이브 용량이 가득 찼습니다.');
      if (i < 3 && (r.status === 429 || r.status >= 500 || /rateLimit/i.test(why))) { await new Promise(z => setTimeout(z, 1000 * 2 ** i)); continue; }
      throw new Error(`구글 드라이브 오류 ${r.status} ${why}`);
    }
  }
  async function putFile(id, meta, blob) { // id가 있으면 고치기, 없으면 새로 만들기
    const cut = 'smartfarm' + Math.random().toString(36).slice(2);
    const body = new Blob([`--${cut}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${cut}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`, blob, `\r\n--${cut}--`]);
    return (await gfetch(`/upload/drive/v3/files${id ? '/' + id : ''}?uploadType=multipart&fields=id`, { method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${cut}` }, body })).json();
  }
  const sendJson = (path, method, o) => gfetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

  // 드라이브에 있는 것 목록 (같은 것이 둘이면 지운 표시 → 나중에 고친 것 순으로 하나만)
  async function listDrive(app = APP) {
    const R = { dir: {}, post: {}, photo: {}, variety: {} }; let page = '';
    do {
      const q = new URLSearchParams({ q: `trashed=false and appProperties has { key='app' and value='${app}' }`, pageSize: '1000', fields: 'nextPageToken,files(id,appProperties,parents)' });
      if (page) q.set('pageToken', page);
      const j = await (await gfetch('/drive/v3/files?' + q)).json();
      for (const f of j.files || []) {
        const p = f.appProperties || {}, box = R[p.k]; if (!box) continue;
        const x = { id: f.id, n: p.n, h: p.h || '', u: Number(p.u || 0), no: Number(p.no || 0), del: p.del === '1', parents: f.parents || [] };
        const key = p.k === 'photo' ? `${p.n}/${p.h}` : p.n, y = box[key];
        if (p.k === 'variety') { if (!y || x.u > y.u || (x.u === y.u && x.id < y.id)) box[key] = x; continue; } // 품종은 지운 표시도 때를 견줌
        if (!y || (p.k === 'photo' ? y.del && !x.del : !y.del && (x.del || x.u > y.u || (x.u === y.u && x.id < y.id)))) box[key] = x;
      }
      page = j.nextPageToken || '';
    } while (page);
    return R;
  }

  async function sha(data) {
    const b = data instanceof Blob ? await data.arrayBuffer() : new TextEncoder().encode(data);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].slice(0, 16).map(x => pad(x.toString(16))).join('');
  }
  const hashOf = (e, n) => (e.ph || {})[n] || '';
  // 글 내용 지문: 사진은 이름이 아니라 내용으로, 글 번호는 빼고 비교
  const postHash = e => sha(JSON.stringify([e.date || '', e.stage || '', e.task || '', e.memo || '', e.issue || '',
    Object.entries(e.metrics || {}).filter(x => x[1]).sort((a, b) => a[0] < b[0] ? -1 : 1), (e.photos || []).map(n => hashOf(e, n))]));
  // 구글에 로그인한 뒤 할 일(work)을 함. 끝날 때까지 다른 조작을 막음
  async function withDrive(title, first, work) {
    if (syncing) return;
    if (!/^https?:$/.test(location.protocol)) { toast('Sync는 웹 주소(super4osition.github.io/smartfarm)에서 됩니다. 거기서 지금 쓰는 폴더를 고르면 그대로 이어집니다.', 'info'); return; }
    if (!store) { await connectLocalDirectory(); if (store) toast('폴더를 연결했습니다. 한 번 더 눌러 주세요.', 'info'); return; }
    if (!navigator.onLine) { toast('인터넷이 없어 할 수 없습니다. 기록은 이 기기에 저장되어 있으니, 연결된 뒤 눌러 주세요.', 'info'); return; }
    syncing = true;
    const m = $('sync-modal'), step = t => { m.classList.remove('hidden'); m.classList.add('flex'); $('sync-step').textContent = t; };
    const hide = () => { m.classList.add('hidden'); m.classList.remove('flex'); };
    $('sync-title').textContent = title;
    try {
      await access(); await login();
      if (!await leaveForm()) return; // 쓰던 글도 저장해서 함께 맞춤
      step(first); await work(step, hide);
    } catch (e) { console.error(e); toast(e.message, 'error'); }
    finally { syncing = false; hide(); }
  }

  window.syncDrive = () => withDrive('구글 드라이브와 맞추는 중', '기록을 비교하고 있습니다…', async (step, hide) => {
    const email = (await (await gfetch('/drive/v3/about?fields=user(emailAddress)')).json()).user.emailAddress, last = syncMemo().email;
    if (last && last !== email) {
      hide();
      if (!await ask('다른 구글 계정입니다', `지난번에는 ${last} 계정과 맞췄습니다. 이번에는 ${email} 계정의 드라이브와 합칠까요?`)) { token = null; return; }
      step('기록을 비교하고 있습니다…');
    }
    const n = await syncOnce(step), d = new Date();
    try { localStorage.setItem(SYNC_KEY, JSON.stringify({ email, at: `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`, seen: nowSeen() })); } catch (e) { /* 무시 */ }
    showSyncInfo(); showPending();
    const msg = [n.down && `받은 글 ${n.down}건`, n.up && `올린 글 ${n.up}건`, n.gone && `지운 글 ${n.gone}건`, n.photo && `사진 ${n.photo}장`, n.v.down && `받은 품종 ${n.v.down}개`, n.v.up && `올린 품종 ${n.v.up}개`, n.v.gone && `되돌린 품종 ${n.v.gone}개`].filter(Boolean).join(' · ');
    toast(msg ? `Sync를 마쳤습니다: ${msg}` : '이미 최신입니다 👍', 'success');
    if (n.lost.length) toast(`이 기기에 없는 품종의 글도 받아 journal 폴더에 두었습니다: ${n.lost.join(', ')}`, 'info');
    if (n.down && cur && !cur.posts.length && n.last) await selectCrop(n.last); // 보던 품종에 글이 없으면 방금 받은 글이 있는 품종으로
  });

  // 폴더의 일지 전부. 예전 형식(글 안에 든 사진)은 사진 파일로 꺼냄 — 기기마다 같은 결과가 나오게 원래 내용 그대로
  async function loadAll() {
    await writeChain;
    const list = [], bad = [];
    for (const f of await store.list(POST_DIR)) {
      if (!/\.json$/i.test(f)) continue;
      const id = f.replace(/\.json$/i, ''), path = `${POST_DIR}/${f}`;
      try {
        const j = await readJSON(path); if (!Array.isArray(j.posts)) throw new Error('형식');
        const c = { id, name: j.name || id, posts: j.posts, dels: j.dels || {} };
        written.set(path, postJson(c)); note(c); list.push(c);
      } catch (e) { console.error(path, e); bad.push(f); }
    }
    return { list, bad };
  }
  async function takeOutPhoto(c, e) {
    const b = await (await fetch(e.photo)).blob(), base = `${e.date || 'photo'}_${pad(e.no || 0, 3)}_1`; let n = base + '.jpg', i = 2;
    while (nameUsed(c, n) || await store.read(`${PHOTO_DIR}/${c.id}/${n}`)) n = `${base}-${i++}.jpg`;
    await store.write(`${PHOTO_DIR}/${c.id}/${n}`, b); e.photos = [n]; delete e.photo;
  }
  // 받거나 고친 일지를 저장하고 화면을 새로 그림
  async function settle(crops, dirty) {
    for (const c of dirty) if (await save(c)) note(c);
    for (const key of Object.keys(photoUrl)) if (!photoUrl[key]) delete photoUrl[key];
    renderCropSelector(); if (cur) await open(cur.crop);
    if ([...dirty].some(c => written.get(`${POST_DIR}/${c.id}.json`) !== postJson(c))) throw new Error('받은 기록을 저장하지 못했습니다. 저장 공간을 확인하고 다시 눌러 주세요.');
  }

  async function syncOnce(step) {
    const { list: crops, bad } = await loadAll();
    if (bad.length) throw new Error(`읽지 못한 기록 파일이 있어 Sync를 멈췄습니다: ${bad.join(', ')}`);
    const cnt = { up: 0, down: 0, gone: 0, photo: 0, lost: [], last: '', v: {} }, dirty = new Set();
    const R = await listDrive(), photoPath = (c, n) => `${PHOTO_DIR}/${c.id}/${n}`;
    const find = id => { for (const c of crops) { const e = c.posts.find(p => p.id === id); if (e) return { c, e }; } return null; };
    const onDisk = {}, disk = async c => onDisk[c.id] || (onDisk[c.id] = new Set(await store.list(`${PHOTO_DIR}/${c.id}`)));
    const dir = async (n, name, parent) => {
      if (!R.dir[n]) R.dir[n] = await (await sendJson('/drive/v3/files?fields=id', 'POST', { name, mimeType: 'application/vnd.google-apps.folder', appProperties: { app: APP, k: 'dir', n }, ...(parent ? { parents: [parent] } : {}) })).json();
      return R.dir[n].id;
    };
    const root = await dir('root', 'smartfarm'), dPost = await dir('post', 'portfolios', root), dPhoto = await dir('photo', 'photos', root), dDel = await dir('del', 'deleted', root);
    const retire = async (x, more) => { // 드라이브에서도 영구 삭제하지 않고 deleted 폴더로 옮김
      await sendJson(`/drive/v3/files/${x.id}?fields=id&addParents=${dDel}${x.parents.length ? '&removeParents=' + x.parents.join(',') : ''}`, 'PATCH', { appProperties: Object.assign({ del: '1' }, more) }); x.del = true;
    };
    const retirePhotos = async (id, keep) => { for (const x of Object.values(R.photo)) if (x.n === id && !x.del && !keep.includes(x.h)) await retire(x); };
    const dropLocal = async (c, e) => { await keepDeleted(c, e); c.posts = c.posts.filter(p => p !== e); delete onDisk[c.id]; dirty.add(c); };

    // 직접 고친 품종 먼저 (받은 글의 품종이 이 기기에 있도록). 여기서 막혀도 일지는 맞춘 뒤 알림
    step('품종을 맞추는 중…'); let stuck = null;
    try {
      cnt.v = await SFLibrary.syncVarieties({
        list: R.variety, get: async x => (await gfetch(`/drive/v3/files/${x.id}?alt=media`)).json(), retire: (x, u) => retire(x, { u: String(u) }),
        put: async (x, n, id, text, u, h) => putFile(x && x.id, Object.assign({ name: id + '.json', appProperties: { app: APP, k: 'variety', n, u: String(u), h } }, x ? {} : { parents: [await dir('variety', 'varieties', root)] }), new Blob([text], { type: 'application/json' }))
      });
    } catch (e) { stuck = e; }

    try {
      // 0) 글 번호표(id)가 없거나 다른 품종과 겹치는 예전 글 정리, 사진 지문 (한 번만 계산해 글에 적어 둠)
      const ids = new Set();
      for (const c of crops) {
        for (const e of c.posts) {
          if (!/^[\w-]+$/.test(e.id || '') || ids.has(e.id)) { e.id = `pf-${(await sha(c.id + '/' + (e.id || await postHash(e)))).slice(0, 12)}`; dirty.add(c); }
          ids.add(e.id);
          if (oldPhoto(e)) { await takeOutPhoto(c, e); dirty.add(c); }
        }
        const have = await disk(c);
        for (const e of c.posts) for (const n of e.photos || []) if (!hashOf(e, n) && have.has(n)) {
          e.ph = Object.assign({}, e.ph, { [n]: await sha(await store.read(photoPath(c, n))) }); dirty.add(c);
        }
      }

      // 1) 다른 기기에서 쓴 것·고친 것·지운 것 받기
      const dels = Object.assign({}, ...crops.map(c => c.dels)), get = [];
      for (const [id, x] of Object.entries(R.post)) {
        let here = find(id);
        if (x.del) { if (here) { await dropLocal(here.c, here.e); cnt.gone++; } continue; }
        if (dels[id]) continue;
        if (here && here.e.u > x.u) continue;
        if (here && (here.e.u || 0) === x.u) {
          const h = await postHash(here.e); if (h === x.h) continue;
          const nid = `${id}-${h.slice(0, 6)}`; // 어느 쪽이 나중인지 모름 → 내 것은 새 글로 남기고 드라이브 것도 받음
          if (find(nid) || dels[nid] || R.post[nid]) await dropLocal(here.c, here.e); else { here.e.id = nid; dirty.add(here.c); }
          here = null;
        }
        get.push([id, x, here]);
      }
      let k = 0, cut = null;
      const got = [];
      try { await pool(get, async ([id, x, here]) => { const j = await (await gfetch(`/drive/v3/files/${x.id}?alt=media`)).json(); got.push({ id, x, here, j }); step(`글 받는 중… ${++k} / ${get.length}`); }); }
      catch (e) { cut = e; } // 끊겨도 받은 글은 아래에서 저장한 뒤 멈춤
      for (const { id, x, here, j } of got) {
        const p = j && j.post, cid = String((j && j.crop) || '');
        if (!p || p.id !== id || !/^[\w-]+$/.test(id) || !cid || /[\\/:*?"<>|]|^\./.test(cid) || !Array.isArray(j.photos)) throw new Error('드라이브에 읽을 수 없는 글이 있어 멈췄습니다.');
        let c = here ? here.c : crops.find(z => z.id === cid);
        if (!c) { c = { id: cid, name: j.name || cid, posts: [], dels: {} }; crops.push(c); }
        const mine = here && here.e, have = await disk(c), names = [], ph = {};
        for (const { n: raw, h } of j.photos) { // 이름이 같은 다른 사진이 있으면 이름만 바꿈
          let n = mine && h && (mine.photos || []).find(z => hashOf(mine, z) === h && !names.includes(z));
          if (!n) {
            const base = (/^[\w.-]+\.jpg$/i.test(raw) ? raw : `${id}.jpg`).replace(/\.jpg$/i, ''); let i = 2; n = base + '.jpg';
            while (have.has(n) || nameUsed(c, n) || names.includes(n)) n = `${base}-${i++}.jpg`;
          }
          names.push(n); if (h) ph[n] = h;
        }
        const e = Object.assign({}, p, { photos: names, no: x.no || p.no, u: x.u }); if (names.length) e.ph = ph;
        if (mine) {
          await store.write(`backup/${POST_DIR}/${c.id}/${id}__${stamp()}.json`, JSON.stringify(mine, null, 2) + '\n'); // 바뀌기 전 내용 보관
          c.posts[c.posts.indexOf(mine)] = e;
          for (const n of mine.photos || []) if (!names.includes(n)) { await dropPhoto(c, n); have.delete(n); }
        } else c.posts.unshift(e);
        dirty.add(c); cnt.down++;
        if (!appState.crops.some(z => z.id === c.id)) { if (!cnt.lost.includes(c.name)) cnt.lost.push(c.name); } else if (!cnt.last || e.date > cnt.lastDate) { cnt.last = c.id; cnt.lastDate = e.date; }
      }
      if (cut) throw cut;

      // 2) 글 번호: 드라이브의 번호를 따르고, 겹치면 뒤의 것을 새 번호로
      const renum = [];
      for (const c of crops) {
        const used = new Set(), onDrive = e => R.post[e.id] && R.post[e.id].no;
        let max = Math.max(0, ...c.posts.map(e => onDrive(e) || e.no || 0));
        for (const e of [...c.posts].sort((a, b) => (onDrive(b) ? 1 : 0) - (onDrive(a) ? 1 : 0) || (a.no || 0) - (b.no || 0) || (a.id < b.id ? -1 : 1))) {
          let no = onDrive(e) || e.no || 0; if (!no || used.has(no)) no = ++max;
          used.add(no); if (e.no !== no) { e.no = no; dirty.add(c); }
          if (onDrive(e) && onDrive(e) !== no) renum.push([R.post[e.id], no]);
        }
      }
      for (const [x, no] of renum) await sendJson(`/drive/v3/files/${x.id}?fields=id`, 'PATCH', { appProperties: { no: String(no) } });

      // 3) 사진 주고받기 → 4) 글 올리기 (사진이 다 올라간 뒤에)
      const jobs = [], push = [];
      for (const c of crops) {
        const have = await disk(c);
        for (const e of c.posts) {
          const seen = new Set();
          for (const n of e.photos || []) {
            const h = hashOf(e, n), x = R.photo[`${e.id}/${h}`]; if (!h) continue;
            if (!have.has(n)) { if (x) jobs.push(async () => {
              const b = await (await gfetch(`/drive/v3/files/${x.id}?alt=media`)).blob();
              if (await sha(b) !== h) throw new Error('사진을 온전히 받지 못했습니다. 다시 누르면 이어서 합니다.');
              await store.write(photoPath(c, n), new Blob([b], { type: 'image/jpeg' }));
            }); }
            else if ((!x || x.del) && !seen.has(h)) { seen.add(h); jobs.push(async () => putFile(null, { name: `${c.id}_${n}`, parents: [dPhoto], appProperties: { app: APP, k: 'photo', n: e.id, h } }, await store.read(photoPath(c, n)))); }
          }
          const x = R.post[e.id]; if (!x || x.u < (e.u || 0)) push.push({ c, e, x });
        }
      }
      k = 0; await pool(jobs, async f => { await f(); cnt.photo++; step(`사진 주고받는 중… ${++k} / ${jobs.length}`); });
      k = 0; await pool(push, async ({ c, e, x }) => {
        const { ph, photos, ...post } = e;
        const meta = { name: `${c.id}_${e.date}_${pad(e.no, 3)}.json`, appProperties: { app: APP, k: 'post', n: e.id, u: String(e.u || 0), h: await postHash(e), no: String(e.no) } };
        if (!x) meta.parents = [dPost];
        await putFile(x && x.id, meta, new Blob([JSON.stringify({ crop: c.id, name: c.name, post, photos: (photos || []).map(n => ({ n, h: hashOf(e, n) })) }, null, 2)], { type: 'application/json' }));
        if (x) await retirePhotos(e.id, (photos || []).map(n => hashOf(e, n)));
        cnt.up++; step(`글 올리는 중… ${++k} / ${push.length}`);
      });

      // 5) 이 기기에서 지운 글을 드라이브에도 알림
      for (const id of Object.keys(dels)) { const x = R.post[id]; if (x && !x.del) { await retire(x); cnt.gone++; } await retirePhotos(id, []); }
    } finally { await settle(crops, dirty); } // 중간에 끊겨도 여기까지 받은 것은 저장
    if (stuck) throw stuck;
    return cnt;
  }

  // ------------------------------------------------------------------
  // Grow Log 기록 가져오기: 드라이브에 올라간 Grow Log 글을 고른 품종의 일지로 복사
  //   Grow Log 파일은 읽기만 함. 글 id를 그대로 두어 다시 눌러도 겹치지 않고, 여기서 지운 글은 다시 가져오지 않음
  // ------------------------------------------------------------------
  const flat = t => String(t || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
  function guessVariety(name, posts, homes) { // 전에 가져온 품종 → 이름이 같은 품종 → 작물 이름만 적었으면 그 작물의 (일반)
    const before = posts.map(p => homes.get(p.id)).find(Boolean); if (before) return before;
    const v = appState.crops.find(c => flat(c.name) === flat(name)) || appState.crops.find(c => flat(c.name) === flat(name) + '일반');
    return v ? v.id : '';
  }
  function askPairs(groups) { // 작물마다 품종을 고르는 창. 취소면 null
    return new Promise(res => {
      const opts = appState.crops.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
      $('gl-list').innerHTML = groups.map((g, i) => `<label class="block rounded-xl border border-slate-200 p-3"><span class="block text-sm font-bold text-slate-800">${esc(g.name)} <span class="font-normal text-slate-500">· 새 글 ${g.posts.length}건</span></span>
        <select data-i="${i}" class="mt-1.5 w-full bg-slate-50 border border-slate-300 rounded-lg px-2 py-2 text-sm"><option value="">가져오지 않음</option>${opts}</select></label>`).join('');
      $('gl-list').querySelectorAll('select').forEach(s => { s.value = groups[s.dataset.i].to; });
      const m = $('gl-modal'), done = v => { m.classList.add('hidden'); m.classList.remove('flex'); res(v); };
      m.classList.remove('hidden'); m.classList.add('flex');
      $('gl-cancel').onclick = () => done(null);
      $('gl-ok').onclick = () => done(groups.map((g, i) => Object.assign({}, g, { to: $('gl-list').querySelector(`[data-i="${i}"]`).value })).filter(g => g.to));
    });
  }
  window.importGrowLog = () => withDrive('Grow Log 기록 가져오는 중', 'Grow Log 기록을 찾고 있습니다…', async (step, hide) => {
    const { list: crops, bad } = await loadAll();
    if (bad.length) throw new Error(`읽지 못한 기록 파일이 있어 멈췄습니다: ${bad.join(', ')}`);
    const R = await listDrive('growlog'), all = Object.entries(R.post).filter(([, x]) => !x.del);
    if (!all.length) { toast('드라이브에 Grow Log 기록이 없습니다. Grow Log에서 같은 구글 계정으로 Sync를 먼저 눌러 주세요.', 'info'); return; }
    const homes = new Map(crops.flatMap(c => c.posts.map(p => [p.id, c.id]))), gone = new Set(crops.flatMap(c => Object.keys(c.dels))), groups = new Map();
    let k = 0;
    await pool(all, async ([id, x]) => {
      const j = await (await gfetch(`/drive/v3/files/${x.id}?alt=media`)).json(); step(`Grow Log 기록 읽는 중… ${++k} / ${all.length}`);
      if (!j || !j.post || j.post.id !== id || !/^[\w-]+$/.test(id) || !Array.isArray(j.photos)) throw new Error('드라이브에 읽을 수 없는 Grow Log 글이 있어 멈췄습니다.');
      if (!groups.has(j.crop)) groups.set(j.crop, { name: j.name || j.crop, all: [], posts: [] });
      const g = groups.get(j.crop); g.all.push(j.post); if (!homes.has(id) && !gone.has(id)) g.posts.push({ id, x, j });
    });
    const fresh = [...groups.values()].filter(g => g.posts.length).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    if (!fresh.length) { toast('이미 모두 가져왔습니다 👍', 'success'); return; }
    for (const g of fresh) g.to = guessVariety(g.name, g.all, homes);
    hide(); const picked = await askPairs(fresh); if (!picked || !picked.length) return;
    const dirty = new Set(), total = picked.reduce((n, g) => n + g.posts.length, 0); let n = 0, lost = 0;
    try {
      for (const g of picked) {
        let c = crops.find(z => z.id === g.to);
        if (!c) { c = { id: g.to, name: appState.crops.find(z => z.id === g.to).name, posts: [], dels: {} }; crops.push(c); }
        for (const { id, x, j } of g.posts.sort((a, b) => (a.j.post.date || '').localeCompare(b.j.post.date || '') || a.x.no - b.x.no)) {
          step(`글과 사진 가져오는 중… ${++n} / ${total}`);
          const names = [], ph = {}; let i = 0;
          const no = c.posts.reduce((m, p) => Math.max(m, p.no || 0), 0) + 1, base = `${j.post.date || 'photo'}_${pad(no, 3)}`;
          for (const { h } of j.photos) {
            const y = R.photo[`${id}/${h}`]; if (!h || !y || y.del) { lost++; continue; }
            const b = await (await gfetch(`/drive/v3/files/${y.id}?alt=media`)).blob();
            if (await sha(b) !== h) throw new Error('사진을 온전히 받지 못했습니다. 다시 누르면 이어서 합니다.');
            let name = `${base}_${++i}.jpg`, t = 2;
            while (names.includes(name) || nameUsed(c, name) || await store.read(`${PHOTO_DIR}/${c.id}/${name}`)) name = `${base}_${i}-${t++}.jpg`;
            await store.write(`${PHOTO_DIR}/${c.id}/${name}`, new Blob([b], { type: 'image/jpeg' })); names.push(name); ph[name] = h;
          }
          c.posts.unshift(Object.assign({}, j.post, { no, photos: names, u: x.u }, names.length ? { ph } : {})); dirty.add(c);
        }
      }
    } finally { await settle(crops, dirty); }
    toast(`Grow Log 글 ${n}건을 가져왔습니다.${lost ? ` 드라이브에 없는 사진 ${lost}장은 빠졌습니다.` : ''}`, 'success');
    if (cur && !cur.posts.length) await selectCrop(picked[0].to);
  });

  // 휴대폰: 자판이 올라오면 남은 화면의 가운데로 입력하는 칸을 옮김
  (function () {
    const vv = window.visualViewport; if (!vv || !matchMedia('(pointer: coarse)').matches) return;
    const field = () => { const a = document.activeElement; return a && a.closest('#pf-form-card') && a.matches('textarea, input:not([type=file]):not([type=date]):not([type=time])') ? a : null; };
    const show = () => {
      const a = field(); if (!a) return;
      const r = a.getBoundingClientRect(), gap = Math.max(24, (vv.height - r.height) / 2); // 칸이 화면보다 크면 윗부분을 보여 줌
      window.scrollBy({ top: r.top - vv.offsetTop - gap, behavior: 'smooth' });
    };
    let timer = 0, h = vv.height;
    const later = () => { clearTimeout(timer); timer = setTimeout(show, 150); };
    document.addEventListener('focusin', () => { document.documentElement.classList.toggle('typing', !!field()); if (field()) later(); });
    document.addEventListener('focusout', () => setTimeout(() => document.documentElement.classList.toggle('typing', !!field()), 0));
    vv.addEventListener('resize', () => { if (vv.height < h - 100) later(); h = vv.height; }); // 많이 줄었으면 자판이 올라온 것
  })();

  $('pf-form-card').addEventListener('input', e => { e.target.classList.remove('carried'); touchDraft(); });
  $('log-light-unit').onchange = () => { if ($('log-light').classList.contains('carried')) { $('log-light').value = ''; touchDraft(); } }; // 이어받은 값은 다른 단위의 값이므로 비움
  // 측정값 칸을 처음 누르면 값을 모두 선택 → 바로 새 값을 칠 수 있게. 한 번 더 누르면 원하는 자리에 커서
  $('pf-form-card').querySelectorAll('input[type=number]').forEach(el => {
    let fresh = false;
    el.addEventListener('focus', () => { fresh = true; el.select(); });
    el.addEventListener('click', () => { if (fresh) el.select(); fresh = false; });
  });
  addEventListener('pagehide', () => { if (draftTimer) putDraft(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && draftTimer) putDraft(); });

  // 사진 끌어다 놓기·붙여넣기, 사진 보기 키보드
  (function () {
    const zone = $('photo-dropzone');
    ['dragenter', 'dragover'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.add('drag-over'); }));
    ['dragleave', 'dragend'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.remove('drag-over'); }));
    zone.addEventListener('drop', e => {
      e.preventDefault(); zone.classList.remove('drag-over');
      const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
      if (!files.length) { toast('이미지 파일을 끌어다 놓아 주세요.', 'error'); return; }
      handlePhotoFiles(files);
    });
    ['dragover', 'drop'].forEach(ev => window.addEventListener(ev, e => { if (!(e.target.closest && e.target.closest('#photo-dropzone'))) e.preventDefault(); }));
    document.addEventListener('paste', e => {
      if ($('pf-form-card').classList.contains('hidden')) return;
      const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter(f => /^image\//.test(f.type));
      if (files.length) { e.preventDefault(); handlePhotoFiles(files); }
    });
    document.addEventListener('keydown', e => {
      if ($('photo-viewer').classList.contains('hidden')) return;
      if (e.key === 'Escape') closePhotoViewer(); else if (e.key === 'ArrowLeft') stepPhotoViewer(-1); else if (e.key === 'ArrowRight') stepPhotoViewer(1);
    });
  })();

  showSyncInfo();

  window.Journal = { sha, showPending, count, connect, open, show, leave: leaveForm, preparePrint, buildPrint };
})();
