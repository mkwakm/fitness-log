// 오프라인에서도 앱이 열리도록 파일을 캐시합니다. 파일을 바꾸면 CACHE 버전을 올리세요.
const CACHE = 'fitness-log-v105';
// 사진 인식 AI(라이브러리·모델, 50MB쯤)는 앱을 고칠 때마다 다시 받으면 안 되므로 따로 두고 안 지운다
const AI_CACHE = 'fitness-log-ai';
const AI_HOSTS = ['cdn.jsdelivr.net'];
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.json', 'food-db.js', 'exercise-db.js', 'sync.js', 'report.js', 'photos.js', 'detect.js', 'vision.js', 'share.js',
  'food-vision.json', 'food-detect.json', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
// 있으면 좋지만 없어도 되는 것 ("스크립트 복사"가 읽는 파일). addAll은 하나만 404여도 설치가 통째로
// 실패하므로 따로 담는다 — 실패하면 조용히 넘어간다.
const EXTRA = ['tools/drive-apps-script.gs'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(async (c) => {
    await c.addAll(FILES);
    await Promise.all(EXTRA.map((f) => c.add(f).catch(() => {})));
  }));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== AI_CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

// 네트워크 우선, 실패하면 캐시 사용
self.addEventListener('fetch', (e) => {
  // AI 라이브러리는 버전이 박힌 주소라 내용이 안 바뀐다: 캐시에 있으면 그대로 (오프라인에서도 사진 인식)
  // 모델 파일(huggingface)은 라이브러리가 스스로 캐시하므로 여기서 건드리지 않는다
  if (AI_HOSTS.includes(new URL(e.request.url).hostname)) {
    e.respondWith(caches.open(AI_CACHE).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }));
    return;
  }
  // 여기서부터는 **앱 파일만** 다룬다: 같은 출처의 GET.
  // 바깥으로 나가는 요청(Gist API·Apps Script·모델 파일)을 가로채 캐시에 넣다가 셋이 났다.
  //  ① Cache.put은 GET이 아니면 TypeError다 — 드라이브 저장·Gist 쓰기마다 처리 안 된 거부가 났다.
  //  ② 캐시는 요청을 **헤더째** 저장한다 — Gist 토큰(Authorization)이 캐시 저장소에 그대로 남았다.
  //     (토큰은 fitness-log-sync에만 둔다는 규칙이 여기서 깨지고 있었다)
  //  ③ 오프라인에서 낡은 API 응답을 성공처럼 돌려줬다(동기화가 된 줄 안다).
  // 모델 파일(huggingface)도 이 한 줄로 같이 빠진다 — transformers.js가 스스로 캐시한다.
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      // 캐시에도 없으면 respondWith(undefined)가 되어 터진다 — 오프라인임을 알리는 응답을 돌려준다
      .catch(async () => (await caches.match(e.request)) || new Response('오프라인', { status: 504, statusText: 'Offline' }))
  );
});
