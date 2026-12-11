// client/lib/minigame/lounge-modal.ts
//
// The waiting-lounge mini-game: a small overlay with a canvas inside it.
//
// Deliberately a plain DOM widget rather than a Phaser scene, for three reasons:
//
//  - it is mounted outside the engine, so it does not exist until opened and
//    costs nothing while you are playing;
//  - the lobby has no Phaser instance at all, and this has to work there too;
//  - the loop can be stopped outright on `visibilitychange`, which a background
//    Phaser scene cannot do for a single overlay.
//
// This file is the shell only: tabs, canvas, loop, input and high scores. What
// each game does lives in its own module — see `registry.ts` for the list.
//
// One rule the shell enforces: **the loop is only ever running while the modal
// is open and visible**. A mini-game that keeps ticking behind the table would
// burn a phone battery for nothing.
import "./lounge-modal.css";
import type { GameInstance, MiniGameDefinition } from "./contracts";
import { readBest, writeBest } from "./minigame-best";
import { MINI_GAMES } from "./registry";

/** How long the "your turn" banner stays up before the modal closes. */
export const TURN_WARNING_MS = 1000;

export interface LoungeModal {
  open(): void;
  close(): void;
  destroy(): void;
  isOpen(): boolean;
  /**
   * Show a banner in the modal and close it after `countdownMs`.
   *
   * Used when it becomes the player's turn, or when the match starts. If the
   * modal is closed this does nothing, so callers can fire it unconditionally.
   */
  alertThenClose(message: string, countdownMs?: number): void;
}

export interface LoungeModalOptions {
  /** Called when the player closes the modal (button, Escape, or auto-close). */
  onClose?: () => void;
}

