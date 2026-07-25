import jwt from "jsonwebtoken";
import { ENV } from "../config/env";

export interface JwtPayload {
  playerId: string;
  accountId: string;   // "${provider}:${providerAccountId}"
  displayName: string;
  avatarUrl?: string;

}

const JWT_ALGORITHM = "HS256";
const JWT_EXPIRY = "7d";

export function sign(payload: JwtPayload): string {
  return jwt.sign(payload, ENV.JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    expiresIn: JWT_EXPIRY,
  });
}

export function verify(token: string): JwtPayload {
  return jwt.verify(token, ENV.JWT_SECRET, {
    algorithms: [JWT_ALGORITHM],
  }) as JwtPayload;
}
