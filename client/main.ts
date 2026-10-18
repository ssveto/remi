// client/main.ts
import * as Phaser from "phaser";
import { MenuScene } from "./scenes/menu-scene";
import { ensureTheme, getActivePalette, hex, mix } from "./lib/palette";
import { refreshColors } from "./scenes/common";

import { PreloadScene } from "./scenes/preload-scene";

import { UIScene } from "./scenes/UIScene";

// Pick the random theme for this session before anything reads a colour.
ensureTheme();
refreshColors();

setTimeout(
  () => document.getElementById("loading-overlay")?.classList.add("hidden"),
  10000,
);

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.WEBGL,
  backgroundColor: hex(
    mix(getActivePalette().base, getActivePalette().primary, 0.03),
  ),
  dom: { createContainer: true },
  scene: [PreloadScene, MenuScene, UIScene],
  // The game is 2D cards rendered from an atlas with LINEAR filtering already
  // configured; full-scene MSAA buys nothing here and costs fill rate.
  antialias: false,
  roundPixels: true,
  powerPreference: "high-performance",
  // Cap the loop at 60fps: the game is turn-based and 120/144Hz displays only
  // burn GPU/CPU re-rendering identical frames.
  fps: { target: 60, limit: 60 },
  input: {
    activePointers: 3,
    touch: true,
    smoothFactor: 0,
    windowEvents: true,
  },
  scale: {
    parent: "game-container",
    width: 1920,
    height: 1080,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    mode: Phaser.Scale.ENVELOP,
    fullscreenTarget: "game-container",
    expandParent: true,
  },
};

const game = new Phaser.Game(config);
let resizeTimeout: number;
let lastInnerWidth = window.innerWidth;

// ── Overlay removal ──────────────────────────────────────────────────────────
// Robust: transitionend fires when possible, setTimeout is the safety net.
function removeLoadingOverlay(): void {
  const overlay = document.getElementById("loading-overlay");
  if (!overlay) return;
  overlay.classList.add("hidden");
  const remove = (): void => {
    if (overlay.parentNode) overlay.remove();
  };
  overlay.addEventListener("transitionend", remove, { once: true });
  setTimeout(remove, 600); // fallback if transitionend never fires
}

game.events.once("ready", () => {
  (game.sound as Phaser.Sound.BaseSoundManager).pauseOnBlur = false;

  setTimeout(() => {
    if (game.scale) {
      window.scrollTo(0, 0);
      game.scale.refresh();
    }
    removeLoadingOverlay();
  }, 100);

  // Hard fallback: if "ready" fired but something above threw, overlay still goes away
  setTimeout(removeLoadingOverlay, 3000);
});

// ── Scale helper ─────────────────────────────────────────────────────────────
// Uses visualViewport when available — Chrome updates this correctly after rotation.
// Falls back to window dimensions for older browsers.
function resizeGame(): void {
  if (!game.scale) return;
  if (window.innerWidth <= 0 || window.innerHeight <= 0) return;

  // Force Chrome to flush its pending layout before Phaser reads container size.
  // Without this, refresh() picks up stale dimensions after rotation.
  const container = document.getElementById("game-container");
  if (container) container.getBoundingClientRect();
  window.scrollTo(0, 0);
  game.scale.refresh();
}

// ── Keyboard-safe resize ─────────────────────────────────────────────────────
window.addEventListener("resize", () => {
  clearTimeout(resizeTimeout);
  resizeTimeout = window.setTimeout(() => {
    const activeEl = document.activeElement;
    const isTyping =
      activeEl &&
      (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA");
    if (isTyping) return;

    const widthChanged = window.innerWidth !== lastInnerWidth;
    lastInnerWidth = window.innerWidth;

    if (!widthChanged && window.visualViewport) {
      const keyboardIsOpen =
        window.visualViewport.height < window.innerHeight * 0.85;
      if (keyboardIsOpen) return;
    }

    resizeGame();
  }, 250);
});

// ── Orientation change ────────────────────────────────────────────────────────
// Chrome needs explicit dimensions (resizeGame) and a second delayed pass
// because it reports stale values for ~300 ms after rotation.
function handleOrientationChange(): void {
  setTimeout(() => {
    lastInnerWidth = window.innerWidth;
    resizeGame();
  }, 300);

  // Chrome safety net — by 700 ms dimensions are always settled
  setTimeout(() => {
    if (window.innerWidth !== lastInnerWidth) {
      lastInnerWidth = window.innerWidth;
    }
    resizeGame();
  }, 700);
}

window.addEventListener("orientationchange", handleOrientationChange);

// Modern API — more reliable than the legacy event on Chrome
try {
  screen.orientation?.addEventListener("change", handleOrientationChange);
} catch {
  // Some WebViews expose screen.orientation but throw on addEventListener — ignore
}
window.onGameAssetsLoaded = () => {
  removeLoadingOverlay();
};
window.game = game;
