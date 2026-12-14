/* ViralPilot — service worker : appli installable et utilisable hors connexion.
   - Coque de l'appli mise en cache à l'installation : elle s'ouvre même sans réseau.
   - Fichiers de l'appli : réseau d'abord (dernière version publiée), cache si hors ligne ou trop lent.
   - Polices : cache d'abord. Les appels à Supabase et aux moteurs IA ne sont jamais mis en cache. */
const V = 'viralpilot-v2';
const CORE = ['./', 'index.html', 'install.html', 'config.js', 'vp-cloud.js', 'vendor/supabase.js', 'vendor/qrcode.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/maskable-512.png'];
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const put = (req, res) => { if (res && (res.ok || res.type === 'opaque')) { const c = res.clone(); caches.open(V).then(ca => ca.put(req, c)); } return res; };
const timeout = (ms) => new Promise((_, ko) => setTimeout(() => ko(new Error('timeout')), ms));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (FONTS.test(req.url)) {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => put(req, res))));
    return;
  }
  if (u.origin !== location.origin) return;
  const nav = req.mode === 'navigate';
  e.respondWith(
    Promise.race([fetch(req).then(res => put(req, res)), timeout(nav ? 6000 : 10000)])
      .catch(() => caches.match(req, { ignoreSearch: nav }).then(r => r || (nav ? caches.match('index.html') : Response.error())))
  );
});
