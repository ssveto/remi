import logger, {
  correlationStorage,
  getCorrelationId,
} from "../../utils/logger";

/**
 * Owns every scheduled background timer so shutdown can clear them all.
 *
 * Each timer re-establishes the correlation context it was scheduled under and
 * contains callback failures: a throw here would otherwise escape setTimeout,
 * hit the process-level uncaughtException handler and take the whole server
 * down with it.
 */
export class TimerRegistry {
  readonly timers = new Map<string, NodeJS.Timeout>();

  schedule(id: string, callback: () => void, delayMs: number): NodeJS.Timeout {
    this.clear(id);

    // Capture the correlation ID active at the exact moment the timer is
    // scheduled, and derive a sub-ID for timer-driven execution chains.
    const parentId = getCorrelationId();
    const timerCorrelationId =
      parentId && parentId !== "no-correlation"
        ? `${parentId}_timer_${id}`
        : `system_timer_${id}`;

    const timer = setTimeout(() => {
      correlationStorage.run({ correlationId: timerCorrelationId }, () => {
        logger.debug({ timerId: id }, "Background timer executing");

        this.timers.delete(id);
        try {
          callback();
        } catch (err) {
          logger.error(
            { err, timerId: id },
            "Background timer callback threw — room state may be inconsistent",
          );
        }
      });
    }, delayMs);

    this.timers.set(id, timer);
    return timer;
  }

  clear(id: string): void {
    const existingTimer = this.timers.get(id);
    if (existingTimer) {
      logger.debug({ timerId: id }, "Background timer cleared/cancelled");
      clearTimeout(existingTimer);
      this.timers.delete(id);
    }
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}
