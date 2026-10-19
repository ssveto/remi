import type { Socket } from "socket.io";
import { SocketEvent } from "../../../../shared";
import logger from "../../utils/logger";
import type { ClientErrorThrottle } from "../socket-rate-limiter";

function isSensitiveEvent(event: string): boolean {
  return (
    event === SocketEvent.MY_HAND_UPDATE ||
    event === SocketEvent.ROOM_CREATED ||
    event === SocketEvent.ROOM_JOINED ||
    event === SocketEvent.GAME_STATE_UPDATE
  );
}

function redactSensitiveData(event: string, data: unknown): unknown {
  if (!data || typeof data !== "object") return data;
  const obj = data as Record<string, unknown>;
  if (event === SocketEvent.MY_HAND_UPDATE)
    return { ...obj, myHand: "[redacted]" };
  if (event === SocketEvent.ROOM_CREATED || event === SocketEvent.ROOM_JOINED) {
    const copy = { ...obj };
    if (copy.sessionToken) copy.sessionToken = "[redacted]";
    return copy;
  }
  if (event === SocketEvent.GAME_STATE_UPDATE) {
    const copy = { ...obj };
    if (copy.myHand) copy.myHand = "[redacted]";
    return copy;
  }
  return data;
}

/**
 * Wrap `socket.emit` so every outgoing private event is logged, sensitive
 * payloads are redacted, and rejected client moves pass through the log
 * throttle.
 */
export function installSocketEmitInstrumentation(
  socket: Socket,
  throttle: ClientErrorThrottle,
): void {
  const self = { clientErrorThrottle: throttle };
  const originalEmit = socket.emit;
  socket.emit = function (event: string, ...args: unknown[]): boolean {
    if (event === SocketEvent.ERROR) {
      self.clientErrorThrottle.log(socket, args[0]);
    }
    if (!isSensitiveEvent(event)) {
      logger.debug(
        { event, targetSocketId: socket.id, data: args[0] },
        `📤 OUTGOING PRIVATE ${event}`,
      );
    } else {
      logger.debug(
        {
          event,
          targetSocketId: socket.id,
          data: redactSensitiveData(event, args[0]),
        },
        `📤 OUTGOING PRIVATE ${event}`,
      );
    }
    return originalEmit.apply(socket, [event, ...args]);
  };
}
