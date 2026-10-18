import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  authFetch,
  deleteAvatar,
  getCachedAvatarUrl,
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
});
