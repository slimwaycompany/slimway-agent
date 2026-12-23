/* CRM static-asset cache — /kviz/assets/*, /img/*, icons
   Scope: / (root). Does NOT intercept navigation, API calls, or /window/*. */
const CACHE = 'kviz-v1';
const ASSET_RE = /^\/(kviz\/assets\/|img\/|ui\/icons\/|kviz\/[^/]+\.(png|ico|svg|webmanifest)$)/;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') return;        // never intercept navigation
  const path = new URL(req.url).pathname;
  if (!ASSET_RE.test(path)) return;
  e.respondWith(
    caches.match(req).then(cached => {
      const net = fetch(req).then(r => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return r;
      }).catch(() => cached);               // serve stale on network error
      return cached ?? net;
    })
  );
});
