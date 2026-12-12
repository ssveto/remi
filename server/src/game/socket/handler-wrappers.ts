import type { Socket } from "socket.io";
import { ErrorCode, createError } from "../../../../shared";
import type { ActionAck } from "../../../../shared/types/socket-events";
import logger, { withCorrelation } from "../../utils/logger";
import type { SocketRateLimiter } from "../socket-rate-limiter";
import type { ActionDedupe } from "./action-dedupe";
import type { ProtocolMetrics } from "../protocol-metrics";

/**
 * Actions that are idempotent by nature and therefore not worth remembering.
 * A reorder applied twice lands on the same order.
 */
const NON_DEDUPED_ACTIONS: ReadonlySet<string> = new Set(["reorderHand"]);

export interface HandlerWrapperDeps {
  rateLimiter: SocketRateLimiter;
  emitError: (socket: Socket, error: ReturnType<typeof createError>) => void;
  /** Shared across connections so a retry on a new socket is recognised. */
  dedupe?: ActionDedupe;
  /** Optional protocol counters (ack failures, replays). */
  metrics?: ProtocolMetrics;
  /**
   * Called for every accepted inbound event.
   *
   * This is the one place every client action passes through, so it is where
   * "the player is still here" is recorded: the turn clock is an inactivity
   * timer, and reordering the hand or sending chat has to count as activity.
   */
  noteClientActivity?: (socket: Socket) => void;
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

        deps.noteClientActivity?.(socket);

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
          callback?.({ success: false, error: "Previše zahtjeva" });
          return;
        }
        deps.noteClientActivity?.(socket);
        try {
          await handler(socket, data, callback);
        } catch (error) {
          logger.error(
            { error, event, socketId: socket.id },
            `❌ CRASH in handler for ${event}`,
          );
          deps.emitError(socket, createError(ErrorCode.INTERNAL_SERVER_ERROR));
          callback?.({ success: false, error: "Interna greška servera" });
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
        deps.noteClientActivity?.(socket);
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

  /**
   * Wrap a gameplay action so it always acknowledges its outcome.
   *
   * Every gameplay emit carries a `requestId` and gets exactly one `ActionAck`
   * back: success with the produced state version, or a rejection with the
   * error code. The client no longer has to infer success from a later state
   * broadcast, so an optimistic UI change can be rolled back precisely.
   *
   * A client that sends no ack callback still gets the legacy ERROR event, so
   * older bundles keep working during a deploy window.
   */
  const wrapActionHandler = <T extends { requestId?: string }>(
    event: string,
    handler: (
      socket: Socket,
      data: T,
      ack: (result: Omit<ActionAck, "requestId">) => void,
    ) => void | Promise<void>,
  ) => {
    return async (data: T, callback?: (ack: ActionAck) => void) => {
      return withCorrelation(socket.id, async () => {
        logger.debug({ event, socketId: socket.id }, `INCOMING ${event}`);

        const requestId = data?.requestId ?? "";
        const playerKey = socket.data.playerId ?? socket.id;
        const dedupe = NON_DEDUPED_ACTIONS.has(event) ? undefined : deps.dedupe;

        const acknowledge = (result: Omit<ActionAck, "requestId">): void => {
          if (callback) {
            // The ack is the authoritative answer: the client shows the message
            // and decides whether to resync. Emitting the legacy ERROR as well
            // would deliver the same rejection twice.
            callback({ requestId, ...result });
            return;
          }
          // No ack callback (an older bundle, or a non-JS client): keep the
          // legacy ERROR event so a failure is still reported.
          if (!result.ok) {
            deps.emitError(
              socket,
              createError(
                (result.code as ErrorCode) ?? ErrorCode.UNKNOWN_ERROR,
                result.message,
              ),
            );
          }
        };

        // Every action is answered exactly once, and remembered so a retry of
        // the same intent is answered instead of applied again.
        const ack = (result: Omit<ActionAck, "requestId">): void => {
          if (!result.ok) {
            deps.metrics?.recordAckFailure(
              (result.code as string) ?? ErrorCode.UNKNOWN_ERROR,
            );
          }
          dedupe?.remember(playerKey, requestId, result);
          acknowledge(result);
        };

        // A retried intent (the client lost the socket mid-action) must not run
        // twice: a discard replayed would remove a second card. Re-send the
        // original outcome instead.
        const replay = dedupe?.recall(playerKey, requestId);
        if (replay) {
          logger.info(
            { event, socketId: socket.id, requestId },
            "Replaying ack for a retried action",
          );
          deps.metrics?.recordAckReplay();
          acknowledge(replay.result as Omit<ActionAck, "requestId">);
          return;
        }

        if (!(await deps.rateLimiter.consume(event, socket))) {
          ack({
            ok: false,
            code: ErrorCode.RATE_LIMIT_EXCEEDED,
            message: "Previše radnji, uspori malo",
          });
          return;
        }

        // Every gameplay action — including a move the rules reject — is proof
        // the player is still at the table, so it restarts the turn clock.
        deps.noteClientActivity?.(socket);

        try {
          await handler(socket, data, ack);
        } catch (error) {
          logger.error(
            { error, event, socketId: socket.id },
            `❌ CRASH in handler for ${event}`,
          );
          ack({
            ok: false,
            code: ErrorCode.INTERNAL_SERVER_ERROR,
            message: "Interna greška servera",
          });
        }
      });
    };
  };

  return {
    wrapHandler,
    wrapHandlerCallback,
    wrapHandlerWithBinary,
    wrapActionHandler,
  };
}
