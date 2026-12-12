// client/__tests__/menu-shell.test.ts
//
// The shell's DOM rendering needs a browser, but the logic that decides when an
// action runs (the gate) and how a session is displayed is pure and is what the
// new boot order depends on.
import { beforeAll, describe, expect, it, jest } from "@jest/globals";

// The shell imports its stylesheet; jest has no CSS loader.
jest.unstable_mockModule("../menu-shell.css", () => ({}));

let createGate: typeof import("../menu-shell").createGate;
let sessionViewFrom: typeof import("../menu-shell").sessionViewFrom;
let initialFor: typeof import("../menu-shell").initialFor;
let canOpenAccount: typeof import("../menu-shell").canOpenAccount;
let hydrateMenuSession: typeof import("../menu-shell").hydrateMenuSession;
let isHoveringPointer: typeof import("../menu-shell").isHoveringPointer;

beforeAll(async () => {
  ({
    createGate,
    sessionViewFrom,
    initialFor,
    canOpenAccount,
    hydrateMenuSession,
    isHoveringPointer,
  } = await import("../menu-shell"));
});

describe("createGate", () => {
  it("runs an action immediately once open", () => {
    const gate = createGate();
    const fn = jest.fn();
    gate.open();
    gate.run(fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(gate.isOpen).toBe(true);
  });

  it("holds actions until open, then flushes them in order", () => {
    const gate = createGate();
    const order: string[] = [];

    gate.run(() => order.push("solo"));
    gate.run(() => order.push("settings"));

    expect(gate.pending).toBe(2);
    expect(order).toEqual([]);

    gate.open();

    expect(order).toEqual(["solo", "settings"]);
    expect(gate.pending).toBe(0);
  });

  it("does not replay flushed actions", () => {
    const gate = createGate();
    const fn = jest.fn();
    gate.run(fn);
    gate.open();
    gate.open();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("sessionViewFrom", () => {
  it("maps a signed-in user", () => {
    expect(
      sessionViewFrom({ displayName: "Ti", avatarUrl: "/uploads/a.webp" }),
    ).toEqual({ displayName: "Ti", avatarUrl: "/uploads/a.webp" });
  });

  it("treats a missing avatar as undefined, not empty string", () => {
    expect(sessionViewFrom({ displayName: "Ti", avatarUrl: "" })).toEqual({
      displayName: "Ti",
      avatarUrl: undefined,
    });
  });

  it("returns null when signed out or the payload is incomplete", () => {
    expect(sessionViewFrom(null)).toBeNull();
    expect(sessionViewFrom({})).toBeNull();
    expect(sessionViewFrom({ displayName: "" })).toBeNull();
  });
});

describe("canOpenAccount", () => {
  it("allows the account screen only for a signed-in session", () => {
    expect(canOpenAccount({ displayName: "Ti" })).toBe(true);
    expect(canOpenAccount(null)).toBe(false);
  });
});

describe("isHoveringPointer", () => {
  it("arms hover for a mouse", () => {
    expect(isHoveringPointer("mouse")).toBe(true);
  });

  it("does not arm hover for touch", () => {
    // A tap matches `:hover` in mobile browsers and keeps matching it until the
    // next tap; arming from touch would bring the sticky highlight back.
    expect(isHoveringPointer("touch")).toBe(false);
  });

  it("does not arm hover for a pen", () => {
    expect(isHoveringPointer("pen")).toBe(false);
  });
});

describe("hydrateMenuSession", () => {
  it("ignores its own stale result when a login landed mid-flight", async () => {
    const resolvers: Array<(r: unknown) => void> = [];
    (globalThis as any).fetch = jest.fn(
      () => new Promise((resolve) => resolvers.push(resolve)),
    );

    const shell = {
      sessionVersion: 0,
      setSession: jest.fn(),
      setDevAuthEnabled: jest.fn(),
      setVisitStreak: jest.fn(),
    };

    const pending = hydrateMenuSession(shell as any);
    // The player signs in while /auth/me and /dev/status are still in flight.
    shell.sessionVersion = 1;
    for (const resolve of resolvers) {
      resolve({ ok: true, status: 200, json: async () => ({ enabled: true }) });
    }
    await pending;

    // The newer session must survive; the dev-auth flag is still applied.
    expect(shell.setSession).not.toHaveBeenCalled();
    expect(shell.setDevAuthEnabled).toHaveBeenCalledWith(true);
  });

  it("keeps the dev shortcut when the status probe cannot be reached", async () => {
    // "Couldn't ask" is not "disabled". Treating a transient failure as a
    // negative answer permanently hid the dev sign-in button after logout.
    (globalThis as any).localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    };
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      if (String(url).includes("/dev/status")) throw new Error("offline");
      return { ok: false, status: 500, json: async () => ({}) };
    });

    const shell = {
      sessionVersion: 0,
      setSession: jest.fn(),
      setDevAuthEnabled: jest.fn(),
      setVisitStreak: jest.fn(),
    };
    await hydrateMenuSession(shell as any);

    expect(shell.setDevAuthEnabled).not.toHaveBeenCalled();
    // A failed visit request must hide the badge, not render a broken one.
    expect(shell.setVisitStreak).toHaveBeenCalledWith(null);
  });

  it("keeps the token-backed session when /auth/me fails", async () => {
    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    (globalThis as any).window = { location: { origin: "http://localhost" } };

    const payload = Buffer.from(
      JSON.stringify({
        displayName: "Testni igrač",
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    ).toString("base64");
    store.set("accessToken", `header.${payload}.sig`);

    (globalThis as any).fetch = jest.fn(async (url: string) => {
      if (String(url).includes("/auth/me")) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ enabled: true }) };
    });

    const shell = {
      sessionVersion: 0,
      setSession: jest.fn(),
      setDevAuthEnabled: jest.fn(),
      setVisitStreak: jest.fn(),
    };
    await hydrateMenuSession(shell as any);

    // A transient /auth/me failure must not sign the menu out: the live token
    // still places the avatar where the Google button was.
    expect(shell.setSession).toHaveBeenCalledWith({
      displayName: "Testni igrač",
      avatarUrl: undefined,
    });
  });
});

describe("initialFor", () => {
  it("uses the first character, uppercased", () => {
    expect(initialFor("marko")).toBe("M");
  });

  it("handles diacritics and emoji without splitting a surrogate pair", () => {
    expect(initialFor("čana")).toBe("Č");
    expect(initialFor("🎮 player")).toBe("🎮");
  });

  it("falls back to ? for blank names", () => {
    expect(initialFor("   ")).toBe("?");
    expect(initialFor("")).toBe("?");
  });
});
