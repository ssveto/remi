import { Request, Response, NextFunction } from "express";
import { verify, AccessTokenPayload } from "../auth/jwt";
import { ENV, parseAdminAccountIds } from "../config/env";
import { createError, ErrorCode } from "../../../shared";

declare global {
  namespace Express {
    interface User extends AccessTokenPayload {}
  }
}

export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res
        .status(401)
        .json(createError(ErrorCode.UNAUTHORIZED, "Authentication required"));
      return;
    }
    const token = authHeader.slice(7); // strip "Bearer "
    req.user = verify(token);
    next();
  } catch {
    res
      .status(401)
      .json(createError(ErrorCode.UNAUTHORIZED, "Invalid or expired token"));
  }
}

/**
 * Allows only account ids listed in `ADMIN_ACCOUNT_IDS`.
 *
 * Must run after `requireAuth`, which is what populates `req.user`. The key is
 * `accountId`, not `playerId`: a player row is per-session, an account is the
 * thing a person actually signs in with.
 *
 * Fails closed. An unset or empty allowlist denies everyone rather than opening
 * the diagnostics surface, and a missing `req.user` is a denial too, so
 * misordering the middleware cannot silently grant access.
 */
export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const allowed = parseAdminAccountIds(ENV.ADMIN_ACCOUNT_IDS);
  const accountId = req.user?.accountId;

  if (!accountId || !allowed.has(accountId)) {
    res.status(403).json(
      createError(
        ErrorCode.UNAUTHORIZED,
        "Admin access required",
        // Echo the caller's own id back so the person setting the server up
        // can copy it into ADMIN_ACCOUNT_IDS. It is not a disclosure: the
        // value is already in the token they just presented.
        accountId ? { accountId } : undefined,
      ),
    );
    return;
  }

  next();
}
