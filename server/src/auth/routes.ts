import { Router, Request, Response, NextFunction } from "express";
import passport from "./passport";
import { ENV } from "../config/env";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { requireAuth } from "../middleware/auth";
import * as refreshTokenService from "../db/refresh-token.service";
import { sign } from "./jwt";
import type { AccessTokenPayload } from "./jwt";
import {
  findById,
  getAvatarUrl as getPlayerAvatarUrl,
} from "../db/player.repository";
import logger from "../utils/logger";

const router = Router();

const authInitiateLimiter = rateLimit({
  windowMs: 60000,
  max: 5,
  message: { error: "Previše pokušaja prijave" },
});
const authDefaultLimiter = rateLimit({
  windowMs: 60000,
  max: 20,
  message: { error: "Previše zahtjeva" },
});

const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      logger.error({ err, path: req.path }, "Async route handler rejected");
      res.status(500).json({ error: "Interna greška servera" });
    });
  };

function guardStrategy(
  req: Request,
  res: Response,
  strategyName: string,
  next: () => void,
) {
  if (ENV.OAUTH_GOOGLE_CLIENT_ID && strategyName === "google") return next();
  res.status(400).json({ error: `${strategyName} OAuth is not configured` });
}

// Initiate Google OAuth with State
router.get(
  "/auth/google",
  authInitiateLimiter,
  (req: Request, res: Response, next: NextFunction) => {
    guardStrategy(req, res, "google", () => {
      const state = crypto.randomBytes(16).toString("hex");

      res.cookie("oauth_state", state, {
        httpOnly: true,
        sameSite: "lax",
        secure: ENV.NODE_ENV === "production",
        maxAge: 10 * 60 * 1000, // 10 minutes
      });

      passport.authenticate("google", {
        scope: ["profile"],
        state,
      })(req, res, next);
    });
  },
);

// Callback Route with State Validation
router.get(
  "/auth/google/callback",
  (req: Request, res: Response, next: NextFunction) => {
    const queryState = req.query.state as string | undefined;
    const cookieState = req.cookies?.oauth_state as string | undefined;

    res.clearCookie("oauth_state");

    if (
      !queryState ||
      !cookieState ||
      queryState.length !== cookieState.length ||
      !crypto.timingSafeEqual(Buffer.from(queryState), Buffer.from(cookieState))
    ) {
      return res
        .status(403)
        .json({ error: "Nevažeći ili nedostajući OAuth parametar stanja" });
    }

    next();
  },
  passport.authenticate("google", {
    session: false,
    failureRedirect: ENV.OAUTH_FRONTEND_REDIRECT_URL,
  }),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user as AccessTokenPayload & { token: string };
    const accessToken = user.token;
    // Create refresh token
    const { token: refreshToken, expiresAt } =
      await refreshTokenService.createRefreshToken(user.playerId);
    res.cookie("refreshToken", refreshToken, {
      httpOnly: true,
      sameSite: "strict",
      secure: ENV.NODE_ENV === "production",
      path: "/api/auth",
      maxAge: ENV.REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    });
    res.redirect(
      `${ENV.OAUTH_FRONTEND_REDIRECT_URL}#accessToken=${encodeURIComponent(accessToken)}`,
    );
  }),
);

// Get current user from access token (Bearer)
router.get(
  "/auth/me",
  authDefaultLimiter,
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      // Serve the authoritative profile from the DB, not the token claims. The
      // claims go stale after a rename/avatar change (and across devices/tabs)
      // until the access token is rotated, which previously made a rename look
      // "unsaved" until the user re-logged in.
      const player = await findById(req.user!.playerId);
      if (!player) {
        res.status(404).json({ error: "Igrač nije pronađen" });
        return;
      }
      res.json({
        playerId: req.user!.playerId,
        accountId: req.user!.accountId,
        displayName: player.displayName,
        avatarUrl: player.avatarUrl ?? undefined,
      });
    } catch (err) {
      logger.error({ err }, "auth/me failed");
      res.status(500).json({ error: "Interna greška servera" });
    }
  },
);

// Refresh — rotate refresh token, return new access token
router.post(
  "/auth/refresh",
  authDefaultLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const rawToken = req.cookies?.refreshToken;
    if (!rawToken)
      return res.status(401).json({ error: "Nema tokena za osvježavanje" });
    const rotated = await refreshTokenService.rotateRefreshToken(rawToken);
    if (!rotated)
      return res
        .status(401)
        .json({ error: "Nevažeći ili istekli token za osvježavanje" });
    const player = await findById(rotated.playerId);
    if (!player) return res.status(401).json({ error: "Igrač nije pronađen" });
    const avatarUrl = await getPlayerAvatarUrl(rotated.playerId);
    const accessToken = sign({
      playerId: rotated.playerId,
      accountId: player.metaAccountId,
      displayName: player.displayName,
      avatarUrl: avatarUrl ?? undefined,
    });
    res.cookie("refreshToken", rotated.token, {
      httpOnly: true,
      sameSite: "strict",
      secure: ENV.NODE_ENV === "production",
      path: "/api/auth",
      maxAge: ENV.REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    });
    res.json({ accessToken });
  }),
);

// Logout — revoke refresh token
router.post(
  "/auth/logout",
  authDefaultLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const rawToken = req.cookies?.refreshToken;
    if (rawToken) await refreshTokenService.revokeRefreshToken(rawToken);
    res.clearCookie("refreshToken", {
      httpOnly: true,
      sameSite: "strict",
      secure: ENV.NODE_ENV === "production",
      path: "/api/auth",
    });
    res.json({ ok: true });
  }),
);

// Logout all devices — requires access token
router.post(
  "/auth/logout-all",
  authDefaultLimiter,
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    await refreshTokenService.revokeAllPlayerTokens(req.user!.playerId);
    res.clearCookie("refreshToken", {
      httpOnly: true,
      sameSite: "strict",
      secure: ENV.NODE_ENV === "production",
      path: "/api/auth",
    });
    res.json({ ok: true });
  }),
);

export default router;
