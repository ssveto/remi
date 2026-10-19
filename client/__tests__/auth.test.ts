import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  authFetch,
  consumeAccessTokenFromHash,
  deleteAvatar,
  fetchDevAuthStatus,
  getCachedAvatarUrl,
  getCachedSession,
  getJwtExpiry,
  refreshAccessToken,
  updateDisplayName,
  uploadAvatar,
} from "../lib/auth";

// client/lib/auth.ts calls serverUrl(), which reads import.meta.env / window.
// The node test environment provides neither, so provide a minimal window shim.
(globalThis as any).window = { location: { origin: "http://localhost" } };

function installLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

type MockResponse = { ok: boolean; status: number; json?: () => Promise<any> };

const jsonResponse = (body: unknown, status = 200): MockResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

// Queue responses; each fetch() call consumes the next one.
function mockFetch(...responses: MockResponse[]) {
  const fetchMock = jest.fn(
    async (_url: string, _init?: RequestInit): Promise<MockResponse> =>
      responses.shift()!,
  );
  (globalThis as any).fetch = fetchMock;
  return fetchMock;
}

beforeEach(() => {
  installLocalStorage();
});

describe("updateDisplayName", () => {
  it("persists the re-signed access token so the new name takes effect immediately", async () => {
    const payload = {
      playerId: "player-1",
      accountId: "google:123",
      displayName: "NewName",
      accessToken: "jwt.new-name",
    };
    mockFetch(jsonResponse(payload));

    const result = await updateDisplayName("NewName");

    expect(result).toEqual(payload);
    // Regression: the token must be stored, otherwise /auth/me and the socket
    // handshake keep serving the stale displayName claim until re-login.
    expect(localStorage.getItem("accessToken")).toBe("jwt.new-name");
  });

  it("leaves the stored token untouched when the request fails", async () => {
    localStorage.setItem("accessToken", "jwt.old");
    mockFetch(jsonResponse({ error: "invalid" }, 400));

    const result = await updateDisplayName("x");

    expect(result).toBeNull();
    expect(localStorage.getItem("accessToken")).toBe("jwt.old");
  });
});

describe("uploadAvatar", () => {
  it("persists the re-signed access token returned with the new avatar", async () => {
    const payload = {
      avatarUrl: "/uploads/avatars/avatar_p1.webp?t=1",
      accessToken: "jwt.new-avatar",
    };
    mockFetch(jsonResponse(payload));

    const result = await uploadAvatar(new Blob(["x"]));

    expect(result).toEqual(payload);
    expect(localStorage.getItem("accessToken")).toBe("jwt.new-avatar");
  });

  it("leaves the stored token untouched when the upload fails", async () => {
    localStorage.setItem("accessToken", "jwt.old");
    mockFetch(jsonResponse({ error: "invalid" }, 400));

    const result = await uploadAvatar(new Blob(["x"]));

    expect(result).toBeNull();
    expect(localStorage.getItem("accessToken")).toBe("jwt.old");
  });
});

describe("deleteAvatar", () => {
  it("persists the re-signed access token with the avatarUrl claim removed", async () => {
    mockFetch(jsonResponse({ ok: true, accessToken: "jwt.no-avatar" }));

    const ok = await deleteAvatar();

    expect(ok).toBe(true);
    expect(localStorage.getItem("accessToken")).toBe("jwt.no-avatar");
  });
});

describe("getJwtExpiry", () => {
  const token = (payload: unknown) =>
    `header.${Buffer.from(JSON.stringify(payload)).toString("base64")}.sig`;

  it("returns the exp claim from a well-formed token", () => {
    expect(getJwtExpiry(token({ exp: 1_700_000_000 }))).toBe(1_700_000_000);
  });

  it("returns null for malformed tokens or a missing/non-numeric exp", () => {
    expect(getJwtExpiry("not-a-jwt")).toBeNull();
    expect(getJwtExpiry(token({ sub: "player-1" }))).toBeNull();
    expect(getJwtExpiry(token({ exp: "soon" }))).toBeNull();
  });
});

