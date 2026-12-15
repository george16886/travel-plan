// 離線用：先走網路，失敗才拿快取（所以每次部署後都會拿到最新版）
const CACHE = 'trip-shell-v3';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'share.js', 'print.js', 'phrases.js', 'packlist.js', 'icons.js', 'scene.js', 'scene.css', 'ehon.css', 'pixel.css', 'sketch.css', 'hand.css', 'gogh.css', 'config.js', 'icon.svg', 'apple-touch-icon.png', 'icon-512.png', 'manifest.webmanifest', 'data/snapshot.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // 只刪自己的舊快取（trip-shell-…）：JoTrip 也在 george16886.github.io，同網域的快取是共用的，不能刪到它的
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && /^trip-shell-/.test(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Apps Script、天氣等外部請求不處理
  const key = url.pathname.endsWith('snapshot.json') ? new Request('data/snapshot.json') : e.request;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }) // 一律跟伺服器確認，避免瀏覽器快取拿到舊檔
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
        return res;
      })
      .catch(() => caches.match(key, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});
