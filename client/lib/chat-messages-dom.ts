// client/lib/chat-messages-dom.ts
//
// Incoming lobby chat, stacked in the top-left. A DOM port of
// `chat-message-display.ts`: same three-message cap, same four-second fade,
// same slide-in and reflow so older messages push down by their real height.
//
// DOM makes the reflow trivial — the browser measures the message boxes — so
// the old fixed-height assumption and manual y accumulation are gone.
import { getActivePalette, hex, lighten } from "./palette";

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
      root.remove();
    },
  };
}
