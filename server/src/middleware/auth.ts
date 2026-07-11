import { Request, Response, NextFunction } from "express";
import { verify, JwtPayload } from "../auth/jwt";
import { createError, ErrorCode } from "../../../shared";

declare global {
  namespace Express {
    interface User extends JwtPayload {}
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  try {
    const token = req.cookies?.jwt;
    if (!token) {
      res.status(401).json(createError(ErrorCode.UNAUTHORIZED, "Authentication required"));
      return;
    }
    req.user = verify(token);
    next();
  } catch {
    res.status(401).json(createError(ErrorCode.UNAUTHORIZED, "Invalid or expired token"));
  }
}
