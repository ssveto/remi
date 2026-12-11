// client/display-chrome.ts
//
// The fullscreen button, orientation overlay and iOS install guide — the DOM
// port of the old `UIScene` (which nothing launched any more once `MenuScene`
// was deleted).
//
// Why DOM: the menu, setup, lobby and settings are all DOM now, so a Phaser
// scene could no longer sit above them. Mounting this at boot means the same
// control works on every screen *and* during a match, which the engine-bound
// version could not do.
//
// Behaviour is carried over from `UIScene` deliberately:
//
//   - Mobile only. Desktop is left alone.
//   - "Installed" is not "fullscreen". Android's `standalone` display mode still
//     draws the status and navigation bars, so an installed app enters true
//     immersive fullscreen via the Fullscreen API when starting a match, and
//     keeps the CIJELI EKRAN button during a match until it is truly immersive.
//     The button is dropped once the app is fullscreen by either route — the
//     Fullscreen API or an installed `fullscreen` display mode.
//   - Portrait shows the rotating-phone overlay and pauses the match; the old
//     scene paused `GameScene` the same way.
//   - Landscape without fullscreen keeps the "CIJELI EKRAN" button. During a
//     match it also shows the dark hint + arrow that pointed at it.
//   - On iOS the button opens the "add to home screen" guide instead of
//     requesting fullscreen, because iPhone Safari has no Fullscreen API.
import "./display-chrome.css";
import { getActivePalette, hex } from "./lib/palette";
import {
  enterImmersive,
  exitImmersive,
  installPhantomBarRecovery,
  isEffectivelyFullscreen,
  isFullscreen,
  isFullscreenDisplay,
  isInstalledDisplay,
  isPortrait,
  onDisplayChange,
  readDisplayEnvironment,
  toggleFullscreen,
  unlockOrientation,
  type DisplayEnv,
} from "./lib/display-mode";
import {
  createWakeLockController,
  type WakeLockController,
} from "./lib/wake-lock";
import {
  bilingualLines,
  detectInstallEnvironment,
  getInstallGuide,
  type InstallIcon,
} from "./lib/install-guide";
import { setGamePaused } from "./lib/game-bridge";

export interface DisplayChrome {
  mount(): void;
  /** Whether a match is running — enables the hint + arrow, and pausing. */
  setGameActive(active: boolean): void;
  /** Recompute visibility (also called on every orientation/fullscreen event). */
  refresh(): void;
  /** Re-derive colours after a theme change. */
  applyTheme(): void;
  /** Open the iOS "add to home screen" guide. */
  showInstallGuide(): void;
  /** True on iOS in a browser tab — the case the guide exists for. */
  shouldPromptInstallOnLoad(): boolean;
  destroy(): void;
}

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

