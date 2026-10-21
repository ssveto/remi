// server/src/game/protocol-metrics.test.ts
//
// Protocol counters back GET /metrics. The decode-drift counter is the canary:
// if it moves, a client's card dictionary fell out of step with the server's,
// which means a wire-encoding bug rather than a player problem.
import { describe, expect, it } from "@jest/globals";
import { ProtocolMetrics } from "./protocol-metrics";

describe("ProtocolMetrics", () => {
  it("counts broadcast volume per event", () => {
    const metrics = new ProtocolMetrics();

    metrics.recordBroadcast("gameStateUpdate", [{ version: 1 }]);
    metrics.recordBroadcast("gameStateUpdate", [{ version: 2 }]);
    metrics.recordBroadcast("myHandUpdate", [{ myHand: [] }]);

    const snapshot = metrics.snapshot();
    expect(snapshot.broadcasts.gameStateUpdate.count).toBe(2);
    expect(snapshot.broadcasts.gameStateUpdate.bytes).toBeGreaterThan(0);
    expect(snapshot.broadcasts.myHandUpdate.count).toBe(1);
  });

  it("measures binary frames by byte length", () => {
    const metrics = new ProtocolMetrics();
    metrics.recordBroadcast("voiceClip", [{ from: "p1" }, new ArrayBuffer(64)]);

    expect(
      metrics.snapshot().broadcasts.voiceClip.bytes,
    ).toBeGreaterThanOrEqual(64);
  });

  it("counts ack failures by code", () => {
    const metrics = new ProtocolMetrics();
    metrics.recordAckFailure("WRONG_PHASE");
    metrics.recordAckFailure("WRONG_PHASE");
    metrics.recordAckFailure("NOT_YOUR_TURN");

    expect(metrics.snapshot().ackFailures).toEqual({
      WRONG_PHASE: 2,
      NOT_YOUR_TURN: 1,
    });
  });

  it("counts resyncs by reason and flags decode drift separately", () => {
    const metrics = new ProtocolMetrics();
    metrics.recordResync("reconnect");
    metrics.recordResync("timeout");
    metrics.recordResync("decode-drift");

    const snapshot = metrics.snapshot();
    expect(snapshot.resyncs).toEqual({
      reconnect: 1,
      timeout: 1,
      "decode-drift": 1,
    });
    // The canary only counts drift, not routine resyncs.
    expect(snapshot.syncRequired).toBe(1);
  });

  it("counts replayed acks", () => {
    const metrics = new ProtocolMetrics();
    metrics.recordAckReplay();
    metrics.recordAckReplay();
    expect(metrics.snapshot().ackReplays).toBe(2);
  });

  it("returns a copy, not the live counters", () => {
    const metrics = new ProtocolMetrics();
    metrics.recordAckFailure("X");

    const snapshot = metrics.snapshot();
    snapshot.ackFailures.X = 99;

    expect(metrics.snapshot().ackFailures.X).toBe(1);
  });
});
