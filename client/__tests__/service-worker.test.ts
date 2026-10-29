// client/__tests__/service-worker.test.ts
//
// The offline worker is production-only and entirely optional. Two things must
// hold: it never gets registered in development (a caching worker serving stale
// modules makes HMR look broken), and a browser that cannot support one must
// never throw.
import { describe, expect, it, jest } from "@jest/globals";
import {
  canRegisterServiceWorker,
  registerServiceWorker,
} from "../lib/service-worker";

const BASE = {
  isProd: true,
  hasWindow: true,
  hasServiceWorker: true,
  isSecure: true,
};

describe("canRegisterServiceWorker", () => {
  it("registers only in a production, secure context with SW support", () => {
    expect(canRegisterServiceWorker(BASE)).toBe(true);
  });

  it("never registers in development", () => {
    // Vite serves rewritten modules from memory; caching them breaks HMR.
    expect(canRegisterServiceWorker({ ...BASE, isProd: false })).toBe(false);
  });

  it("declines without service-worker support", () => {
    expect(canRegisterServiceWorker({ ...BASE, hasServiceWorker: false })).toBe(
      false,
    );
  });

  it("declines in a non-secure context", () => {
    // http:// origins cannot register a worker at all.
    expect(canRegisterServiceWorker({ ...BASE, isSecure: false })).toBe(false);
  });

  it("declines outside a window (SSR / worker contexts)", () => {
    expect(canRegisterServiceWorker({ ...BASE, hasWindow: false })).toBe(false);
  });
});

describe("registerServiceWorker", () => {
  it("registers /sw.js with updateViaCache disabled", async () => {
    const register = jest.fn(
      async (_url: string, _options?: RegistrationOptions) => ({ scope: "/" }),
    );
    const container = { register } as unknown as ServiceWorkerContainer;

    const result = await registerServiceWorker({ container });

    expect(result).toEqual({ scope: "/" });
    expect(register).toHaveBeenCalledWith("/sw.js", {
      updateViaCache: "none",
    });
  });

  it("swallows a registration failure", async () => {
    const container = {
      register: jest.fn(async () => {
        throw new Error("blocked by policy");
      }),
    } as unknown as ServiceWorkerContainer;

    // The app is fully usable without offline support, so this must not throw.
    await expect(registerServiceWorker({ container })).resolves.toBeNull();
  });

  it("returns null when the browser has no container", async () => {
    await expect(
      registerServiceWorker({
        container: undefined as unknown as ServiceWorkerContainer,
      }),
    ).resolves.toBeNull();
  });
});