describe("getCachedAvatarUrl", () => {
  const token = (payload: unknown) =>
    `header.${Buffer.from(JSON.stringify(payload)).toString("base64")}.sig`;

  it("reads the avatarUrl claim from the stored access token", () => {
    localStorage.setItem(
      "accessToken",
      token({ avatarUrl: "/uploads/avatars/avatar_p1.webp?t=1" }),
    );

    expect(getCachedAvatarUrl()).toBe("/uploads/avatars/avatar_p1.webp?t=1");
  });

  it("falls back to the locally cached avatar when there is no token claim", () => {
    localStorage.setItem("accessToken", token({ playerId: "p1" }));
    localStorage.setItem(
      "remi.avatarUrl",
      "/uploads/avatars/avatar_p1.webp?t=2",
    );

    expect(getCachedAvatarUrl()).toBe("/uploads/avatars/avatar_p1.webp?t=2");
  });

  it("returns undefined when no avatar is cached anywhere", () => {
    expect(getCachedAvatarUrl()).toBeUndefined();
  });
});

describe("fetchDevAuthStatus", () => {
  it("reports what the server says", async () => {
    mockFetch(jsonResponse({ enabled: true }));
    expect(await fetchDevAuthStatus()).toBe(true);

    mockFetch(jsonResponse({ enabled: false }));
    expect(await fetchDevAuthStatus()).toBe(false);
  });

  it("returns null — not false — when the server cannot be asked", async () => {
    // "Couldn't ask" must stay distinct from "disabled", or the menu hides the
    // dev sign-in button after any transient network failure.
    (globalThis as any).fetch = jest.fn(async () => {
      throw new Error("offline");
    });
    expect(await fetchDevAuthStatus()).toBeNull();

    mockFetch(jsonResponse({}, 503));
    expect(await fetchDevAuthStatus()).toBeNull();
  });
});

