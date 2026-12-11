// client/lib/service-worker.ts
//
// Registers the offline service worker (`public/sw.js`).
//
// Deliberately production-only. In development Vite serves modules from memory
// and rewrites them on every save; a service worker caching those responses
// would serve stale modules and break HMR in ways that look like "my change did
// nothing". The cost is that offline behaviour can only be tested against a
// real build.
//
// Registration is fire-and-forget: the app is fully usable without it, and a
// failure (unsupported browser, private mode, no HTTPS) must never surface to
// the player.

/** Whether this context can register a service worker at all. */
export function canRegisterServiceWorker(env: {
  isProd: boolean;
  hasWindow: boolean;
  hasServiceWorker: boolean;
  isSecure: boolean;
}): boolean {
  return env.isProd && env.hasWindow && env.hasServiceWorker && env.isSecure;
}

export interface RegisterOptions {
  /** Injected so tests never touch the real `navigator`. */
  container?: ServiceWorkerContainer;
  /** Path of the worker, relative to the site root. */
  scriptUrl?: string;
}

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Register `/sw.js`. Resolves to the registration, or null when the environment
 * cannot support one.
 */
export async function registerServiceWorker(
  options: RegisterOptions = {},
): Promise<ServiceWorkerRegistration | null> {
  const container = options.container ?? navigator.serviceWorker;
  if (!container) return null;

  try {
    const registration = await container.register(
      options.scriptUrl ?? "/sw.js",
      {
        // Never satisfy the worker request itself from the HTTP cache: a cached
        // sw.js delays every future update by up to its max-age.
        updateViaCache: "none",
      },
    );

    if (
      typeof document !== "undefined" &&
      typeof registration?.update === "function"
    ) {
      let lastCheck = Date.now();
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) return;
        const now = Date.now();
        if (now - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
        lastCheck = now;
        void registration.update().catch(() => {});
      });
    }

    return registration;
  } catch {
    // Unsupported, blocked, or not a secure context. The app works regardless.
    return null;
  }
}
