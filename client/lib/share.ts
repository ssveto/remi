// client/lib/share.ts
//
// Sharing a room invite.
//
// Prefers the native share sheet (`navigator.share`), because that is where the
// conversation already is on a phone — WhatsApp, Viber, Signal. Falls back to the
// clipboard, which is all a desktop browser can offer, and to nothing at all
// where neither exists (older browsers, non-secure contexts).
//
// The result is reported rather than thrown so the caller can show the right
// message: shared, copied, or "copy this yourself".

export type ShareOutcome = "shared" | "copied" | "cancelled" | "unavailable";

/** The slice of `navigator` this module needs, so tests can stand in for it. */
export interface ShareCapableNavigator {
  share?: (data: {
    title?: string;
    text?: string;
    url?: string;
  }) => Promise<void>;
  clipboard?: { writeText?: (text: string) => Promise<void> };
}

export interface ShareOptions {
  title: string;
  text: string;
  url: string;
  /** Injected for tests; defaults to the real `navigator`. */
  nav?: ShareCapableNavigator;
}

/**
 * Share an invite, preferring the native sheet and falling back to the clipboard.
 *
 * The clipboard fallback receives `text` and `url` together: a bare URL pasted
 * into a chat loses the "what is this" context that the share sheet carries.
 */
export async function shareInvite(
  options: ShareOptions,
): Promise<ShareOutcome> {
  const nav = options.nav ?? (navigator as ShareCapableNavigator);

  if (typeof nav.share === "function") {
    try {
      await nav.share({
        title: options.title,
        text: options.text,
        url: options.url,
      });
      return "shared";
    } catch (err) {
      // A dismissed sheet rejects with AbortError. That is a choice, not a
      // failure: do not follow it with a clipboard write the player did not ask
      // for.
      if (err instanceof Error && err.name === "AbortError") return "cancelled";
      // Any other failure (NotAllowedError outside a user gesture, a browser
      // that advertises share but refuses the payload) falls through.
    }
  }

  if (typeof nav.clipboard?.writeText === "function") {
    try {
      await nav.clipboard.writeText(`${options.text}\n${options.url}`);
      return "copied";
    } catch {
      /* clipboard blocked — report as unavailable */
    }
  }

  return "unavailable";
}
