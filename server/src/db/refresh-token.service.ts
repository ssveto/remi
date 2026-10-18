import crypto from "node:crypto";
import { ENV } from "../config/env";
import * as refreshTokenRepo from "../db/refresh-tokens.repository";

interface RefreshTokenResult {
  token: string; // raw opaque token (given to client)
  expiresAt: Date;
}

function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export async function createRefreshToken(
  playerId: string,
): Promise<RefreshTokenResult> {
  const raw = crypto.randomBytes(40).toString("hex");
  const hash = hashToken(raw);
  const expiresAt = new Date(
    Date.now() + ENV.REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
  );
  await refreshTokenRepo.insert(playerId, hash, expiresAt);
  return { token: raw, expiresAt };
}

export async function validateRefreshToken(
  rawToken: string,
): Promise<{ playerId: string; tokenId: string } | null> {
  const hash = hashToken(rawToken);
  const record = await refreshTokenRepo.findByHash(hash);
  if (!record) return null;
  if (record.revoked) return null;
  if (new Date() > record.expiresAt) return null;
  return { playerId: record.playerId, tokenId: record.id };
}

export async function revokeRefreshToken(rawToken: string): Promise<void> {
  const hash = hashToken(rawToken);
  const record = await refreshTokenRepo.findByHash(hash);
  if (record) await refreshTokenRepo.revoke(record.id);
}

export async function revokeAllPlayerTokens(playerId: string): Promise<void> {
  await refreshTokenRepo.revokeAllByPlayer(playerId);
}

export async function rotateRefreshToken(
  rawToken: string,
): Promise<{ token: string; expiresAt: Date; playerId: string } | null> {
  const result = await validateRefreshToken(rawToken);
  if (!result) return null;

  // Compare-and-set: only one concurrent caller can flip this row from
  // revoked=false -> revoked=true. If this call flips 0 rows, someone else
  // already rotated (or revoked) the token — treat as replay/breach and
  // revoke every device for this player.
  const wasActive = await refreshTokenRepo.revokeIfActive(result.tokenId);
  if (!wasActive) {
    await refreshTokenRepo.revokeAllByPlayer(result.playerId);
    return null;
  }

  const newToken = await createRefreshToken(result.playerId);
  return { ...newToken, playerId: result.playerId };
}
