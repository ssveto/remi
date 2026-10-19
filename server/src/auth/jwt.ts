import jwt from "jsonwebtoken";
import { ENV } from "../config/env";

export interface AccessTokenPayload {
  playerId: string;
  accountId: string;
  displayName: string;
  avatarUrl?: string;
}

const JWT_ALGORITHM = "HS256";
const JWT_EXPIRY = "1h";
const JWT_ISSUER = "remi";
const JWT_AUDIENCE = "remi-client";

export function sign(
  payload: AccessTokenPayload,
  options: { expiresInSeconds?: number } = {},
): string {
  return jwt.sign(payload, ENV.JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    expiresIn: options.expiresInSeconds ?? JWT_EXPIRY,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

export function verify(token: string): AccessTokenPayload {
  return jwt.verify(token, ENV.JWT_SECRET, {
    algorithms: [JWT_ALGORITHM],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  }) as AccessTokenPayload;
}
