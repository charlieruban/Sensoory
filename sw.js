const CACHE_NAME = 'sensoory-v7';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon-512.png',
  '/fonts.css',
  '/tailwind.min.css',
  '/app.css',
  '/app.js',
  '/icons.js',
  '/mobile-adaptive.css',
  '/android-shell.css',
  '/glassmorphism-preview.css',
  '/motion.css',
  '/sensory-engine.js',
  '/vendor/firebase.bundle.js',
  '/fonts/inter-latin-400-normal.woff2',
  '/fonts/inter-latin-600-normal.woff2',
  '/fonts/plus-jakarta-sans-latin-700-normal.woff2',
  '/fonts/plus-jakarta-sans-latin-800-normal.woff2',
  '/data/experiences.json',
  '/data/lists.json',
  '/data/countries.json',
  '/data/blog-posts.json',
  '/data/art-themes.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/assets/sounds/')) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.ok && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => {
          if (cached) return cached;
          if (event.request.mode === 'navigate') return caches.match('/index.html');
          return Response.error();
        })
      )
  );
});
