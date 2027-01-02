const CACHE_NAME = 'kaoyan28-cockpit-v7';
const NETWORK_TIMEOUT_MS = 3500;
const CORE_ASSETS = [
  './',
  './index.html',
  './shared-utils.js',
  './gh-sync.js',
  './fsrs.js',
  './quest.html',
  './quest-bridge.js',
  './exec-card-print.html',
  './docs-bundle.js',
  './cloud-sync.bundle.js',
  './icon-192.png',
  './icon-512.png',
  './manifest.webmanifest',
  './english/index.html',
  './english/styles.css',
  './english/app.js',
  './english/data-meta.js',
  './english/data-p58.js',
  './handbook/index.html',
  './handbook/styles.css',
  './handbook/formula-data.js',
  './handbook/app.js',
  './handbook/vendor/mathjax/tex-svg-full.js',
];

function fetchWithTimeout(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('network_timeout'));
      }
    }, timeoutMs);
    fetch(req)
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => {
        // First install takes over immediately; updates wait for user refresh prompt
        if (!self.registration.active) {
          return self.skipWaiting();
        }
        return undefined;
      })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.endsWith('.apk') ||
    url.pathname.endsWith('.pdf') ||
    url.pathname.endsWith('/ota-manifest.json') ||
    url.pathname.startsWith('/api/') ||
    url.pathname === '/robots.txt' ||
    url.pathname.includes('firestore') ||
    url.pathname.includes('identitytoolkit')
  ) {
    return;
  }

  // Cache-first for immutable vendored MathJax SVG engine & large offline English bundles
  if (url.pathname.includes('/handbook/vendor/') || url.pathname.includes('/english/data-')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((hit) => {
          if (hit) return hit;
          return fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
            return res;
          });
        })
      )
    );
    return;
  }

  event.respondWith(
    fetchWithTimeout(req, NETWORK_TIMEOUT_MS)
      .then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = (await caches.match(req)) || (await caches.match(req, { ignoreSearch: true }));
        if (hit) return hit;
        if (req.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')) {
          const shell = await caches.match('./index.html');
          if (shell) return shell;
        }
        return new Response('Offline resource unavailable', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      })
  );
});
