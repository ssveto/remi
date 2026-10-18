// server/src/auth/socket-token.ts
//
// Access tokens are validated once at the socket handshake. A long-lived tab
// can therefore keep an authenticated socket alive well past the JWT expiry.
// This helper re-checks the token expiry captured on the socket and drops the
// stale connections; socket.io then reconnects and the client's auth callback
// refreshes the token, so the session survives without a full re-login.
//
// Kept free of socket.io imports so it can be unit-tested with plain objects.

/** Minimal socket shape required for token re-validation. */
export interface TokenBearingSocket {
  data: { tokenExp?: number; playerId?: string } | undefined;
  disconnect(close?: boolean): unknown;
}

/**
 * Disconnect every authenticated socket whose access token has expired.
 * Guest sockets (no `tokenExp`) are left alone.
 *
 * @returns the number of sockets disconnected.
 */
export function disconnectExpiredTokenSockets(
  sockets: Iterable<TokenBearingSocket>,
  nowMs: number = Date.now(),
): number {
  const nowSec = nowMs / 1000;
  let disconnected = 0;
  for (const socket of sockets) {
    const exp = socket.data?.tokenExp;
    if (typeof exp === "number" && exp <= nowSec) {
      socket.disconnect(true);
      disconnected++;
    }
  }
  return disconnected;
}

/** How often the server sweeps sockets for expired access tokens. */
export const TOKEN_RECHECK_INTERVAL_MS = 60 * 1000;
