// client/lib/chat-messages-dom.ts
//
// Incoming chat, stacked in the middle of the screen. A DOM port of
// `chat-message-display.ts`: same three-message cap, same four-second fade,
// same slide-in and reflow so older messages push down by their real height.
//
// DOM makes the reflow trivial — the browser measures the message boxes — so
// the old fixed-height assumption and manual y accumulation are gone.
//
// The styles ship with the widget rather than with the lobby: a match can be
// reached without ever opening the lobby.
import "./chat-overlay.css";
import { getActivePalette, hex, lighten } from "./palette";
import { chatMessagesPoint } from "./overlay-anchors";

interface ActiveMessage {
  node: HTMLElement;
  timer: number;
}

/** How many messages stay visible at once. */
const MAX_MESSAGES = 3;
/** How long a message lives before it fades, in ms. */
const LIFETIME_MS = 4000;

export interface ChatMessages {
  addMessage(playerName: string, text: string, isMe?: boolean): void;
  clear(): void;
  destroy(): void;
}

export function createChatMessages(): ChatMessages {
  const root = document.createElement("div");
  root.className = "lobby-chat-messages";
  root.setAttribute("aria-live", "polite");
  root.setAttribute("aria-relevant", "add");
  document.body.append(root);

  const messages: ActiveMessage[] = [];
  let destroyed = false;

  /**
   * Anchor the stack in the middle of the screen, as both the lobby and the
   * match used to.
   *
   * `top` rather than `bottom`, so the newest message stays put at the anchor
   * and older ones move down — which is what the canvas version did. The
   * horizontal anchor is the centre: the old scene pinned the *left edge* at
   * `centerX - 120`, the middle of the 240px box it drew.
   *
   * The corner is not an option any more: the quick-chat trigger lives there
   * in the lobby, and on a phone the two were touching. Messages are short
   * lived, so overlapping the content behind them for four seconds is fine.
   */
  function place(): void {
    const point = chatMessagesPoint();
    root.style.left = `${point.x}px`;
    root.style.top = `${point.y}px`;
    root.style.translate = "-50% 0";
    root.style.right = "auto";
    root.style.bottom = "auto";
  }
  place();
  window.addEventListener("resize", place, { passive: true });
  window.addEventListener("orientationchange", place, { passive: true });

  function applyTheme(): void {
    const p = getActivePalette();
    root.style.setProperty("--msg-surface", hex(p.surface));
    root.style.setProperty("--msg-me", hex(p.primary));
    root.style.setProperty("--msg-other", hex(lighten(p.secondary, 0.25)));
  }

  function removeMessage(entry: ActiveMessage): void {
    const index = messages.indexOf(entry);
    if (index === -1) return;
    messages.splice(index, 1);
    window.clearTimeout(entry.timer);
    // Fade out, then drop it from the flow so the stack reflows.
    entry.node.classList.add("is-leaving");
    window.setTimeout(() => entry.node.remove(), 250);
  }

  function removeOldest(): void {
    const oldest = messages[messages.length - 1];
    if (oldest) removeMessage(oldest);
  }

  return {
    addMessage(playerName: string, text: string, isMe = false): void {
      if (destroyed) return;
      applyTheme();

      // The newest message goes on top; the stack pushes older ones down.
      if (messages.length >= MAX_MESSAGES) removeOldest();

      const node = document.createElement("div");
      node.className = `lobby-chat-message${isMe ? " is-me" : ""}`;

      const name = document.createElement("span");
      name.className = "lobby-chat-message__name";
      name.textContent = playerName;

      const body = document.createElement("span");
      body.className = "lobby-chat-message__text";
      body.textContent = text;

      node.append(name, body);
      root.prepend(node);

      // One frame later so the entry transition runs from the offset state.
      requestAnimationFrame(() => node.classList.add("is-in"));

      const entry: ActiveMessage = { node, timer: 0 };
      entry.timer = window.setTimeout(() => removeMessage(entry), LIFETIME_MS);
      messages.unshift(entry);
    },

    clear(): void {
      for (const m of messages.splice(0)) {
        window.clearTimeout(m.timer);
        m.node.remove();
      }
    },

    destroy(): void {
      destroyed = true;
      this.clear();
      window.removeEventListener("resize", place);
      window.removeEventListener("orientationchange", place);
      root.remove();
    },
  };
}
