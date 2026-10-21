// client/single-player-setup.ts
//
// The single-player setup screen: bot count, rounds, and the round-prediction
// toggle. Previously a Phaser scene (486 lines of Graphics/Text/Zone), now DOM —
// which is what this screen actually is: a small form with two steppers and a
// checkbox.
//
// DOM buys real things here, not just less engine time: the steppers are real
// buttons (keyboard and screen-reader accessible), the checkbox is a native
// input, and the text uses the already-preloaded fonts at any size.
//
// Starting the game still needs the engine; that is the only gated action.
import "./single-player-setup.css";
import { GAME_CONFIG, type AIDifficulty } from "@shared/index";
import { DEFAULT_DIFFICULTY, DIFFICULTY_OPTIONS } from "./lib/ai-difficulty";
import {
  SETUP_LIMITS,
  buildSinglePlayerConfig,
  clampBots,
  clampRounds,
} from "./lib/setup-config";
import { setOverlayOpen } from "./lib/overlay-state";
import { enterImmersive } from "./lib/display-mode";
import { getActivePalette, hex } from "./lib/palette";

export interface SinglePlayerConfig {
  maxPlayers: number;
  rounds: number;
  aiCount: number;
  /** Bot skill tier; the engine applies it to every bot in the match. */
  aiDifficulty: AIDifficulty;
  predictionEnabled: boolean;
}

export interface SetupScreenCallbacks {
  /** Start the match with the chosen options. */
  onStart: (config: SinglePlayerConfig) => void;
  /** Leave without starting. */
  onCancel: () => void;
}

export interface SetupScreen {
  isOpen(): boolean;
  open(): void;
  close(): void;
  /** Re-derive colours after a theme change. */
  applyTheme(): void;
  /**
   * Mark "Start Game" as accepted but not yet started. The engine may still be
   * loading, and closing the screen first would flash the menu.
   */
  setPending(pending: boolean): void;
  destroy(): void;
}

