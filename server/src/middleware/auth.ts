import { Request, Response, NextFunction } from "express";
import { verify, AccessTokenPayload } from "../auth/jwt";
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
