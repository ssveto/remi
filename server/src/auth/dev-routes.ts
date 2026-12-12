// server/src/auth/dev-routes.ts
//
// Development-only passwordless login.
//
// Purpose: exercise the real account surfaces (settings, profile rename, avatar
// upload, match history, leaderboard, and the refresh/relogin flow) without a
// Google OAuth round trip. It creates ordinary `players` + `accounts` rows, so
// everything downstream is the production code path — only the credential check
// is replaced.
//
// Safety:
//   - Mounted only when ENV.DEV_AUTH_ENABLED is true.
//   - validateEnv() refuses to boot with the flag set in production.
//   - Also guards on ENV.NODE_ENV at request time, so a mis-set flag can never
//     expose this even if validation is bypassed in a test harness.
import { Router, Request, Response } from "express";
import { ENV } from "../config/env";
import { upsertByProvider } from "../db/accounts.repository";
import { getAvatarUrl } from "../db/player.repository";
import * as refreshTokenService from "../db/refresh-token.service";
import { sign } from "./jwt";
import { sanitizePlayerName } from "../utils/sanitize";
import logger from "../utils/logger";

const router = Router();

/** Access token lifetime for the dev login (seconds). */
const DEFAULT_TTL_SECONDS = 60 * 60;

function enabled(): boolean {
  // ENV.DEV_AUTH_ENABLED is already normalized to false in production, but the
  // NODE_ENV check stays as defence in depth: this router must never serve the
  // bypass there, whatever the flag says.
  return ENV.DEV_AUTH_ENABLED && ENV.NODE_ENV !== "production";
}

/**
 * Turn a requested name into a stable provider id, so logging in twice with the
 * same name returns to the same player (which is what makes "relogin" testable).
 */
function providerIdFor(name: string): string {
  const slug = name
    .toLowerCase()
    // đ/Đ does not decompose under NFD (unlike č/ć/š/ž), so map it explicitly.
    .replace(/đ/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug || "test";
}

router.get("/auth/dev/status", (_req: Request, res: Response) => {
  res.json({ enabled: enabled() });
});

router.post("/auth/dev/login", async (req: Request, res: Response) => {
  if (!enabled()) {
    // Same response as an unknown route: don't advertise the endpoint.
    res.status(404).json({ error: "Nije pronađeno" });
    return;
  }

  const body = (req.body ?? {}) as { name?: unknown; ttl?: unknown };
  const requested = typeof body.name === "string" ? body.name : "";
  const displayName = sanitizePlayerName(requested).trim() || "Testni igrač";
  const providerAccountId = providerIdFor(displayName);

  // Optional short TTL so the refresh path can be exercised without waiting an
  // hour for the access token to expire.
  const ttlSeconds =
    typeof body.ttl === "number" && Number.isFinite(body.ttl)
      ? Math.min(Math.max(Math.floor(body.ttl), 1), DEFAULT_TTL_SECONDS)
      : DEFAULT_TTL_SECONDS;

  try {
    const account = await upsertByProvider(
      "dev",
      providerAccountId,
      displayName,
    );
    const avatarUrl = await getAvatarUrl(account.playerId);

    const accessToken = sign(
      {
        playerId: account.playerId,
        accountId: account.accountId,
        displayName: account.displayName,
        avatarUrl: avatarUrl ?? undefined,
      },
      { expiresInSeconds: ttlSeconds },
    );

    // Same refresh-token flow as the OAuth callback, so "log out then log back
    // in" and silent refresh behave exactly as they do in production.
    const { token: refreshToken } =
      await refreshTokenService.createRefreshToken(account.playerId);
    res.cookie("refreshToken", refreshToken, {
      httpOnly: true,
      sameSite: "strict",
      secure: false, // dev is served over plain http
      path: "/api/auth",
      maxAge: ENV.REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    });

    logger.info(
      { playerId: account.playerId, displayName: account.displayName },
      "DEV login: issued access + refresh token",
    );

    res.json({
      accessToken,
      playerId: account.playerId,
      accountId: account.accountId,
      displayName: account.displayName,
      avatarUrl: avatarUrl ?? undefined,
      expiresInSeconds: ttlSeconds,
    });
  } catch (err) {
    logger.error({ err }, "DEV login failed");
    res.status(500).json({ error: "Dev prijava nije uspjela" });
  }
});

export default router;

/** Exported for unit tests. */
export const __testing = { enabled, providerIdFor, DEFAULT_TTL_SECONDS };
