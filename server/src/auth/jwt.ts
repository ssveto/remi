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


export function sign(payload: AccessTokenPayload): string {
  return jwt.sign(payload, ENV.JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    expiresIn: JWT_EXPIRY,
  });
}

export function verify(token: string): AccessTokenPayload {
  return jwt.verify(token, ENV.JWT_SECRET, {
    algorithms: [JWT_ALGORITHM],
  }) as AccessTokenPayload;
}
