// public/sw.js
//
// Service worker for the installed app.
//
// Goals, in priority order:
//
//  1. **Never serve a stale game.** A card game talks to a live server; a cached
//     HTML shell is fine, cached API responses are not. So navigation is
//     network-first (falling back to the cached shell when offline) and anything
//     under /api or /socket.io is never touched.
//  2. **Work offline for what can.** The menu, rules, and a single-player match
//     are all client-side, so the app must at least *open* without a network.
//  3. **Update cleanly.** Vite content-hashes everything in /build/, so a cached
//     hashed asset can never become wrong — a new deploy produces new names, and
//     a fresh index.html points at them. Un-hashed art under /assets/ is served
//     stale-while-revalidate so a re-published atlas still updates.
//
// Bump CACHE_VERSION to force every client to drop its caches. It is not needed
// for a normal deploy (network-first navigation already picks up new hashes),
// only to recover from a bad cache or to change the caching strategy itself.

const CACHE_VERSION = "v2";
const SHELL_CACHE = `remi-shell-${CACHE_VERSION}`;
const ASSET_CACHE = `remi-assets-${CACHE_VERSION}`;

/** Files needed for the app to boot with no network. */
const SHELL_URLS = [
  "/",
  "/manifest.json",
  "/assets/icons/icon-192.png",
  "/assets/icons/icon-512.png",
  "/assets/icons/icon-512-maskable.png",
  "/assets/icons/apple-touch-icon.png",
  // The three weights the menu paints with. The others load on demand.
  "/assets/fonts/Outfit-400.woff2",
  "/assets/fonts/Outfit-700.woff2",
  "/assets/fonts/DMSans-400.woff2",
];

/** Requests that must always hit the network. */
function isLiveRequest(url) {
  return (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/socket.io/") ||
    url.pathname.startsWith("/admin/")
  );
}

/** Content-hashed build output: safe to serve from cache forever. */
function isImmutableAsset(url) {
  return url.pathname.startsWith("/build/");
}

/** Art with stable names, which may be re-published under the same path. */
function isMutableAsset(url) {
  return (
    url.pathname.startsWith("/assets/") && !url.pathname.startsWith("/build/")
  );
}

self.addEventListener("install", (event) => {
  // Precache the shell, but do not let one missing file block installation:
  // a font or icon that 404s should not leave the app uninstallable.
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.all(
        SHELL_URLS.map((url) =>
          cache.add(new Request(url, { cache: "no-cache" })).catch(() => {
            /* optional shell entry — ignore */
          }),
        ),
      ),
    ),
  );
  // Take over as soon as possible; the reload path is handled below.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, ASSET_CACHE]);
      const names = await caches.keys();
      await Promise.all(
        names.map((name) => (keep.has(name) ? null : caches.delete(name))),
      );
      await self.clients.claim();
    })(),
  );
});

/**
 * The page asks for the engine to be cached after the first solo game.
 *
 * Names are content-hashed, so the worker cannot discover them itself; the page
 * reports what it actually loaded. Only same-origin build assets are accepted —
 * this message must not become a way to fill the cache with arbitrary URLs.
 */
const CACHE_ENGINE_MESSAGE = "remi:cache-engine";

/**
 * Remove stale hashed siblings of a newly cached `/build/<prefix>-<hash>.<ext>`
 * asset so repeated deploys do not accumulate old chunks in ASSET_CACHE.
 */
async function pruneSupersededBuildEntries(cache, pathname) {
  const match = /^\/build\/(.+)-[A-Za-z0-9_-]+\.([a-z0-9]+)$/.exec(pathname);
  if (!match) return;
  const [, prefix, ext] = match;
  const keys = await cache.keys();
  const prefixPath = `/build/${prefix}-`;
  const suffix = `.${ext}`;
  await Promise.all(
    keys.map((req) => {
      try {
        const keyPath = new URL(req.url).pathname;
        if (
          keyPath !== pathname &&
          keyPath.startsWith(prefixPath) &&
          keyPath.endsWith(suffix)
        ) {
          return cache.delete(req);
        }
      } catch {
        /* ignore malformed request url */
      }
      return null;
    }),
  );
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== CACHE_ENGINE_MESSAGE) return;
  const urls = Array.isArray(data.urls) ? data.urls : [];

  event.waitUntil(
    (async () => {
      const cache = await caches.open(ASSET_CACHE);
      await Promise.all(
        urls.map(async (url) => {
          if (typeof url !== "string") return;
          // Same-origin build/asset paths only.
          if (!url.startsWith("/build/") && !url.startsWith("/assets/")) return;
          try {
            // Already cached: re-fetching would defeat the point of "cache what
            // was just downloaded".
            if (await cache.match(url)) return;
            await cache.add(url);
            if (url.startsWith("/build/")) {
              await pruneSupersededBuildEntries(cache, url);
            }
          } catch {
            /* one asset failing must not abort the batch */
          }
        }),
      );
      // Let the page know it can trust offline solo play from now on.
      if (event.source) {
        event.source.postMessage({ type: "remi:engine-cached" });
      }
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Only same-origin traffic; the atlas and fonts are self-hosted.
  if (url.origin !== self.location.origin) return;

  // Live game traffic is never cached, in either direction.
  if (isLiveRequest(url)) return;

  // Navigations: network-first, cached shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (url.pathname === "/manifest.json") {
    event.respondWith(networkFirst(request, SHELL_CACHE));
    return;
  }

  if (isImmutableAsset(url)) {
    event.respondWith(cacheFirst(request, ASSET_CACHE, url.pathname));
    return;
  }

  if (isMutableAsset(url)) {
    event.respondWith(staleWhileRevalidate(request, ASSET_CACHE, event));
  }
});

async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    // Only cache healthy HTML responses so an upstream 502/503 never
    // overwrites the working offline shell.
    if (response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put("/", response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match("/", { cacheName: SHELL_CACHE });
    if (cached) return cached;
    return new Response(
      "<!doctype html><meta charset=utf-8><title>Remi</title>" +
        '<body style="background:#0a0a0a;color:#e8edf7;font:16px system-ui;' +
        'display:grid;place-items:center;height:100vh;margin:0">' +
        "<p>Nema veze sa internetom.</p>",
      { headers: { "Content-Type": "text/html; charset=utf-8" }, status: 503 },
    );
  }
}

async function networkFirst(request, cacheName) {
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response.ok) {
      const cache = await caches.open(cacheName);
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request, { cacheName });
    return cached ?? Response.error();
  }
}

async function cacheFirst(request, cacheName, pathname) {
  const cached = await caches.match(request, { cacheName });
  if (cached) return cached;

  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
    if (pathname && pathname.startsWith("/build/")) {
      await pruneSupersededBuildEntries(cache, pathname);
    }
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName, event) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const network = fetch(request)
    .then(async (response) => {
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);

  if (event && typeof event.waitUntil === "function") {
    event.waitUntil(network);
  }

  // Serve immediately if we have anything; the refresh lands for next time.
  return cached ?? (await network) ?? Response.error();
}