describe("getCachedSession", () => {
  const token = (payload: unknown) =>
    `header.${Buffer.from(JSON.stringify(payload)).toString("base64")}.sig`;

  it("returns the identity claims of a live token", () => {
    localStorage.setItem(
      "accessToken",
      token({
        displayName: "Dev Test Player",
        avatarUrl: "/uploads/avatars/a.webp",
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    );

    expect(getCachedSession()).toEqual({
      displayName: "Dev Test Player",
      avatarUrl: "/uploads/avatars/a.webp",
    });
  });

  it("ignores an expired token, so the menu does not claim a dead session", () => {
    localStorage.setItem(
      "accessToken",
      token({ displayName: "Old", exp: Math.floor(Date.now() / 1000) - 1 }),
    );

    expect(getCachedSession()).toBeNull();
  });

  it("needs a displayName claim, and no token means no session", () => {
    expect(getCachedSession()).toBeNull();

    localStorage.setItem("accessToken", token({ playerId: "p1" }));
    expect(getCachedSession()).toBeNull();
  });
});

describe("authFetch", () => {
  it("attaches the bearer token, credentials, and CSRF header on state changes", async () => {
    localStorage.setItem("accessToken", "jwt.abc");
    const fetchMock = mockFetch(jsonResponse({}, 200));

    await authFetch("/api/players/me/display-name", { method: "PATCH" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost/api/players/me/display-name");
    expect(init.credentials).toBe("include");
    const headers = init.headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer jwt.abc");
    expect(headers.get("X-Requested-With")).toBe("XMLHttpRequest");
  });

  it("omits both the CSRF header and Authorization on a plain GET without a token", async () => {
    const fetchMock = mockFetch(jsonResponse({}, 200));

    await authFetch("/api/auth/me");

    const headers = (fetchMock.mock.calls[0][1] as RequestInit)
      .headers as Headers;
    expect(headers.get("X-Requested-With")).toBeNull();
    expect(headers.get("Authorization")).toBeNull();
  });

  it("retries once with the refreshed token after a 401", async () => {
    localStorage.setItem("accessToken", "jwt.old");
    const fetchMock = mockFetch(
      jsonResponse({}, 401), // original request
      jsonResponse({ accessToken: "jwt.new" }), // refresh
      jsonResponse({}, 200), // retry
    );

    const res = await authFetch("/api/auth/me");

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const retryHeaders = (fetchMock.mock.calls[2][1] as RequestInit)
      .headers as Headers;
    expect(retryHeaders.get("Authorization")).toBe("Bearer jwt.new");
    expect(localStorage.getItem("accessToken")).toBe("jwt.new");
  });

  it("does not retry when the refresh fails, and drops the stale token", async () => {
    localStorage.setItem("accessToken", "jwt.old");
    const fetchMock = mockFetch(
      jsonResponse({}, 401), // original request
      jsonResponse({}, 401), // refresh rejected
    );

    const res = await authFetch("/api/auth/me");

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2); // no retry
    expect(localStorage.getItem("accessToken")).toBeNull();
  });
});

describe("refreshAccessToken", () => {
  it("deduplicates concurrent refreshes into a single request", async () => {
    const fetchMock = mockFetch(jsonResponse({ accessToken: "jwt.new" }));

    const [a, b] = await Promise.all([
      refreshAccessToken(),
      refreshAccessToken(),
    ]);

    expect(a).toBe("jwt.new");
    expect(b).toBe("jwt.new");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not delete a token that a login stored while the refresh was in flight", async () => {
    // A pre-login /auth/me 401 starts a refresh. The player then signs in, which
    // stores a fresh token, and only afterwards does the old refresh fail.
    let failRefresh!: (res: MockResponse) => void;
    (globalThis as any).fetch = jest.fn(
      () =>
        new Promise<MockResponse>((resolve) => {
          failRefresh = resolve;
        }),
    );

    const pending = refreshAccessToken();
    // The login lands mid-flight.
    (globalThis as any).localStorage.setItem("accessToken", "jwt.fresh-login");
    failRefresh({ ok: false, status: 401 });

    expect(await pending).toBeNull();
    expect((globalThis as any).localStorage.getItem("accessToken")).toBe(
      "jwt.fresh-login",
    );
  });

  it("still clears the expired token it was refreshing", async () => {
    (globalThis as any).localStorage.setItem("accessToken", "jwt.stale");
    mockFetch(jsonResponse({}, 401));

    expect(await refreshAccessToken()).toBeNull();
    expect((globalThis as any).localStorage.getItem("accessToken")).toBeNull();
  });
});

describe("consumeAccessTokenFromHash", () => {
  const originalWindow = (globalThis as any).window;

  /** Replace the minimal window shim with one that has a URL and history. */
  function setLocation(
    hash: string,
    pathname = "/",
    search = "",
  ): { replaceState: jest.Mock } {
    const replaceState = jest.fn();
    (globalThis as any).window = {
      location: { origin: "http://localhost", hash, pathname, search },
      history: { replaceState },
    };
    return { replaceState };
  }

  afterEach(() => {
    (globalThis as any).window = originalWindow;
  });

  it("stores the token the OAuth callback puts in the hash", () => {
    const { replaceState } = setLocation("#accessToken=jwt.from-google");

    expect(consumeAccessTokenFromHash()).toBe("jwt.from-google");
    expect((globalThis as any).localStorage.getItem("accessToken")).toBe(
      "jwt.from-google",
    );
    expect(replaceState).toHaveBeenCalledWith({}, "", "/");
  });

  it("decodes a URL-encoded token", () => {
    // The server writes `encodeURIComponent(accessToken)`.
    setLocation("#accessToken=jwt.a%2Bb%2Fc");

    expect(consumeAccessTokenFromHash()).toBe("jwt.a+b/c");
    expect((globalThis as any).localStorage.getItem("accessToken")).toBe(
      "jwt.a+b/c",
    );
  });

  it("keeps the query string when stripping the hash", () => {
    // Dropping the query would break a `?room=ABC#accessToken=…` deep link.
    const { replaceState } = setLocation(
      "#accessToken=jwt.tok",
      "/play",
      "?room=ABC123",
    );

    consumeAccessTokenFromHash();

    expect(replaceState).toHaveBeenCalledWith({}, "", "/play?room=ABC123");
  });

  it("does nothing when the URL has no hash", () => {
    const { replaceState } = setLocation("");

    expect(consumeAccessTokenFromHash()).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
    expect((globalThis as any).localStorage.getItem("accessToken")).toBeNull();
  });

  it("leaves the URL alone when the hash carries no token", () => {
    // e.g. a plain in-page anchor. Nothing should be rewritten or stored.
    const { replaceState } = setLocation("#rules");

    expect(consumeAccessTokenFromHash()).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
    expect((globalThis as any).localStorage.getItem("accessToken")).toBeNull();
  });

  it("does not store an empty token over a valid session", () => {
    (globalThis as any).localStorage.setItem("accessToken", "jwt.existing");
    setLocation("#accessToken=");

    expect(consumeAccessTokenFromHash()).toBeNull();
    expect((globalThis as any).localStorage.getItem("accessToken")).toBe(
      "jwt.existing",
    );
  });
});
