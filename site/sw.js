// App files: network first, cache as fallback when offline or when the network is too slow. Versioned vendor and model files: cache first.
// Adds COOP/COEP headers (GitHub Pages cannot) so the page is cross-origin isolated from the second
// load on, which lets ONNX Runtime use WASM threads. Set ISOLATE to false to turn that off.
const ISOLATE = true;
const APP_CACHE = 'app';
const VENDOR_CACHE = 'vendor';
const MODEL_CACHE = 'models'; // same name as in workers/ai.worker.js
/** How long to wait for the network when there is a stored copy: the page itself, and the files it then loads. */
const PAGE_WAIT_MS = 3000;
const FILE_WAIT_MS = 10_000; // longer, as mixing new and stored files after an update can break the page
/** After a wait that long, stored copies are used right away for a while. */
const SLOW_MS = 30_000;
let slowUntil = 0;
const KNOWN_CACHES = [APP_CACHE, VENDOR_CACHE, MODEL_CACHE];
// Every app file, so the app also works offline when the browser served some from its memory cache.
const APP_FILES = [
  './',
  'index.html',
  'drive.html',
  'app.js',
  'style.css',
  'gl/renderer.js',
  'shaders/fullscreen.vert.js',
  'shaders/adjust.frag.js',
  'lib/ai.js',
  'lib/auto.js',
  'lib/caption.js',
  'lib/crc32.js',
  'lib/crop.js',
  'lib/crop-box.js',
  'lib/device.js',
  'lib/encode.js',
  'lib/exif.js',
  'lib/feedback.js',
  'lib/frame.js',
  'lib/gallery.js',
  'lib/gpu-model.js',
  'lib/history.js',
  'lib/offline.js',
  'lib/prefs.js',
  'lib/process.js',
  'lib/resume.js',
  'lib/ruler.js',
  'lib/runner.js',
  'lib/safe-place.js',
  'lib/save.js',
  'lib/share.js',
  'lib/store.js',
  'lib/styles.js',
  'lib/sync.js',
  'lib/thumbs.js',
  'lib/tile.js',
  'lib/view.js',
  'lib/zip.js',
  'workers/adjust.worker.js',
  'workers/ai.worker.js',
  'models/manifest.json',
  'config.json',
  'app.webmanifest',
  'icons/icon-180.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_CACHE);
      await cache.addAll(APP_FILES.map((path) => new Request(path, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (!KNOWN_CACHES.includes(name)) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const path = request.url.slice(self.registration.scope.length).split(/[?#]/)[0];

  if (path.startsWith('vendor/')) {
    event.respondWith(cacheFirst(request, VENDOR_CACHE));
  } else if (/^models\/v\d+\//.test(path)) {
    event.respondWith(cacheFirst(request, MODEL_CACHE));
  } else if (path === 'models/manifest.json') {
    event.respondWith(networkFirst(request, APP_CACHE, pruneModels));
  } else {
    event.respondWith(networkFirst(request, APP_CACHE));
  }
});

function withIsolation(response) {
  if (!ISOLATE || response.type === 'opaque' || response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return withIsolation(cached);
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return withIsolation(response);
}

async function networkFirst(request, cacheName, onFresh) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached && Date.now() < slowUntil) return withIsolation(cached);
  const abort = new AbortController();
  const timer = cached && setTimeout(() => abort.abort(), request.mode === 'navigate' ? PAGE_WAIT_MS : FILE_WAIT_MS);
  try {
    // no-cache: GitHub Pages lets browsers reuse files for 10 minutes, which mixed old and new files after an update.
    const response = await fetch(request.url, { cache: 'no-cache', signal: abort.signal });
    if (response.ok) {
      const key = new URL(request.url);
      key.search = '';
      await cache.put(key.href, response.clone());
      if (onFresh) onFresh(response.clone()).catch(() => {});
    }
    return withIsolation(response);
  } catch (e) {
    if (abort.signal.aborted) slowUntil = Date.now() + SLOW_MS;
    if (cached) return withIsolation(cached);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Drops cached model files of versions the manifest no longer lists. */
async function pruneModels(manifestResponse) {
  const manifest = await manifestResponse.json();
  const live = new Set((manifest.versions ?? []).map((v) => v.id));
  const cache = await caches.open(MODEL_CACHE);
  for (const request of await cache.keys()) {
    const match = request.url.slice(self.registration.scope.length).match(/^models\/(v\d+)\//);
    if (match && !live.has(match[1])) await cache.delete(request);
  }
}
