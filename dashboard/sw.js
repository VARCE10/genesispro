const CACHE_NAME = 'genesispro-20260906-132216';
const STATIC_ASSETS = [
  '/palenque/',
  '/palenque/index.html',
  '/palenque/logo.png',
  '/palenque/manifest.json',
  '/palenque/tailwind.js',
  '/palenque/google-fonts-local.css',
  '/palenque/material-icons-local.css',
  '/palenque/material-symbols.ttf',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // API: network-only (nunca cachear)
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(req).catch(() =>
      new Response('{"success":false,"error":{"message":"offline"}}', { headers: { 'Content-Type': 'application/json' } })
    ));
    return;
  }

  // Navegaciones (index.html): NETWORK-FIRST — siempre intenta fresco, cache solo fallback
  if (req.mode === 'navigate' || req.destination === 'document') {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          return res;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match('/palenque/index.html').then((h) => h || caches.match('/palenque/'))))
    );
    return;
  }

  // External CDN resources (fonts, tailwind, icons) — cache aggressively
  const isCDN = url.hostname.includes('googleapis.com') || url.hostname.includes('gstatic.com') || url.hostname.includes('cdn.tailwindcss.com');

  // Assets estáticos + CDN: cache-first, fallback to network
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((response) => {
        if (response.ok && req.method === 'GET') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return response;
      }).catch(() => {
        // If offline and not cached, return empty response for non-critical resources
        if (isCDN) return new Response('', { headers: { 'Content-Type': 'text/css' } });
        return new Response('', { status: 408 });
      });
    })
  );
});

// Mensaje para forzar skip waiting desde el cliente
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
