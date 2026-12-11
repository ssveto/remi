// client/lib/wake-lock.ts
//
// Keeps the screen awake during an active match when the browser exposes the
// Screen Wake Lock API. Progressive enhancement: unsupported browsers, denied
// permissions (e.g. battery saver) and background tabs are swallowed cleanly.

export interface WakeLockSentinelLike {
  released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
}

export interface WakeLockDocumentLike {
  hidden: boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface WakeLockController {
  setActive(active: boolean): void;
  destroy(): void;
}

export function createWakeLockController(deps?: {
  nav?: WakeLockNavigatorLike;
  doc?: WakeLockDocumentLike;
}): WakeLockController {
  const nav =
    deps?.nav ??
    (typeof navigator !== "undefined"
      ? (navigator as unknown as WakeLockNavigatorLike)
      : undefined);
  const doc =
    deps?.doc ??
    (typeof document !== "undefined"
      ? (document as unknown as WakeLockDocumentLike)
      : undefined);

  let active = false;
  let destroyed = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let requesting = false;

  const onSentinelRelease = (): void => {
    sentinel = null;
  };

  function release(): void {
    const current = sentinel;
    sentinel = null;
    if (!current) return;
    current.removeEventListener?.("release", onSentinelRelease);
    try {
      void current.release().catch(() => {});
    } catch {
      /* already released */
    }
  }

  async function acquire(): Promise<void> {
    if (destroyed || !active || requesting) return;
    if (doc?.hidden) return;
    if (sentinel && !sentinel.released) return;
    const request = nav?.wakeLock?.request;
    if (typeof request !== "function") return;

    requesting = true;
    try {
      const next = await request.call(nav!.wakeLock, "screen");
      if (destroyed || !active) {
        void next.release().catch(() => {});
        return;
      }
      sentinel = next;
      next.addEventListener?.("release", onSentinelRelease);
    } catch {
      /* unsupported, low battery, or tab not visible */
    } finally {
      requesting = false;
    }
  }

  const onVisibilityChange = (): void => {
    if (!doc?.hidden && active && !destroyed) {
      void acquire();
    }
  };
  doc?.addEventListener("visibilitychange", onVisibilityChange);

  return {
    setActive(next: boolean): void {
      if (destroyed) return;
      active = next;
      if (active) void acquire();
      else release();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      active = false;
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
      release();
    },
  };
}