export function createLoungeModal(
  options: LoungeModalOptions = {},
): LoungeModal {
  const root = document.createElement("div");
  root.id = "lounge-modal";
  root.className = "lounge";
  root.hidden = true;
  root.setAttribute("aria-hidden", "true");
  root.innerHTML = `
    <div class="lounge-backdrop" data-close></div>
    <div class="lounge-panel" role="dialog" aria-modal="true" aria-label="Mini Igre">
      <header class="lounge-bar">
        <nav class="lounge-tabs" aria-label="Igre" data-tabs></nav>
        <div class="lounge-best">Rekord <b data-best>0</b></div>
        <button type="button" class="lounge-close" data-close aria-label="Zatvori">&times;</button>
      </header>
      <div class="lounge-alert" data-alert hidden></div>
      <div class="lounge-stage">
        <canvas class="lounge-canvas" data-canvas></canvas>
      </div>
      <p class="lounge-hint" data-hint></p>
    </div>
  `;

  const canvas = root.querySelector<HTMLCanvasElement>("[data-canvas]")!;
  const tabsNode = root.querySelector<HTMLElement>("[data-tabs]")!;
  const alertNode = root.querySelector<HTMLElement>("[data-alert]")!;
  const bestNode = root.querySelector<HTMLElement>("[data-best]")!;
  const hintNode = root.querySelector<HTMLElement>("[data-hint]")!;
  const ctx = canvas.getContext("2d");

  let current: MiniGameDefinition = MINI_GAMES[0];
  let game: GameInstance = current.create();
  let best = readBest(current.bestKey);
  /** Set when `best` has been beaten but not yet written to storage. */
  let bestDirty = false;

  let frame = 0;
  let lastTime = 0;
  let open = false;
  let destroyed = false;
  let closeTimer: number | null = null;
  /** True while the turn banner is counting down; the game must not advance. */
  let frozen = false;

  bestNode.textContent = String(best);

  // -------------------------------------------------------------------------
  // Tabs
  // -------------------------------------------------------------------------

  const tabButtons = new Map<string, HTMLButtonElement>();
  for (const definition of MINI_GAMES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lounge-tab";
    button.textContent = definition.label;
    button.dataset.game = definition.id;
    button.addEventListener("click", () => selectGame(definition));
    tabsNode.append(button);
    tabButtons.set(definition.id, button);
  }

  function selectGame(definition: MiniGameDefinition): void {
    if (definition.id === current.id) return;
    // A score belongs to the game that produced it.
    persistBest();

    current = definition;
    game = definition.create();
    best = readBest(definition.bestKey);
    bestDirty = false;

    hintNode.innerHTML = definition.hint;
    bestNode.textContent = String(best);
    syncTabs();
    resizeCanvas();
    draw();
  }

  function syncTabs(): void {
    for (const [id, button] of tabButtons) {
      const active = id === current.id;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  function resetHint(): void {
    hintNode.innerHTML = current.hint;
  }

  syncTabs();
  resetHint();

  // -------------------------------------------------------------------------
  // Loop
  // -------------------------------------------------------------------------

  function shouldRun(): boolean {
    return open && !destroyed && !frozen && !document.hidden;
  }

  function startLoop(): void {
    if (frame || !shouldRun()) return;
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function stopLoop(): void {
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = 0;
  }

  function tick(now: number): void {
    frame = 0;
    if (!shouldRun()) return;

    const dt = now - lastTime;
    lastTime = now;

    const events = game.update(dt);
    if (events.scored > 0 && game.score > best) {
      best = game.score;
      bestDirty = true;
      bestNode.textContent = String(best);
    }
    if (events.died) {
      persistBest();
      hintNode.textContent = "Klikni da probaš ponovo.";
    }

    draw();
    frame = requestAnimationFrame(tick);
  }

  function persistBest(): void {
    if (!bestDirty) return;
    writeBest(current.bestKey, best);
    bestDirty = false;
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  /**
   * Size the backing store and the CSS box.
   *
   * Without this the canvas is blurry on a phone. The box is computed from the
   * *stage*, never from the canvas' own measured size: deriving it from the
   * canvas lets the backing store feed back into the next measurement, and the
   * canvas then shrinks a little on every resize.
   */
  function resizeCanvas(): void {
    const stage = canvas.parentElement;
    if (!stage) return;

    const box = stage.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;

    const ratio = current.width / current.height;
    const cssWidth = Math.min(box.width, box.height * ratio);
    const cssHeight = cssWidth / ratio;

    canvas.style.width = `${Math.round(cssWidth)}px`;
    canvas.style.height = `${Math.round(cssHeight)}px`;

    const scale = Math.min(3, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(cssWidth * scale));
    const targetH = Math.max(1, Math.round(cssHeight * scale));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(targetW / current.width, targetH / current.height);
    }
  }

  function draw(): void {
    if (ctx) game.draw(ctx);
  }

  // -------------------------------------------------------------------------
  // Input
  // -------------------------------------------------------------------------

  function onPointerDown(event: PointerEvent): void {
    event.preventDefault();
    if (game.phase === "dead") retry();
    else game.tap();
  }

  function retry(): void {
    game.reset();
    resetHint();
    draw();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!open) return;

    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (
      event.key === " " ||
      event.code === "Space" ||
      event.key === "ArrowUp"
    ) {
      // The Phaser scene listens on the same window, so the key must not leak
      // through as a game action while the lounge is on top.
      event.preventDefault();
      event.stopPropagation();
      // A repeat from a held key would turn into an auto-flap.
      if (event.repeat) return;
      if (game.phase === "dead") retry();
      else game.tap();
    }
  }

  // -------------------------------------------------------------------------
  // Open / close
  // -------------------------------------------------------------------------

  function openModal(): void {
    if (destroyed || open) return;
    open = true;
    root.hidden = false;
    root.setAttribute("aria-hidden", "false");
    // Force a frame so the CSS transition has a start state to animate from.
    void root.offsetWidth;
    root.classList.add("is-open");

    game = current.create();
    resetHint();
    resizeCanvas();
    draw();
    startLoop();

    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  function close(): void {
    if (!open) return;
    open = false;
    frozen = false;
    clearCloseTimer();
    stopLoop();
    persistBest();

    root.classList.remove("is-open");
    root.setAttribute("aria-hidden", "true");

    window.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("visibilitychange", onVisibilityChange);

    // Wait for the fade before hiding, so the overlay does not vanish abruptly.
    // `hidden` alone would also skip the transition.
    window.setTimeout(() => {
      if (!open) root.hidden = true;
    }, 220);

    alertNode.hidden = true;
    options.onClose?.();
  }

  function clearCloseTimer(): void {
    if (closeTimer !== null) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function alertThenClose(
    message: string,
    countdownMs = TURN_WARNING_MS,
  ): void {
    // Nothing to warn about when it is already closed.
    if (!open || destroyed) return;

    // Freeze first: dying while the banner counts down would feel like a bug.
    frozen = true;
    stopLoop();

    alertNode.textContent = message;
    alertNode.hidden = false;

    clearCloseTimer();
    closeTimer = window.setTimeout(() => {
      closeTimer = null;
      close();
    }, countdownMs);
  }

  function onVisibilityChange(): void {
    // A backgrounded tab must not keep simulating; on return the loop restarts
    // with a fresh timestamp, so the clamped delta in each core cannot teleport
    // the player through an obstacle.
    if (document.hidden) stopLoop();
    else startLoop();
  }

  // -------------------------------------------------------------------------
  // Wiring
  // -------------------------------------------------------------------------

  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-close]")) close();
  });
  // Bound to the canvas, not the panel: the panel also holds the tabs and the
  // close button, so tapping a tab used to register as a flap on the way out.
  canvas.addEventListener("pointerdown", onPointerDown);
  // Keep the canvas from being scrolled or zoomed by the same tap.
  canvas.style.touchAction = "none";

  const onResize = (): void => {
    if (!open) return;
    resizeCanvas();
    draw();
  };
  window.addEventListener("resize", onResize);

  document.body.appendChild(root);

  return {
    open: openModal,
    close,
    isOpen: () => open,
    alertThenClose,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      close();
      window.removeEventListener("resize", onResize);
      root.remove();
    },
  };
}

/**
 * The button that opens the lounge.
 *
 * Both hosts mount it themselves — the lobby next to the player list, the match
 * in a corner of the table — because where the dead time is differs.
 */
export function createLoungeButton(onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "lounge-launcher";
  // The label is split so the in-match variant can stack the two words and stay
  // narrow; beside the player list the default inline layout reads as before.
  button.innerHTML =
    '<span class="lounge-launcher__icon" aria-hidden="true">🎮</span>' +
    '<span class="lounge-launcher__label"><span>Mini</span> <span>Igre</span></span>';
  button.setAttribute("aria-label", "Otvori mini igre");
  button.addEventListener("click", (event) => {
    event.preventDefault();
    onClick();
  });
  return button;
}
