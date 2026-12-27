/*
 * app/library.js — 대시보드(app/index.html)에 붙는 저장 기능
 *
 * 대시보드의 화면과 계산은 그대로 두고, 아래만 바꾼다.
 *   1. 품종 1개 = 파일 1개: library/varieties/<작물_품종>.json
 *   2. 일지(재배 포트폴리오 탭)는 app/journal.js가 맡음. 여기서는 폴더와 고른 품종만 알려 줌
 *   3. 고치기 전 내용은 backup/에, 지운 것은 backup/deleted/로 (영구 삭제 없음)
 *   4. AI 초안 / 검증 완료 표시 (검증 완료 품종을 고치면 자동으로 AI 초안)
 * 의존: shared/storage.js (SF.storage), app/journal.js (Journal)
 */
(() => {
  'use strict';
  const S = SF.storage;
  const VAR_DIR = 'library/varieties';

  const written = new Map();   // 경로 → 마지막으로 쓴 내용 (바뀐 것만 저장)
  const backedUp = new Set();  // 이번 실행에서 이미 백업한 경로
  const content = new Map();   // 품종 id → 상태·이력 뺀 내용 (검증 완료 → 초안 판단용)
  let writeChain = Promise.resolve();

  const $ = id => document.getElementById(id);
  const pfEsc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // 파일 이름 규칙: 작물_품종 (띄어쓰기 붙임, 기호·밑줄 제거, 품종 없으면 '일반')
  function fileKey(crop, variety) {
    const clean = x => String(x || '').replace(/\s+/g, '').replace(/[\\/:*?"<>|()（）\[\]_]/g, '');
    return clean(crop) + '_' + (clean(variety) || '일반');
  }
  // "상추 (청치마)" → 상추_청치마
  function keyFromName(name) {
    const m = String(name || '').match(/^\s*([^()]+?)\s*(?:\((.+)\))?\s*$/);
    return m ? fileKey(m[1], m[2]) : fileKey(name, '');
  }
  const contentOf = c => { const x = Object.assign({}, c); delete x.portfolios; delete x.status; delete x.verified; return JSON.stringify(x); };

  // ------------------------------------------------------------------
  // 폴더 연결
  // ------------------------------------------------------------------
  function showGate(msg, opts) {
    const g = $('folder-gate');
    if (!msg) { g.classList.add('hidden'); return; }
    g.classList.remove('hidden');
    $('gate-msg').innerHTML = msg;
    $('gate-reconnect').classList.toggle('hidden', !(opts && opts.reconnect));
    $('gate-pick').classList.toggle('hidden', !(opts && opts.pick));
    $('gate-add').classList.toggle('hidden', !(opts && opts.add));
    $('gate-look').classList.toggle('hidden', !(opts && opts.look));
    $('gate-foot').classList.toggle('hidden', ON_WEB);
  }
  let rememberedHandle = null;
  // 웹 주소로 열면 압축을 푼 폴더가 없어도 됨: 품종은 웹에서 읽고, 일지·사진·고친 품종만 고른 폴더에 저장 (webBase)
  const ON_WEB = /^https?:$/.test(location.protocol);
  let webBase = null;          // 웹에서 읽은 품종들 (작은 폴더를 쓸 때만). 품종 id → 품종
  window.closeGate = () => showGate(null);

  window.gateReconnect = async function () {
    try {
      await S.reconnect(rememberedHandle);
      if (!ON_WEB && !(await S.isProjectRoot(rememberedHandle))) {
        const where = S.openedFrom();
        showGate(`기억된 “<b>${rememberedHandle.name}</b>” 폴더에는 앱 파일(app, library)이 없습니다.<br>“폴더 선택”으로 다시 골라 주세요.`
          + (where ? `<br><br><b class="text-emerald-700 break-all">${where.replace(/[&<>"]/g, '')}</b>` : ''), { pick: true });
        return;
      }
      await useFolder(rememberedHandle);
    }
    catch (e) { showToast(e.message, 'error'); }
  };
  window.connectLocalDirectory = async function () {
    if (!S.isSupported()) { showToast('이 브라우저는 폴더 저장을 지원하지 않습니다. PC의 Chrome·Edge나 안드로이드 휴대폰의 Chrome으로 열어 주세요.', 'error'); return; }
    try { await useFolder(await S.pickFolder({ web: ON_WEB })); }
    catch (e) {
      if (e.name === 'AbortError') return;
      if (e.code === 'not_project') { showGate(e.message, { pick: true, look: ON_WEB && appState.crops.length > 0 }); showToast('다른 폴더를 골랐습니다. 안내를 확인해 주세요.', 'error'); return; }
      showToast(e.message, 'error');
    }
  };
  window.disconnectLocalDirectory = async function () {
    await Journal.connect(null);
    localDirHandle = null;
    $('local-folder-status').textContent = '로컬 폴더 연결';
    $('local-sync-bar').classList.add('hidden');
    appState.crops = []; webBase = null;
    if (await loadPublished()) return; // 웹에서는 둘러보기로 돌아감
    showGate('폴더 연결을 해제했습니다. 다시 쓰려면 폴더를 연결해 주세요.', { pick: true });
  };
  async function useFolder(handle) {
    await Journal.connect(handle);
    localDirHandle = handle;
    written.clear(); content.clear(); backedUp.clear();
    webBase = await S.isProjectRoot(handle) ? null : {};
    const rb = $('readonly-banner'); if (rb) rb.remove();
    $('local-folder-status').textContent = `연결됨 (${handle.name})`;
    $('local-dir-name').textContent = handle.name;
    $('local-sync-bar').classList.remove('hidden');
    await syncFromLocalDirectory();
  }

  // ------------------------------------------------------------------
  // 읽기: 품종 파일들 + 일지
  // ------------------------------------------------------------------
  window.syncFromLocalDirectory = async function () {
    if (!localDirHandle) return;
    const crops = [], bad = [];
    if (webBase) { // 웹의 품종을 깔고, 폴더에 있는 품종(고친 것·직접 만든 것)으로 바꿈
      try { webBase = await fetchPublished(); }
      catch (e) { showToast('품종 자료를 받지 못했습니다. 인터넷을 확인하고 “다시 읽기”를 눌러 주세요.', 'error'); }
      const mine = new Set((await S.listNames(localDirHandle, VAR_DIR, '.json')).map(f => f.replace(/\.json$/i, ''))), { removed } = await readChanges();
      for (const [id, base] of Object.entries(webBase)) {
        if (mine.has(id) || removed.includes(id)) continue;
        const c = JSON.parse(JSON.stringify(base));
        written.set(VAR_DIR + '/' + id + '.json', JSON.stringify(stripPf(c), null, 2)); content.set(id, contentOf(c));
        crops.push(c);
      }
    }
    for (const f of await S.listNames(localDirHandle, VAR_DIR, '.json')) {
      const id = f.replace(/\.json$/i, '');
      const path = VAR_DIR + '/' + f;
      try {
        const c = await S.readJSON(localDirHandle, path);
        if (!c || typeof c.name !== 'string' || typeof c.plan !== 'object') throw new Error('대시보드 형식이 아님');
        c.id = id;
        if (c.status !== 'verified') c.status = 'draft';
        written.set(path, JSON.stringify(stripPf(c), null, 2));
        content.set(id, contentOf(c));
        crops.push(c);
      } catch (e) { bad.push(f); }
    }
    crops.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    await loadMyList();
    appState.crops = crops;
    if (!crops.some(c => c.id === appState.selectedCropId)) appState.selectedCropId = crops.length ? crops[0].id : null;
    if (bad.length) showToast('읽지 못한 파일 ' + bad.length + '개는 건너뛰었습니다: ' + bad.join(', '), 'error');
    if (!crops.length && webBase) {
      showGate('품종 자료를 아직 받지 못했습니다.<br>인터넷에 연결한 뒤 이 화면을 다시 열어 주세요.', {});
    } else if (!crops.length) {
      showGate('라이브러리가 비어 있습니다.<br>Claude 창에서 <b>/품종 작물 품종</b>으로 만든 뒤 “폴더에서 다시 읽기”를 눌러 주세요.', {});
    } else showGate(null);
    await renderAll(); await countUnsynced();
  };
  const stripPf = c => { const x = Object.assign({}, c); delete x.portfolios; return x; };

  function renderAll() {
    renderCropSelector();
    if (getCurrentCrop()) { renderVarietyView(); renderPlanView(); }
    return Journal.open(getCurrentCrop());
  }

  // ------------------------------------------------------------------
  // 저장: 바뀐 파일만, 처음 고칠 때 한 번 백업
  // ------------------------------------------------------------------
  window.saveState = function (notify = false) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ selectedCropId: appState.selectedCropId, activeTab: appState.activeTab })); } catch (e) { /* 무시 */ }
    if (!localDirHandle) return;
    writeChain = writeChain.then(writeAllToLocalDirectory).catch(e => { console.error(e); showToast('폴더에 저장하지 못했습니다: ' + e.message, 'error'); });
    if (notify) writeChain.then(() => showToast('저장되었습니다.', 'success'));
  };
  window.writeAllToLocalDirectory = async function () {
    if (!localDirHandle) return;
    let wrote = false;
    for (const c of appState.crops) {
      // 검증 완료 품종의 내용이 바뀌면 → AI 초안
      const approving = !!c._approving; delete c._approving;
      const now = contentOf(c);
      if (content.has(c.id) && content.get(c.id) !== now && c.status === 'verified' && !approving) {
        c.status = 'draft'; delete c.verified;
        showToast(`'${c.name}'의 내용이 바뀌어 “AI 초안”으로 돌아갔습니다. 확인 후 다시 승인해 주세요.`, 'info');
        if (c.id === appState.selectedCropId) renderStatus();
      }
      content.set(c.id, now);
      if (await writeIfChanged(VAR_DIR + '/' + c.id + '.json', JSON.stringify(stripPf(c), null, 2))) { await noteChange('edited', c.id); wrote = true; }
    }
    if (wrote) await countUnsynced();
  };
  async function writeIfChanged(path, text) {
    if (written.get(path) === text) return false;
    if (!backedUp.has(path)) { await S.backupFile(localDirHandle, path); backedUp.add(path); }
    await S.writeText(localDirHandle, path, text + '\n');
    written.set(path, text);
    return true;
  }

  // ------------------------------------------------------------------
  // Update: 웹 공개판에서 새 품종·바뀐 품종만 받아 폴더에 저장 (일지·사진은 건드리지 않음)
  //   library/my_changes.json = 내가 앱에서 고친 품종(edited)·보관함으로 옮긴 품종(removed)·Sync로 맞춘 때(synced)
  //   고친 품종은 물어보고 바꾸고, 보관함으로 옮긴 품종은 다시 받지 않는다. 바꾸기 전 내용은 backup/에.
  // ------------------------------------------------------------------
  const WEB_LIBRARY = 'https://super4osition.github.io/smartfarm/library/';
  const MY_CHANGES = 'library/my_changes.json';
  async function readChanges() {
    if (!(await S.exists(localDirHandle, MY_CHANGES))) return { edited: [], removed: [], synced: {} };
    const m = await S.readJSON(localDirHandle, MY_CHANGES);
    return { edited: m.edited || [], removed: m.removed || [], synced: m.synced || {} };
  }
  async function noteChange(kind, id) {
    const m = await readChanges();
    if (m[kind].includes(id)) return;
    m[kind].push(id);
    await S.writeJSON(localDirHandle, MY_CHANGES, m);
  }
  async function fetchWeb(path) {
    const get = async () => { const r = await fetch(WEB_LIBRARY + path, { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status); return r.text(); };
    return get().catch(get);   // 한 번 실패하면 다시 한 번
  }
  // 웹의 품종 전체 (library/all.json — GitHub에 올릴 때 자동으로 만들어짐). 인터넷이 없으면 sw.js가 보관해 둔 것을 줌
  async function fetchPublished() {
    const r = await fetch('../library/all.json', { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status);
    const out = {};
    for (const c of (await r.json()).varieties) if (c && c.id && typeof c.name === 'string' && c.plan && typeof c.plan === 'object') { if (c.status !== 'verified') c.status = 'draft'; out[c.id] = c; }
    return out;
  }
  // 작은 폴더의 Update: 품종은 열 때마다 웹에서 새로 읽으므로 다시 읽기만 하고, 내가 고친 품종이 웹과 다르면 물어봄
  async function updateWebBase() {
    const before = Object.assign({}, webBase);
    await writeChain; await syncFromLocalDirectory();
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const fresh = Object.keys(webBase).filter(id => !before[id]).length, changed = Object.keys(webBase).filter(id => before[id] && !same(before[id], webBase[id])).length;
    const mine = (await S.listNames(localDirHandle, VAR_DIR, '.json')).map(f => f.replace(/\.json$/i, ''));
    const edited = appState.crops.filter(c => mine.includes(c.id) && webBase[c.id] && contentOf(c) !== contentOf(webBase[c.id]));
    const got = [fresh && `새 품종 ${fresh}개`, changed && `바뀐 품종 ${changed}개`].filter(Boolean).join(', ');
    if (got) showToast(got + '를 받았습니다.', 'success'); else if (!edited.length) showToast('이미 최신입니다.', 'success');
    if (edited.length) askReplace(edited, async () => {
      for (const c of edited) await moveToDeleted(`${VAR_DIR}/${c.id}.json`);
      const m = await readChanges(); m.edited = m.edited.filter(id => !edited.some(c => c.id === id)); await S.writeJSON(localDirHandle, MY_CHANGES, m);
      await syncFromLocalDirectory();
    });
  }
  const askReplace = (list, replace) => openConfirmModal('내가 고친 품종',
    `직접 고친 품종 ${list.length}개가 웹 내용과 다릅니다: ${list.map(x => x.name).join(', ')}. 웹 내용으로 바꿀까요? (취소하면 내 내용을 그대로 두고, 바꾸면 지금 내용은 backup 폴더에 남습니다)`,
    () => replace().then(() => showToast(`${list.length}개를 웹 내용으로 바꿨습니다.`, 'success'), e => showToast('저장하지 못했습니다: ' + e.message, 'error')));
  // 저장 순서(writeChain)에 넣어 화면의 자동 저장과 겹치지 않게 한다
  function saveWeb(items, replaceEdited) {
    const job = writeChain.then(async () => {
      for (const it of items) {
        const path = VAR_DIR + '/' + it.id + '.json';
        await S.backupFile(localDirHandle, path);
        await S.writeText(localDirHandle, path, it.text);
      }
      if (replaceEdited) {
        const m = await readChanges();
        m.edited = m.edited.filter(id => !items.some(it => it.id === id));
        await S.writeJSON(localDirHandle, MY_CHANGES, m);
      }
    });
    writeChain = job.catch(() => {});
    return job.finally(() => syncFromLocalDirectory());
  }
  // ------------------------------------------------------------------
  // Sync: 내가 고친 품종(edited)만 드라이브와 맞춤 (journal.js의 Sync가 부름). 웹과 내용이 같은 품종은 올리지 않음
  //   synced[품종 id] = { u: 지난번 맞춘 때, h: 그때 내용 지문 } → 그 뒤 이 기기에서 고쳤는지, 드라이브에서 바뀌었는지 앎
  //   한쪽만 고쳤으면 그쪽, 둘 다 고쳤으면 나중 것(파일을 고친 때). 되돌리거나 보관함으로 옮기면 다른 기기에서도 웹 내용으로 돌아감
  // ------------------------------------------------------------------
  const pathOf = id => `${VAR_DIR}/${id}.json`;
  const textOf = (c, id) => { c.id = id; if (c.status !== 'verified') c.status = 'draft'; return JSON.stringify(stripPf(c), null, 2); };
  const isSource = () => S.dirAt(localDirHandle, '.git').then(() => true, () => false); // 품종을 만드는 원본 폴더
  async function myVarieties(pub) { // mine: 고친 품종, same: 고쳤지만 웹과 같아진 품종
    const m = await readChanges(), mine = {}, same = [];
    for (const id of m.edited) {
      if (!(await S.exists(localDirHandle, pathOf(id)))) continue;
      const text = textOf(await S.readJSON(localDirHandle, pathOf(id)), id);
      if (pub && pub[id] && textOf(pub[id], id) === text) { same.push(id); continue; }
      mine[id] = { text, h: await Journal.sha(text), at: (await (await S.fileAt(localDirHandle, pathOf(id))).getFile()).lastModified };
    }
    return { m, mine, same };
  }
  let unsynced = 0; // 아직 안 맞춘 품종 수 (Sync 버튼의 숫자에 더함)
  async function countUnsynced() {
    if (!ON_WEB) return;
    try {
      const { m, mine } = await myVarieties(webBase);
      unsynced = await isSource() ? 0 : Object.keys(mine).filter(id => (m.synced[id] || {}).h !== mine[id].h).length + Object.keys(m.synced).filter(id => !mine[id]).length;
    } catch (e) { console.error(e); }
    Journal.showPending();
  }
  // D: 드라이브 { list: { 이름표: 파일 }, get, put, retire }. 이름표 = 품종 id의 지문 (드라이브 표시 칸은 짧아 긴 이름이 안 들어감)
  async function syncVarieties(D) {
    const cnt = { up: 0, down: 0, gone: 0 };
    if (await isSource()) return cnt; // Update와 같은 규칙: 원본 폴더는 건드리지 않음
    await writeChain;
    const pub = await fetchPublished().catch(() => { throw new Error('품종 자료를 받지 못했습니다. 인터넷을 확인하고 다시 눌러 주세요.'); });
    const { m, mine, same } = await myVarieties(pub), base = m.synced, before = JSON.stringify(m);
    const drop = async id => { // 내 것은 보관하고 웹 내용으로
      if (!webBase && pub[id]) { await S.backupFile(localDirHandle, pathOf(id)); await S.writeText(localDirHandle, pathOf(id), textOf(pub[id], id) + '\n'); }
      else { await moveToDeleted(pathOf(id)); if (await S.exists(localDirHandle, pathOf(id))) throw new Error('품종 파일을 보관함으로 옮기지 못했습니다.'); }
      m.edited = m.edited.filter(x => x !== id); written.delete(pathOf(id)); content.delete(id);
    };
    let changed = false;
    try {
      for (const id of same) { await drop(id); changed = true; }
      const ids = {}; // 이름표 → 품종 id
      for (const id of [...Object.keys(mine), ...Object.keys(base), ...m.removed]) ids[await Journal.sha(id)] = id;
      for (const key of new Set([...Object.keys(ids), ...Object.keys(D.list)])) {
        let id = ids[key]; const x = D.list[key], my = mine[id], b = base[id];
        const put = async () => { const u = Math.max(my.at, x ? x.u + 1 : 0); await D.put(x && !x.del ? x : null, key, id, my.text, u, my.h); base[id] = { u, h: my.h }; cnt.up++; };
        if (!x) { if (my) await put(); else delete base[id]; continue; }
        const edited = my && (!b || b.h !== my.h); // 지난번 맞춘 뒤 이 기기에서 고침
        if (x.del) {
          if (edited) await put(); else { if (my) { await drop(id); changed = true; cnt.gone++; } delete base[id]; }
          continue;
        }
        if (my && my.h === x.h) { base[id] = { u: x.u, h: my.h }; continue; }
        if (!my && b && b.u === x.u) { await D.retire(x, Math.max(Date.now(), x.u + 1)); delete base[id]; cnt.gone++; continue; }
        if (!my && m.removed.includes(id)) { delete base[id]; continue; } // 보관함으로 옮긴 품종은 다시 받지 않음
        const moved = !b || b.u !== x.u; // 지난번 맞춘 뒤 드라이브에서 바뀜
        if (my && !moved) { if (edited) await put(); continue; }
        if (edited && my.at > x.u) { await put(); continue; }
        const c = await D.get(x); id = String((c && c.id) || '');
        if (!id || /[\\/:*?"<>|]|^\./.test(id) || await Journal.sha(id) !== key || typeof c.name !== 'string' || !c.plan || typeof c.plan !== 'object') throw new Error('드라이브에 읽을 수 없는 품종이 있어 멈췄습니다.');
        const text = textOf(c, id);
        await S.backupFile(localDirHandle, pathOf(id)); await S.writeText(localDirHandle, pathOf(id), text + '\n'); changed = true;
        if (!m.edited.includes(id)) m.edited.push(id);
        base[id] = { u: x.u, h: await Journal.sha(text) }; cnt.down++;
      }
    } finally { // 중간에 끊겨도 여기까지 맞춘 것은 적어 둠
      if (JSON.stringify(m) !== before) await S.writeJSON(localDirHandle, MY_CHANGES, m);
      if (changed) { backedUp.clear(); await syncFromLocalDirectory(); } else await countUnsynced();
    }
    return cnt;
  }
  // 공유: 고른 품종의 읽기 페이지(v/<품종>.html) 주소를 보낸다. 휴대폰은 공유 창, PC는 링크 복사.
  window.shareCrop = async function () {
    const c = getCurrentCrop();
    if (!c) { showToast('먼저 품종을 골라 주세요.', 'error'); return; }
    const url = WEB_LIBRARY.replace(/library\/$/, 'v/') + encodeURIComponent(c.id) + '.html';
    try {
      const r = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
      if (!r.ok) { showToast(`'${c.name}'은(는) 웹에 없는 품종이라 공유할 수 없습니다.`, 'error'); return; }
    } catch (e) { showToast('웹에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.', 'error'); return; }
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title: c.name + ' 재배 정보', url }); return; }
      catch (e) { if (e.name === 'AbortError') return; /* 공유 창이 안 열리면 링크 복사 */ }
    }
    const edited = localDirHandle && (await readChanges().catch(() => ({ edited: [] }))).edited.includes(c.id);
    try {
      await navigator.clipboard.writeText(url);
      showToast(`'${c.name}' 링크를 복사했습니다. 카카오톡이나 문자에 붙여 넣으세요.` + (edited ? ' (내가 고친 내용은 빼고 웹에 올라간 내용이 보입니다)' : ''), 'success');
    } catch (e) { window.prompt('아래 주소를 복사해 보내세요.', url); }
  };
  window.updateLibrary = async function () {
    if (!localDirHandle) { showToast('먼저 폴더를 연결해 주세요.', 'error'); return; }
    const btn = $('update-btn');
    btn.disabled = true; btn.textContent = '받는 중…';
    try {
      if (webBase) { await updateWebBase(); return; }
      // 품종을 만드는 원본 폴더(.git 있음)는 웹보다 새것일 수 있어 덮어쓰지 않는다
      if (await S.dirAt(localDirHandle, '.git').then(() => true, () => false)) {
        showToast('이 폴더는 품종을 만드는 원본 폴더라 Update가 필요 없습니다.', 'info'); return;
      }
      await writeChain;
      let ids;
      try { ids = JSON.parse(await fetchWeb('index.json')).ids.filter(id => !/[\\/:*?"<>|]/.test(id)); }
      catch (e) { showToast('웹에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.', 'error'); return; }
      const mine = await readChanges();
      const fresh = [], changed = [], edited = []; let failed = 0;
      await Promise.all(ids.map(async id => {
        let text, web;
        try {
          text = await fetchWeb('varieties/' + encodeURIComponent(id) + '.json');
          web = JSON.parse(text);
          if (typeof web.name !== 'string' || !web.plan || typeof web.plan !== 'object') throw new Error('형식');
        } catch (e) { failed++; return; }
        const path = VAR_DIR + '/' + id + '.json', item = { id, text, name: web.name };
        if (!(await S.exists(localDirHandle, path))) { if (!mine.removed.includes(id)) fresh.push(item); return; }
        const old = await S.readJSON(localDirHandle, path).catch(() => null);
        if (JSON.stringify(old) === JSON.stringify(web)) return;
        (mine.edited.includes(id) ? edited : changed).push(item);
      }));
      if (fresh.length + changed.length) await saveWeb([...fresh, ...changed]);
      const got = [fresh.length && `새 품종 ${fresh.length}개`, changed.length && `바뀐 품종 ${changed.length}개`].filter(Boolean).join(', ');
      if (got) showToast(got + '를 받았습니다.', 'success');
      if (failed) showToast(`${failed}개는 받지 못했습니다. Update를 다시 눌러 주세요.`, 'error');
      if (!got && !failed && !edited.length) showToast('이미 최신입니다.', 'success');
      if (edited.length) askReplace(edited, () => saveWeb(edited, true));
    } catch (e) { console.error(e); showToast('Update하지 못했습니다: ' + e.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = 'Update'; }
  };

  // ------------------------------------------------------------------
  // 시작
  // ------------------------------------------------------------------
  window.initApp = async function () {
    try { const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); appState.selectedCropId = s.selectedCropId || null; appState.activeTab = s.activeTab || 'tab-variety'; } catch (e) { /* 무시 */ }
    appState.crops = [];
    switchTab(appState.activeTab || 'tab-variety');
    renderCropSelector();
    const c = await S.connect();
    if ((c.state === 'unsupported' || c.state === 'none') && await loadPublished()) return;
    if (c.state === 'unsupported') { showGate('이 브라우저는 폴더 저장을 지원하지 않습니다.<br><b>Chrome 또는 Edge</b>로 열어 주세요.', {}); return; }
    if (c.state === 'granted') { await useFolder(c.handle); return; }
    const where = S.openedFrom();
    const whereHtml = where ? `<b class="text-emerald-700 break-all">${where.replace(/[&<>"]/g, '')}</b>` : '';
    if (c.state === 'prompt') {
      rememberedHandle = c.handle;
      showGate(`기억된 폴더: <b>${c.handle.name}</b><br>보안상 “다시 연결”을 한 번 눌러 주세요.`
        + (where ? `<br><br><span class="text-xs">다른 폴더라면 “폴더 선택”으로 이 폴더를 고르세요<br>${whereHtml}</span>` : ''), { reconnect: true, pick: true });
      return;
    }
    showGate(where
      ? `처음 사용합니다.<br>“폴더 선택”을 누르고 <b>지금 이 화면을 연 폴더</b>를 골라 주세요.<br><br>${whereHtml}`
      : '처음 사용합니다. <b>smartfarm 폴더</b>를 골라 주세요.', { pick: true });
  };

  // 웹 공개판: 폴더를 정하기 전에는 읽기 전용. 방문자가 화면에서 고쳐도 어디에도 저장되지 않음.
  //   폴더를 고르면 그때부터 편집·저장. 내 PC에서 파일로 열면 all.json을 읽을 수 없어 기존처럼 폴더 연결.
  async function loadPublished() {
    if (!ON_WEB) return false;
    try {
      const crops = Object.values(await fetchPublished());
      if (!crops.length) return false;
      crops.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      appState.crops = crops;
      if (!crops.some(c => c.id === appState.selectedCropId)) appState.selectedCropId = crops[0].id;
      const bar = document.createElement('div');
      bar.id = 'readonly-banner';
      bar.className = 'no-print text-center text-[12px] py-1.5 px-3 bg-amber-50 text-amber-900 border-b border-amber-200';
      bar.innerHTML = '둘러보는 중입니다 (고쳐도 저장되지 않음). ' + (S.isSupported()
        ? '일지를 쓰려면 <b>로컬 폴더 연결</b>을 눌러 주세요.'
        : '일지는 PC나 안드로이드 휴대폰의 Chrome에서 쓸 수 있습니다.');
      document.body.prepend(bar);
      showGate(null);
      renderAll();
      return true;
    } catch (e) { return false; }
  }

  // 품종 고르기: 쓰던 글이 있으면 원래 품종에 먼저 저장. 저장하지 못하면 품종을 바꾸지 않음
  window.selectCrop = async function (cropId) {
    if (cropId !== appState.selectedCropId && !await Journal.leave()) { renderCropSelector(); switchTab('tab-portfolio'); return; }
    appState.selectedCropId = cropId;
    saveState(false);
    await renderAll();
  };

  const origSwitchTab = window.switchTab;
  window.switchTab = function (tabId) {
    origSwitchTab(tabId);
    const b = $('btn-' + tabId), nav = b && b.parentElement; if (nav) nav.scrollLeft = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2; // 휴대폰에서 고른 탭이 보이게
    Journal.show();
  };

  // ------------------------------------------------------------------
  // 새 품종 등록: id = 작물_품종, 같은 이름이 있으면 그 품종으로 이동
  // ------------------------------------------------------------------
  function adoptNewCrop(before) {
    const added = appState.crops.find(c => !before.has(c));
    if (!added) return;
    const key = keyFromName(added.name);
    const dup = appState.crops.find(c => c !== added && c.id === key);
    if (dup) {
      appState.crops = appState.crops.filter(c => c !== added);
      appState.selectedCropId = dup.id;
      showToast(`'${dup.name}' 품종이 이미 있어 새로 만들지 않고 그 품종을 열었습니다.`, 'info');
    } else {
      added.id = key; added.status = 'draft'; delete added.customRecipe;
      appState.selectedCropId = key;
    }
    showGate(null);
    saveState(false);
    renderAll();
  }
  for (const fn of ['registerFromCatalog', 'createCustomCrop']) {
    const orig = window[fn];
    window[fn] = async function (...args) {
      if (!localDirHandle) { showToast('먼저 폴더를 연결해 주세요.', 'error'); return; }
      if (!await Journal.leave()) return;
      const before = new Set(appState.crops);
      orig.apply(this, args);
      adoptNewCrop(before);
    };
  }

  // ------------------------------------------------------------------
  // 라이브러리 관리 창: 전체 품종 조회 · 분류별 검색 · 내 목록 편집 · 보관함 이동
  //   내 목록 = library/my_list.json {ids:[...]} — 비어 있으면 위쪽 선택 목록에 전체 품종 표시
  // ------------------------------------------------------------------
  let myList = new Set();
  const MY_LIST = 'library/my_list.json';
  async function loadMyList() {
    myList = new Set();
    try { if (await S.exists(localDirHandle, MY_LIST)) (await S.readJSON(localDirHandle, MY_LIST)).ids.forEach(id => myList.add(id)); } catch (e) { /* 없으면 전체 */ }
  }
  async function saveMyList() { if (!localDirHandle) return; /* 웹 공개판: 이번 화면에서만 유지 */ await S.writeJSON(localDirHandle, MY_LIST, { _note: '위쪽 품종 선택 목록에 보일 품종 (비어 있으면 전체)', ids: [...myList] }); }

  window.openAddCropModal = () => openLibraryManager();
  window.openLibraryManager = function () {
    if (!appState.crops.length) { showToast('먼저 폴더를 연결해 주세요.', 'error'); return; }
    const cats = [...new Set(appState.crops.flatMap(c => c.categories || []))];
    $('lib-cat').innerHTML = '<option value="ALL">전체 대분류</option>' + ALL_CATEGORIES.map(c => `<option value="${c}">${c}${cats.includes(c) ? '' : ' (없음)'}</option>`).join('') + '<option value="NONE">미분류</option>';
    renderLibraryManager();
    const m = $('add-crop-modal'); m.classList.remove('hidden'); m.classList.add('flex');
    setTimeout(() => $('lib-q').focus(), 50);
  };
  window.renderLibraryManager = function () {
    const q = $('lib-q').value.trim().toLowerCase(), cat = $('lib-cat').value, st = $('lib-status').value, mine = $('lib-mine').value;
    const list = appState.crops.filter(c => {
      const cs = c.categories || [];
      if (cat === 'NONE' ? cs.length : (cat !== 'ALL' && !cs.includes(cat))) return false;
      if (st !== 'ALL' && (c.status === 'verified' ? 'verified' : 'draft') !== st) return false;
      if (mine === 'mine' && !myList.has(c.id)) return false;
      return !q || [c.name, c.id, ...(c.aliases || [])].join(' ').toLowerCase().includes(q);
    });
    $('lib-count').textContent = `전체 ${appState.crops.length}개 중 ${list.length}개 · 내 목록 ${myList.size ? myList.size + '개' : '없음 (위쪽 목록에 전체 표시)'}`;
    // 전체 선택: 지금 조회된 품종이 모두 내 목록이면 체크, 일부만이면 반쯤 표시
    libShown = list.map(c => c.id);
    const inMine = libShown.filter(id => myList.has(id)).length;
    const all = $('lib-all');
    all.checked = libShown.length > 0 && inMine === libShown.length;
    all.indeterminate = inMine > 0 && inMine < libShown.length;
    all.disabled = !libShown.length;
    $('lib-tbody').innerHTML = list.length ? list.map(c => {
      const ok = c.status === 'verified';
      return `<tr class="border-t border-slate-100 hover:bg-slate-50">
        <td class="py-2 px-2 text-center"><input type="checkbox" ${myList.has(c.id) ? 'checked' : ''} onchange="toggleMyList('${c.id}', this.checked)" class="w-4 h-4 rounded text-emerald-600" aria-label="내 목록"></td>
        <td class="py-2 px-2"><span class="font-semibold text-slate-900">${pfEsc(c.name)}</span><span class="block text-[11px] text-slate-400">${pfEsc(c.id)}.json</span></td>
        <td class="py-2 px-2">${(c.categories || []).map(x => `<span class="px-2 py-0.5 mr-1 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-800">${x}</span>`).join('') || '<span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-100 text-rose-700">미분류</span>'}</td>
        <td class="py-2 px-2 hidden sm:table-cell text-xs text-slate-600">${(c.purposes || []).join(', ')}</td>
        <td class="py-2 px-2">${ok ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-600 text-white">검증 완료</span>' : '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">AI 초안</span>'}</td>
        <td class="py-2 px-2 text-right whitespace-nowrap">
          <button type="button" onclick="openFromLibrary('${c.id}')" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">열기</button>
          ${localDirHandle ? `<button type="button" onclick="removeVariety('${c.id}')" class="px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-500 hover:text-rose-600 hover:bg-rose-50">보관함으로</button>` : ''}
        </td></tr>`;
    }).join('') : '<tr><td colspan="6" class="py-8 text-center text-sm text-slate-500">조건에 맞는 품종이 없습니다.</td></tr>';
  };
  let libShown = [];
  window.toggleAllMyList = async function (on) {
    libShown.forEach(id => on ? myList.add(id) : myList.delete(id));
    try { await saveMyList(); } catch (e) { showToast('내 목록을 저장하지 못했습니다: ' + e.message, 'error'); }
    renderCropSelector(); renderLibraryManager();
  };
  window.toggleMyList = async function (id, on) {
    if (on) myList.add(id); else myList.delete(id);
    try { await saveMyList(); } catch (e) { showToast('내 목록을 저장하지 못했습니다: ' + e.message, 'error'); }
    renderCropSelector(); renderLibraryManager();
  };
  window.openFromLibrary = async function (id) {
    closeAddCropModal();
    await selectCrop(id);
  };
  window.removeVariety = function (id) {
    if (!localDirHandle) { showToast('먼저 폴더를 연결해 주세요.', 'error'); return; }
    const c = appState.crops.find(x => x.id === id); if (!c) return;
    openConfirmModal('품종을 보관함으로', `'${c.name}'을(를) 라이브러리에서 빼서 backup/deleted/로 옮길까요? (영구 삭제 아님, 일지·사진은 그대로 둠)`, async () => {
      if (appState.selectedCropId === id && !await Journal.leave()) return;
      try {
        await writeChain;
        await moveToDeleted(`${VAR_DIR}/${id}.json`);
        await noteChange('removed', id); await countUnsynced();
        appState.crops = appState.crops.filter(x => x.id !== id);
        written.delete(`${VAR_DIR}/${id}.json`); content.delete(id);
        if (myList.delete(id)) await saveMyList();
        if (appState.selectedCropId === id) appState.selectedCropId = appState.crops.length ? appState.crops[0].id : null;
        saveState(false); renderAll();
        if (!appState.crops.length) showGate('라이브러리가 비어 있습니다.<br>Claude 창에서 <b>/품종 작물 품종</b>으로 만들어 주세요.', {});
        else { await openLibraryManager(); }
        showToast(`'${c.name}'을(를) 보관함(backup/deleted)으로 옮겼습니다.`, 'info');
      } catch (e) { showToast('옮기지 못했습니다: ' + e.message, 'error'); }
    });
  };

  // ------------------------------------------------------------------
  // AI 초안 / 검증 완료
  // ------------------------------------------------------------------
  function renderStatus() {
    const c = getCurrentCrop(); if (!c) return;
    const ok = c.status === 'verified';
    $('v-status-badge').innerHTML = ok
      ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-600 text-white" title="승인: ${(c.verified && c.verified.date || '').slice(0, 10)}">✔ 검증 완료</span>`
      : '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">AI 초안</span>';
    $('v-approve-btn').classList.toggle('hidden', ok);
  }
  const origRenderVariety = window.renderVarietyView;
  window.renderVarietyView = function () {
    origRenderVariety(); renderStatus();
    const c = getCurrentCrop(); if (!c) return;
    $('g-temp-days').value = (c.germination && c.germination.days) || '';
    const lt = c.tempLimit || {};
    $('v-summary-germ-temp').textContent = (lt.min != null && lt.max != null) ? `${lt.min} ~ ${lt.max}°C` : '-';
    // 3. 번식·육묘 기준: 번식 방식에 따라 칸 이름
    const prop = (c.germination && c.germination.propagation) || guessPropagation(c);
    $('g-propagation').value = prop;
    const L = PROP_LABELS[prop] || PROP_LABELS['종자'];
    ['g-l1', 'g-l2', 'g-l3', 'g-l4', 'g-l5', 'g-l6', 'g-l7'].forEach((id, i) => { $(id).textContent = L[i]; });
    if (!(c.categories || []).length) $('v-status-badge').insertAdjacentHTML('beforeend', ' <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-700">대분류 없음 — 1-1에서 선택하세요</span>');
    const miss = missingV2(c);
    if (miss.length) $('v-status-badge').insertAdjacentHTML('beforeend', ` <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200 no-print" title="${miss.join(', ')}">새 칸 ${miss.length}개 비어 있음 — Claude 창에서 /품종 ${pfEsc(c.name)} 보완</span>`);
    // v2 칸 (docs/09)
    $('v-description').value = c.description || '';
    const tr = c.traits || {};
    $('v-trait-photo').innerHTML = PHOTO_TRAITS.map(x => `<label class="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
        <input type="radio" name="trait-photo-radio" ${tr.photoperiod === x ? 'checked' : ''} onchange="updateTraitField('photoperiod', '${x}')" class="text-emerald-600 focus:ring-emerald-500"><span>${x}</span></label>`).join('');
    const lim = c.tempLimit || {};
    $('v-limit-min').value = lim.min ?? ''; $('v-limit-max').value = lim.max ?? '';
    $('v-spacing-plant').value = (c.spacing || {}).plant || ''; $('v-spacing-row').value = (c.spacing || {}).row || '';
    $('v-harvest-criteria').value = (c.harvestInfo || {}).criteria || '';
    $('p-target-yield').value = (c.plan || {}).targetYield || '';
    renderDurations(c); renderPests(c); renderGuide(c); renderRefs(c); renderManual(c);
    applyLock(c);
  };
  // 검증 완료 품종은 보기 전용. "✏️ 수정"을 눌러야 고칠 수 있음 (고치면 AI 초안으로 돌아감)
  const editUnlocked = new Set();
  function applyLock(c) {
    if (c.status !== 'verified') editUnlocked.delete(c.id);
    const locked = c.status === 'verified' && !editUnlocked.has(c.id);
    document.querySelectorAll('#tab-variety input, #tab-variety select, #tab-variety textarea, #tab-variety button').forEach(el => { if (!el.classList.contains('lock-skip')) el.disabled = locked; });
    $('tab-variety').classList.toggle('is-locked', locked);
    if (c.status === 'verified') {
      $('v-status-badge').insertAdjacentHTML('beforeend', locked
        ? ' <button type="button" onclick="unlockVariety()" class="lock-skip no-print px-2.5 py-0.5 rounded-full text-xs font-bold border border-slate-300 text-slate-700 bg-white hover:bg-slate-50">🔒 보기 전용 · ✏️ 수정</button>'
        : ' <span class="no-print px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">✏️ 수정 중 — 고치면 AI 초안으로 돌아갑니다</span>');
    }
  }
  window.unlockVariety = function () {
    const c = getCurrentCrop(); if (!c) return;
    editUnlocked.add(c.id); renderVarietyView();
  };
  // ------------------------------------------------------------------
  // 재배계획서: 토양 시비(토양 재배일 때만) · 배지 칸(배지경·수경일 때만)
  //   plan.fertilizer = { basal:{N,P,K}, top:{N,P,K}, compost, note }  (kg/10a, P=P₂O₅, K=K₂O)
  // ------------------------------------------------------------------
  const origRenderPlan = window.renderPlanView;
  window.renderPlanView = function () {
    origRenderPlan();
    const c = getCurrentCrop(); if (!c) return;
    const sys = (c.plan && c.plan.systems) || [];
    $('p-fert-card').classList.toggle('hidden', !sys.includes('토양 재배'));
    $('p-media-block').classList.toggle('hidden', !sys.some(x => /배지|수경|분무|아쿠아/.test(x)));
    const f = (c.plan && c.plan.fertilizer) || {};
    const cell = (part, k) => `<td class="py-1.5 px-1"><input value="${pfEsc(String((f[part] || {})[k] ?? ''))}" onchange="setFert('${part}.${k}', this.value)" class="w-full text-center text-sm font-bold text-slate-900 bg-white px-2 py-1 rounded border border-slate-200"></td>`;
    $('p-fert-tbody').innerHTML = [['basal', '밑거름'], ['top', '웃거름']].map(([part, n]) =>
      `<tr class="border-t border-slate-100"><td class="py-1.5 px-2 text-xs font-semibold text-slate-600">${n}</td>${cell(part, 'N')}${cell(part, 'P')}${cell(part, 'K')}</tr>`).join('');
    $('p-fert-compost').value = f.compost ?? '';
    $('p-fert-note').value = f.note || '';
  };
  window.setFert = function (path, value) {
    const c = getCurrentCrop(); if (!c) return;
    c.plan = c.plan || {}; c.plan.fertilizer = c.plan.fertilizer || {};
    const ks = path.split('.'); let o = c.plan.fertilizer;
    if (ks.length === 2) { o[ks[0]] = o[ks[0]] || {}; o = o[ks[0]]; }
    const v = String(value).trim(), n = v.replace(/,/g, '');
    o[ks[ks.length - 1]] = ks[ks.length - 1] === 'note' ? v : (n !== '' && !isNaN(Number(n)) ? Number(n) : v);
    saveState(true); renderPlanView();
  };

  // 기간 타임라인: 다섯 단계 일수 비율로 가로 막대
  function renderDurations(c) {
    const d = c.durations || {};
    $('d-note').value = d.note || '';
    const parts = [['germination', '발아', 'bg-amber-400'], ['seedling', '육묘', 'bg-amber-600'], ['transplant', '정식', 'bg-emerald-500'], ['growth', '생육', 'bg-emerald-700'], ['harvest', '수확', 'bg-rose-500']]
      .map(([k, n, col]) => [n, dnum(d[k]), col]).filter(x => x[1] > 0);
    const sum = parts.reduce((a, x) => a + x[1], 0);
    $('d-timeline').innerHTML = sum ? parts.map(([n, v, col]) => `<div class="${col} flex items-center justify-center overflow-hidden whitespace-nowrap" style="width:${(v / sum * 100).toFixed(1)}%" title="${n} ${v}일">${v / sum > 0.08 ? `${n} ${v}일` : ''}</div>`).join('') : '';
    $('d-timeline').classList.toggle('hidden', !sum);
  }

  // ------------------------------------------------------------------
  // v2 칸: 품종 특성 · 일장 반응 · 한계 온도 · 재식 밀도 · 수확 기준 · 병해충 (docs/09)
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
  function missingV2(c) {
    const g = c.guide || {}, m = [];
    if (!c.description) m.push('품종 특성');
    if (!(c.traits || {}).photoperiod) m.push('일장 반응');
    if (!c.tempLimit || c.tempLimit.min == null || c.tempLimit.max == null) m.push('생육 한계 온도');
    if (!c.spacing || !c.spacing.plant) m.push('재식 밀도');
    if (!c.harvestInfo || !c.harvestInfo.criteria) m.push('수확 기준');
    if (!(c.pests || []).length) m.push('병해충');
    if (!g.tempDay || !g.tempNight) m.push('주간·야간 온도');
    return m;
  }
  // 'a.b' 경로에 글 값 저장
  window.setVarietyValue = function (path, value) {
    const c = getCurrentCrop(); if (!c) return;
    const ks = path.split('.'); let o = c;
    ks.slice(0, -1).forEach(k => { o[k] = (o[k] && typeof o[k] === 'object') ? o[k] : {}; o = o[k]; });
    o[ks[ks.length - 1]] = String(value).trim();
    saveState(true); renderVarietyView();
  };
  window.setTempLimit = function (k, text) {
    const c = getCurrentCrop(); if (!c) return;
    const n = String(text).match(/-?\d+(\.\d+)?/);
    c.tempLimit = c.tempLimit || {}; c.tempLimit[k] = n ? Number(n[0]) : null;
    saveState(true); renderVarietyView();
  };
  const PEST_TYPES = ['병해', '해충', '생리장해'];
  const PEST_TONE = { '병해': 'bg-rose-50 text-rose-800 border-rose-200', '해충': 'bg-amber-50 text-amber-800 border-amber-200', '생리장해': 'bg-sky-50 text-sky-800 border-sky-200' };
  function renderPests(c) {
    const list = c.pests || [];
    const n = t => list.filter(p => p.type === t).length;
    $('pest-count').textContent = list.length ? `병해 ${n('병해')} · 해충 ${n('해충')} · 생리장해 ${n('생리장해')}` : '등록된 항목 없음';
    const cell = 'w-full text-xs text-slate-800 bg-white px-2 py-1 rounded border border-slate-200 focus:outline-none focus:border-rose-400 resize-y';
    const txt = (i, k, v) => `<td class="py-1.5 px-1 align-top"><textarea rows="2" onchange="setPest(${i},'${k}',this.value)" class="${cell}">${pfEsc(v || '')}</textarea></td>`;
    $('pest-tbody').innerHTML = list.length ? list.map((p, i) => `<tr class="border-t border-slate-100">
        <td class="py-1.5 px-1 align-top"><select onchange="setPest(${i},'type',this.value)" class="w-full text-xs font-bold px-1.5 py-1 rounded border ${PEST_TONE[p.type] || 'border-slate-200'}">${PEST_TYPES.map(t => `<option ${p.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
        <td class="py-1.5 px-1 align-top"><input value="${pfEsc(p.name || '')}" onchange="setPest(${i},'name',this.value)" class="w-full text-sm font-bold text-slate-900 bg-white px-2 py-1 rounded border border-slate-200"></td>
        <td class="py-1.5 px-1 align-top">${stagesOf(c).map(([k, sn]) => `<label class="flex items-center gap-1 text-[11px] text-slate-700 cursor-pointer"><input type="checkbox" ${(p.stages || []).includes(k) ? 'checked' : ''} onchange="setPestStage(${i},'${k}',this.checked)" class="w-3.5 h-3.5 rounded text-rose-600">${sn}</label>`).join('')}</td>
        ${txt(i, 'condition', p.condition)}${txt(i, 'symptom', p.symptom)}${txt(i, 'prevention', p.prevention)}${txt(i, 'control', p.control)}
        <td class="py-1.5 px-1 align-top text-center no-print"><button type="button" onclick="removePest(${i})" class="w-7 h-7 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50" aria-label="삭제">✕</button></td>
      </tr>`).join('') : '<tr><td colspan="8" class="py-6 text-center text-sm text-slate-500">등록된 병해충이 없습니다. Claude 창에서 <b>/품종 … 보완</b>으로 채우거나 “＋ 병해충 추가”를 누르세요.</td></tr>';
  }
  window.setPest = function (i, k, v) {
    const c = getCurrentCrop(); if (!c || !c.pests || !c.pests[i]) return;
    c.pests[i][k] = String(v).trim(); saveState(true); renderPests(c);
  };
  window.setPestStage = function (i, k, on) {
    const c = getCurrentCrop(); if (!c || !c.pests || !c.pests[i]) return;
    const st = new Set(c.pests[i].stages || []); on ? st.add(k) : st.delete(k);
    c.pests[i].stages = STAGES.map(x => x[0]).filter(x => st.has(x)); saveState(true);
  };
  window.addPest = function () {
    const c = getCurrentCrop(); if (!c) return;
    c.pests = c.pests || [];
    c.pests.push({ type: '병해', name: '', stages: [], condition: '', symptom: '', prevention: '', control: '' });
    saveState(false); renderPests(c);
  };
  window.removePest = function (i) {
    const c = getCurrentCrop(); if (!c || !c.pests || !c.pests[i]) return;
    openConfirmModal('병해충 항목 삭제', `'${c.pests[i].name || '이름 없음'}' 줄을 지울까요? (파일은 처음 고칠 때 backup/에 백업됨)`, () => {
      c.pests.splice(i, 1); saveState(true); renderPests(c);
    });
  };

  // ------------------------------------------------------------------
  // 재배 핵심 지표 카드 (guide) — 생애 주기 3단계, 숫자 범위만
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
            <input value="${fmtR(row[k])}" onchange="setGuide('${m}','${k}',this.value)" class="min-w-0 flex-1 text-right ${m === 'lux' ? 'text-base' : 'text-lg'} font-bold text-slate-900 bg-transparent focus:bg-slate-50 rounded px-1 focus:outline-none"></div>`).join('')}
        </div><div class="h-1.5 ${bar}"></div></div>`;
    }).join('');
  }
  window.setGuide = function (m, k, text) {
    const c = getCurrentCrop(); if (!c) return;
    c.guide = c.guide || {}; c.guide[m] = c.guide[m] || {};
    const nums = String(text).replace(/,/g, '').match(/-?\d+(\.\d+)?/g);
    c.guide[m][k] = nums ? [Number(nums[0]), Number(nums[1] ?? nums[0])] : null;
    saveState(true); renderGuide(c);
  };
  function renderRefs(c) {
    const refs = c.references || [];
    $('refs-meta').textContent = `${c.name} · 작성 기준일 ${c.writtenDate || '-'}`;
    $('refs-list').innerHTML = refs.length ? refs.map((r, i) => `<li class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-sm"><span class="text-slate-400 mr-2">${i + 1}.</span>${r.url ? `<a href="${r.url}" target="_blank" rel="noopener" class="text-emerald-700 font-semibold hover:underline">${pfEsc(r.title)} ↗</a>` : pfEsc(r.title)}</li>`).join('')
      : `<li class="text-sm text-slate-500">등록된 참고 자료가 없습니다.${c.source ? ' (이전 출처 기록: ' + pfEsc(c.source) + ')' : ''}</li>`;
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
  const mOff = t => `<span class="text-sm font-semibold text-slate-600">${pfEsc(t)}</span>`;
  function mLight(L) {
    if (L == null) return null;
    if (L === 'off') return mOff('켜지 않음');
    const unit = L.unit === 'lux' ? ' lux' : ' µmol';
    const hrs = L.hours ? L.hours.replace('-', '~') : '';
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
    return `${pfEsc(t)}<small class="block text-xs font-normal text-slate-500">1시간마다 ${n.minutes_each}분 켜기${n.lux ? ', ' + n.lux + ' lux' : ''}</small>`;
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
  function renderManual(c) {
    const root = $('manual-root'); if (!root) return;
    const m = c.manual;
    if (!m || !(m.stages || []).length) {
      root.innerHTML = `<div class="bg-white rounded-2xl p-6 border border-slate-200 card-shadow text-sm text-slate-500"><span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700">재배 매뉴얼</span>
        <p class="mt-3">${pfEsc(c.name)}은(는) 아직 재배 매뉴얼이 없습니다.</p></div>`;
      return;
    }
    const st = m.stages; let i = manualStage[c.id] ?? 0; if (i >= st.length) i = 0;
    const s = st[i]; const water = s.water || m.water;
    const card = 'bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 card-shadow';
    const row = (label, html) => `<tr class="border-b border-slate-100"><td class="py-2.5 pr-3 w-36 font-bold text-slate-800 align-top">${label}</td>${html ? `<td class="py-2.5 text-[15px] font-bold text-emerald-800">${html}</td>` : '<td class="py-2.5 text-sm font-semibold text-slate-400">자료 없음</td>'}</tr>`;
    root.innerHTML = `
      <div class="${card}"><span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">재배 매뉴얼</span>
        <h2 class="text-lg sm:text-xl font-bold text-slate-900 mt-1">${pfEsc(c.name)} 키우기 — 핵심</h2>
        <p class="text-xs text-slate-500 mt-0.5">기준: ${pfEsc(m.basis || '-')} · 목표: ${pfEsc(m.goal || '-')}</p>
        <ul class="mt-3 space-y-1.5 list-disc pl-5 text-sm text-slate-700">${(m.summary || []).map(x => `<li><b class="text-slate-900">${pfEsc(x.title)}</b> ${pfEsc(x.text)}</li>`).join('')}</ul></div>
      <div class="${card}"><h3 class="font-bold text-slate-900">단계 <span class="text-xs font-normal text-slate-500">— 누르면 그 단계의 값이 아래에 나옵니다</span></h3>
        <div class="mt-3 flex gap-2 overflow-x-auto">${st.map((t, j) => `<button onclick="pickManualStage(${j})" class="lock-skip flex-1 min-w-[150px] text-left rounded-xl px-3 py-2.5 border ${j === i ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-emerald-50 border-emerald-100 text-slate-800 hover:bg-emerald-100'}"><b class="block text-sm">${j + 1}. ${pfEsc(t.name)}${t.year ? ` <span class="font-normal opacity-80">(${t.year}년째)</span>` : ''}</b><span class="block text-xs opacity-80 mt-0.5">${pfEsc(t.when_start || '')}</span></button>`).join('')}</div></div>
      <div class="${card}"><h3 class="font-bold text-slate-900">${i + 1}. ${pfEsc(s.name)}${s.year ? ` (${s.year}년째)` : ''} — 맞출 값</h3>
        <table class="w-full mt-2 text-sm">
          ${row('낮 온도', mVal(s.day_temp_c, '℃'))}${row('밤 온도', mVal(s.night_temp_c, '℃'))}${row('습도', mVal(s.humidity_pct, '%'))}
          ${row('빛', mLight(s.light))}${row('탄산가스', mCo2(s.co2_ppm))}${s.night_light !== undefined ? row('밤 전등', mNight(s.night_light)) : ''}
          ${s.ec !== undefined ? row('양액 농도 (EC)', mVal(s.ec, '')) : ''}${s.ph !== undefined ? row('양액 산도 (pH)', mVal(s.ph, '')) : ''}
          ${row('물 주기', water === 'off' ? mOff('주지 않음') : water ? pfEsc(water.text || '') : null)}
        </table>
        <div class="mt-3 rounded-xl bg-slate-100 p-3 text-sm text-slate-700 space-y-0.5">
          <div><b>얼마나:</b> ${pfEsc(s.expected_days || '자료 없음')}</div>
          <div><b>다음 단계로 넘어가는 때:</b> ${pfEsc(s.next_when || '-')}</div>
          <div><b>넘어갈 때 바꾸는 법:</b> ${pfEsc(s.how_change || '-')}</div></div>
        <div class="mt-3 text-xs text-slate-500">📚 근거<br>${(s.src || []).map(x => '· ' + pfEsc(x)).join('<br>')}${water && water !== 'off' && water.src ? '<br>· 물 주기: ' + pfEsc(water.src) : ''}</div></div>
      ${(m.alarms || []).length ? `<div class="${card}"><h3 class="font-bold text-slate-900">⚠️ 위험 알림 <span class="text-xs font-normal text-slate-500">— 모든 단계 공통</span></h3>
        <table class="w-full mt-2 text-sm">${m.alarms.map(a => `<tr class="border-b border-slate-100"><td class="py-2 font-bold">${pfEsc(a.if)}</td><td class="py-2"><span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 whitespace-nowrap">위험</span></td><td class="py-2">${pfEsc(a.do)}</td></tr>`).join('')}</table></div>` : ''}
      <div class="text-right pt-2"><button onclick="downloadManualJson()" class="lock-skip px-4 py-2 rounded-lg border border-emerald-600 text-emerald-700 font-bold text-sm bg-white hover:bg-emerald-50">⬇ AI용 JSON 코드 내려받기</button></div>`;
  }
  const origSelectorRender = window.renderCropSelector;
  window.renderCropSelector = function () {
    origSelectorRender();
    const sel = $('crop-selector'); if (!sel) return;
    // 표시 체계: 작물 (품종) [대분류] · 상태
    [...sel.options].forEach(o => {
      const c = appState.crops.find(x => x.id === o.value); if (!c) return;
      const posts = Journal.count(c.id);
      if (myList.size && !myList.has(c.id) && c.id !== appState.selectedCropId && !posts) { o.remove(); return; }
      const cats = (c.categories || []).join('·') || '미분류';
      o.textContent = c.name + (posts ? ` · 일지 ${posts}` : '') + ` [${cats}]` + (c.status !== 'verified' ? '  · AI 초안' : '');
    });
    // 일지가 있는 품종을 맨 위에 모음 (휴대폰에서 바로 찾게)
    const mine = [...sel.options].filter(o => Journal.count(o.value));
    if (mine.length) { const g = document.createElement('optgroup'), v = sel.value; g.label = '일지가 있는 품종'; g.append(...mine); sel.prepend(g); sel.value = v; }
  };
  window.approveCurrentCrop = function () {
    const c = getCurrentCrop(); if (!c) return;
    openConfirmModal('검증 완료로 승인', `'${c.name}'의 품종 정보서·재배계획서 내용을 확인했고, 검증 완료로 승인할까요?`, () => {
      c.status = 'verified'; c.verified = { date: S.localIso() }; c._approving = true;
      saveState(false); renderStatus(); renderCropSelector();
      showToast('검증 완료로 승인했습니다.', 'success');
    });
    const ok = $('confirm-ok'); ok.textContent = '승인'; ok.className = 'px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition';
  };
  // 확인 창: 원본은 창을 닫으면서 실행할 동작을 먼저 지워 버려 "확인"이 동작하지 않던 문제 수정
  window.openConfirmModal = function (title, message, onConfirm) {
    $('confirm-title').textContent = title;
    $('confirm-message').textContent = message;
    const modal = $('confirm-modal'); modal.classList.remove('hidden'); modal.classList.add('flex');
    $('confirm-ok').onclick = () => { closeConfirmModal(); if (typeof onConfirm === 'function') onConfirm(); };
    $('confirm-cancel').onclick = closeConfirmModal;
  };
  const origClose = window.closeConfirmModal;
  window.closeConfirmModal = function () { origClose(); const ok = $('confirm-ok'); ok.textContent = '확인'; ok.className = 'px-4 py-2 rounded-xl text-sm font-semibold bg-rose-600 text-white hover:bg-rose-700 transition'; };

  // ------------------------------------------------------------------
  // 포트폴리오 생육 단계 목록: 품종의 번식 방식(대분류)에 맞게
  // ------------------------------------------------------------------
  const PF_STAGES = {
    '종자': ['파종·발아기', '육묘기', '정식·활착기', '생육기', '수확기'],
    '영양번식': ['번식·발근기', '육묘기', '정식·활착기', '생육·개화기', '수확기'],
    '접목묘': ['휴면·전정기', '눈 트기·전엽기', '개화·수정기', '적과·과실 비대기', '착색·수확기', '수확 후 관리기'],
    '종균': ['접종기', '균사 배양기', '발이 유도기', '자실체 생육기', '수확기'],
    '포자': ['포자·조각 뿌리기', '자리 잡기', '덮여 퍼지기', '수확기']
  };
  const PF_COMMON = '병해충 방제 및 환경 점검';
  function pfStageList(c) {
    const prop = (c.germination && c.germination.propagation) || guessPropagation(c);
    const list = [...(PF_STAGES[prop] || PF_STAGES['종자']), PF_COMMON];
    return list;
  }
  // 게시글의 생육 단계 이름 → 품종 지표 단계(germ·grow·harvest). 공통 점검 글·수확 후 관리는 범위 없음
  function phaseOfStage(st) {
    if (!st || st === PF_COMMON || /수확 후/.test(st)) return null;
    if (/수확/.test(st)) return 'harvest';
    if (/발아|육묘|번식|접종|균사|포자|자리 잡기|휴면|눈 트기/.test(st)) return 'germ';
    return 'grow';
  }

  async function moveToDeleted(path) {
    try {
      if (!(await S.exists(localDirHandle, path))) return;
      const dest = 'backup/deleted/' + path.replace(/\.([^./]+)$/, '__' + S.fileStamp() + '.$1');
      await S.moveFile(localDirHandle, path, dest);
    } catch (e) { console.error('보관함 이동 실패', path, e); }
  }


  // ------------------------------------------------------------------
  // 배양액: 품종 파일 안의 레시피(plan.nutrient)를 읽어 용량·배율 변화만 계산
  //   plan.nutrient = { source, ec, targets: {NO3,NH4,P,K,Ca,Mg,S (mM), Fe,Cu,B,Mn,Zn,Mo (μM)} }
  //                 또는 { none: true, note: '해당 없음 (토양 재배)' }
  //   계산 공식(computeNutri)은 기존 대시보드 것을 그대로 쓴다.
  // ------------------------------------------------------------------
  const recipeOf = crop => (crop && crop.plan && crop.plan.nutrient) || null;
  window.renderNutrientCalculator = function (crop) {
    const volume = Math.max(1, parseFloat(crop.plan && crop.plan.tankVolume) || 1000);
    $('tank-volume-input').value = volume;
    $('tank-volume-slider').value = Math.min(5000, Math.max(50, volume));
    $('nutri-dil').value = (crop.plan && crop.plan.nDil) || 100;
    $('measured-ec').value = (crop.plan && crop.plan.measuredEc) || '';
    $('measured-ph').value = (crop.plan && crop.plan.measuredPh) || '';
    nutriRenderOut(crop);
  };
  window.nutriRenderOut = function (crop) {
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
      clear(note + ' 필요하면 Claude 창에서 “/품종 ' + crop.name.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim() + ' 배양액 추가”로 넣을 수 있습니다.');
      return;
    }
    const T = Object.assign({ EC: r.ec }, r.targets);
    const D = Math.max(1, parseFloat(crop.plan.nDil) || 100), V = Math.max(1, parseFloat(crop.plan.tankVolume) || 1000);
    const R = computeNutri(T, D, V);
    const general = /일반\)/.test(r.source || '');
    $('nutri-source').textContent = r.source || '(출처 없음)';
    badge.textContent = general ? '대표 레시피 (일반)' : '품종 레시피';
    badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold ' + (general ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800');
    $('nutri-ec').textContent = `레시피 EC ${nutriFmt(parseFloat(T.EC), 2)} dS/m`;
    $('tank-ratio-display').textContent = `원액 ${nutriFmt(V, 0)}L씩(A·B 각각) 만들기 → 물 100L마다 A·B 각 ${Number((100 / D).toFixed(2)).toLocaleString('ko-KR')}L씩 넣기 · 최대 ${nutriFmt(V * D, 0)}L까지 사용`;
    const th = 'px-2 py-1.5 text-center text-[11px] font-bold text-slate-500 border-b border-slate-200';
    const inp = k => `<input type="number" step="any" value="${T[k] ?? ''}" onchange="nutriSetTarget('${k}', this.value)" class="w-16 px-1 py-1 text-center text-sm rounded border border-slate-200 bg-sky-50">`;
    const tb = (title, keys, unit, calc) => `<table class="w-full mb-3"><thead><tr><th class="${th} text-left">${title}</th>${keys.map(k => `<th class="${th}">${k[1]}</th>`).join('')}</tr></thead><tbody>
      <tr><td class="px-2 py-1.5 text-xs font-semibold text-slate-600">설정농도 (${unit})</td>${keys.map(k => `<td class="px-1 text-center">${inp(k[0])}</td>`).join('')}</tr>
      ${calc ? `<tr><td class="px-2 py-1.5 text-xs font-semibold text-slate-600">시비농도 (${unit})</td>${keys.map(k => `<td class="px-1 py-1 text-center text-sm font-bold bg-yellow-200 text-slate-900">${nutriFmt(R.done[k[0]], 2)}</td>`).join('')}</tr>` : ''}</tbody></table>`;
    $('nutri-targets').innerHTML = tb('다량원소', NUTRI_MACRO, 'mM', true) + tb('미량원소', NUTRI_MICRO, 'μM', false);
    const rows = (list, color) => list.length ? list.map(([nm, f, amt, u]) => `<tr class="border-t border-slate-100"><td class="py-2 px-3"><span class="block font-medium text-slate-800">${nm}</span><span class="block text-[11px] text-slate-400">${f}</span></td><td class="py-2 px-3 text-right font-bold ${color} whitespace-nowrap">${nutriFmt(amt, u === 'g' ? 1 : 2)} ${u}</td></tr>`).join('') : '<tr><td class="py-3 px-3 text-xs text-slate-400">해당 없음</td></tr>';
    $('tank-a-tbody').innerHTML = rows(R.A, 'text-rose-700');
    $('tank-b-tbody').innerHTML = rows(R.B, 'text-blue-700');
    $('tank-c-tbody').innerHTML = rows(R.C, 'text-amber-700');
    const ecHint = nutriEcGap(crop);
    $('nutri-warn').innerHTML = (ecHint ? `<div class="text-xs p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-sky-900 flex flex-wrap items-center gap-2">
        <span>💧 이 레시피는 기본 농도(EC ${nutriFmt(ecHint.ec, 2)})입니다. 재배 핵심 지표의 생육기 목표는 EC ${ecHint.lo}~${ecHint.hi} dS/m이므로, 그대로 타면 ${ecHint.ec < ecHint.lo ? '묽습니다' : '진합니다'}.</span>
        <button onclick="nutriMatchGuideEc()" class="no-print px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700">목표 EC ${ecHint.mid}에 맞추기 (모든 성분 ×${nutriFmt(ecHint.k, 2)})</button></div>` : '')
      + R.warns.map(w => `<p class="text-xs p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">⚠️ ${w}</p>`).join('');
  };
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
  // 버튼: 모든 성분 농도를 같은 배율로 올리고(내리고) 레시피 EC를 목표값으로 = 품종 기본 데이터 고치기
  window.nutriMatchGuideEc = function () {
    const crop = getCurrentCrop(); const gap = nutriEcGap(crop); if (!gap) return;
    openConfirmModal('목표 EC에 맞추기', `모든 성분 농도를 ${nutriFmt(gap.k, 2)}배로 바꾸고 레시피 EC를 ${gap.mid}로 저장합니다. 성분 비율은 그대로입니다.`, () => {
      const r = recipeOf(crop);
      Object.keys(r.targets).forEach(k => { r.targets[k] = Math.round(r.targets[k] * gap.k * 100) / 100; });
      r.ec = gap.mid;
      if (!/목표 EC에 맞춤/.test(r.source || '')) r.source = (r.source || '') + ` · 목표 EC ${gap.mid}에 맞춤(×${nutriFmt(gap.k, 2)})`;
      saveState(true); nutriRenderOut(crop);
    });
  };
  // 목표 농도 고치기 = 품종 기본 데이터 고치기
  window.nutriSetTarget = function (k, v) {
    const crop = getCurrentCrop(); const r = recipeOf(crop); if (!r || !r.targets) return;
    const x = parseFloat(v);
    if (k === 'EC') r.ec = Number.isFinite(x) ? x : 0; else r.targets[k] = Number.isFinite(x) ? x : 0;
    saveState(true); nutriRenderOut(crop);
  };

  // ------------------------------------------------------------------
  // 인쇄 준비: 입력칸을 글자로 바꾸고(잘림 방지), 포트폴리오는 전체 게시글을 펼쳐서 인쇄
  // ------------------------------------------------------------------
  function preparePrint() {
    cleanupPrint();
    const cur = getCurrentCrop();
    if (cur) $('print-crop-title').textContent = `대상 품종: ${cur.name} [${(cur.categories || []).join('·')}]`;
    // 인쇄 범위: 포트폴리오 탭에서 인쇄 → 게시판에서 조회한 글만 / 그 밖의 탭 → 품종 정보서 + 재배계획서 (참고 자료는 인쇄 안 함)
    const pfMode = appState.activeTab === 'tab-portfolio';
    document.body.classList.add(pfMode ? 'print-pf' : 'print-docs');
    // PDF로 저장할 때 파일 이름 = 문서 제목 → 작물_품종_대분류 (예: 딸기_설향_과채류, 포트폴리오는 끝에 _재배포트폴리오)
    if (cur) {
      printTitleBackup = document.title;
      document.title = [cur.id, ...(cur.categories || []), ...(pfMode ? ['재배포트폴리오'] : [])].join('_').replace(/[\\/:*?"<>|]/g, '');
    }
    $('print-date').textContent = `출력일: ${new Date().toLocaleDateString('ko-KR')}`;
    document.querySelectorAll('main input, main select, main textarea').forEach(el => {
      const t = (el.type || '').toLowerCase();
      if (['checkbox', 'radio', 'range', 'file', 'hidden', 'button'].includes(t) || el.closest('.no-print')) return;
      let v = el.tagName === 'SELECT' ? (el.selectedOptions[0] ? el.selectedOptions[0].textContent : '') : el.value;
      v = String(v || '').trim();
      if (!v && /etc-text$/.test(el.id)) { el.classList.add('pv-src'); return; } // 비어 있는 '기타' 칸은 인쇄하지 않음
      const span = document.createElement('span');
      span.className = 'print-value' + (el.closest('td') || el.closest('#guide-cards') || el.parentElement.tagName === 'SPAN' ? ' inline' : '');
      // 계기판 범위 값은 '~' 뒤에서만 줄바꿈 (예: 20,000~ / 40,000)
      span.textContent = v ? (el.closest('#guide-cards') ? v.replace('~', '~​') : v) : '—';
      el.classList.add('pv-src'); el.after(span);
    });
    if (pfMode && !printReady) Journal.buildPrint(); // Ctrl+P로 바로 연 경우
    printReady = false;
  }
  let printTitleBackup = null, printReady = false;
  window.prepareAndPrint = async function () {
    if (appState.activeTab === 'tab-portfolio') { if (!await Journal.preparePrint()) return; printReady = true; }
    window.print();
  };
  function cleanupPrint() {
    if (printTitleBackup !== null) { document.title = printTitleBackup; printTitleBackup = null; }
    document.body.classList.remove('print-pf', 'print-docs');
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

  window.SFLibrary = { syncVarieties, unsynced: () => unsynced, fileKey, keyFromName, stagesFor: pfStageList, phaseOf: phaseOfStage }; // 시험, journal.js에서 씀
})();
