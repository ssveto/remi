// client/menu-shell.ts
//
// The HTML menu that paints before Phaser loads.
//
// Why this exists: the entry chunk used to import Phaser statically, so the
// 1.2 MB engine had to parse and evaluate before any menu pixel could appear
// (~2s interactive on desktop, ~8.5s on a throttled phone). This module renders
// the menu in plain DOM from data that needs no Phaser — the palette, the
// session and the fonts — so the first interactive frame costs ~4.6 KB of HTML
// instead of the whole engine. Phaser then loads behind it and fades in as a
// backdrop-only scene (starfield, eyes, pet, crest).
//
// Everything here is deliberately Phaser-free. Importing Phaser (directly or
// transitively) from this file would silently undo the whole change.
import "./menu-shell.css";
import {
  fetchCurrentUser,
  recordVisit,
  fetchDevAuthStatus,
  devLogin,
  getCachedSession,
  signOut,
} from "./lib/auth";
import { getActivePalette, lighten, uiColors } from "./lib/palette";
import { isValidAvatarUrl } from "./lib/utils";
import { isModuleEnabled } from "./lib/theme-modules";
import { humanAvatarDataUrl } from "./lib/avatar-2d";
import { streakBadge } from "./lib/visit-streak";

export interface SessionView {
  displayName: string;
  avatarUrl?: string;
}

export interface MenuShellActions {
  /** Needs Phaser — queued by the caller until the game is ready. */
  solo: () => void;
  online: () => void;
  settings: () => void;
  /** Pure DOM. */
  rules: () => void;
  /** Needs Phaser (the popup lives in a scene). */
  theme: () => void;
  /** Network only. */
  google: () => void;
  devLogin: () => void;
  logout: () => void;
  /** Install prompt or iOS install guide. */
  install?: () => void;
}

export interface TitleRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MenuShell {
  /** Build and attach the markup. `root` defaults to `#menu-shell`. */
  mount(actions: MenuShellActions, root?: HTMLElement): void;
  show(): void;
  hide(): void;
  destroy(): void;
  /** Re-derive CSS variables from the active palette. */
  applyTheme(): void;
  /** Signed-in view: avatar, name, Google vs profile. */
  setSession(user: SessionView | null): void;
  /**
   * Increments on every `setSession`. Lets an async session fetch detect that a
   * login or logout landed while it was in flight.
   */
  readonly sessionVersion: number;
  /** Whether the dev login shortcut is available at all. */
  setDevAuthEnabled(enabled: boolean): void;
  /**
   * Show the daily-visit streak on the profile button.
   *
   * `null` hides it (signed out, guest, or the request failed). A streak of 1
   * is still shown: it tells the player the feature exists.
   */
  setVisitStreak(streak: number | null): void;
  /** Reveals the theme control; disables nothing (clicks are queued). */
  setGameReady(ready: boolean): void;
  /** Show or hide the bottom-right PWA install pill. */
  setInstallVisible(visible: boolean): void;
  /** Clear the "waiting" state painted on a clicked button. */
  clearPending(): void;
  /** Title bounding box in CSS px, for aligning the Phaser face. */
  titleRect(): TitleRect | null;
  /** The reserved gap between title and buttons, where the face is drawn. */
  eyeGapRect(): TitleRect | null;
}

/**
 * Holds actions until `open()` is called, then runs them in order.
 *
 * Used for the handful of menu actions that need Phaser: the player can click
 * Solo at 300 ms while the engine is still parsing, and the action runs as soon
 * as the game is ready instead of being silently dropped.
 */
export function createGate(): {
  run: (fn: () => void) => void;
  open: () => void;
  readonly isOpen: boolean;
  readonly pending: number;
} {
  let open = false;
  const queue: Array<() => void> = [];

  return {
    run(fn: () => void): void {
      if (open) fn();
      else queue.push(fn);
    },
    open(): void {
      open = true;
      for (const fn of queue.splice(0)) fn();
    },
    get isOpen(): boolean {
      return open;
    },
    get pending(): number {
      return queue.length;
    },
  };
}

/** Map the `/api/auth/me` payload onto what the shell renders. */
export function sessionViewFrom(
  user: { displayName?: string; avatarUrl?: string } | null,
): SessionView | null {
  if (!user || !user.displayName) return null;
  return {
    displayName: user.displayName,
    avatarUrl: user.avatarUrl || undefined,
  };
}

