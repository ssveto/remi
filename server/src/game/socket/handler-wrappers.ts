import type { Socket } from "socket.io";
import { ErrorCode, createError } from "../../../../shared";
import logger, { withCorrelation } from "../../utils/logger";
import type { SocketRateLimiter } from "../socket-rate-limiter";

export interface HandlerWrapperDeps {
  rateLimiter: SocketRateLimiter;
  emitError: (socket: Socket, error: ReturnType<typeof createError>) => void;
}

/**
 * Build the three handler wrappers for one connection.
 *
 * The socket is captured from the connection closure because socket.io invokes
 * listeners with the payload only. Every wrapper enters the AsyncLocalStorage
 * correlation context, logs the incoming payload, enforces the per-event rate
 * limit, and converts an uncaught handler error into INTERNAL_SERVER_ERROR
 * instead of letting it escape the socket callback.
 */
export function createHandlerWrappers(
  deps: HandlerWrapperDeps,
  socket: Socket,
) {
  const wrapHandler = <T>(
    event: string,
    handler: (socket: Socket, data: T) => void | Promise<void>,
  ) => {
    return async (data: T) => {
      return withCorrelation(socket.id, async () => {
        logger.debug({ event, socketId: socket.id, data }, `INCOMING ${event}`);

        if (!(await deps.rateLimiter.consume(event, socket))) {
          deps.emitError(socket, createError(ErrorCode.RATE_LIMIT_EXCEEDED));
          return;
        }

        try {
          await handler(socket, data);
        } catch (error) {
          logger.error(
            { error, event, socketId: socket.id },
            `❌ CRASH in handler for ${event}`,
          );
          deps.emitError(socket, createError(ErrorCode.INTERNAL_SERVER_ERROR));
        }
      });
    };
  };

  const wrapHandlerCallback = <T>(
    event: string,
    handler: (
      socket: Socket,
      data: T,
      callback?: (...args: unknown[]) => void,
    ) => void | Promise<void>,
  ) => {
    return async (data: T, callback?: (...args: unknown[]) => void) => {
      return withCorrelation(socket.id, async () => {
        logger.debug({ event, socketId: socket.id, data }, `INCOMING ${event}`);
        if (!(await deps.rateLimiter.consume(event, socket))) {
          deps.emitError(socket, createError(ErrorCode.RATE_LIMIT_EXCEEDED));
          callback?.({ success: false, error: "Rate limited" });
          return;
        }
        try {
          await handler(socket, data, callback);
        } catch (error) {
          logger.error(
            { error, event, socketId: socket.id },
            `❌ CRASH in handler for ${event}`,
          );
          deps.emitError(socket, createError(ErrorCode.INTERNAL_SERVER_ERROR));
          callback?.({ success: false, error: "Internal server error" });
        }
      });
    };
  };

  const wrapHandlerWithBinary = <T>(
    event: string,
    handler: (
      socket: Socket,
      data: T,
      buffer: ArrayBuffer,
    ) => void | Promise<void>,
  ) => {
    return async (data: T, buffer: ArrayBuffer) => {
      return withCorrelation(socket.id, async () => {
        logger.debug({ event, socketId: socket.id, data }, `INCOMING ${event}`);
        if (!(await deps.rateLimiter.consume(event, socket))) {
          deps.emitError(socket, createError(ErrorCode.RATE_LIMIT_EXCEEDED));
          return;
        }
        try {
          await handler(socket, data, buffer);
        } catch (error) {
          logger.error(
            { error, event, socketId: socket.id },
            `❌ CRASH in handler for ${event}`,
          );
          deps.emitError(socket, createError(ErrorCode.INTERNAL_SERVER_ERROR));
        }
      });
    };
  };

  return { wrapHandler, wrapHandlerCallback, wrapHandlerWithBinary };
}
