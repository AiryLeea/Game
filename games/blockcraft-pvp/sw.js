/* Blockcraft PvP — Instant-update static asset Service Worker.
   - Release tags are YYYYMMDD-N. /bundles/game.*.js is always
     fetched fresh from the origin (cache:'no-store', bypassing the immutable
     HTTP cache) with in-flight dedupe; the cached copy is used only offline.
   - Three.js, WASM, audio, icons: Cache-First (0-RTT repeat load).
   - HTML shell (/ and /index.html), net-config.js, manifest.json:
     ALWAYS fetch fresh from origin with cache:'no-store' (ignoring stale HTTP cache),
     falling back to cached shell ONLY when offline or after a generous 5 s stall.
     When a new SW version activates, it immediately purges stale shell/bundle caches
     and notifies open tabs so refreshing the bare root URL always loads the newest build
     without ever needing ?v=... query parameters. */
'use strict';

const CACHE_VER = '__BUILD__';
const STATIC_CACHE = 'bc-pvp-static-' + CACHE_VER;
const IMMUTABLE_CACHE = 'bc-pvp-assets-' + CACHE_VER;
const GAME_BUNDLE = /\/bundles\/game\.[^/]+\.js$/;
const gameRequests = new Map();

const IMMUTABLE_PATTERNS = [
  /\/assets\/vendor\//,
  /\/assets\/wasm\//,
  /\/assets\/audio\//,
  /\/assets\/icons\//
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(Promise.resolve());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => {
      if (k !== STATIC_CACHE && k !== IMMUTABLE_CACHE && k.startsWith('bc-pvp-')) {
        return caches.delete(k);
      }
      return null;
    }));
    // Keep the prior launch bundle for a room still running that version.
    const assetCache = await caches.open(IMMUTABLE_CACHE);
    const reqs = await assetCache.keys();
    const keepBundle = '/bundles/game.' + CACHE_VER + '.js';
    const games=reqs.filter(req=>/\/bundles\/game\.[^/]+\.js$/.test(new URL(req.url).pathname));
    const previous=games.filter(req=>new URL(req.url).pathname!==keepBundle).at(-1);
    await Promise.all(games.map((req) => {
      const u = new URL(req.url);
      if (req!==previous && u.pathname !== keepBundle) {
        return assetCache.delete(req);
      }
      return null;
    }));
    await self.clients.claim();
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of clients) {
      try { c.postMessage({ type: 'bc-release-available', version: CACHE_VER }); } catch (e) {}
    }
  })());
});

function isImmutable(pathname) {
  return IMMUTABLE_PATTERNS.some((re) => re.test(pathname));
}

// Always revalidate the game bundle from the origin. Concurrent requests
// (preload + loader) share one network fetch.
async function freshGame(pathname, req) {
  const cache = await caches.open(IMMUTABLE_CACHE);
  let job = gameRequests.get(pathname);
  if (!job) {
    job = (async () => {
      try {
        const netReq = new Request(req.url, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'follow'
        });
        const res = await fetch(netReq);
        if (res && res.ok) {
          cache.put(pathname, res.clone()).catch(() => {});
          return res;
        }
        return null;
      } catch (e) { return null; }
    })().finally(() => gameRequests.delete(pathname));
    gameRequests.set(pathname, job);
  }
  const res = await job;
  if (res) return res.clone();
  const hit = await cache.match(pathname);
  return hit || Response.error();
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/sig') || url.pathname === '/health' || url.pathname.endsWith('/balance.json')) return;
  if (url.pathname === '/sw.js' || url.pathname.endsWith('/release.json') ||
      url.searchParams.has('bc-stage')) return;

  if (GAME_BUNDLE.test(url.pathname)) {
    event.respondWith(freshGame(url.pathname, req));
    return;
  }

  if (isImmutable(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(IMMUTABLE_CACHE);
      const hit = await cache.match(url.pathname);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.ok) cache.put(url.pathname, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

  // HTML shell & small config: bypass HTTP disk cache via cache:'no-store' so bare URL refresh
  // ALWAYS gets the newest index.html on the very first reload. Only fall back to cached shell
  // if the network actually fails or stalls past 5.5 s.
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('/index.html') ||
      url.pathname.endsWith('/net-config.js') || url.pathname.endsWith('/manifest.json')) {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cacheKey = req.mode === 'navigate' ? './index.html' : url.pathname;
      const cached = await cache.match(cacheKey);
      const netReq = new Request(req.url, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'follow'
      });
      const netTask = fetch(netReq).then((res) => {
        if (res && res.ok) cache.put(cacheKey, res.clone()).catch(() => {});
        return res;
      });
      if (!cached) return netTask;
      try {
        return await Promise.race([
          netTask,
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5500))
        ]);
      } catch (err) {
        netTask.catch(() => {});
        return cached;
      }
    })());
  }
});