/** First visible character, used for the fallback avatar. */
export function initialFor(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return Array.from(trimmed)[0].toUpperCase();
}

/**
 * The account/settings screen needs a real session: without it every fetch
 * fails and the screen only shows stale cache. Guests use the Google button.
 */
export function canOpenAccount(session: SessionView | null): boolean {
  return session !== null;
}

interface Elements {
  root: HTMLElement;
  title: HTMLElement;
  eyeGap: HTMLElement;
  google: HTMLButtonElement;
  dev: HTMLButtonElement;
  solo: HTMLButtonElement;
  online: HTMLButtonElement;
  settings: HTMLButtonElement;
  settingsBadge: HTMLElement;
  rules: HTMLButtonElement;
  theme: HTMLButtonElement;
  install: HTMLButtonElement;
  avatarImg: HTMLImageElement;
  avatarDefault: HTMLImageElement;
  avatarInitial: HTMLElement;
  name: HTMLElement;
  profile: HTMLElement;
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

/**
 * Build one menu button.
 *
 * `waits` marks the button as busy for the duration of the action. Only pass it
 * for actions that actually have to wait on something (the auth round trips):
 * a screen that opens synchronously needs no marker, and setting one left the
 * button greyed with a progress cursor after the player came back to the menu.
 * The flag was only ever cleared when Phaser finished booting — which happens
 * once per page load, so from the second press onward nothing cleared it.
 *
 * Exported for tests; the menu builds all of its buttons through it.
 */
export function createShellButton(
  label: string,
  extra: string,
  onActivate: () => void,
  options: { waits?: boolean } = {},
): HTMLButtonElement {
  const btn = el("button", `shell-btn ${extra}`.trim(), label);
  btn.type = "button";
  btn.addEventListener("click", () => {
    if (options.waits) btn.dataset.pending = "1";
    onActivate();
  });
  return btn;
}

/**
 * Class that arms the button hover styles.
 *
 * The shell stays mounted between screens: `hide()` only fades it out. When the
 * player comes back — through the screen's own "← Nazad", the browser's Back
 * button or a swipe — the pointer can still sit exactly where the button they
 * pressed was, so the browser re-applies `:hover` and the button looks selected
 * even though nothing is pressed. `show()` therefore drops this class, and the
 * next real mouse movement puts it back.
 */
const HOVER_GATE_CLASS = "is-pointer-live";

/**
 * True for pointers that can hover.
 *
 * Touch taps also match `:hover` in mobile browsers (and keep matching it until
 * the next tap), so arming hover from a touch pointer would bring the sticky
 * highlight straight back. Taps still get the `:active` press feedback.
 */
export function isHoveringPointer(pointerType: string): boolean {
  return pointerType === "mouse";
}

export function createMenuShell(): MenuShell {
  let els: Elements | null = null;
  let actions: MenuShellActions | null = null;
  let session: SessionView | null = null;
  let sessionVersion = 0;
  let devEnabled = false;
  let gameReady = false;
  let liftFrame = 0;
  let hostObserver: ResizeObserver | null = null;
  /** Last applied lift, in px; measured against layout excluding the translate. */
  let currentLift = 0;

  /**
   * Pull the centred menu stack up toward the title.
   *
   * 50px reads well on a screen with room to spare. On a phone held sideways
   * there is barely any vertical slack: the same 50px lift pushed the title to
   * the very top edge (8–20px from it) and left the whole stack hugging the
   * ceiling. There the lift is dropped to zero and the flex centring that
   * already exists is allowed to do its job.
   *
   * The gap is read with the current lift added back, so re-running on every
   * resize never compounds.
   */
  const applyLift = (): void => {
    if (!els || els.root.hidden) return;
    const root = els.root;
    const flow = Array.from(root.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        !child.classList.contains("shell-theme") &&
        !child.classList.contains("shell-install"),
    );
    const first = flow[0];
    const last = flow[flow.length - 1];
    if (!first || !last) return;

    const paddingTop = parseFloat(getComputedStyle(root).paddingTop) || 0;
    const topGap =
      first.getBoundingClientRect().top -
      root.getBoundingClientRect().top -
      paddingTop +
      currentLift;

    // The theme and install buttons are pinned to the bottom corners. Only lift
    // when a flow control actually collides with them.
    const theme = els.theme.getBoundingClientRect();
    const installRect = !els.install.hidden
      ? els.install.getBoundingClientRect()
      : null;
    const collides = Array.from(root.querySelectorAll("button")).some((btn) => {
      if (
        btn.classList.contains("shell-theme") ||
        btn.classList.contains("shell-install")
      ) {
        return false;
      }
      const r = btn.getBoundingClientRect();
      if (r.width === 0) return false;
      const top = r.top + currentLift;
      const bottom = r.bottom + currentLift;
      const hitsTheme =
        r.right > theme.left &&
        r.left < theme.right &&
        bottom > theme.top &&
        top < theme.bottom;
      const hitsInstall =
        installRect !== null &&
        r.right > installRect.left &&
        r.left < installRect.right &&
        bottom > installRect.top &&
        top < installRect.bottom;
      return hitsTheme || hitsInstall;
    });
    const obstacleTop =
      installRect && installRect.top < theme.top ? installRect.top : theme.top;
    const bottomNeed = collides
      ? last.getBoundingClientRect().bottom + currentLift - (obstacleTop - 8)
      : 0;

    // Short landscape: height is the scarce dimension, so centre instead.
    const shortLandscape = window.matchMedia(
      "(orientation: landscape) and (max-height: 480px)",
    ).matches;
    const preferred = shortLandscape ? 0 : 50;

    const ceiling = Math.max(0, Math.round(topGap - 8));
    currentLift = Math.min(
      ceiling,
      Math.max(preferred, Math.round(bottomNeed)),
    );
    currentLift = Math.max(0, currentLift);
    root.style.setProperty("--shell-lift", `${currentLift}px`);

    // The Phaser-drawn face anchors to the eye gap, which has just moved.
    window.dispatchEvent(new CustomEvent("menu-shell-layout"));
  };

  const scheduleLift = (): void => {
    cancelAnimationFrame(liftFrame);
    liftFrame = requestAnimationFrame(applyLift);
  };

  /** Re-arm hover styling once the player actually moves the mouse again. */
  const armHoverOnPointerMove = (event: PointerEvent): void => {
    if (!isHoveringPointer(event.pointerType)) return;
    els?.root.classList.add(HOVER_GATE_CLASS);
  };

  const applySession = (): void => {
    if (!els) return;
    // Signed in/out swaps the secondary row's height (name plate vs. Google),
    // so the free space above the stack changes with it. Scheduled up front:
    // the measurement runs after this function's DOM updates have landed.
    scheduleLift();
    const signedIn = session !== null;

    // Signed in the avatar takes the Google button's place (as it did in the
    // canvas menu); signed out it sits in the corner as a sign-in affordance.
    els.root.dataset.signedIn = signedIn ? "1" : "0";
    els.google.hidden = signedIn;
    els.dev.hidden = !devEnabled;
    els.dev.textContent = signedIn ? "🚪 Odjava" : "🧪 Dev";

    // Settings belong to an account: profile, stats, match history and the
    // chat wheel all need the token. A guest gets the greyed-out button and
    // signs in through the Google button instead of landing on a half-empty
    // screen built from stale cache.
    els.settings.disabled = !canOpenAccount(session);
    els.settings.setAttribute(
      "aria-disabled",
      els.settings.disabled ? "true" : "false",
    );
    els.settings.title = signedIn ? "" : "Prijavi se da otvoriš svoj nalog";

    // Signing out drops the streak: it belongs to the account, and a guest has
    // no row to count against. Placed before the avatar branches below, which
    // both return early.
    if (!signedIn) els.settingsBadge.hidden = true;

    const name = session?.displayName ?? "";
    els.name.textContent = name;

    const url =
      signedIn && session?.avatarUrl
        ? isValidAvatarUrl(session.avatarUrl)
        : null;
    if (url) {
      els.avatarImg.src = url;
      els.avatarImg.hidden = false;
      els.avatarDefault.hidden = true;
      els.avatarInitial.hidden = true;
    } else {
      // No uploaded picture: fall back to the same default the canvas menu
      // drew, generated locally so it needs no network or engine.
      const fallback = humanAvatarDataUrl();
      if (fallback) {
        els.avatarImg.removeAttribute("src");
        els.avatarImg.hidden = true;
        els.avatarDefault.src = fallback;
        els.avatarDefault.hidden = false;
        els.avatarInitial.hidden = true;
        return;
      }
      els.avatarImg.removeAttribute("src");
      els.avatarImg.hidden = true;
      els.avatarDefault.hidden = true;
      els.avatarInitial.hidden = false;
      els.avatarInitial.textContent = initialFor(name);
      return;
    }

    els.avatarInitial.hidden = true;
  };

  return {
    mount(nextActions: MenuShellActions, root?: HTMLElement): void {
      actions = nextActions;
      const host =
        root ?? document.getElementById("menu-shell") ?? document.body;

      host.innerHTML = "";

      const title = el("h1", "shell-title", "REMI.ba");
      const subtitle = el("p", "shell-subtitle", "Igra sa kartama");
      // The thin rule the canvas drew under the subtitle.
      const rule = el("div", "shell-rule");
      const eyeGap = el("div", "shell-eye-gap");

      const rulesBtn = createShellButton("🃏 Pravila", "shell-btn--rules", () =>
        actions?.rules(),
      );
      const settingsBtn = createShellButton(
        "👤 Nalog",
        "shell-btn--settings",
        () => actions?.settings(),
      );
      // Appended after `createShellButton` sets the label, so the text stays
      // and the badge rides along on the right.
      const settingsBadge = el("span", "shell-btn__badge");
      settingsBadge.hidden = true;
      settingsBtn.append(settingsBadge);
      const soloBtn = createShellButton("🎮 Solo", "shell-btn--solo", () =>
        actions?.solo(),
      );
      const onlineBtn = createShellButton(
        "🌐 Online",
        "shell-btn--online",
        () => actions?.online(),
      );
      // The two auth actions are the only ones that wait on the network, so they
      // are the only ones that get the busy marker.
      const devBtn = createShellButton(
        "🧪 Dev",
        "shell-btn--dev shell-btn--compact",
        () => {
          if (session) actions?.logout();
          else actions?.devLogin();
        },
        { waits: true },
      );

      // Two columns: [Pravila, Nalog] and [Solo, Online].
      const left = el("div", "shell-column");
      left.append(rulesBtn, settingsBtn);
      const right = el("div", "shell-column");
      right.append(soloBtn, onlineBtn);
      const grid = el("div", "shell-grid");
      grid.append(left, right);

      // Profile: avatar image, generated fallback, initial fallback, name.
      const profile = el("div", "shell-profile");
      const avatarImg = el("img", "shell-avatar");
      avatarImg.alt = "";
      avatarImg.hidden = true;
      avatarImg.addEventListener("click", () => actions?.settings());
      const avatarDefault = el("img", "shell-avatar");
      avatarDefault.alt = "";
      avatarDefault.hidden = true;
      avatarDefault.addEventListener("click", () => actions?.settings());
      const avatarInitial = el("div", "shell-avatar shell-avatar--initial");
      avatarInitial.hidden = true;
      avatarInitial.addEventListener("click", () => actions?.settings());
      const name = el("span", "shell-name");
      profile.append(avatarImg, avatarDefault, avatarInitial, name);

      // The Google button keeps its old centered position under the grid, even
      // though the compact dev button now sits to its right: the outer 1fr
      // columns of the secondary row balance out.
      const googleBtn = createShellButton(
        "Google",
        "shell-btn--google",
        () => actions?.google(),
        { waits: true },
      );
      const slot = el("div", "shell-secondary__slot");
      slot.append(googleBtn, profile);
      const secondary = el("div", "shell-secondary");
      secondary.append(slot, devBtn);

      const themeBtn = createShellButton("🎨 Tema", "shell-theme", () =>
        actions?.theme(),
      );
      const installBtn = createShellButton(
        "📲 Instaliraj",
        "shell-install",
        () => actions?.install?.(),
      );
      installBtn.setAttribute("aria-label", "Instaliraj aplikaciju");
      installBtn.hidden = true;

      host.append(
        title,
        subtitle,
        rule,
        eyeGap,
        grid,
        secondary,
        themeBtn,
        installBtn,
      );
      host.hidden = false;
      host.classList.remove(HOVER_GATE_CLASS);
      // Seed from the stored token before the first paint. A player who logged
      // in on an earlier visit is signed in from this frame on, so the avatar
      // never starts in the corner (beside the Google button) and jumps to the
      // button's place once `/auth/me` resolves.
      if (session === null) session = sessionViewFrom(getCachedSession());

      // Timestamp the first moment the menu is usable. Set synchronously (not
      // from a rAF tick) so the perf harness can read it even if the engine's
      // parse blocks the main thread later.
      try {
        performance.mark("menu-shell-ready");
      } catch {
        /* performance.mark unavailable */
      }

      els = {
        root: host,
        title,
        eyeGap,
        google: googleBtn,
        dev: devBtn,
        solo: soloBtn,
        online: onlineBtn,
        settings: settingsBtn,
        settingsBadge,
        rules: rulesBtn,
        theme: themeBtn,
        install: installBtn,
        avatarImg,
        avatarDefault,
        avatarInitial,
        name,
        profile,
      };

      applySession();

      host.addEventListener("pointermove", armHoverOnPointerMove, {
        passive: true,
      });
      window.addEventListener("resize", scheduleLift, { passive: true });
      window.addEventListener("orientationchange", scheduleLift, {
        passive: true,
      });
      window.visualViewport?.addEventListener("resize", scheduleLift);
      document.addEventListener("fullscreenchange", scheduleLift);
      document.addEventListener("webkitfullscreenchange", scheduleLift);
      if (typeof ResizeObserver !== "undefined") {
        hostObserver = new ResizeObserver(scheduleLift);
        hostObserver.observe(host);
      }
      // A late webfont changes the title's height, and with it the free space.
      void (document.fonts?.ready ?? Promise.resolve()).then(scheduleLift);
    },

    show(): void {
      if (!els) return;
      els.root.hidden = false;
      els.root.classList.remove("is-hidden");
      // Whatever a button was waiting for is over by the time the menu is back:
      // the action either finished or was abandoned. Dropping the markers here
      // stops a leftover busy state from greying out a button on return.
      this.clearPending();
      // The pointer may still be over the button that opened the screen (or
      // wherever a swipe-back left it), which re-applies `:hover` and makes the
      // button look selected. Keep hover styling off until the mouse moves.
      els.root.classList.remove(HOVER_GATE_CLASS);
      // Hidden elements have no layout: recompute once visible again.
      scheduleLift();
    },

    hide(): void {
      if (!els) return;
      // No hover on the way out either: the shell fades under the new screen
      // for 220ms, and a button held at its hover size through that fade reads
      // as part of the click.
      els.root.classList.remove(HOVER_GATE_CLASS);
      els.root.classList.add("is-hidden");
    },

    destroy(): void {
      cancelAnimationFrame(liftFrame);
      window.removeEventListener("resize", scheduleLift);
      window.removeEventListener("orientationchange", scheduleLift);
      window.visualViewport?.removeEventListener("resize", scheduleLift);
      document.removeEventListener("fullscreenchange", scheduleLift);
      document.removeEventListener("webkitfullscreenchange", scheduleLift);
      hostObserver?.disconnect();
      hostObserver = null;
      if (!els) return;
      els.root.removeEventListener("pointermove", armHoverOnPointerMove);
      els.root.innerHTML = "";
      els = null;
      actions = null;
    },

    applyTheme(): void {
      if (!els) return;
      const colors = uiColors();
      const style = els.root.style;
      style.setProperty("--shell-text", colors.text.primary);
      style.setProperty("--shell-text-dim", colors.text.secondary);
      style.setProperty("--shell-gold", colors.gold);
      style.setProperty("--shell-accent", colors.accent);
      style.setProperty("--shell-secondary", colors.buttons.join);
      style.setProperty("--shell-surface", colors.surface);
      // The rules button used `lighten(primary, 0.08)` in the canvas menu.
      style.setProperty(
        "--shell-rules",
        "#" +
          lighten(getActivePalette().primary, 0.08)
            .toString(16)
            .padStart(6, "0"),
      );

      // The face is optional. When it is switched off the space it would
      // occupy is collapsed, matching how the canvas layout behaved before the
      // menu moved into the DOM.
      els.root.dataset.eyes = isModuleEnabled("eyes") ? "1" : "0";
      // Turning the face module off collapses the gap it reserved.
      scheduleLift();
    },

    setSession(user: SessionView | null): void {
      session = user;
      sessionVersion += 1;
      applySession();
      // The dev button changes meaning with the session, so repaint its wait
      // state away as well.
      this.clearPending();
    },

    get sessionVersion(): number {
      return sessionVersion;
    },

    setDevAuthEnabled(enabled: boolean): void {
      devEnabled = enabled;
      applySession();
    },

    setVisitStreak(streak: number | null): void {
      const badge = els?.settingsBadge;
      if (!badge) return;
      const view = streakBadge(streak);
      badge.hidden = !view.visible;
      badge.textContent = view.text;
      badge.title = view.title;
      if (view.visible) badge.setAttribute("aria-label", view.title);
      else badge.removeAttribute("aria-label");
    },

    setGameReady(ready: boolean): void {
      gameReady = ready;
      if (!els) return;
      els.root.dataset.gameReady = ready ? "1" : "0";
    },

    setInstallVisible(visible: boolean): void {
      if (!els) return;
      els.install.hidden = !visible;
      scheduleLift();
    },

    clearPending(): void {
      if (!els) return;
      for (const btn of els.root.querySelectorAll<HTMLButtonElement>(
        '.shell-btn[data-pending="1"]',
      )) {
        delete btn.dataset.pending;
      }
    },

    titleRect(): TitleRect | null {
      if (!els || els.root.hidden) return null;
      const r = els.title.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    },

    eyeGapRect(): TitleRect | null {
      if (!els || els.root.hidden) return null;
      const r = els.eyeGap.getBoundingClientRect();
      if (r.height === 0) return null;
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    },
  };
}

/**
 * Wire the shell's session state to the auth endpoints.
 *
 * Kept separate from `mount()` so the shell stays synchronously renderable and
 * the network calls can run after first paint.
 */
export async function hydrateMenuSession(shell: MenuShell): Promise<void> {
  // Captured first: if a login or logout completes while these requests are in
  // flight, its result is newer than ours and must not be overwritten.
  const version = shell.sessionVersion;
  const [user, devEnabled, visit] = await Promise.all([
    fetchCurrentUser(),
    fetchDevAuthStatus(),
    // Recording the visit is what advances the streak, so it belongs with the
    // session fetch rather than on the profile button: the badge has to be
    // right before the menu is first usable.
    recordVisit(),
  ]);
  // `null` means the status probe failed, not that dev auth is off: keep
  // whatever the menu already shows instead of hiding the sign-in shortcut
  // after a logout during a server restart or a network hiccup.
  if (devEnabled !== null) shell.setDevAuthEnabled(devEnabled);
  if (shell.sessionVersion !== version) return;
  // `/auth/me` is the authoritative profile, but it can fail transiently (a
  // server restart, a flaky network). A stored, unexpired token still means
  // the player is signed in, so fall back to its claims instead of flipping
  // the menu to the signed-out view.
  const view = sessionViewFrom(user) ?? sessionViewFrom(getCachedSession());
  shell.setSession(view);
  // Guests have no server row, so `recordVisit` returns null and this hides it.
  shell.setVisitStreak(view ? (visit?.streak ?? null) : null);
}

/** Dev/passwordless sign-in, then refresh the shell's session view. */
export async function devSignIn(shell: MenuShell): Promise<boolean> {
  const result = await devLogin("Testni igrač");
  if (!result) return false;
  // A successful login proves the endpoint is live, so keep the shortcut
  // visible even if a later status probe cannot reach the server.
  shell.setDevAuthEnabled(true);
  // Show the signed-in menu immediately — the login response already carries
  // the name. `/auth/me` only refines it (e.g. with an uploaded avatar) and
  // must not gate the avatar taking the Google button's place.
  shell.setSession({ displayName: result.displayName });
  const [user, visit] = await Promise.all([fetchCurrentUser(), recordVisit()]);
  if (user) shell.setSession(sessionViewFrom(user));
  // Signing in on this page is still "a visit": without this the badge would
  // only appear after a reload.
  shell.setVisitStreak(visit?.streak ?? null);
  return true;
}

/** Sign out, then clear the shell's session view. */
export async function signOutToShell(shell: MenuShell): Promise<void> {
  // Signing out is local first: the player must end up signed out even when
  // the server cannot be reached (offline, restarting, flaky network).
  // `signOut` drops the stored token in its `finally`, so only the request can
  // fail — and that failure must not leave the menu looking signed in.
  try {
    await signOut();
  } catch {
    /* offline — the stored token is already gone */
  }
  shell.setSession(null);
}

let singleton: MenuShell | null = null;

/**
 * The one shell instance for the session.
 *
 * Scenes need it too (the backdrop scene shows/hides it and asks for the title
 * rect), and importing Phaser from this module is forbidden, so it is created
 * lazily here rather than passed through the game config.
 */
export function getMenuShell(): MenuShell {
  singleton ??= createMenuShell();
  return singleton;
}
