import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { SocketEvent } from "../../../../shared";
import { ClientErrorThrottle } from "../socket-rate-limiter";
import logger from "../../utils/logger";
import { installSocketEmitInstrumentation } from "./emit-instrumentation";

function makeSocket(id = "s1") {
  const emit = jest.fn().mockReturnValue(true);
  return { id, emit, data: {} } as any;
}

describe("installSocketEmitInstrumentation", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("redacts myHand before logging a MY_HAND_UPDATE", () => {
    const debug = jest
      .spyOn(logger, "debug")
      .mockImplementation(() => undefined as never);
    const socket = makeSocket();
    installSocketEmitInstrumentation(socket, new ClientErrorThrottle());

    socket.emit(SocketEvent.MY_HAND_UPDATE, {
      myHand: [{ id: "secret" }],
      version: 3,
    });

    expect(debug).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ myHand: "[redacted]", version: 3 }),
      }),
      `📤 OUTGOING PRIVATE ${SocketEvent.MY_HAND_UPDATE}`,
    );
  });

  it("redacts session tokens on ROOM_CREATED", () => {
    const debug = jest
      .spyOn(logger, "debug")
      .mockImplementation(() => undefined as never);
    const socket = makeSocket();
    installSocketEmitInstrumentation(socket, new ClientErrorThrottle());

    socket.emit(SocketEvent.ROOM_CREATED, {
      success: true,
      sessionToken: "abc",
    });

    expect(debug).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ sessionToken: "[redacted]" }),
      }),
      expect.any(String),
    );
  });

  it("logs non-sensitive payloads unchanged", () => {
    const debug = jest
      .spyOn(logger, "debug")
      .mockImplementation(() => undefined as never);
    const socket = makeSocket();
    installSocketEmitInstrumentation(socket, new ClientErrorThrottle());

    socket.emit(SocketEvent.CHAT_MESSAGE, { message: "hi" });

    expect(debug).toHaveBeenCalledWith(
      expect.objectContaining({ data: { message: "hi" } }),
      `📤 OUTGOING PRIVATE ${SocketEvent.CHAT_MESSAGE}`,
    );
  });

  it("routes ERROR emissions through the client-error throttle", () => {
    jest.spyOn(logger, "debug").mockImplementation(() => undefined as never);
    const throttle = new ClientErrorThrottle();
    const log = jest.spyOn(throttle, "log").mockImplementation(() => {});
    const socket = makeSocket();
    installSocketEmitInstrumentation(socket, throttle);

    socket.emit(SocketEvent.ERROR, { code: "X" });

    expect(log).toHaveBeenCalledWith(socket, { code: "X" });
  });

  it("still forwards to the original emit", () => {
    jest.spyOn(logger, "debug").mockImplementation(() => undefined as never);
    const socket = makeSocket();
    const original = socket.emit;
    installSocketEmitInstrumentation(socket, new ClientErrorThrottle());

    const result = socket.emit(SocketEvent.CHAT_MESSAGE, { message: "hi" });

    expect(original).toHaveBeenCalledWith(SocketEvent.CHAT_MESSAGE, {
      message: "hi",
    });
    expect(result).toBe(true);
  });
});
