// Timer ownership and callback containment. A throw inside a setTimeout
// callback reaches the process-level uncaughtException handler in
// server/src/index.ts, which exits the process and takes every other room with
// it — so the registry must contain it.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import logger from "../../utils/logger";
import { TimerRegistry } from "./timer-registry";

describe("TimerRegistry", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("runs a scheduled callback and deregisters it", () => {
    const timers = new TimerRegistry();
    const ran = jest.fn();

    timers.schedule("t1", ran, 10);
    expect(timers.timers.has("t1")).toBe(true);

    jest.advanceTimersByTime(10);

    expect(ran).toHaveBeenCalledTimes(1);
    expect(timers.timers.has("t1")).toBe(false);
  });

  it("replaces an existing timer with the same id", () => {
    const timers = new TimerRegistry();
    const first = jest.fn();
    const second = jest.fn();

    timers.schedule("t1", first, 10);
    timers.schedule("t1", second, 10);
    jest.advanceTimersByTime(10);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("clears a pending timer", () => {
    const timers = new TimerRegistry();
    const ran = jest.fn();

    timers.schedule("t1", ran, 10);
    timers.clear("t1");
    jest.advanceTimersByTime(10);

    expect(ran).not.toHaveBeenCalled();
    expect(timers.timers.has("t1")).toBe(false);
  });

  it("dispose clears every pending timer", () => {
    const timers = new TimerRegistry();
    const ran = jest.fn();

    timers.schedule("a", ran, 10);
    timers.schedule("b", ran, 20);
    timers.dispose();
    jest.advanceTimersByTime(50);

    expect(ran).not.toHaveBeenCalled();
    expect(timers.timers.size).toBe(0);
  });

  it("logs and swallows a throwing callback instead of escaping", () => {
    jest.spyOn(logger, "error").mockImplementation(() => undefined as never);
    const onUncaught = jest.fn();
    process.once("uncaughtException", onUncaught);
    const timers = new TimerRegistry();

    timers.schedule(
      "boom_ROOM1",
      () => {
        throw new Error("engine blew up");
      },
      10,
    );

    expect(() => jest.advanceTimersByTime(10)).not.toThrow();
    // The timer is deregistered so a stale id can't be re-cleared later.
    expect(timers.timers.has("boom_ROOM1")).toBe(false);
    expect(onUncaught).not.toHaveBeenCalled();

    process.removeListener("uncaughtException", onUncaught);
  });

  it("still runs later timers after one callback fails", () => {
    jest.spyOn(logger, "error").mockImplementation(() => undefined as never);
    const timers = new TimerRegistry();
    const ran = jest.fn();

    timers.schedule(
      "first_ROOM1",
      () => {
        throw new Error("nope");
      },
      10,
    );
    timers.schedule("second_ROOM1", ran, 20);

    jest.advanceTimersByTime(20);

    expect(ran).toHaveBeenCalledTimes(1);
  });
});
