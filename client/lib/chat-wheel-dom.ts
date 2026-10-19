// client/lib/chat-wheel-dom.ts
//
// The lobby's quick-chat wheel: a translucent trigger dot in the bottom-left.
// Press and hold it and six canned messages fan out as a column of pills, plus
// a push-to-talk pill above them. Releasing over a pill sends it; releasing
// anywhere else cancels.
//
// A DOM port of `chat-wheel.ts` (488 lines of Phaser). Behaviour is the same —
// press-and-drag selection, hold-to-talk, stagger-in — but the layout is CSS,
// so the pointer maths and per-pill Graphics redraws disappear.
import type { NetworkManager } from "./network-manager";

export interface ChatWheelCallbacks {
  onStartTalking?: () => void;
  onStopTalking?: () => void;
  /** Fired when the wheel opens — the voice manager uses it to warm the mic. */
  onWheelOpen?: () => void;
  /** Fired when the wheel closes — releases the mic. */
  onWheelClose?: () => void;
}

export interface ChatWheel {
  destroy(): void;
}

const DEFAULT_OPTIONS = ["Djes", "Ide li?", "LOL", "Mrs", "Botina", "GG"];

export function createChatWheel(
  networkManager: NetworkManager,
  options: string[] = DEFAULT_OPTIONS,
  callbacks: ChatWheelCallbacks = {},
): ChatWheel {
  const root = document.createElement("div");
  root.className = "lobby-wheel";

  const menu = document.createElement("div");
  menu.className = "lobby-wheel__menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  // Push-to-talk sits above the canned messages, matching the old pill order.
  const ptt = document.createElement("button");
  ptt.type = "button";
  ptt.className = "lobby-wheel__pill lobby-wheel__pill--ptt";
  ptt.textContent = "🎤 Drži da govoriš";
  menu.append(ptt);

  const pills = options.map((label, i) => {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "lobby-wheel__pill";
    pill.textContent = label;
    pill.setAttribute("role", "menuitem");
    // Stagger the entrance so it reads as a fan-out rather than a pop.
    pill.style.setProperty("--stagger", `${i * 25}ms`);
    menu.append(pill);
    return pill;
  });

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "lobby-wheel__trigger";
  trigger.setAttribute("aria-label", "Brze poruke");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.textContent = "💬";

  root.append(menu, trigger);
  document.body.append(root);

  let open = false;
  let talking = false;
  let destroyed = false;

  function setOpen(next: boolean): void {
    if (open === next) return;
    open = next;
    menu.hidden = !next;
    trigger.setAttribute("aria-expanded", String(next));
    root.classList.toggle("is-open", next);
    if (next) callbacks.onWheelOpen?.();
    else callbacks.onWheelClose?.();
    if (!next && talking) {
      talking = false;
      ptt.classList.remove("is-active");
      callbacks.onStopTalking?.();
    }
  }

  /** Which pill is under the pointer, if any. */
  function pillAt(x: number, y: number): HTMLElement | null {
    const hit = document.elementFromPoint(x, y);
    if (!(hit instanceof Element)) return null;
    return hit.closest<HTMLElement>(".lobby-wheel__pill");
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if ((event.target as Element)?.closest(".lobby-wheel__trigger")) {
      event.preventDefault();
      setOpen(true);
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (!open) return;
    const pill = pillAt(event.clientX, event.clientY);
    for (const p of pills) p.classList.toggle("is-hovered", p === pill);
    // Holding the talk pill highlights it, matching the canvas version.
    const overPtt = pill === ptt;
    if (overPtt && !talking) {
      talking = true;
      ptt.classList.add("is-active");
      callbacks.onStartTalking?.();
    } else if (!overPtt && talking) {
      talking = false;
      ptt.classList.remove("is-active");
      callbacks.onStopTalking?.();
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (!open) return;
    const pill = pillAt(event.clientX, event.clientY);

    if (pill && pill !== ptt) {
      const index = pills.indexOf(pill as HTMLButtonElement);
      if (index >= 0) networkManager.sendChatMessage(options[index]);
    }

    for (const p of pills) p.classList.remove("is-hovered");
    setOpen(false);
  }

  // Clicking a pill directly (keyboard or a tap that never drags) also sends.
  pills.forEach((pill, index) => {
    pill.addEventListener("click", () => {
      networkManager.sendChatMessage(options[index]);
      setOpen(false);
    });
  });

  window.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  // A cancelled gesture (scroll, system gesture) must not leave the wheel stuck.
  window.addEventListener("pointercancel", () => setOpen(false));
  window.addEventListener("blur", () => setOpen(false));

  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (talking) callbacks.onStopTalking?.();
      root.remove();
    },
  };
}
