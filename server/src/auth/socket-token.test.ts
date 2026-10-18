// server/src/auth/socket-token.test.ts
//
// Coverage for the post-handshake token re-validation sweep: authenticated
// sockets whose access token has expired must be dropped, while guests and
// still-valid sessions are left connected.
import { describe, expect, it, jest } from "@jest/globals";
import { disconnectExpiredTokenSockets } from "./socket-token";

function makeSocket(tokenExp?: number, playerId = "p1") {
  const disconnect = jest.fn();
  return {
    disconnect,
    socket: {
      data: { tokenExp, playerId },
      disconnect,
    },
  };
}

describe("disconnectExpiredTokenSockets", () => {
  const NOW_MS = 1_700_000_000_000; // fixed clock

  it("disconnects a socket whose token expired in the past", () => {
    const { socket, disconnect } = makeSocket(NOW_MS / 1000 - 60);

    const dropped = disconnectExpiredTokenSockets([socket], NOW_MS);

    expect(dropped).toBe(1);
    expect(disconnect).toHaveBeenCalledWith(true);
  });

  it("keeps a socket whose token is still valid", () => {
    const { socket, disconnect } = makeSocket(NOW_MS / 1000 + 3600);

    const dropped = disconnectExpiredTokenSockets([socket], NOW_MS);

    expect(dropped).toBe(0);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("disconnects exactly at the expiry boundary", () => {
    const { socket, disconnect } = makeSocket(NOW_MS / 1000);

    expect(disconnectExpiredTokenSockets([socket], NOW_MS)).toBe(1);
    expect(disconnect).toHaveBeenCalledWith(true);
  });

  it("ignores guest sockets that never carried a token", () => {
    const { socket, disconnect } = makeSocket(undefined);

    expect(disconnectExpiredTokenSockets([socket], NOW_MS)).toBe(0);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("sweeps a mixed set and reports only the expired ones", () => {
    const expiredA = makeSocket(NOW_MS / 1000 - 1, "a");
    const valid = makeSocket(NOW_MS / 1000 + 999, "b");
    const expiredB = makeSocket(NOW_MS / 1000 - 5000, "c");
    const guest = makeSocket(undefined, "d");

    const dropped = disconnectExpiredTokenSockets(
      [expiredA.socket, valid.socket, expiredB.socket, guest.socket],
      NOW_MS,
    );

    expect(dropped).toBe(2);
    expect(expiredA.disconnect).toHaveBeenCalled();
    expect(expiredB.disconnect).toHaveBeenCalled();
    expect(valid.disconnect).not.toHaveBeenCalled();
    expect(guest.disconnect).not.toHaveBeenCalled();
  });
});
