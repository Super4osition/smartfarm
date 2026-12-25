// 재배 라이브러리를 인터넷 없이도 열리게 함 — 앱 파일과 품종 자료만 기기에 보관 (일지·사진·고친 품종은 건드리지 않음)
//   tools/build_pages.py가 웹 공개판 맨 위 폴더(/smartfarm/sw.js)로 복사한다. 앱 파일 주소에는 내용 지문(?v=…)도 붙인다.
// 화면과 품종 자료: 늘 웹의 새것을 먼저 받고, 못 받거나 3초 넘게 걸리면 보관해 둔 것을 씀
// 지문이 붙은 파일: 내용이 바뀌면 주소도 바뀌므로 보관해 둔 것을 먼저 씀
const CACHE = 'smartfarm-1', ROOT = self.registration.scope;
const APP = ROOT + 'app/index.html', DATA = ROOT + 'library/all.json';
const PAGES = { [ROOT]: APP, [ROOT + 'index.html']: APP, [ROOT + 'app/']: APP, [APP]: APP };

// 화면이 쓰는 파일을 다 받은 뒤에 화면을 보관함 → 새 화면이 옛 파일과 섞이지 않음
async function keepApp(res) {
  const c = await caches.open(CACHE), text = await res.clone().text();
  const need = [...text.matchAll(/(?:src|href)="([^":]+\?v=\w+)"/g)].map(m => new URL(m[1], APP).href);
  for (const u of need) if (!await c.match(u)) await c.add(u);
  await c.put(APP, res);
  for (const r of await c.keys()) if (/\?v=/.test(r.url) && !need.includes(r.url)) await c.delete(r); // 옛 파일 정리
}
async function keepData(res) { await (await caches.open(CACHE)).put(DATA, res); }

function freshFirst(e, key, keep) {
  const fresh = fetch(key, { cache: 'no-cache' });
  const kept = fresh.then(res => res.ok ? keep(res.clone()) : null).catch(() => {});
  e.waitUntil(kept);
  e.respondWith((async () => {
    const old = await caches.match(key); if (!old) return fresh;
    const res = await Promise.race([fresh.catch(() => null), new Promise(ok => setTimeout(ok, 3000))]);
    return res && res.ok ? res : old;
  })());
}

self.addEventListener('install', e => e.waitUntil((async () => {
  const get = u => fetch(u, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(u); return r; });
  await Promise.all([get(APP).then(keepApp), get(DATA).then(keepData)]);
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('smartfarm-') && k !== CACHE) await caches.delete(k); // Grow Log의 보관함(growlog-…)은 건드리지 않음
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const r = e.request, at = r.url.split(/[?#]/)[0];
  if (r.method !== 'GET' || !at.startsWith(ROOT)) return;
  if (r.mode === 'navigate') {
    if (at === APP) freshFirst(e, APP, keepApp);
    else if (PAGES[at]) e.respondWith(fetch(r).catch(() => Response.redirect(APP))); // 짧은 주소로 열어도 앱으로
  } else if (at === DATA) freshFirst(e, DATA, keepData);
  else if (/\?v=\w+$/.test(r.url)) e.respondWith(caches.match(r.url).then(x => x || fetch(r)));
});
