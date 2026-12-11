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
//
// The styles ship with the widget rather than with the lobby: a match can be
// reached without ever opening the lobby.
import "./chat-overlay.css";
import type { NetworkManager } from "./network-manager";
import { chatWheelPoint } from "./overlay-anchors";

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

/**
 * Where the trigger lives.
 *
 * `game` restores the Phaser anchor inside the play area, so the button sits
 * above the hand instead of on top of it. `lobby` parks it in the bottom-left
 * corner, clear of the player list (which is on the right).
 */
export type ChatWheelVariant = "lobby" | "game";

const DEFAULT_OPTIONS = ["Djes", "Ide li?", "LOL", "Mrs", "Botina", "GG"];

export function createChatWheel(
  networkManager: NetworkManager,
  options: string[] = DEFAULT_OPTIONS,
  callbacks: ChatWheelCallbacks = {},
  variant: ChatWheelVariant = "lobby",
): ChatWheel {
  const root = document.createElement("div");
  root.className = "lobby-wheel";
  root.dataset.variant = variant;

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

  /**
   * Park the trigger centre on the old in-game anchor.
   *
   * The lobby is left alone: it uses the CSS corner, and the class is on the
   * root so the stylesheet can open the pill column in the right direction.
   */
  function place(): void {
    if (variant !== "game") return;
    const point = chatWheelPoint();
    root.style.left = `${point.x}px`;
    root.style.top = `${point.y}px`;
    // Anchored by the centre: the trigger is the only in-flow child.
    root.style.translate = "-50% -50%";
    root.style.right = "auto";
    root.style.bottom = "auto";
  }
  place();

  let open = false;
  let talking = false;
  let destroyed = false;
  /** Where the current press started, for telling a tap from a drag. */
  let pressStart: { x: number; y: number } | null = null;
  /**
   * When a pill was sent on `pointerup`. The browser follows with a `click`,
   * which would send the same message a second time.
   */
  let pillSentAt = 0;

  /** Movement under this many px still counts as a tap, not a drag. */
  const TAP_SLOP = 10;

  function setOpen(next: boolean): void {
    if (open === next) return;
    open = next;
    menu.hidden = !next;
    trigger.setAttribute("aria-expanded", String(next));
    root.classList.toggle("is-open", next);
    if (next) {
      keepColumnOnScreen();
      callbacks.onWheelOpen?.();
    } else {
      // Reset the nudge so the next open measures from the CSS position.
      menu.style.bottom = "";
      callbacks.onWheelClose?.();
    }
    if (!next && talking) {
      talking = false;
      ptt.classList.remove("is-active");
      callbacks.onStopTalking?.();
    }
  }

  /**
   * The column grows upward from the trigger, and on a very short screen (or
   * with the in-game trigger sitting high on the play area) its top can clear
   * the viewport. Nudge it down by the overlap instead of clipping the
   * push-to-talk pill.
   */
  function keepColumnOnScreen(): void {
    menu.style.bottom = "";
    const margin = 8;
    const top = menu.getBoundingClientRect().top;
    if (top >= margin) return;
    menu.style.bottom = `${top - margin}px`;
  }

  /** Which pill is under the pointer, if any. */
  function pillAt(x: number, y: number): HTMLElement | null {
    const hit = document.elementFromPoint(x, y);
    if (!(hit instanceof Element)) return null;
    return hit.closest<HTMLElement>(".lobby-wheel__pill");
  }

  function isOnTrigger(event: PointerEvent | MouseEvent): boolean {
    const target = event.target as Element | null;
    if (target?.closest(".lobby-wheel__trigger")) return true;
    // A cancelled pointerdown can leave the release without a target.
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    return !!(hit && hit.closest(".lobby-wheel__trigger"));
  }

  function sendPill(pill: HTMLElement): void {
    const index = pills.indexOf(pill as HTMLButtonElement);
    if (index < 0) return;
    pillSentAt = Date.now();
    networkManager.sendChatMessage(options[index]);
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (!isOnTrigger(event)) return;
    event.preventDefault();
    // Tapping the button again closes the wheel.
    pressStart = { x: event.clientX, y: event.clientY };
    setOpen(!open);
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
    if (!open) {
      pressStart = null;
      return;
    }
    const pill = pillAt(event.clientX, event.clientY);
    const start = pressStart;
    pressStart = null;

    if (pill && pill !== ptt) {
      sendPill(pill);
      for (const p of pills) p.classList.remove("is-hovered");
      setOpen(false);
      return;
    }

    if (!pill && start && isOnTrigger(event)) {
      const moved = Math.hypot(
        event.clientX - start.x,
        event.clientY - start.y,
      );
      // Pressed and released on the button without dragging onto a pill: a tap,
      // which leaves the wheel open so a message can be chosen next. Releasing
      // after a drag, or anywhere else, cancels as before.
      if (moved <= TAP_SLOP) return;
    }

    for (const p of pills) p.classList.remove("is-hovered");
    setOpen(false);
  }

  /*
   * A tap on a pill sends it. `pointerup` normally handles that, so this only
   * covers keyboard activation — a click with `detail === 0`. The timestamp
   * guard stops the click that follows a pointer release from sending twice.
   */
  pills.forEach((pill) => {
    pill.addEventListener("click", (event) => {
      if (event.detail !== 0 && Date.now() - pillSentAt < 500) return;
      sendPill(pill);
      setOpen(false);
    });
  });

  // Keyboard activation of the trigger: Enter/Space produce a click with no
  // pointer press, which the pointer handlers above never see.
  trigger.addEventListener("click", (event) => {
    if (event.detail !== 0) return;
    setOpen(!open);
  });

  const onPointerCancel = (): void => setOpen(false);
  const onBlur = (): void => setOpen(false);

  window.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  // A cancelled gesture (scroll, system gesture) must not leave the wheel stuck.
  window.addEventListener("pointercancel", onPointerCancel);
  window.addEventListener("blur", onBlur);

  /**
   * The wheel sits outside `.lobby-screen`, so it does not inherit that
   * screen's `user-select: none`. CSS covers the usual selection path; this
   * also stops the desktop right-click / Android long-press menu, which would
   * otherwise offer to copy the pill label or the 💬 glyph.
   */
  function onContextMenu(event: Event): void {
    event.preventDefault();
  }
  root.addEventListener("contextmenu", onContextMenu);

  // The anchor is viewport-dependent (ENVELOP scale + crop), so it has to be
  // recomputed exactly like the old scene's `updateLayout` did.
  window.addEventListener("resize", place, { passive: true });
  window.addEventListener("orientationchange", place, { passive: true });

  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", place);
      window.removeEventListener("orientationchange", place);
      root.removeEventListener("contextmenu", onContextMenu);
      if (talking) callbacks.onStopTalking?.();
      root.remove();
    },
  };
}
