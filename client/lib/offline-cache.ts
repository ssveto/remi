// client/lib/offline-cache.ts
//
// Waking the service worker up to cache the engine for offline play.
//
// Solo mode needs no server, but it does need Phaser (~1.2 MB) and the card
// atlas, which are loaded lazily so a visitor who only browses the menu never
// downloads them. That leaves a freshly installed app unable to play solo
// offline — the engine was never fetched.
//
// The fix is to cache them *after the first solo game*, not at install:
//
//   - a drive-by visitor still downloads nothing extra;
//   - someone who actually plays solo gets offline play from then on;
//   - the download happens when the engine is already loading anyway, so it
//     costs nothing at the moment it is requested.
//
// Vite content-hashes the chunk names, so the worker cannot discover them. The
// page knows them at runtime (`performance.getEntriesByType("resource")`), which
// is what this module sends.
//
// The request goes through the worker rather than the page so the URLs land in
// the same cache the fetch handler reads at install-independent time.

/** Message type the worker listens for. */
export const CACHE_ENGINE_MESSAGE = "remi:cache-engine";

/** Assets that make offline solo play possible, by URL suffix. */
const ENGINE_REQUEST_MATCHERS: ReadonlyArray<(path: string) => boolean> = [
  // The engine chunk itself.
  (path) => /\/build\/phaser-.*\.js$/.test(path),
  // The scene modules that run a match.
  (path) =>
    /\/build\/(game-scene|card-preload-scene|preload-scene)-.*\.js$/.test(path),
  // The card atlas(es) — whatever deck the player currently uses.
  (path) => /\/assets\/images\/(spritesheet|cooked-|kit-).*\.png$/.test(path),
  (path) => /\/assets\/images\/back-.*\.png$/.test(path),
];

export interface ResourceTiming {
  name: string;
}

/**
 * Pick the engine-related URLs out of a list of loaded resources.
 *
 * Pure, so the selection rule is testable without a browser. Returns unique,
 * same-origin paths, sorted for stable output.
 */
export function selectEngineAssets(
  entries: readonly ResourceTiming[],
  origin: string,
): string[] {
  const seen = new Set<string>();

  for (const entry of entries) {
    let url: URL;
    try {
      url = new URL(entry.name, origin);
    } catch {
      continue;
    }
    // Only our own build: a CDN or data: URL cannot be cached here.
    if (url.origin !== origin) continue;

    const path = url.pathname;
    if (!ENGINE_REQUEST_MATCHERS.some((matches) => matches(path))) continue;
    seen.add(path);
  }

  return [...seen].sort();
}

/** The slice of a worker/client this module needs: just `postMessage`. */
export interface WorkerTargetLike {
  postMessage: (message: unknown) => void;
}

export interface ServiceWorkerLike {
  controller?: WorkerTargetLike | null;
  ready?: Promise<{ active?: WorkerTargetLike | null }>;
}

/**
 * Ask the service worker to cache the engine assets that were just loaded.
 *
 * Best-effort by design: no worker (development, unsupported browser, HTTP) or
 * a failed message must never affect the game. Resolves to the number of URLs
 * handed over, which the tests assert on.
 */
export async function cacheEngineForOffline(
  container: ServiceWorkerLike | undefined = typeof navigator !== "undefined"
    ? (navigator.serviceWorker as ServiceWorkerLike | undefined)
    : undefined,
  entries: readonly ResourceTiming[] = typeof performance !== "undefined" &&
  typeof performance.getEntriesByType === "function"
    ? (performance.getEntriesByType("resource") as ResourceTiming[])
    : [],
  origin: string = typeof location !== "undefined" ? location.origin : "",
): Promise<number> {
  if (!container || !origin) return 0;

  const urls = selectEngineAssets(entries, origin);
  if (urls.length === 0) return 0;

  // Prefer the live controller; fall back to `ready` for the first page load
  // after installation, when the controller is not attached yet.
  let target: WorkerTargetLike | null = container.controller ?? null;
  if (!target && container.ready) {
    try {
      const registration = await container.ready;
      target = registration.active ?? null;
    } catch {
      return 0;
    }
  }
  if (!target) return 0;

  try {
    target.postMessage({ type: CACHE_ENGINE_MESSAGE, urls });
    return urls.length;
  } catch {
    return 0;
  }
}
