import { Router, Request, Response } from "express";
import passport from "./passport";
import { ENV } from "../config/env";
import { verify, JwtPayload } from "./jwt";

interface AuthUser extends JwtPayload {
  token: string;
}

function guardStrategy(req: Request, res: Response, strategyName: string, next: () => void) {
  if (ENV.OAUTH_INSTAGRAM_CLIENT_ID && strategyName === "instagram") return next();
  if (ENV.OAUTH_GOOGLE_CLIENT_ID && strategyName === "google") return next();
  res.status(400).json({ error: `${strategyName} OAuth is not configured` });
}

const router = Router();

// Initiate Instagram OAuth
router.get("/auth/instagram", (req, res, next) => {
  guardStrategy(req, res, "instagram", () => passport.authenticate("instagram")(req, res, next));
});

// Instagram callback
router.get(
  "/auth/instagram/callback",
  passport.authenticate("instagram", {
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
  },
);

// Initiate Google OAuth
router.get("/auth/google", (req, res, next) => {
  guardStrategy(req, res, "google", () => passport.authenticate("google", { scope: ["profile"] })(req, res, next));
});

// Google callback
router.get(
  "/auth/google/callback",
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
  },
);

// Get current user from JWT cookie
router.get("/auth/me", (req: Request, res: Response) => {
  try {
    const token = req.cookies?.jwt;
    if (!token) return res.status(401).json({ error: "Not authenticated" });
    const payload = verify(token);
    res.json({
      playerId: payload.playerId,
      accountId: payload.accountId,
      displayName: payload.displayName,
    });
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
});

// Logout
router.get("/auth/logout", (_req: Request, res: Response) => {
  res.clearCookie("jwt");
  res.json({ ok: true });
});

router.get("/auth/providers", (_req, res) => {
  res.json({
    providers: [
      ...(ENV.OAUTH_GOOGLE_CLIENT_ID ? ["google"] : []),
      ...(ENV.OAUTH_INSTAGRAM_CLIENT_ID ? ["instagram"] : []),
    ],
  });
});

export default router;
