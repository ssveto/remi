// client/__tests__/share.test.ts
//
// Sharing prefers the native sheet, because that is where the conversation
// already is. Two behaviours matter beyond "it works": a cancelled sheet must
// not be followed by a clipboard write the player did not ask for, and a browser
// with neither API must report that honestly rather than appearing to succeed.
import { describe, expect, it, jest } from "@jest/globals";
import { shareInvite, type ShareCapableNavigator } from "../lib/share";

const INVITE = {
  title: "Remi",
  text: "Pridruži mi se u Remiju! Kod sobe: ABC123",
  url: "https://remi.ba/?room=ABC123",
};

describe("shareInvite", () => {
  it("uses the native share sheet when there is one", async () => {
    const share = jest.fn(async (_data: ShareData) => {});
    const nav: ShareCapableNavigator = { share };

    await expect(shareInvite({ ...INVITE, nav })).resolves.toBe("shared");
    expect(share).toHaveBeenCalledWith({
      title: INVITE.title,
      text: INVITE.text,
      url: INVITE.url,
    });
  });

  it("reports a dismissed sheet as cancelled, without touching the clipboard", async () => {
    const share = jest.fn(async (_data: ShareData) => {
      const err = new Error("Share canceled");
      err.name = "AbortError";
      throw err;
    });
    const writeText = jest.fn(async (_text: string) => {});
    const nav: ShareCapableNavigator = {
      share,
      clipboard: { writeText },
    };

    await expect(shareInvite({ ...INVITE, nav })).resolves.toBe("cancelled");
    // A dismissal is a choice; copying anyway would be a surprise.
    expect(writeText).not.toHaveBeenCalled();
  });

  it("falls back to the clipboard when sharing is refused", async () => {
    // e.g. NotAllowedError outside a user gesture.
    const share = jest.fn(async (_data: ShareData) => {
      throw new Error("Not allowed");
    });
    const writeText = jest.fn(async (_text: string) => {});
    const nav: ShareCapableNavigator = { share, clipboard: { writeText } };

    await expect(shareInvite({ ...INVITE, nav })).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith(`${INVITE.text}\n${INVITE.url}`);
  });

  it("uses the clipboard on desktop, where share does not exist", async () => {
    const writeText = jest.fn(async (_text: string) => {});
    const nav: ShareCapableNavigator = { clipboard: { writeText } };

    await expect(shareInvite({ ...INVITE, nav })).resolves.toBe("copied");
  });

  it("copies text and url together, so the message keeps its context", async () => {
    const writeText = jest.fn(async (_text: string) => {});
    const nav: ShareCapableNavigator = { clipboard: { writeText } };

    await shareInvite({ ...INVITE, nav });

    const copied = String(writeText.mock.calls[0]?.[0] ?? "");
    expect(copied).toContain(INVITE.text);
    expect(copied).toContain(INVITE.url);
  });

  it("reports unavailable when neither API exists", async () => {
    await expect(shareInvite({ ...INVITE, nav: {} })).resolves.toBe(
      "unavailable",
    );
  });

  it("reports unavailable when the clipboard is blocked", async () => {
    const writeText = jest.fn(async (_text: string) => {
      throw new Error("denied");
    });
    const nav: ShareCapableNavigator = { clipboard: { writeText } };

    await expect(shareInvite({ ...INVITE, nav })).resolves.toBe("unavailable");
  });
});