/** Inline SVG for each guide step icon, sized to sit next to the text. */
function installIconSvg(icon?: InstallIcon): string {
  const wrapper = (body: string, color: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; margin: 0 6px 0 0; display: inline-block;">${body}</svg>`;

  switch (icon) {
    case "share":
      return wrapper(
        '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" y1="2" x2="12" y2="15"></line>',
        "#2196F3",
      );
    case "add":
      return wrapper(
        '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="12" y1="8" x2="12" y2="16"></line><line x1="8" y1="12" x2="16" y2="12"></line>',
        "#ffffff",
      );
    case "menu":
      return wrapper(
        '<circle cx="5" cy="12" r="1.6"></circle><circle cx="12" cy="12" r="1.6"></circle><circle cx="19" cy="12" r="1.6"></circle>',
        "#ffffff",
      );
    case "open-in-browser":
      return wrapper(
        '<path d="M15 3h6v6"></path><path d="M10 14 21 3"></path><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>',
        "#2196F3",
      );
    case "app":
      return wrapper(
        '<rect x="4" y="4" width="16" height="16" rx="4"></rect><circle cx="12" cy="12" r="3"></circle>',
        "#4ade80",
      );
    default:
      return "";
  }
}

/** Four corner brackets, the old `drawExpandIcon`. */
const EXPAND_ICON = `
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M4 9V4h5"></path>
  <path d="M20 9V4h-5"></path>
  <path d="M4 15v5h5"></path>
  <path d="M20 15v5h-5"></path>
</svg>`;

/** Four inward corner brackets for exiting desktop fullscreen. */
const COMPRESS_ICON = `
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M9 4v5H4"></path>
  <path d="M15 4v5h5"></path>
  <path d="M9 20v-5H4"></path>
  <path d="M15 20v-5h5"></path>
</svg>`;

/** Curved arrow pointing at the fullscreen button, as `createCornerArrow` drew. */
const CORNER_ARROW = `
<svg viewBox="-100 -100 200 200" aria-hidden="true">
  <path d="M -67.5 -39 A 78 78 0 0 1 67.5 39" fill="none"
        stroke="currentColor" stroke-width="4"></path>
  <path d="M 60 25 L 78 50 L 47 47 Z" fill="currentColor"
        stroke="#ffffff" stroke-width="1.5"></path>
</svg>`;

const FULLSCREEN_LABEL = "CIJELI EKRAN";
const DESKTOP_ENTER_LABEL = "Cijeli ekran";
const DESKTOP_EXIT_LABEL = "Izađi iz cijelog ekrana";
const HINT_TEXT = "Pritisni dugme CIJELI EKRAN u gornjem desnom uglu";
const ROTATE_TEXT = "OKRENI UREDJAJ!";

export function createDisplayChrome(): DisplayChrome {
  let root: HTMLElement | null = null;
  let env: DisplayEnv | null = null;
  let gameActive = false;
  let installed: (() => void) | null = null;
  let phantomRecovery: (() => void) | null = null;
  let wakeLock: WakeLockController | null = null;

  let hint: HTMLElement | null = null;
  let arrow: HTMLElement | null = null;
  let button: HTMLButtonElement | null = null;
  let buttonIcon: HTMLElement | null = null;
  let buttonLabel: HTMLElement | null = null;
  let rotate: HTMLElement | null = null;
  let install: HTMLElement | null = null;

  function buildButton(): HTMLButtonElement {
    const node = el("button", "dc-fullscreen");
    node.type = "button";
    node.setAttribute("aria-label", FULLSCREEN_LABEL);
    const icon = el("span", "dc-fullscreen__icon");
    icon.innerHTML = EXPAND_ICON;
    const label = el("span", "dc-fullscreen__label", FULLSCREEN_LABEL);
    buttonIcon = icon;
    buttonLabel = label;
    node.append(icon, label);
    node.addEventListener("click", () => {
      if (!env) return;
      if (!env.isMobile) {
        toggleFullscreen();
        refresh();
        return;
      }
      // iOS has no Fullscreen API on iPhone; the guide is the only honest
      // answer, exactly as the old scene did.
      if (env.isIOS && !env.isStandalone) {
        showInstallGuide();
        return;
      }
      if (isFullscreen()) exitImmersive();
      else enterImmersive();
      refresh();
    });
    return node;
  }

  function buildRotate(): HTMLElement {
    const overlay = el("div", "dc-rotate");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", ROTATE_TEXT);

    const art = el("div", "dc-rotate__art");
    const arrowSvg = el("div", "dc-rotate__arrow");
    arrowSvg.innerHTML = CORNER_ARROW;
    const phone = el("div", "dc-rotate__phone");
    phone.append(el("span", "dc-rotate__screen"));
    art.append(arrowSvg, phone);

    overlay.append(art, el("p", "dc-rotate__text", ROTATE_TEXT));
    // Tapping the rotate overlay on Android gives non-host multiplayer players
    // (whose match started remotely) a one-tap fullscreen + landscape lock.
    overlay.addEventListener("click", () => {
      if (!env || !env.isMobile || env.isIOS || !env.canFullscreen) return;
      enterImmersive();
      refresh();
    });
    return overlay;
  }

  function buildInstallGuide(): HTMLElement {
    const state = detectInstallEnvironment({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      standalone: (navigator as { standalone?: boolean }).standalone,
      // Any installed display mode counts, not just `standalone` (e.g. if an
      // older WebAPK install or browser still reports `fullscreen`).
      displayModeStandalone: isInstalledDisplay(),
    });
    const guide = getInstallGuide(state);

    const overlay = el("div", "dc-install");
    const card = el("div", "dc-install__card");

    const [titleHr, titleEn] = bilingualLines(guide.title);
    const [introHr, introEn] = bilingualLines(guide.intro);

    const heading = el("h3", "dc-install__title", titleHr);
    const subheading = el("p", "dc-install__subtitle", titleEn);
    const intro = el("p", "dc-install__intro", introHr);
    const introEnNode = el(
      "p",
      "dc-install__intro dc-install__intro--en",
      introEn,
    );

    card.append(heading, subheading, intro, introEnNode);

    if (guide.steps.length > 0) {
      const list = el("ol", "dc-install__steps");
      for (const step of guide.steps) {
        const item = el("li", "dc-install__step");
        const icon = el("span", "dc-install__icon");
        icon.innerHTML = installIconSvg(step.icon);
        const [hr, en] = bilingualLines(step.text);
        const lines = el("span", "dc-install__lines");
        lines.append(
          el("span", "dc-install__line", hr),
          el("span", "dc-install__line dc-install__line--en", en),
        );
        item.append(icon, lines);
        list.append(item);
      }
      card.append(list);
    }

    if (guide.note) {
      const [hr, en] = bilingualLines(guide.note);
      card.append(el("p", "dc-install__note", hr));
      card.append(el("p", "dc-install__note dc-install__note--en", en));
    }

    // Only the flows that must switch to Safari need the copy-the-URL helper.
    if (guide.kind === "ios-in-app" || guide.kind === "ios-open-in-safari") {
      const copy = el("button", "dc-install__copy", "Kopiraj link / Copy link");
      copy.type = "button";
      copy.addEventListener("click", () => {
        void navigator.clipboard?.writeText(window.location.href).then(
          () => {
            copy.textContent = "Kopirano! / Copied!";
          },
          () => {
            copy.textContent = "Kopiraj ručno / Copy manually";
          },
        );
      });
      card.append(copy);
    }

    const close = el("button", "dc-install__close", "Zatvori / Close");
    close.type = "button";
    close.addEventListener("click", () => closeInstallGuide());
    card.append(close);

    overlay.append(card);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeInstallGuide();
    });
    return overlay;
  }

  function applyPaused(paused: boolean): void {
    // Deliberately not memoised: the bridge may not be installed on the first
    // call (the chrome mounts before `installGameBridge`), and the handler is
    // idempotent — it only pauses an active scene and resumes a paused one.
    setGamePaused(paused);
  }

  function refresh(): void {
    if (!root || !env) return;

    if (!env.isMobile) {
      for (const node of [hint, arrow, rotate]) {
        if (node) node.hidden = true;
      }
      if (button) {
        const showDesktopToggle = env.canFullscreen && !isFullscreenDisplay();
        button.hidden = !showDesktopToggle;
        button.classList.add("dc-fullscreen--desktop");
        if (buttonLabel) buttonLabel.hidden = true;
        const active = isFullscreen();
        if (buttonIcon) {
          buttonIcon.innerHTML = active ? COMPRESS_ICON : EXPAND_ICON;
        }
        const label = active ? DESKTOP_EXIT_LABEL : DESKTOP_ENTER_LABEL;
        button.setAttribute("aria-label", label);
        button.title = label;
      }
      applyPaused(false);
      return;
    }

    if (button) {
      button.classList.remove("dc-fullscreen--desktop");
      if (buttonLabel) buttonLabel.hidden = false;
      if (buttonIcon) buttonIcon.innerHTML = EXPAND_ICON;
      button.setAttribute("aria-label", FULLSCREEN_LABEL);
      button.removeAttribute("title");
    }

    const portrait = isPortrait();
    // Two different "already fullscreen"s: the Fullscreen API (a browser tab
    // that was expanded) and the installed app's `fullscreen` display mode
    // (unless Android left a phantom top-bar gap).
    const immersive = isEffectivelyFullscreen();
    // Being installed is not the same as being immersive. Android's fallback
    // `standalone` display mode keeps the status and navigation bars, which is
    // what hid the bottom controls; the player can still ask for the real
    // thing. iPhone has no Fullscreen API, so there the button stays hidden and
    // the install guide (offered in a browser tab) is the only path.
    const canAskForImmersive =
      env.canFullscreen || (env.isIOS && !env.isStandalone);
    const showButton = !portrait && !immersive && canAskForImmersive;
    const showHint = showButton && gameActive;
    // The menu and the other DOM screens reflow fine in portrait, so the
    // rotate prompt is reserved for a match — which is what the old scene did
    // by pausing `GameScene` while its overlay was up.
    const showRotate = portrait && gameActive;

    if (rotate) rotate.hidden = !showRotate;
    if (button) button.hidden = !showButton;
    if (hint) hint.hidden = !showHint;
    if (arrow) arrow.hidden = !showHint;

    // Keep the match frozen while the device is the wrong way round.
    applyPaused(showRotate);
  }

  function closeInstallGuide(): void {
    install?.remove();
    install = null;
  }

  function showInstallGuide(): void {
    closeInstallGuide();
    install = buildInstallGuide();
    root?.append(install);
  }

  function applyTheme(): void {
    if (!root) return;
    const p = getActivePalette();
    const style = root.style;
    style.setProperty("--dc-gold", hex(p.gold));
    style.setProperty("--dc-panel", hex(p.surface));
    style.setProperty("--dc-panel-alt", hex(p.surfaceAlt));
    style.setProperty("--dc-text", hex(p.text));
  }

  return {
    mount(): void {
      if (root) return;
      env = readDisplayEnvironment();

      root = el("div", "dc");
      root.dataset.mobile = env.isMobile ? "1" : "0";
      root.dataset.ios = env.isIOS ? "1" : "0";
      root.dataset.standalone = env.isStandalone ? "1" : "0";

      hint = el("div", "dc-hint");
      hint.append(el("p", "dc-hint__text", HINT_TEXT));

      arrow = el("div", "dc-arrow");
      arrow.innerHTML = CORNER_ARROW;

      button = buildButton();
      rotate = buildRotate();

      root.append(hint, arrow, button, rotate);
      document.body.append(root);

      applyTheme();
      wakeLock = createWakeLockController();
      installed = onDisplayChange(refresh);
      phantomRecovery = installPhantomBarRecovery();

      // iOS fires no resize when the user rotates past the lockscreen, so this
      // also covers the initial state on a phone opened in landscape.
      refresh();
    },

    setGameActive(active: boolean): void {
      const wasActive = gameActive;
      gameActive = active;
      wakeLock?.setActive(active);
      if (!active) {
        applyPaused(false);
        if (wasActive) {
          unlockOrientation();
          if (env?.isMobile) exitImmersive();
        }
      }
      refresh();
    },

    refresh,

    applyTheme,

    showInstallGuide,

    shouldPromptInstallOnLoad(): boolean {
      if (!env) env = readDisplayEnvironment();
      return env.isMobile && env.isIOS && !env.isStandalone;
    },

    destroy(): void {
      installed?.();
      installed = null;
      phantomRecovery?.();
      phantomRecovery = null;
      wakeLock?.destroy();
      wakeLock = null;
      if (gameActive) {
        unlockOrientation();
        if (env?.isMobile) exitImmersive();
      }
      closeInstallGuide();
      root?.remove();
      root = null;
      hint = null;
      arrow = null;
      button = null;
      buttonIcon = null;
      buttonLabel = null;
      rotate = null;
      applyPaused(false);
      env = null;
    },
  };
}

let singleton: DisplayChrome | null = null;

/** The one chrome instance for the session (mounted once from `main.ts`). */
export function getDisplayChrome(): DisplayChrome {
  singleton ??= createDisplayChrome();
  return singleton;
}

/** Exported for unit tests. */
export const __testing = { installIconSvg };
