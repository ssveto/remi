import { Router, Request, Response, NextFunction } from "express";
import passport from "./passport";
import { ENV } from "../config/env";
import { verify, JwtPayload } from "./jwt";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { getAvatarUrl } from "src/db/player.repository";

interface AuthUser extends JwtPayload {
  token: string;
}

function guardStrategy(req: Request, res: Response, strategyName: string, next: () => void) {
  if (ENV.OAUTH_GOOGLE_CLIENT_ID && strategyName === "google") return next();
  res.status(400).json({ error: `${strategyName} OAuth is not configured` });
}

const router = Router();

const authInitiateLimiter = rateLimit({ windowMs: 60000, max: 5, message: { error: "Too many auth attempts" } });
const authDefaultLimiter = rateLimit({ windowMs: 60000, max: 20, message: { error: "Too many requests" } });

// 1. Initiate Google OAuth with State
router.get("/auth/google", authInitiateLimiter, (req: Request, res: Response, next: NextFunction) => {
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
});

// 2. Callback Route with State Validation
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
      return res.status(403).json({ error: "Invalid or missing OAuth state parameter" });
    }

    next();
  },
  passport.authenticate("google", {
    session: false,
    failureRedirect: ENV.OAUTH_FRONTEND_REDIRECT_URL,
  }),
  (req: Request, res: Response) => {
    const { token } = req.user as AuthUser;
    res.cookie("jwt", token, {
      httpOnly: true,
      sameSite: "lax",
      secure: ENV.NODE_ENV === "production",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.redirect(ENV.OAUTH_FRONTEND_REDIRECT_URL);
  }
);

// Get current user from JWT cookie
router.get("/auth/me", authDefaultLimiter, async (req: Request, res: Response) => {
  try {
    const token = req.cookies?.jwt;
    if (!token) return res.status(401).json({ error: "Not authenticated" });
    const payload = verify(token);
    const avatarUrl = await getAvatarUrl(payload.playerId);
    res.json({
      playerId: payload.playerId,
      accountId: payload.accountId,
      displayName: payload.displayName,
      avatarUrl: avatarUrl ?? undefined,
    });
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
});

// Logout
router.post("/auth/logout", authDefaultLimiter, (_req: Request, res: Response) => {
  res.clearCookie("jwt", {
    httpOnly: true,
    sameSite: "lax",
    secure: ENV.NODE_ENV === "production",
  });
  res.json({ ok: true });
});

router.get("/auth/providers", authDefaultLimiter, (_req, res) => {
  res.json({
    providers: [
      ...(ENV.OAUTH_GOOGLE_CLIENT_ID ? ["google"] : []),
    ],
  });
});

export default router;
