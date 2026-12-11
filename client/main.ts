// client/main.ts
//
// Boot order is deliberate: the HTML menu is mounted FIRST, from data that needs
// no Phaser (palette + session + fonts), and the engine is imported afterwards.
// That makes the menu interactive in ~300ms instead of waiting for the 1.2MB
// Phaser chunk to parse and evaluate (~2s on desktop, ~8.5s on a slow phone).
// Phaser then fades in behind the HTML as a backdrop-only scene.
// Shared control sizing for every DOM screen; load it before any of them so
// the custom properties exist on first paint.
import "./ui-scale.css";
import type * as PhaserNS from "phaser";
import {
  getMenuShell,
  createGate,
  hydrateMenuSession,
  devSignIn,
  signOutToShell,
  type MenuShell,
} from "./menu-shell";
import { ensureTheme, getActivePalette, hex, mix } from "./lib/palette";
import { preloadCardAtlas } from "./lib/resource-hints";
import { roomCodeFromSearch } from "./lib/room-link";
import {
  canRegisterServiceWorker,
  registerServiceWorker,
} from "./lib/service-worker";
import {
  cacheEngineForOffline,
  cacheShellForOffline,
} from "./lib/offline-cache";
import { createPwaInstallController } from "./lib/pwa-install";
import {
  queuePreferencesSave,
  syncPreferencesFromServer,
} from "./lib/preferences-sync";
import { refreshColors, ASSET_KEYS, SCENE_KEYS } from "./scenes/common";
import {
  signInWithGoogle,
  consumeAccessTokenFromHash,
  getCachedSession,
} from "./lib/auth";
import { createBackdrop2D, type Backdrop2D } from "./lib/backdrop-2d";
import { installBackdropBfcache } from "./lib/backdrop-bfcache";
import { getMenuCreatures } from "./lib/menu-creatures-2d";
import { getThemePanel } from "./theme-panel";
import { getDisplayChrome } from "./display-chrome";
import {
  installViewportSettle,
  isFullscreenDisplay,
  lockLandscape,
} from "./lib/display-mode";
import type { NetworkManager } from "./lib/network-manager";
import { setReturnToLobbyHandler } from "./lib/lobby-bridge";
import {
  installGameBridge,
  requestGameStart,
  requestLeaveMatch,
  type GameLaunchOptions,
} from "./lib/game-bridge";
import {
  historyStateFor,
  pathForScreen,
  screenFromHistoryState,
  screenFromPath,
  type AppScreen,
  type RoutedScreen,
} from "./lib/app-screen";
import {
  createSetupScreen,
  type SinglePlayerConfig,
} from "./single-player-setup";

// An OAuth callback lands on `#accessToken=…`. Capture it before anything asks
// who the player is, and before the engine exists — this used to run inside the
// Phaser PreloadScene, which made signing in depend on the engine loading.
consumeAccessTokenFromHash();

// Pick the random theme for this session before anything reads a colour. Both
// the HTML shell and the backdrop read from this palette.
ensureTheme();
refreshColors();

const gameContainer = document.getElementById("game-container");

/** Sync root backgrounds (and `<meta name="theme-color">` outside fullscreen) with the active palette. */
function syncDocumentThemeColor(): void {
  const p = getActivePalette();
  const color = hex(mix(p.base, p.primary, 0.07));
  document.documentElement.style.backgroundColor = color;
  document.body.style.backgroundColor = color;
  if (gameContainer) gameContainer.style.backgroundColor = color;
  // Avoid poking Chrome's status-bar theme controller during Android
  // `display-mode: fullscreen` cold launches, which can trigger bar glitches.
  if (!isFullscreenDisplay()) {
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (meta) meta.content = color;
  }
}
syncDocumentThemeColor();

// ---------------------------------------------------------------------------
// Backdrop first: the gradient, glow, stars and ambience are plain 2D work, so
// they no longer wait for the engine. Phaser covers this canvas when the menu
// hands over to a game scene (each of those draws its own backdrop).
// ---------------------------------------------------------------------------
let backdrop: Backdrop2D | null = null;
/** Whether the backdrop canvas should be visible when the page resumes. */
let backdropVisible = true;

/** Show/hide the backdrop and remember the state for bfcache restores. */
function setBackdropVisible(visible: boolean): void {
  backdropVisible = visible;
  backdrop?.setVisible(visible);
}