/** Matches the old scene's bounds: 1–5 bots, 1–MAX_ROUNDS rounds. */
const MIN_BOTS = SETUP_LIMITS.MIN_BOTS;
const MAX_BOTS = SETUP_LIMITS.MAX_BOTS;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createSetupScreen(
  callbacks: SetupScreenCallbacks,
): SetupScreen {
  let root: HTMLElement | null = null;

  let bots = 2;
  let rounds = 3;
  let prediction = true;
  let difficulty: AIDifficulty = DEFAULT_DIFFICULTY;

  let botsValue: HTMLElement | null = null;
  let roundsValue: HTMLElement | null = null;
  let botsDown: HTMLButtonElement | null = null;
  let botsUp: HTMLButtonElement | null = null;
  let roundsDown: HTMLButtonElement | null = null;
  let roundsUp: HTMLButtonElement | null = null;
  let predictionInput: HTMLInputElement | null = null;
  let startButton: HTMLButtonElement | null = null;
  let difficultyButtons: HTMLButtonElement[] = [];

  function syncControls(): void {
    if (botsValue) botsValue.textContent = String(bots);
    if (roundsValue) roundsValue.textContent = String(rounds);
    // Disable the steppers at their limits, so the bound is visible rather
    // than silently ignored (the old scene drew them the same way).
    if (botsDown) botsDown.disabled = bots <= MIN_BOTS;
    if (botsUp) botsUp.disabled = bots >= MAX_BOTS;
    if (roundsDown) roundsDown.disabled = rounds <= 1;
    if (roundsUp) roundsUp.disabled = rounds >= GAME_CONFIG.MAX_ROUNDS;
    if (predictionInput) predictionInput.checked = prediction;
    for (const button of difficultyButtons) {
      const selected = button.dataset.difficulty === difficulty;
      button.setAttribute("aria-checked", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
  }

  function stepper(
    label: string,
    getValue: () => number,
    step: (delta: number) => void,
  ): {
    row: HTMLElement;
    value: HTMLElement;
    down: HTMLButtonElement;
    up: HTMLButtonElement;
  } {
    const row = el("div", "setup-stepper");

    const down = el("button", "setup-arrow", "←");
    down.type = "button";
    down.setAttribute("aria-label", `${label}: smanji`);
    down.addEventListener("click", () => {
      step(-1);
      syncControls();
    });

    const value = el("span", "setup-stepper__value", String(getValue()));
    value.setAttribute("aria-live", "polite");

    const up = el("button", "setup-arrow", "→");
    up.type = "button";
    up.setAttribute("aria-label", `${label}: povećaj`);
    up.addEventListener("click", () => {
      step(1);
      syncControls();
    });

    row.append(down, value, up);
    return { row, value, down, up };
  }

  /**
   * Bot difficulty as a radio group.
   *
   * Buttons rather than a `<select>`: the tier names are long and the hint line
   * changes with the choice, which is easier to show next to a segmented control
   * than inside a native dropdown.
   */
  function buildDifficulty(): HTMLElement {
    const group = el("div", "setup-difficulty");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Težina botova");

    const hint = el("p", "setup-difficulty__hint", "");

    const renderHint = (): void => {
      hint.textContent =
        DIFFICULTY_OPTIONS.find((o) => o.value === difficulty)?.hint ?? "";
    };

    const buttons = DIFFICULTY_OPTIONS.map((option) => {
      const button = el("button", "setup-difficulty__option", option.label);
      button.type = "button";
      button.dataset.difficulty = option.value;
      button.setAttribute("role", "radio");
      button.addEventListener("click", () => {
        difficulty = option.value;
        renderHint();
        syncControls();
      });
      // Arrow keys move within the group, as a native radiogroup does.
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const index = DIFFICULTY_OPTIONS.findIndex(
          (o) => o.value === difficulty,
        );
        const delta = event.key === "ArrowRight" ? 1 : -1;
        const next =
          (index + delta + DIFFICULTY_OPTIONS.length) %
          DIFFICULTY_OPTIONS.length;
        difficulty = DIFFICULTY_OPTIONS[next].value;
        renderHint();
        syncControls();
        difficultyButtons[next]?.focus();
      });
      group.append(button);
      return button;
    });

    difficultyButtons = buttons;
    renderHint();
    group.append(hint);
    return group;
  }

  function build(): HTMLElement {
    root?.remove();
    const panel = el("div", "setup-screen");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Single Player Setup");

    const title = el("h1", "setup-title", "Single Player Setup");

    // --- bots ---
    const botsLabel = el("p", "setup-label", "BROJ BOTOVA:");
    const botsStepper = stepper(
      "Broj botova",
      () => bots,
      (d) => {
        bots = clampBots(bots + d);
      },
    );
    botsValue = botsStepper.value;
    botsDown = botsStepper.down;
    botsUp = botsStepper.up;

    // --- rounds ---
    const roundsLabel = el("p", "setup-label", "BROJ RUNDI:");
    const roundsStepper = stepper(
      "Broj rundi",
      () => rounds,
      (d) => {
        rounds = clampRounds(rounds + d);
      },
    );
    roundsValue = roundsStepper.value;
    roundsDown = roundsStepper.down;
    roundsUp = roundsStepper.up;

    // --- difficulty ---
    const difficultyLabelNode = el("p", "setup-label", "TEŽINA BOTOVA:");
    const difficultyControl = buildDifficulty();

    // --- prediction: a native checkbox in a styled box ---
    const check = el("label", "setup-check");
    const input = el("input", "setup-check__input");
    input.type = "checkbox";
    input.checked = prediction;
    predictionInput = input;
    const box = el("span", "setup-check__box");
    const tick = el("span", "setup-check__tick", "✓");
    box.append(tick);
    const checkLabel = el("span", "setup-check__label", "POGODI RUNDU");
    input.addEventListener("change", () => {
      prediction = input.checked;
      syncControls();
    });
    check.append(input, box, checkLabel);

    // --- actions ---
    const start = el("button", "setup-btn setup-btn--start", "🎮 Start Game");
    start.type = "button";
    startButton = start;
    start.addEventListener("click", () => {
      // Must happen inside the click: the engine boot below is async, and the
      // browser denies a fullscreen request once the gesture's task has ended.
      enterImmersive();
      callbacks.onStart(
        buildSinglePlayerConfig({
          bots,
          rounds,
          difficulty,
          predictionEnabled: prediction,
        }),
      );
    });

    const back = el("button", "setup-btn setup-btn--back", "← Back");
    back.type = "button";
    back.setAttribute("aria-label", "Natrag");
    back.addEventListener("click", () => callbacks.onCancel());

    const stack = el("div", "setup-stack");
    stack.append(
      botsLabel,
      botsStepper.row,
      roundsLabel,
      roundsStepper.row,
      difficultyLabelNode,
      difficultyControl,
      check,
      start,
    );

    panel.append(back, title, stack);
    return panel;
  }

  function applyTheme(): void {
    if (!root) return;
    const p = getActivePalette();
    const style = root.style;
    style.setProperty("--setup-text", hex(p.text));
    style.setProperty("--setup-accent", hex(p.gold));
    style.setProperty("--setup-primary", hex(p.primary));
    style.setProperty("--setup-secondary", hex(p.secondary));
    style.setProperty("--setup-surface", hex(p.surface));
    style.setProperty("--setup-surface-alt", hex(p.surfaceAlt));
    style.setProperty("--setup-faint", hex(p.textFaint));
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && root) {
      event.preventDefault();
      callbacks.onCancel();
    }
  }

  return {
    isOpen: (): boolean => root !== null,

    open(): void {
      if (root) return;
      // Start from the defaults every time, as the fresh scene did.
      bots = 2;
      rounds = 3;
      prediction = true;
      difficulty = DEFAULT_DIFFICULTY;

      root = build();
      document.body.append(root);
      setOverlayOpen("setup", true);
      applyTheme();
      syncControls();
      window.addEventListener("keydown", onKeyDown);
      // Focus the primary action so the screen is usable without a mouse.
      root
        .querySelector<HTMLElement>(".setup-btn--start")
        ?.focus({ preventScroll: true });
    },

    close(): void {
      if (!root) return;
      setOverlayOpen("setup", false);
      window.removeEventListener("keydown", onKeyDown);
      root.remove();
      root = null;
      botsValue = null;
      difficultyButtons = [];
      roundsValue = null;
      botsDown = null;
      botsUp = null;
      roundsDown = null;
      roundsUp = null;
      predictionInput = null;
      startButton = null;
    },

    applyTheme,

    setPending(pending: boolean): void {
      if (!startButton) return;
      if (pending) startButton.dataset.pending = "1";
      else delete startButton.dataset.pending;
      startButton.disabled = pending;
    },

    destroy(): void {
      setOverlayOpen("setup", false);
      window.removeEventListener("keydown", onKeyDown);
      root?.remove();
      root = null;
    },
  };
}
