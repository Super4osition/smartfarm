/*
 * shared/storage.js — 프로젝트 폴더 읽기·쓰기·백업·목차(index.json) 갱신
 *
 * 관리자 도구와 사용 앱이 함께 쓴다. 브라우저 폴더 읽기·쓰기(File System Access API)를 사용한다.
 * (0단계 시험 결과: Chrome에서 file://로 열어도 작동. 다시 열면 "다시 연결" 한 번 클릭 필요)
 *
 * 데이터 보호 규칙 (CLAUDE.md 5번, docs/02)
 *   - 파일을 덮어쓰기 전에 항상 backup/에 이전 내용을 복사한다.
 *   - 삭제는 하지 않고 backup/deleted/로 옮긴다.
 *   - 상태(status)는 이 파일이 정한다: 승인(approval) 없이 저장하면 항상 draft.
 *     verified 레코드의 내용을 바꾸면 자동으로 draft로 돌아간다.
 *
 * 함수는 모두 "root"(폴더 핸들)를 첫 인자로 받는다. 실제 프로젝트 폴더 대신
 * 시험용 폴더(예: tests/_sandbox)를 root로 넘기면 같은 동작을 안전하게 시험할 수 있다.
 */
(function (global) {
  'use strict';

  const V = (typeof module !== 'undefined' && module.exports && typeof require === 'function')
    ? require('./validate.js')
    : (global.SF && global.SF.validate);

  const PATHS = {
    varieties: 'library/varieties',
    index: 'library/index.json',
    schema: 'schema/variety.schema.json',
    backup: 'backup',
    deleted: 'backup/deleted',
    cycles: 'journal/cycles',
    photos: 'journal/photos'
  };
  const DB_NAME = 'smartfarm';
  const DB_KEY = 'project-root';

  // ---------- 시간 ----------
  function pad(n) { return String(n).padStart(2, '0'); }
  function localIso(d) {
    d = d || new Date();
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
      sign + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
  }
  // 파일 이름용 (Windows에서 쓸 수 없는 ':' 제외). 같은 초에 여러 번 저장해도 겹치지 않게 밀리초 포함.
  function fileStamp(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' +
      pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '-' + String(d.getMilliseconds()).padStart(3, '0');
  }

  // ---------- 오류 ----------
  function storageError(code, message, extra) {
    const e = new Error(message);
    e.code = code;
    if (extra) Object.assign(e, extra);
    return e;
  }
  const isNotFound = e => e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError' || e.code === 'not_found');

  // ---------- 경로 도구 ----------
  function parts(path) { return String(path).split('/').filter(Boolean); }

  async function dirAt(root, path, create) {
    let dir = root;
    for (const p of parts(path)) dir = await dir.getDirectoryHandle(p, { create: !!create });
    return dir;
  }
  async function fileAt(root, path, create) {
    const ps = parts(path);
    const name = ps.pop();
    const dir = await dirAt(root, ps.join('/'), create);
    return dir.getFileHandle(name, { create: !!create });
  }
  async function exists(root, path) {
    try { await fileAt(root, path, false); return true; } catch (e) {
      if (isNotFound(e)) return false;
      throw e;
    }
  }
  async function readText(root, path) {
    const fh = await fileAt(root, path, false);
    return (await fh.getFile()).text();
  }
  async function readJSON(root, path) {
    const text = await readText(root, path);
    try { return JSON.parse(text.replace(/^﻿/, '')); } catch (e) {
      throw storageError('bad_json', path + ' 파일이 JSON 형식이 아닙니다: ' + e.message);
    }
  }
  async function writeData(root, path, data) {
    const fh = await fileAt(root, path, true);
    const w = await fh.createWritable();
    await w.write(data);
    await w.close();
    return fh;
  }
  const writeText = writeData;
  async function writeJSON(root, path, obj) {
    return writeData(root, path, JSON.stringify(obj, null, 2) + '\n');
  }
  async function listNames(root, dirPath, ext) {
    let dir;
    try { dir = await dirAt(root, dirPath, false); } catch (e) { if (isNotFound(e)) return []; throw e; }
    const out = [];
    for await (const [name, h] of dir.entries()) {
      if (h.kind !== 'file') continue;
      if (ext && !name.toLowerCase().endsWith(ext)) continue;
      out.push(name);
    }
    return out.sort();
  }

  // 파일 옮기기. 브라우저 기본 move()가 되면 쓰고, 안 되면 복사 후 원본 삭제.
  async function moveFile(root, fromPath, toPath) {
    const src = await fileAt(root, fromPath, false);
    const tp = parts(toPath);
    const newName = tp.pop();
    const destDir = await dirAt(root, tp.join('/'), true);
    if (await exists(root, toPath)) throw storageError('exists', '옮길 위치에 같은 이름의 파일이 이미 있습니다: ' + toPath);
    let moved = false;
    if (typeof src.move === 'function') {
      try { await src.move(destDir, newName); moved = true; } catch (e) { moved = false; }
    }
    if (!moved) {
      const blob = await src.getFile();
      await writeData(root, toPath, blob);
      const fp = parts(fromPath);
      const fname = fp.pop();
      const fromDir = await dirAt(root, fp.join('/'), false);
      await fromDir.removeEntry(fname);
    }
    if (!(await exists(root, toPath))) throw storageError('move_failed', '파일을 옮기지 못했습니다: ' + fromPath);
    return toPath;
  }

  // 덮어쓰기 전 백업: backup/<원래 경로(확장자 뺀)>/<시각>.json
  async function backupFile(root, path) {
    if (!(await exists(root, path))) return null;
    const fh = await fileAt(root, path, false);
    const blob = await fh.getFile();
    const ext = (path.match(/\.[^./]+$/) || [''])[0];
    const dest = PATHS.backup + '/' + path.replace(/\.[^./]+$/, '') + '/' + fileStamp() + ext;
    await writeData(root, dest, blob);
    return dest;
  }
  // 백업 후 JSON 쓰기 (일지 등에서 사용)
  async function writeJSONWithBackup(root, path, obj) {
    const backup = await backupFile(root, path);
    await writeJSON(root, path, obj);
    return { path, backup };
  }

  // ---------- 비교 도구 ----------
  function stableStringify(v) {
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
    return JSON.stringify(v);
  }
  // 상태·승인·이력을 뺀 "내용"만 비교
  function contentOf(rec) {
    const c = JSON.parse(JSON.stringify(rec));
    delete c.status; delete c.verified; delete c.history;
    return stableStringify(c);
  }

  // ---------- 품종 라이브러리 ----------
  function varietyPath(id) { return PATHS.varieties + '/' + id + '.json'; }

  async function loadSchema(projectRoot) {
    return readJSON(projectRoot, PATHS.schema);
  }

  async function readVariety(root, id) {
    return readJSON(root, varietyPath(id));
  }

  // 전체 품종 읽기. 형식이 틀린 파일은 건너뛰고 failed에 담는다 (앱이 멈추지 않게).
  async function listVarieties(root, opts) {
    const schema = opts && opts.schema;
    const records = [], failed = [];
    for (const file of await listNames(root, PATHS.varieties, '.json')) {
      try {
        const rec = await readJSON(root, PATHS.varieties + '/' + file);
        const validation = schema ? V.validateVariety(rec, { schema, filename: file }) : null;
        if (validation && !validation.ok) {
          failed.push({ file, reason: validation.errors.length + '개 오류: ' + validation.errors.slice(0, 3).map(x => x.label + ' — ' + x.message).join(' / '), validation });
        } else {
          records.push({ file, record: rec, validation });
        }
      } catch (e) {
        failed.push({ file, reason: e.message || String(e) });
      }
    }
    return { records, failed };
  }

  // library/index.json 자동 생성 (직접 고치지 않는 파일)
  async function rebuildIndex(root, opts) {
    const { records, failed } = await listVarieties(root, opts);
    const items = records.map(({ file, record: r }) => {
      const hist = Array.isArray(r.history) ? r.history : [];
      return {
        id: r.id,
        file: PATHS.varieties + '/' + file,
        crop: r.name && r.name.crop,
        variety: r.name && r.name.variety,
        aliases: (r.name && r.name.aliases) || [],
        categories: (r.classification && r.classification.categories) || [],
        purposes: (r.classification && r.classification.purposes) || [],
        status: r.status,
        total_days: (r.durations && r.durations.total_days) ?? null,
        has_variants: Array.isArray(r.variants) && r.variants.length > 0,
        updated: hist.length ? hist[hist.length - 1].date : null
      };
    }).sort((a, b) => (a.crop + a.variety).localeCompare(b.crop + b.variety, 'ko'));
    const index = {
      _note: '자동 생성 파일입니다. 직접 고치지 마세요. 관리자 도구가 저장할 때마다 다시 만듭니다.',
      generated_at: localIso(),
      schema_version: '1.0',
      count: items.length,
      count_verified: items.filter(x => x.status === 'verified').length,
      count_draft: items.filter(x => x.status === 'draft').length,
      items,
      unreadable: failed.map(f => ({ file: PATHS.varieties + '/' + f.file, reason: f.reason }))
    };
    await writeJSON(root, PATHS.index, index);
    return index;
  }

  /*
   * 품종 저장.
   *   opts.schema   (필수) 형식 규칙
   *   opts.approval (선택) { approved_by, checklist: {항목: true...}, note } — 있으면 verified로 승인
   *   opts.by, opts.note (선택) 이력에 남길 작업자·메모
   * 결과: { record, path, backup, validation, reverted, unchanged, index }
   * 오류가 있으면 저장하지 않고 예외(e.code='invalid', e.validation)를 던진다.
   */
  async function saveVariety(root, record, opts) {
    opts = opts || {};
    if (!opts.schema) throw storageError('no_schema', 'saveVariety: schema가 필요합니다.');
    if (!record || typeof record !== 'object') throw storageError('invalid', '저장할 레코드가 없습니다.');
    const rec = JSON.parse(JSON.stringify(record));
    if (typeof rec.id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(rec.id)) {
      const validation = V.validateVariety(rec, { schema: opts.schema });
      throw storageError('invalid', 'id가 올바르지 않아 저장할 수 없습니다 (영문 소문자·숫자·하이픈).', { validation });
    }
    const path = varietyPath(rec.id);

    let prev = null;
    try { prev = await readJSON(root, path); } catch (e) { if (!isNotFound(e)) prev = null; }

    const now = localIso();
    const changed = !prev || contentOf(prev) !== contentOf(rec);
    // 이력은 저장된 파일의 것을 기준으로 이어 쓴다 (붙여 넣은 JSON의 이력은 믿지 않음)
    const history = prev && Array.isArray(prev.history) ? prev.history.slice() : [];
    let reverted = false;

    if (opts.approval) {
      const a = opts.approval;
      if (!a.approved_by || !String(a.approved_by).trim()) throw storageError('approval', '승인자 이름을 적어 주세요.');
      const cl = a.checklist || {};
      const unchecked = Object.keys(cl).filter(k => cl[k] !== true);
      if (!Object.keys(cl).length || unchecked.length) throw storageError('approval', '승인 체크리스트를 모두 체크해야 합니다: ' + unchecked.join(', '));
      if (changed && prev) history.push({ date: now, action: 'updated', by: opts.by || a.approved_by, note: opts.note || null });
      rec.status = 'verified';
      rec.verified = { approved_by: String(a.approved_by).trim(), date: now, note: a.note || null, checklist: cl };
      history.push({ date: now, action: 'approved', by: rec.verified.approved_by, note: a.note || null });
    } else {
      if (prev && !changed && prev.status === rec.status) {
        return { record: prev, path, backup: null, validation: V.validateVariety(prev, { schema: opts.schema, filename: rec.id + '.json' }), reverted: false, unchanged: true, index: null };
      }
      if (prev && prev.status === 'verified' && !changed) {
        // 내용은 그대로 — 승인 유지
        rec.status = 'verified';
        rec.verified = prev.verified;
      } else {
        if (prev && prev.status === 'verified') {
          reverted = true;
          history.push({ date: now, action: 'reverted_to_draft', by: opts.by || null, note: '검증 완료 레코드를 수정해 초안으로 돌아감. 다시 승인이 필요합니다.' });
        }
        rec.status = 'draft';
        delete rec.verified;
        history.push({ date: now, action: prev ? 'updated' : 'created', by: opts.by || null, note: opts.note || null });
      }
    }
    rec.history = history;

    const validation = V.validateVariety(rec, { schema: opts.schema, filename: rec.id + '.json' });
    if (!validation.ok) {
      throw storageError('invalid', '오류 ' + validation.errors.length + '개가 있어 저장하지 않았습니다.', { validation });
    }

    const backup = await backupFile(root, path);
    await writeJSON(root, path, rec);
    const index = await rebuildIndex(root, { schema: opts.schema });
    return { record: rec, path, backup, validation, reverted, unchanged: false, index };
  }

  async function approveVariety(root, id, approval, opts) {
    const rec = await readVariety(root, id);
    return saveVariety(root, rec, Object.assign({}, opts, { approval }));
  }

  // 삭제 = backup/deleted/로 옮기기 (영구 삭제 없음)
  async function deleteVariety(root, id, opts) {
    const from = varietyPath(id);
    if (!(await exists(root, from))) throw storageError('not_found', '품종 파일이 없습니다: ' + from);
    const to = PATHS.deleted + '/' + id + '__' + fileStamp() + '.json';
    await moveFile(root, from, to);
    const index = await rebuildIndex(root, opts || {});
    return { movedTo: to, index };
  }

  // ---------- 프로젝트 폴더 연결 (브라우저 전용) ----------
  function idbOpen() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('handles');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbPut(key, val) {
    const db = await idbOpen();
    await new Promise((res, rej) => {
      const tx = db.transaction('handles', 'readwrite');
      tx.objectStore('handles').put(val, key);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
  async function idbGet(key) {
    const db = await idbOpen();
    return new Promise((res, rej) => {
      const q = db.transaction('handles', 'readonly').objectStore('handles').get(key);
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    });
  }

  function isSupported() { return typeof window !== 'undefined' && 'showDirectoryPicker' in window; }

  async function isProjectRoot(handle) {
    try {
      // 프로젝트 폴더와 예전 배포판을 풀어 쓰던 폴더 모두: 안에 app 과 library 가 있으면 OK
      await handle.getDirectoryHandle('app');
      await handle.getDirectoryHandle('library');
      return true;
    } catch (e) { return false; }
  }

  // 앱을 열 때 호출: 기억된 폴더 상태를 알려 준다.
  //   { handle, state: 'granted' | 'prompt' | 'none' }
  //   granted → 바로 사용 / prompt → "다시 연결" 버튼(reconnect) / none → "폴더 선택" 버튼(pickFolder)
  async function connect() {
    if (!isSupported()) return { handle: null, state: 'unsupported' };
    let handle = null;
    try { handle = await idbGet(DB_KEY); } catch (e) { handle = null; }
    if (!handle) return { handle: null, state: 'none' };
    let state = 'prompt';
    try { state = await handle.queryPermission({ mode: 'readwrite' }); } catch (e) { state = 'prompt'; }
    return { handle, state: state === 'granted' ? 'granted' : 'prompt' };
  }
  // 버튼 클릭 안에서 호출해야 한다 (브라우저 규칙)
  async function reconnect(handle) {
    const p = await handle.requestPermission({ mode: 'readwrite' });
    if (p !== 'granted') throw storageError('permission', '폴더 사용을 허용하지 않았습니다.');
    return handle;
  }
  // 지금 화면을 연 폴더 위치 (내 PC에서 파일로 열었을 때만)
  //   file:///C:/Users/.../smartfarm/app/index.html → C:\Users\...\smartfarm
  function openedFrom() {
    try {
      if (location.protocol !== 'file:') return '';
      let p = decodeURIComponent(location.pathname).replace(/\/app\/[^/]*$/, '');
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1).replace(/\//g, '\\');
      return p;
    } catch (e) { return ''; }
  }
  // 고른 폴더가 바로 그 폴더가 아니어도 한 단계 아래에서 찾아 준다
  //   (상위 폴더를 고른 경우, 압축이 smartfarm\smartfarm 처럼 겹쳐 풀린 경우)
  async function findProject(handle) {
    if (await isProjectRoot(handle)) return handle;
    try {
      for await (const h of handle.values()) {
        if (h.kind === 'directory' && await isProjectRoot(h)) return h;
      }
    } catch (e) { /* 못 찾음 */ }
    return null;
  }
  // 웹에서 쓸 때의 작은 폴더: 품종은 웹에서 읽고, 일지·사진·고친 품종만 이 폴더에 둠 (안에 app이 없음)
  const DATA_DIR = 'smartfarm';
  async function dataFolder(picked) {
    const has = n => picked.getDirectoryHandle(n).then(() => true, () => false);
    const h = picked.name === DATA_DIR || await has('journal') ? picked : await picked.getDirectoryHandle(DATA_DIR, { create: true });
    await h.getDirectoryHandle('journal', { create: true });
    return h;
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // opts.web: 앱 폴더가 아니면 그 안에 작은 폴더를 새로 만들어 시작
  async function pickFolder(opts) {
    const picked = await window.showDirectoryPicker({ id: 'smartfarm', mode: 'readwrite' });
    const inner = ['app', 'library', 'shared', 'journal', 'backup', 'varieties', 'portfolios', 'photos'].includes(picked.name);
    let handle = await findProject(picked);
    if (!handle && opts && opts.web) {
      if (inner) throw storageError('not_project', `“<b>${esc(picked.name)}</b>”는 앱이 쓰는 안쪽 폴더 이름입니다.<br>그 폴더의 <b>한 단계 위</b> 폴더를 고르거나, 새 폴더를 만들어 골라 주세요.`);
      const ok = await picked.requestPermission({ mode: 'readwrite' });
      if (ok !== 'granted') throw storageError('permission', '폴더 사용을 허용하지 않았습니다.');
      handle = await dataFolder(picked);
    }
    if (!handle) {
      const where = openedFrom();
      throw storageError('not_project',
        `고른 “<b>${esc(picked.name)}</b>” 폴더에는 앱 파일(app, library)이 없습니다.`
        + (inner ? '<br>그 폴더의 <b>한 단계 위</b> 폴더를 골라 주세요.' : '')
        + (where ? `<br><br>골라야 할 폴더 (지금 이 화면을 연 폴더)<br><b class="text-emerald-700 break-all">${esc(where)}</b>`
                 : '<br>smartfarm 폴더(안에 app, library가 있는 폴더)를 골라 주세요.'));
    }
    const p = await handle.requestPermission({ mode: 'readwrite' });
    if (p !== 'granted') throw storageError('permission', '폴더 사용을 허용하지 않았습니다.');
    try { await idbPut(DB_KEY, handle); } catch (e) { /* 기억 실패해도 이번에는 사용 가능 */ }
    return handle;
  }

  const api = {
    PATHS, localIso, fileStamp,
    dirAt, fileAt, exists, readText, readJSON, writeText, writeJSON, writeData, listNames,
    moveFile, backupFile, writeJSONWithBackup,
    loadSchema, readVariety, listVarieties, rebuildIndex, saveVariety, approveVariety, deleteVariety,
    isSupported, isProjectRoot, connect, reconnect, pickFolder, openedFrom,
    _contentOf: contentOf
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.SF = global.SF || {};
  global.SF.storage = api;
})(typeof window !== 'undefined' ? window : globalThis);