if (gameContainer) {
  backdrop = createBackdrop2D(gameContainer);
  backdrop.setRunning(true);
  // Both events feed the same position: on a touch screen a tap produces no
  // `pointermove`, so listening only for movement left the face staring at the
  // wisp until the finger was dragged.
  const onPointer = (event: PointerEvent): void =>
    backdrop?.pointer(event.clientX, event.clientY);
  window.addEventListener("pointermove", onPointer, { passive: true });
  window.addEventListener("pointerdown", onPointer, { passive: true });
  const onResize = (): void => {
    const activeEl = document.activeElement;
    const isTyping =
      activeEl &&
      (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA");
    if (isTyping) return;
    backdrop?.resize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener("resize", onResize);
  window.addEventListener("orientationchange", onResize);
  document.addEventListener("fullscreenchange", onResize);
  document.addEventListener("webkitfullscreenchange", onResize);
  window.visualViewport?.addEventListener("resize", onResize);
}

const shell: MenuShell = getMenuShell();
/** Holds menu actions that need Phaser until the engine is ready. */
const gate = createGate();

// Fullscreen button, rotate overlay and the iOS install guide. Mounted before
// the engine exists so every screen (menu, setup, lobby, settings) shares one
// control — the old UIScene only existed while a Phaser scene was running.
const displayChrome = getDisplayChrome();
displayChrome.mount();

let game: PhaserNS.Game | null = null;
/**
 * Whether the engine has started loading.
 *
 * Declared before the boot-time deep-link handling below: opening `/online` or
 * `/solo` warms the engine while this module is still evaluating, and a `let`
 * next to `startEngine` would still be in its temporal dead zone at that point.
 */
let bootStarted = false;

// ── Rules overlay (pure DOM, works before Phaser) ────────────────────────────
function hydrateRulesImages(): void {
  const imgs = document.querySelectorAll<HTMLImageElement>(
    "#rules-scroll img[data-src]",
  );
  for (const img of imgs) {
    const src = img.dataset.src;
    if (src) {
      img.src = src;
      delete img.dataset.src;
    }
  }
}

function setRulesVisible(visible: boolean): void {
  const overlay = document.getElementById("rules-overlay");
  if (!overlay) return;
  if (visible) hydrateRulesImages();
  overlay.classList.toggle("hidden", !visible);
  const scroll = document.getElementById("rules-scroll");
  if (scroll) scroll.scrollTop = 0;
}

document.getElementById("rules-close-btn")?.addEventListener("click", () => {
  setRulesVisible(false);
});

// ── Navigation guard ────────────────────────────────────────────────────────
// Opening a screen or starting a match is asynchronous: a lazily imported
// chunk has to load, and a match start may be queued behind the engine boot.
// Both used to complete even when the player had already moved on, which is
// how a slow restore of an old room (or a double click) could end with two
// screens mounted at once, or a match starting over the menu.
//
// Every navigation bumps `navigation`. Async work captures the value it began
// under and bails if it has changed by the time it is ready.
let navigation = 0;

/** Begin a navigation, invalidating anything still in flight. */
function beginNavigation(): number {
  return ++navigation;
}

/** Navigate away without opening anything: voids whatever was pending. */
function cancelPendingNavigation(): void {
  navigation++;
}

// ── Browser history ─────────────────────────────────────────────────────────
// The app is one document, but it is not one screen. Each screen gets its own
// history entry, with the menu as the entry underneath, so Back closes the
// screen it came from instead of leaving remi.ba. `history.state` marks the
// entries we own; a foreign entry (the page the player arrived from) has no
// marker and is never treated as one of ours.
let currentScreen: AppScreen = "menu";

/** Record a screen in history. `push` adds an entry; `replace` rewrites ours. */
function writeScreenHistory(
  screen: RoutedScreen,
  mode: "push" | "replace",
): void {
  const state = historyStateFor(screen);
  const url = pathForScreen(screen);
  if (mode === "push") window.history.pushState(state, "", url);
  else window.history.replaceState(state, "", url);
  currentScreen = screen;
}

/**
 * A match takes over the entry of the screen that launched it.
 *
 * The URL is deliberately left alone: `/online` still means "the lobby", so a
 * refresh lands there (and the lobby can restore the room) instead of on a dead
 * board. Popping this entry therefore returns to the menu.
 */
function enterMatchHistory(): void {
  if (currentScreen === "game") return;
  window.history.replaceState(
    historyStateFor("game"),
    "",
    window.location.href,
  );
  currentScreen = "game";
}

/**
 * Return from a screen to the menu entry.
 *
 * Called by the screen's own "← Nazad" and by a match ending. The UI has
 * already moved on, so `currentScreen` is updated before popping: the popstate
 * that follows then sees the menu and does nothing instead of closing twice.
 */
function leaveScreenHistory(screen: AppScreen): void {
  if (currentScreen !== screen) return;
  currentScreen = "menu";
  if (screenFromHistoryState(window.history.state) === screen) {
    // The entry below is the menu; popping it also restores the URL.
    window.history.back();
  } else {
    // No entry of ours (a defensive fallback): at least leave a menu URL.
    window.history.replaceState(historyStateFor("menu"), "", "/");
  }
}

/** Rewrite the current entry to the menu, without adding history. */
function normalizeToMenu(): void {
  currentScreen = "menu";
  window.history.replaceState(historyStateFor("menu"), "", "/");
  showMenuScreen();
}

// ── Shell actions ────────────────────────────────────────────────────────────
// `gate.run` queues the ones that need the engine, so a click during the first
// second still lands once Phaser is up instead of being ignored.

/**
 * Start a match. `GameScene` is imported here so the largest scene in the
 * project is only fetched when a game actually begins.
 */
async function launchGame(options: GameLaunchOptions): Promise<void> {
  const instance = game;
  if (!instance) return;

  const nav = navigation;
  const { GameScene } = await import("./scenes/game-scene");
  // The player returned to the menu while the chunk was loading.
  if (nav !== navigation) return;

  // A match owns the screen: no menu popover may stay on top of it.
  dismissMenuOverlays();

  const existing = instance.scene.getScene(SCENE_KEYS.GAME);
  if (existing) {
    instance.scene.stop(SCENE_KEYS.GAME);
    instance.scene.remove(SCENE_KEYS.GAME);
  }
  instance.scene.add(SCENE_KEYS.GAME, GameScene);
  instance.scene.start(SCENE_KEYS.GAME, options);

  // The match replaces Setup/the lobby in the history stack. Back now returns
  // to the menu (through the leave confirmation) instead of reopening the
  // screen the player already left.
  enterMatchHistory();

  // The match paints its own opaque backdrop, so the menu's 2D layer is
  // completely hidden underneath it. Leaving it running means a second rAF
  // loop repainting a full-viewport canvas (gradient, stars, particles, the
  // crest/eyes/companion) every frame, plus an extra compositor layer blended
  // under the transparent WebGL canvas — all of it invisible. Stop it for the
  // duration of the match; `showMenu` restarts it.
  backdrop?.setOverlay(null);
  setBackdropVisible(false);

  displayChrome.setGameActive(true);
  lockLandscape();
  // Phaser queues the scene start until its next step, so the pause-on-portrait
  // check has to run again once the scene is actually active.
  requestAnimationFrame(() => displayChrome.refresh());
}

/**
 * Close every DOM screen that may still be mounted.
 *
 * Back/forward can land on the menu without the screen's own "← Nazad" running,
 * and each screen appends a fixed overlay to `document.body`. Without this the
 * menu would come back underneath a stale setup/lobby/settings panel. The
 * screen `close` methods are idempotent and also handle their own teardown
 * (socket disconnect, key listeners, overlay bookkeeping).
 */
function closeScreensForMenu(): void {
  setupScreen.close();
  settingsScreen?.close();
  lobbyScreen?.close();
}

/** Leave the match: tear the scene down and reveal the menu chrome again. */
function showMenuScreen(): void {
  // The menu must come back even if Phaser's teardown throws (a handler that
  // dies mid-shutdown, a manager already destroyed by a network event). A
  // failed stop used to leave the DOM shell hidden behind a dead canvas, and
  // the only way out was a page refresh.
  cancelPendingNavigation();
  // A failing overlay teardown must not stop the match teardown or the menu.
  try {
    closeScreensForMenu();
  } catch (err) {
    console.error(
      "Failed to close a screen cleanly; showing the menu anyway",
      err,
    );
  }
  try {
    const instance = game;
    if (instance) {
      const running = instance.scene.getScene(SCENE_KEYS.GAME);
      if (running) {
        instance.scene.stop(SCENE_KEYS.GAME);
        // Stop alone leaves the scene registered in the SceneManager (with its
        // managers and last state) behind the menu. Drop the instance; the next
        // match adds a fresh `GameScene`, so nothing from the old board can be
        // reached or drawn once the player is back on the menu.
        instance.scene.remove(SCENE_KEYS.GAME);
      }
      // Sounds belong to the game's sound manager, not the scene, so stopping
      // the scene does not silence one that was already playing.
      (
        instance.sound as PhaserNS.Sound.BaseSoundManager | undefined
      )?.stopAll();
    }
  } catch (err) {
    console.error(
      "Failed to stop the match cleanly; showing the menu anyway",
      err,
    );
  }

  // Runs even when Phaser's teardown threw: with no match there is no fullscreen
  // hint or pause-on-portrait, and a stale one must not block the menu.
  displayChrome.setGameActive(false);

  try {
    setBackdropVisible(true);
    backdrop?.setOverlay(creatures);
  } catch (err) {
    console.error("Failed to restore the menu backdrop", err);
  }

  shell.show();
  // The shell is visible again, so the face has a measured anchor to sit on.
  try {
    anchorCreatures();
  } catch {
    /* purely decorative */
  }
  refreshSession();
}

/** Leave the match from inside the app and replace its history entry. */
function showMenu(): void {
  showMenuScreen();
  leaveScreenHistory("game");
}

installGameBridge({
  startGame: (options) => void launchGame(options),
  showMenu,
  requestLeaveMatch: () => {
    const instance = game;
    if (!instance) return;
    const scene = instance.scene.getScene(SCENE_KEYS.GAME) as
      (PhaserNS.Scene & { promptLeaveMatch?: () => void }) | null;
    if (
      scene &&
      (instance.scene.isActive(SCENE_KEYS.GAME) ||
        instance.scene.isPaused(SCENE_KEYS.GAME))
    ) {
      scene.promptLeaveMatch?.();
    } else {
      // The scene has not finished booting or is already gone: there is nothing
      // to confirm, so leave through the normal path rather than build a dialog
      // on a half-initialised scene.
      showMenu();
    }
  },
  setPaused: (paused) => {
    const instance = game;
    if (!instance) return;
    if (!instance.scene.getScene(SCENE_KEYS.GAME)) return;
    if (paused) {
      if (instance.scene.isActive(SCENE_KEYS.GAME)) {
        instance.scene.pause(SCENE_KEYS.GAME);
      }
    } else if (instance.scene.isPaused(SCENE_KEYS.GAME)) {
      instance.scene.resume(SCENE_KEYS.GAME);
    }
  },
});

const pwaInstall = createPwaInstallController();

shell.mount({
  // Solo opens a DOM screen, so it needs no engine. Only "Start Game" does.
  solo: () => showSetup(),
  // Online opens a DOM lobby that owns its own socket. Only starting a match
  // (or the server saying one began) needs the engine.
  online: () => showLobby(),
  // Nalog is a DOM screen too: profile, tables and the chat wheel need no engine.
  settings: () => showSettings(),
  theme: () => {
    // Pure DOM now — no engine needed, so no gate.
    const button = document.querySelector<HTMLElement>(".shell-theme");
    themePanel.toggle(button?.getBoundingClientRect() ?? null);
    creatures.setThemeOpen(themePanel.isOpen());
  },
  rules: () => setRulesVisible(true),
  google: () => signInWithGoogle(),
  devLogin: () => {
    void devSignIn(shell).then((ok) => {
      if (!ok) console.warn("Dev login failed — is DEV_AUTH_ENABLED set?");
    });
  },
  logout: () => {
    void signOutToShell(shell);
  },
  install: () => {
    const action = pwaInstall.getAction();
    if (action === "native") void pwaInstall.triggerInstall();
    else if (action === "ios-guide") displayChrome.showInstallGuide();
  },
});
shell.applyTheme();
shell.setInstallVisible(pwaInstall.getAction() !== "hidden");
pwaInstall.onChange((action) => shell.setInstallVisible(action !== "hidden"));

// ── Theme panel (pure DOM) ───────────────────────────────────────────────────
// Palette / module changes repaint everything that reads the palette: the
// canvas backdrop, its creature overlay and the HTML shell.
const themePanel = getThemePanel({
  onPreview: applyThemeChange,
  onChange: () => {
    applyThemeChange();
    // The choice is already local; this only links it to the account.
    queuePreferencesSave();
  },
  onDeckChange: () => {
    reloadCardAtlas();
    queuePreferencesSave();
  },
  onBackChange: () => {
    reloadCardAtlas();
    queuePreferencesSave();
  },
  onClose: () => creatures.setThemeOpen(false),
});

/**
 * Refresh the session, then pull the account's saved theme and deck.
 *
 * Preferences belong to an account, so they can only be resolved once we know
 * who is signed in — every place that re-checks the session has to re-check
 * these too, or the look would not follow a login.
 */
function refreshSession(): void {
  void hydrateMenuSession(shell).then(() => void syncPreferences());
}

async function syncPreferences(): Promise<void> {
  const applied = await syncPreferencesFromServer();
  if (!applied) return; // guest, offline, or nothing saved
  if (applied.themeChanged) applyThemeChange();
  // Both the deck and the back are textures, so either one triggers a reload.
  if (applied.deckChanged || applied.backChanged) reloadCardAtlas();
}

/**
 * Swap the card atlas after the player picks a different deck.
 *
 * Phaser cannot repoint a texture in place (there is no `setSource`), so the
 * old one is dropped and `CardPreloadScene` re-runs against the new URL.
 * `GameScene` already waits for `CARD_ATLAS_READY` when the texture is missing,
 * so a match started mid-reload blocks on the art rather than drawing blanks.
 *
 * Safe here because Tema is only reachable from the menu, where no card sprites
 * exist; the panel also tells the player the choice applies from the next game,
 * so this never has to swap art under a live board.
 */
function reloadCardAtlas(): void {
  const instance = game;
  // Engine never booted: the next boot loads the newly selected art anyway.
  if (!instance) return;
  // Defensive: never pull textures out from under a running match.
  if (instance.scene.isActive(SCENE_KEYS.GAME)) return;

  // The back is its own texture and changes independently of the deck, so both
  // are dropped and reloaded together.
  for (const key of [ASSET_KEYS.CARDS, ASSET_KEYS.CARD_BACK]) {
    if (instance.textures.exists(key)) instance.textures.remove(key);
  }
  instance.scene.start(SCENE_KEYS.CARD_PRELOAD);
}

function applyThemeChange(): void {
  refreshColors();
  syncDocumentThemeColor();
  creatures.refresh();
  backdrop?.refresh();
  shell.applyTheme();
  themePanel.refresh();
  displayChrome.applyTheme();
  setupScreen.applyTheme();
  settingsScreen?.applyTheme();
  lobbyScreen?.applyTheme();
}

/**
 * Close the menu's own popovers before another screen or a match takes over.
 *
 * They are fixed overlays stacked above every screen (the theme panel is
 * z-index 40, the rules sheet 9998), so leaving one open let it float over the
 * lobby or the game. Screens and matches are mutually exclusive, so anything
 * belonging to the menu goes away with it.
 */
function dismissMenuOverlays(): void {
  themePanel.close();
  setRulesVisible(false);
}

// ── Single-player setup (pure DOM) ──────────────────────────────────────────
// The screen is DOM, so opening it costs nothing and closes the last reason the
// engine was on the menu's critical path. Only "Start Game" boots the engine.
const setupScreen = createSetupScreen({
  onStart: (config: SinglePlayerConfig) => {
    // Capture this screen's generation: backing out while the engine boots
    // must not launch a match over the menu.
    const startNav = navigation;
    setupScreen.setPending(true);
    startEngine();
    gate.run(() => {
      if (startNav !== navigation) return;
      setupScreen.close();
      requestGameStart({ isMultiplayer: false, gameConfig: config });
      // Solo mode needs no server, so now that its assets have actually been
      // fetched, hand them to the service worker. From the next launch the game
      // works with no network at all.
      void cacheEngineForOffline();
    });
  },
  onCancel: () => closeSetup(),
});

/** Hide the menu chrome and the face so the form sits on the bare backdrop. */
function openSetupScreen(): void {
  beginNavigation();
  dismissMenuOverlays();
  // They will press Start in a moment: warm the engine while they configure.
  startEngine();
  shell.hide();
  backdrop?.setOverlay(null);
  setupScreen.open();
}

/** Open Solo setup and give it a history entry of its own. */
function showSetup(): void {
  if (currentScreen !== "solo") writeScreenHistory("solo", "push");
  openSetupScreen();
}

function closeSetup(): void {
  cancelPendingNavigation();
  setupScreen.close();
  shell.show();
  backdrop?.setOverlay(creatures);
  leaveScreenHistory("solo");
}

// ── Settings / "Opcije" (pure DOM, lazy) ────────────────────────────────────
// Loaded on first open: the screen pulls in the table renderer and the avatar
// processor, which have no business on the menu's critical path.
type SettingsScreenModule = typeof import("./settings-screen");
let settingsModule: SettingsScreenModule | null = null;
let settingsScreen: ReturnType<
  SettingsScreenModule["createSettingsScreen"]
> | null = null;
/** Shared in-flight load, so two quick opens cannot build two screens. */
let settingsModulePromise: Promise<SettingsScreenModule> | null = null;

function loadSettingsModule(): Promise<SettingsScreenModule> {
  settingsModulePromise ??= import("./settings-screen");
  return settingsModulePromise;
}

function openSettingsScreen(): void {
  // The menu disables the button when signed out; this is the guard behind it
  // (keyboard activation, a stale click, or an avatar handler).
  if (!getCachedSession()) return;

  const nav = beginNavigation();
  dismissMenuOverlays();
  // Show the frame immediately, then fill it in — opening is never blocked on
  // the chunk, which is already warm in practice (the menu prefetches it).
  shell.hide();
  backdrop?.setOverlay(null);

  if (settingsScreen) {
    settingsScreen.open();
    return;
  }
  void loadSettingsModule().then((mod) => {
    settingsModule = mod;
    settingsScreen ??= mod.createSettingsScreen({
      onClose: () => closeSettings(),
      onLogout: () => {
        void signOutToShell(shell).then(() => closeSettings());
      },
    });
    // A second click already opened it, or the player moved on.
    if (nav !== navigation) return;
    settingsScreen.applyTheme();
    settingsScreen.open();
  });
}

/**
 * Open the account screen, with its own history entry.
 *
 * Signed-out visitors do not get an entry: the screen needs a session, and a
 * `/settings` URL that immediately fell back to the menu would be a link that
 * goes nowhere.
 */
function showSettings(): void {
  if (!getCachedSession()) return;
  if (currentScreen !== "settings") writeScreenHistory("settings", "push");
  openSettingsScreen();
}

function closeSettings(): void {
  settingsScreen?.close();
  shell.show();
  backdrop?.setOverlay(creatures);
  // The session may have changed (logout), so refresh what the menu shows.
  refreshSession();
  leaveScreenHistory("settings");
}

// ── Online lobby (pure DOM, lazy) ───────────────────────────────────────────
// The lobby owns the multiplayer socket, so it also owns the connect/teardown
// dance. It hands the live manager to the engine when a match starts.
type LobbyModule = typeof import("./lobby-screen");
let lobbyModule: LobbyModule | null = null;
let lobbyScreen: ReturnType<LobbyModule["createLobbyScreen"]> | null = null;
/** Shared in-flight load, so two quick opens cannot build two lobbies. */
let lobbyModulePromise: Promise<LobbyModule> | null = null;
/** Navigation generation under which the lobby was last opened. */
let lobbyOpenNav = 0;

function loadLobbyModule(): Promise<LobbyModule> {
  lobbyModulePromise ??= import("./lobby-screen");
  return lobbyModulePromise;
}

function openLobbyScreen(
  existingManager?: NetworkManager,
  joinRoomCode?: string | null,
): void {
  const nav = beginNavigation();
  dismissMenuOverlays();
  // Warm the engine while they browse rooms; only starting a match needs it.
  if (!existingManager) startEngine();
  // "Igraj opet" arrives with the match scene stopped but the app still in
  // match mode. Drop the fullscreen hint / pause-on-portrait and put the menu
  // backdrop back under the lobby (it was hidden for the match).
  displayChrome.setGameActive(false);
  setBackdropVisible(true);
  shell.hide();
  backdrop?.setOverlay(null);

  if (lobbyScreen) {
    lobbyOpenNav = nav;
    lobbyScreen.open(existingManager, joinRoomCode);
    return;
  }
  void loadLobbyModule().then((mod) => {
    lobbyModule = mod;
    lobbyScreen ??= mod.createLobbyScreen({
      onClose: () => closeLobby(),
      onStartGame: (networkManager, roomId) => {
        // Capture the lobby's generation: if the player backs out while the
        // engine boots, this start is stale and must not fire over the menu.
        const startNav = lobbyOpenNav;
        startEngine();
        gate.run(() => {
          if (startNav !== navigation) {
            // Stale hand-off: close the socket we were given instead of
            // launching a match on top of whatever is on screen now.
            networkManager.disconnect();
            return;
          }
          lobbyScreen?.close();
          requestGameStart({ isMultiplayer: true, networkManager, roomId });
        });
      },
    });
    // A second click already opened it, or the player moved on.
    if (nav !== navigation) return;
    lobbyOpenNav = nav;
    lobbyScreen.applyTheme();
    lobbyScreen.open(existingManager, joinRoomCode);
  });
}

function closeLobby(): void {
  cancelPendingNavigation();
  lobbyScreen?.close();
  shell.show();
  backdrop?.setOverlay(creatures);
  refreshSession();
  leaveScreenHistory("online");
}

/**
 * Open the lobby with its own history entry.
 *
 * "Igraj opet" reaches here while the match still owns the entry (a match keeps
 * the URL it was launched from); replacing it leaves the stack as menu → lobby
 * rather than menu → lobby → lobby.
 */
function showLobby(
  existingManager?: NetworkManager,
  joinRoomCode?: string | null,
): void {
  if (currentScreen === "game") writeScreenHistory("online", "replace");
  else if (currentScreen !== "online") writeScreenHistory("online", "push");
  openLobbyScreen(existingManager, joinRoomCode);
}

// "Igraj opet" in a multiplayer match returns here with its live socket.
setReturnToLobbyHandler((manager) => showLobby(manager));

// ── Menu creatures: crest, gaze wisp, face and companion ─────────────────────
// They paint on the menu's 2D canvas, so the menu is complete without the
// engine. It is re-attached whenever a match returns to the menu.
const creatures = getMenuCreatures();
const anchorCreatures = (): void => {
  const gap = shell.eyeGapRect();
  if (gap) {
    creatures.setAnchor({
      x: gap.x + gap.width / 2,
      y: gap.y + gap.height / 2,
    });
  }
};
anchorCreatures();
creatures.resize(window.innerWidth, window.innerHeight);
backdrop?.setOverlay(creatures);

// ── Back/forward cache ───────────────────────────────────────────────────────
// `pagehide` used to destroy the backdrop unconditionally. When the browser
// keeps the page in the back/forward cache (visiting /health and pressing Back,
// for example), the restored document never re-runs this module, so the theme
// canvas stayed gone and only a refresh brought it back.
if (gameContainer) {
  installBackdropBfcache(
    {
      getBackdrop: () => backdrop,
      setBackdrop: (next) => {
        backdrop = next;
      },
      createBackdrop: () => createBackdrop2D(gameContainer),
      isVisible: () => backdropVisible,
      setVisible: setBackdropVisible,
      onRestore: (next) => next.setOverlay(creatures),
    },
    window,
  );
}

window.addEventListener("resize", anchorCreatures, { passive: true });
window.addEventListener("orientationchange", anchorCreatures, {
  passive: true,
});
// The shell pulls its stack up from centre after measuring; the face follows
// the eye gap, so re-anchor once the lift has been applied.
window.addEventListener("menu-shell-layout", anchorCreatures);

function syncViewportLayout(): void {
  const rect = gameContainer?.getBoundingClientRect();
  const width =
    rect && rect.width > 0 ? Math.round(rect.width) : window.innerWidth;
  const height =
    rect && rect.height > 0 ? Math.round(rect.height) : window.innerHeight;
  if (width > 0 && height > 0) {
    backdrop?.resize(width, height);
    creatures.resize(width, height);
  }
  anchorCreatures();
  displayChrome.refresh();
  if (game?.scale && window.innerWidth > 0 && window.innerHeight > 0) {
    window.scrollTo(0, 0);
    game.scale.refresh();
  }
}

installViewportSettle(syncViewportLayout, { target: gameContainer });

// Session + dev-auth availability: network only, never blocks first paint.
refreshSession();

// ── Deep links and browser Back ─────────────────────────────────────────────
// The URL is part of the app state now: `/solo`, `/online` and `/settings` each
// open their screen, so a refresh keeps the player where they were. The menu is
// normalised into the entry the page was opened on, so even a deep link has a
// menu entry underneath and Back always has somewhere to go.
//
// A shared invite (`?room=ABC123`) is read from the query, not the hash: the
// OAuth callback owns the hash. It is stripped once used so a refresh or a back
// navigation cannot drag the player back into a room they already left.
const inviteRoomCode = roomCodeFromSearch(window.location.search);
const launchParams = new URLSearchParams(window.location.search);
const shortcutMode = launchParams.get("mode");
const bootScreen = screenFromPath(window.location.pathname);
const launchingShortcut =
  inviteRoomCode !== null ||
  shortcutMode === "solo" ||
  shortcutMode === "online" ||
  bootScreen === "solo" ||
  bootScreen === "online" ||
  bootScreen === "settings";

if (launchingShortcut) {
  // The requested screen is pushed on top of this entry below.
  window.history.replaceState(historyStateFor("menu"), "", "/");
} else if (bootScreen !== "menu") {
  // Unknown path: the server's SPA fallback served the app, but there is no
  // such screen. Point the address bar at the menu it actually shows.
  window.history.replaceState(historyStateFor("menu"), "", "/");
} else {
  // Stamp the root entry so a previous document's state is never mistaken for
  // ours. An empty URL keeps any query the player arrived with.
  window.history.replaceState(historyStateFor("menu"), "");
}

if (inviteRoomCode) {
  showLobby(undefined, inviteRoomCode);
} else if (shortcutMode === "solo" || bootScreen === "solo") {
  showSetup();
} else if (shortcutMode === "online" || bootScreen === "online") {
  showLobby();
} else if (bootScreen === "settings") {
  showSettings();
}

/**
 * Reconcile the visible screen with the history entry the browser moved to.
 *
 * Back during a live match is special: no URL can rebuild the board, so the
 * match entry is restored and the match's own "leave?" dialog is shown.
 * Confirming leaves through the normal room-cleanup path; cancelling keeps the
 * match exactly where it was, with the history stack unchanged.
 */
window.addEventListener("popstate", (event) => {
  const target =
    screenFromHistoryState(event.state) ??
    screenFromPath(window.location.pathname) ??
    "menu";

  if (target === currentScreen) return;

  if (currentScreen === "game" && target === "menu") {
    window.history.forward();
    requestLeaveMatch();
    return;
  }

  // Forward into a match entry after leaving it: a match cannot be restored.
  if (target === "game") {
    normalizeToMenu();
    return;
  }

  // Set this before opening/closing: the screen helpers consult it to decide
  // whether they own the current entry.
  currentScreen = target;
  switch (target) {
    case "menu":
      showMenuScreen();
      break;
    case "solo":
      openSetupScreen();
      break;
    case "online":
      openLobbyScreen();
      break;
    case "settings":
      // The account screen needs a session. A forward/back into a stale
      // `/settings` entry while signed out lands on the menu instead.
      if (getCachedSession()) openSettingsScreen();
      else normalizeToMenu();
      break;
  }
});

// Offline support for the installed app. Production only: in development a
// caching worker would serve stale modules and break HMR. Fire-and-forget, so a
// browser without service workers is unaffected.
if (
  canRegisterServiceWorker({
    isProd: import.meta.env.PROD === true,
    hasWindow: typeof window !== "undefined",
    hasServiceWorker: "serviceWorker" in navigator,
    isSecure: window.isSecureContext,
  })
) {
  void registerServiceWorker().then((reg) => {
    if (reg) void cacheShellForOffline();
  });
}

// ── Loading overlay ──────────────────────────────────────────────────────────
// Dismissed as soon as the shell is painted and its fonts are in, NOT when
// Phaser finishes. The canvas fades in underneath afterwards.
function removeLoadingOverlay(): void {
  const overlay = document.getElementById("loading-overlay");
  if (!overlay) return;
  overlay.classList.add("hidden");
  const remove = (): void => {
    overlay.remove();
  };
  overlay.addEventListener("transitionend", remove, { once: true });
  setTimeout(remove, 600); // fallback if transitionend never fires
}

/**
 * iOS has no Fullscreen API and no orientation lock, so the only way to play
 * fullscreen there is to install the app. Prompt once per page load. The check
 * is false on Android, on desktop, and inside an installed web app — that last
 * case already runs fullscreen by design and needs no prompt.
 */
let installPrompted = false;
function promptInstallGuide(): void {
  if (installPrompted || !displayChrome.shouldPromptInstallOnLoad()) return;
  installPrompted = true;
  displayChrome.showInstallGuide();
}

void (document.fonts?.ready ?? Promise.resolve()).then(() => {
  removeLoadingOverlay();
  promptInstallGuide();
});
// Safety net: never leave the overlay up if a font never resolves.
setTimeout(() => {
  removeLoadingOverlay();
  promptInstallGuide();
}, 4000);

// ── Phaser, loaded after the menu is already usable ──────────────────────────
async function bootPhaser(): Promise<void> {
  // Start the card atlas (211 KB) alongside the engine chunk instead of after
  // it: `CardPreloadScene` cannot run until Phaser has parsed and booted, which
  // used to put the two downloads end to end.
  preloadCardAtlas();

  const [phaserModule, preloadModule, cardPreloadModule] = await Promise.all([
    import("phaser"),
    import("./scenes/preload-scene"),
    import("./scenes/card-preload-scene"),
  ]);

  const Phaser = ((phaserModule as { default?: unknown }).default ??
    phaserModule) as typeof PhaserNS;

  const config: PhaserNS.Types.Core.GameConfig = {
    type: Phaser.WEBGL,
    // Transparent: the 2D backdrop canvas sits underneath and provides the
    // menu's gradient/stars. Every game scene paints its own opaque backdrop,
    // so nothing shows through once play starts.
    transparent: true,
    dom: { createContainer: true },
    // No always-on scene: the menu and the fullscreen/orientation chrome are
    // DOM, and the engine only exists to run a match.
    scene: [preloadModule.PreloadScene, cardPreloadModule.CardPreloadScene],
    powerPreference: "high-performance",
    // Cap the loop at 60fps: the game is turn-based and 120/144Hz displays only
    // burn GPU/CPU re-rendering identical frames.
    fps: { target: 60, limit: 60 },
    // Keep default rendering (roundPixels off). Phaser floors each textured
    // sprite's screen position when this is on, which makes slow/tween-tail
    // motion visibly stair-step. Card positions are snapped explicitly instead
    // (see hand-layout.ts), so this adds no crispness for cards anyway.
    render: { roundPixels: false },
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

  const instance = new Phaser.Game(config);
  game = instance;

  // The canvas starts invisible: the HTML menu is already on screen, so the
  // backdrop appears as a deliberate fade rather than a flash.
  instance.canvas.style.opacity = "0";
  instance.canvas.style.transition = "opacity 400ms ease";

  instance.events.once("ready", () => {
    (instance.sound as PhaserNS.Sound.BaseSoundManager).pauseOnBlur = false;

    // Queued menu clicks can run now.
    gate.open();
    shell.setGameReady(true);
    shell.clearPending();

    if (instance.scale) {
      window.scrollTo(0, 0);
      instance.scale.refresh();
    }
    instance.canvas.style.opacity = "1";
  });

  setupResize(instance);
  window.game = instance;
}

/** Resize/orientation handling; behaviour unchanged, scoped to the game. */
function setupResize(instance: PhaserNS.Game): void {
  let resizeTimeout: number;
  let lastInnerWidth = window.innerWidth;

  const resizeGame = (): void => {
    if (!instance.scale) return;
    if (window.innerWidth <= 0 || window.innerHeight <= 0) return;

    // Force Chrome to flush its pending layout before Phaser reads container
    // size. Without this, refresh() picks up stale dimensions after rotation.
    const container = document.getElementById("game-container");
    if (container) container.getBoundingClientRect();
    window.scrollTo(0, 0);
    instance.scale.refresh();
  };

  // Keyboard-safe resize: never rebuild the layout while an input is focused.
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

  const handleOrientationChange = (): void => {
    // Chrome reports stale dimensions for ~300ms after rotation; two passes.
    setTimeout(() => {
      lastInnerWidth = window.innerWidth;
      resizeGame();
    }, 300);

    setTimeout(() => {
      if (window.innerWidth !== lastInnerWidth) {
        lastInnerWidth = window.innerWidth;
      }
      resizeGame();
    }, 700);
  };

  window.addEventListener("orientationchange", handleOrientationChange);

  const handleFullscreenResize = (): void => {
    setTimeout(() => {
      lastInnerWidth = window.innerWidth;
      resizeGame();
    }, 100);
  };
  document.addEventListener("fullscreenchange", handleFullscreenResize);
  document.addEventListener(
    "webkitfullscreenchange",
    handleFullscreenResize as EventListener,
  );

  window.visualViewport?.addEventListener("resize", () => {
    const activeEl = document.activeElement;
    const isTyping =
      activeEl &&
      (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA");
    if (isTyping) return;
    const vv = window.visualViewport;
    if (vv && vv.height < window.innerHeight * 0.85) return;
    resizeGame();
  });

  try {
    screen.orientation?.addEventListener("change", handleOrientationChange);
  } catch {
    // Some WebViews expose screen.orientation but throw on addEventListener.
  }
}

// Keep the legacy hooks the preload scene still calls.
window.onGameAssetsLoaded = () => {
  removeLoadingOverlay();
};

// ── When to load the engine ──────────────────────────────────────────────────
// Only when a match is actually going to happen. The menu, the setup screen,
// the lobby and settings are all DOM plus a Canvas 2D backdrop, so a visitor
// who never plays a game never downloads the 1.2 MB engine at all.
//
// `startEngine()` is called from three places: opening the Solo setup screen,
// opening the lobby, and starting a match. The first two are prefetch — they
// absorb the download while the player is choosing options — and the third is
// the hard requirement, queued through `gate` until the engine is ready.
function startEngine(): void {
  if (bootStarted) return;
  bootStarted = true;
  void bootPhaser().catch((err) => {
    console.error("Failed to start the game", err);
    removeLoadingOverlay();
  });
}
