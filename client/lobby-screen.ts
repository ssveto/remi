// client/lobby-screen.ts
//
// The online lobby: create a room, join by code, browse public rooms and the
// waiting room with its player list, rounds selector, bots and quick chat.
//
// Previously `scenes/lobby-scene.ts` (1704 lines of Phaser) plus two Phaser
// widgets. Now DOM, which is what it always was underneath: forms, a list, and
// a few buttons over a socket.
//
// This module owns the `NetworkManager` for the multiplayer flow. When the host
// starts a match — or the server says one already started — it hands the live
// manager to the engine via `onStartGame`, and stops owning it.
import "./lobby-screen.css";
import {
  createLoungeButton,
  createLoungeModal,
  type LoungeModal,
} from "./lib/minigame/lounge-modal";
import { GAME_CONFIG, type AIDifficulty } from "@shared/index";
import { SocketEvent } from "@shared/types/socket-events";
import type {
  ChatMessage,
  CreateRoomResponse,
  ErrorResponse,
  GameStateUpdate,
  JoinRoomResponse,
  PlayerJoinedData,
  PlayerLeftData,
  RoomListEntry,
  RoomState,
} from "@shared/types/socket-events";
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_OPTIONS,
  normalizeDifficulty,
} from "./lib/ai-difficulty";
import { fetchCurrentUser, getCachedDisplayName } from "./lib/auth";
import {
  botTierLabel,
  mergeRoster,
  type LobbyPlayerRow,
} from "./lib/lobby-roster";
import { canAddBot, canStartGame } from "./lib/lobby-controls";
import { buildRoomLink, roomInviteText } from "./lib/room-link";
import { shareInvite } from "./lib/share";
import { createChatMessages, type ChatMessages } from "./lib/chat-messages-dom";
import { createChatWheel, type ChatWheel } from "./lib/chat-wheel-dom";
import { enterImmersive } from "./lib/display-mode";
import { NetworkManager } from "./lib/network-manager";
import { isMenuOverlayOpen, setOverlayOpen } from "./lib/overlay-state";
import {
  RESTORE_TIMEOUT_MS,
  shouldClearSavedSession,
} from "./lib/session-restore";
import { getActivePalette, hex } from "./lib/palette";
import { VoiceClipManager } from "./lib/voice-manager";

export interface LobbyCallbacks {
  /** Back to the menu; the lobby already disconnected. */
  onClose: () => void;
  /**
   * Start a multiplayer match. Ownership of the network manager passes to the
   * caller — the lobby must not disconnect it afterwards.
   */
  onStartGame: (networkManager: NetworkManager, roomId: string | null) => void;
}

export interface LobbyScreen {
  isOpen(): boolean;
  /**
   * Show the lobby. Pass an existing manager to resume a live session (the
   * "Igraj opet" path); omit it to create a fresh connection.
   *
   * `joinRoomCode` comes from a shared link (`?room=ABC123`): the lobby opens on
   * the join form with the code filled in, so the invite takes one tap.
   */
  open(networkManager?: NetworkManager, joinRoomCode?: string | null): void;
  close(): void;
  applyTheme(): void;
  destroy(): void;
}

type LobbyState = "main" | "create" | "join" | "waiting" | "public";

/** A row in the waiting-room list. */
type LobbyPlayer = LobbyPlayerRow;

const WAITING_ROOM_CHAT_OPTIONS = [
  "Cekaj",
  "Spremni?",
  "Krecemo",
  "Ubrzo",
  "Da",
  "Ne",
];

const NAME_SANITY_REGEX =
  /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Extended_Pictographic}]/u;
/** How long to wait for a session restore before giving up, in ms. */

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

export function createLobbyScreen(callbacks: LobbyCallbacks): LobbyScreen {
  let root: HTMLElement | null = null;
  let body: HTMLElement | null = null;
  let toast: HTMLElement | null = null;
  let toastTimer: number | undefined;

  let networkManager: NetworkManager | null = null;
  let state: LobbyState = "main";
  let currentRoomId: string | null = null;
  let lastPlayers: LobbyPlayer[] = [];
  let selectedRounds: number = GAME_CONFIG.MIN_PLAYERS;
  /** Tier applied to bots added from this lobby. */
  let botDifficulty: AIDifficulty = DEFAULT_DIFFICULTY;
  let publicRoomsInitialized = false;
  let sessionRestoreTimer: number | undefined;
  /**
   * True while a saved session is being restored.
   *
   * The restore is speculative: the player is already looking at the lobby and
   * may start creating a room. Anything that should win over it (an explicit
   * create/join, closing the screen) bumps `restoreGeneration`, and the in-flight
   * restore then ignores its own late answers.
   */
  let restoring = false;
  let restoreGeneration = 0;
  /** True once ownership of the manager went to the game scene. */
  let handedOff = false;
  let transitioning = false;
  /**
   * Room code from a shared link, consumed once the lobby can act on it.
   *
   * Held rather than used immediately because opening may still be waiting on a
   * session restore, and a join must not race that.
   */
  let pendingRoomCode: string | null = null;

  let chatWheel: ChatWheel | null = null;
  let voiceManager: VoiceClipManager | null = null;
  let chatMessages: ChatMessages | null = null;
  /**
   * Name the player is joining with. Seeded synchronously from the cached
   * identity so a fast click never falls back to "Player", then refined by
   * `/auth/me` below.
   */
  let savedName = "";

  // ── chrome ────────────────────────────────────────────────────────────────

  function buildChrome(): HTMLElement {
    const shell = el("div", "lobby-screen");
    shell.setAttribute("role", "dialog");
    shell.setAttribute("aria-label", "Lobi");

    const back = el("button", "lobby-back", "← Nazad");
    back.type = "button";
    back.addEventListener("click", () => void handleBack());

    const title = el("h1", "lobby-title", "Lobi");
    const header = el("header", "lobby-header");
    header.append(title);

    body = el("div", "lobby-body");

    shell.append(back, header, body);
    return shell;
  }

  function render(): void {
    if (!body) return;
    body.replaceChildren();
    body.dataset.state = state;

    if (state === "main") body.append(buildMain());
    else if (state === "create") body.append(buildCreate());
    else if (state === "join") body.append(buildJoin());
    else if (state === "waiting") body.append(buildWaiting());
    else body.append(buildPublic());
  }

  /**
   * The waiting-room mini-game.
   *
   * Created on first open and kept for the life of the lobby, so reopening it
   * does not rebuild the canvas. `close` on state change matters: the overlay
   * is appended to `document.body`, so leaving the waiting room would otherwise
   * leave it floating over whatever comes next.
   */
  let lounge: LoungeModal | null = null;

  function setState(next: LobbyState): void {
    if (next !== "waiting") lounge?.close();
    if (state === "public" && next !== "public") {
      // Leaving the browse list stops the lobby-room subscription.
      networkManager?.leaveLobby();
      publicRoomsInitialized = false;
    }
    state = next;
    render();
    if (next === "public") {
      networkManager?.joinLobby();
      if (!publicRoomsInitialized) {
        publicRoomsInitialized = true;
        networkManager?.requestPublicRooms();
        showMessage("Dohvaćam sobe...", 1000);
      }
    }
  }

  function showMessage(text: string, duration = 4000): void {
    if (!root) return;
    window.clearTimeout(toastTimer);
    toast?.remove();
    toast = el("div", "lobby-toast", text);
    toast.setAttribute("role", "status");
    root.append(toast);
    toastTimer = window.setTimeout(() => {
      toast?.remove();
      toast = null;
    }, duration);
  }

  // ── main ──────────────────────────────────────────────────────────────────

  function buildMain(): HTMLElement {
    const wrap = el("div", "lobby-menu");
    const items: Array<[string, string, LobbyState]> = [
      ["🎮 Kreiraj sobu", "lobby-btn--create", "create"],
      ["🚪 Pridruži se sobi", "lobby-btn--join", "join"],
      ["📋 Pretraži sobe", "lobby-btn--browse", "public"],
    ];
    for (const [label, modifier, target] of items) {
      const btn = el("button", `lobby-btn ${modifier}`, label);
      btn.type = "button";
      btn.addEventListener("click", () => setState(target));
      wrap.append(btn);
    }
    return wrap;
  }

  // ── create ────────────────────────────────────────────────────────────────

  function buildCreate(): HTMLElement {
    const wrap = el("form", "lobby-form");
    wrap.append(el("p", "lobby-label", "Unesi ime:"));

    const name = el("input", "lobby-input");
    name.type = "text";
    name.id = "playerNameInput";
    name.maxLength = GAME_CONFIG.PLAYER_NAME_MAX_LENGTH;
    name.autocomplete = "off";
    name.placeholder = "Ime";
    name.value = savedName;
    // A signed-in player plays under their account name; the server rejects a
    // hand-typed one anyway, so lock the field rather than let it be edited.
    if (savedName) name.readOnly = true;
    wrap.append(name);

    wrap.append(el("p", "lobby-label", "Vidljivost sobe:"));

    const privacy = el("label", "lobby-check");
    const isPublic = el("input", "lobby-check__input");
    isPublic.type = "checkbox";
    isPublic.id = "isPublicCheckbox";
    privacy.append(
      isPublic,
      el("span", "lobby-check__box"),
      el("span", "lobby-check__label", "Učini sobu privatnom"),
    );
    wrap.append(privacy);

    const submit = el("button", "lobby-btn lobby-btn--create", "Kreiraj sobu");
    submit.type = "button";
    submit.addEventListener("click", () => handleCreateRoom(name, isPublic));
    wrap.append(submit);

    return wrap;
  }

  function handleCreateRoom(
    nameInput: HTMLInputElement,
    isPublic: HTMLInputElement,
  ): void {
    const playerName = nameInput.value.trim() || "Player";
    if (!validName(playerName)) return;

    // Starting fresh must not race a restore of the old room.
    cancelRestore();
    networkManager?.createRoom(
      playerName,
      GAME_CONFIG.MAX_PLAYERS,
      // The checkbox reads "make this room private", so it inverts.
      isPublic.checked,
    );
    showMessage("Kreiram sobu...");
  }

  // ── join ──────────────────────────────────────────────────────────────────

  function buildJoin(): HTMLElement {
    const wrap = el("form", "lobby-form lobby-form--join");

    const codeCol = el("div", "lobby-field");
    codeCol.append(el("p", "lobby-label", "Unesi kod sobe:"));
    const code = el("input", "lobby-input lobby-input--code");
    code.type = "text";
    code.id = "roomCodeInput";
    code.maxLength = 6;
    code.autocomplete = "off";
    code.placeholder = "ABC123";
    code.spellcheck = false;
    // The code is always uppercase on the server.
    code.addEventListener("input", () => {
      code.value = code.value.toUpperCase();
    });
    codeCol.append(code);

    const nameCol = el("div", "lobby-field");
    nameCol.append(el("p", "lobby-label", "Ime:"));
    const name = el("input", "lobby-input");
    name.type = "text";
    name.id = "playerNameJoinInput";
    name.maxLength = GAME_CONFIG.PLAYER_NAME_MAX_LENGTH;
    name.autocomplete = "off";
    name.placeholder = "Ime";
    name.value = savedName;
    if (savedName) name.readOnly = true;
    nameCol.append(name);

    wrap.append(codeCol, nameCol);

    const submit = el(
      "button",
      "lobby-btn lobby-btn--join",
      "Pridruži se sobi",
    );
    submit.type = "button";
    submit.addEventListener("click", () => handleJoinRoom(code, name));
    wrap.append(submit);

    return wrap;
  }

  /**
   * Open the join form with a room code from a shared link filled in.
   *
   * A restore of an old session is abandoned first: the player followed an
   * invite, so that is the room they mean, not the one they left yesterday.
   */
  function prefillJoin(roomCode: string): void {
    cancelRestore();
    currentRoomId = null;
    setState("join");
    const input = body?.querySelector<HTMLInputElement>("#roomCodeInput");
    if (input) {
      input.value = roomCode;
      showMessage("Uđi u sobu da se pridružiš.", 3000);
    }
  }

  function handleJoinRoom(
    codeInput: HTMLInputElement,
    nameInput: HTMLInputElement,
  ): void {
    const roomCode = codeInput.value.trim().toUpperCase();
    const playerName = nameInput.value.trim() || "Player";

    if (roomCode.length !== GAME_CONFIG.ROOM_CODE_LENGTH) {
      showMessage(
        `Kod sobe mora imati ${GAME_CONFIG.ROOM_CODE_LENGTH} znakova!`,
      );
      return;
    }
    if (!validName(playerName)) return;

    // Joining supersedes a restore of the old room.
    cancelRestore();
    networkManager?.joinRoom(roomCode, playerName);
    showMessage("Pridružujem se...");
  }

  /** Share this room's link, falling back to copying it. */
  async function handleShareLink(roomCode: string): Promise<void> {
    const outcome = await shareInvite({
      title: "Remi",
      text: roomInviteText(roomCode),
      // Origin at call time: the app can be served from any host (local,
      // preview, production) and the link must point at the one in use.
      url: buildRoomLink(window.location.origin, roomCode),
    });

    showMessage(
      outcome === "shared"
        ? "Link poslan!"
        : outcome === "copied"
          ? "Link je kopiran!"
          : outcome === "cancelled"
            ? ""
            : "Kopiraj kod i pošalji ga prijatelju.",
      outcome === "cancelled" ? 0 : 2000,
    );
  }

  function validName(playerName: string): boolean {
    if (playerName.length < GAME_CONFIG.PLAYER_NAME_MIN_LENGTH) {
      showMessage(
        `Ime mora imati barem ${GAME_CONFIG.PLAYER_NAME_MIN_LENGTH} znaka!`,
      );
      return false;
    }
    if (NAME_SANITY_REGEX.test(playerName)) {
      showMessage("Ime ne može sadržavati emoji ili posebne znakove");
      return false;
    }
    return true;
  }

  // ── waiting room ──────────────────────────────────────────────────────────

  function buildWaiting(): HTMLElement {
    const wrap = el("div", "lobby-waiting");
    // Two columns on a regular screen: room info and the host controls on the
    // left, the player list on the right. Narrow screens stack them (the CSS
    // collapses the grid), with the players below.
    const side = el("div", "lobby-side");

    // --- room code ---
    const codeBox = el("div", "lobby-roomcode");
    codeBox.append(
      el("span", "lobby-roomcode__label", "Soba:"),
      el("strong", "lobby-roomcode__value", currentRoomId ?? "—"),
    );
    const copy = el("button", "lobby-btn lobby-btn--small", "📋 Kopiraj kod");
    copy.type = "button";
    copy.addEventListener("click", () => {
      if (!currentRoomId) return;
      void navigator.clipboard?.writeText(currentRoomId);
      showMessage("Kod je kopiran!", 1500);
    });

    // A link beats the bare code: one tap in the chat app the invite is already
    // in, instead of "find the site, find the join form, type these 6 letters".
    const share = el("button", "lobby-btn lobby-btn--small", "🔗 Pošalji link");
    share.type = "button";
    share.addEventListener("click", () => {
      if (!currentRoomId) return;
      void handleShareLink(currentRoomId);
    });

    codeBox.append(copy, share);
    side.append(codeBox);

    // Something to do while the room fills. Rebuilt with the rest of the body on
    // every render, so the handler always points at the live modal instance.
    side.append(
      createLoungeButton(() => {
        if (!lounge) lounge = createLoungeModal();
        lounge.open();
      }),
    );

    // --- host controls ---
    const isHost = lastPlayers.some(
      (p) => p.id === networkManager?.getPlayerId() && p.isHost,
    );

    const controls = el("div", "lobby-controls");

    // Rounds stepper: host only, floor tracks the player count.
    if (isHost) {
      const floor = Math.max(GAME_CONFIG.MIN_PLAYERS, lastPlayers.length);
      if (selectedRounds < floor) selectedRounds = floor;

      const stepper = el("div", "lobby-stepper");
      stepper.append(el("span", "lobby-stepper__label", "BROJ RUNDI:"));

      const inner = el("div", "lobby-stepper__row");
      const down = el("button", "lobby-arrow", "←");
      down.type = "button";
      down.setAttribute("aria-label", "Manje rundi");
      down.disabled = selectedRounds <= floor;
      const value = el("span", "lobby-stepper__value", String(selectedRounds));
      value.setAttribute("aria-live", "polite");
      const up = el("button", "lobby-arrow", "→");
      up.type = "button";
      up.setAttribute("aria-label", "Više rundi");
      up.disabled = selectedRounds >= GAME_CONFIG.MAX_ROUNDS;

      const refresh = (): void => {
        value.textContent = String(selectedRounds);
        down.disabled = selectedRounds <= floor;
        up.disabled = selectedRounds >= GAME_CONFIG.MAX_ROUNDS;
      };
      down.addEventListener("click", () => {
        if (selectedRounds > floor) selectedRounds--;
        refresh();
      });
      up.addEventListener("click", () => {
        if (selectedRounds < GAME_CONFIG.MAX_ROUNDS) selectedRounds++;
        refresh();
      });

      inner.append(down, value, up);
      stepper.append(inner);
      controls.append(stepper);

      const botRow = el("div", "lobby-bot-row");
      const addBot = el(
        "button",
        "lobby-btn lobby-btn--small",
        "🤖 Dodaj bota",
      );
      addBot.type = "button";
      addBot.disabled = !canAddBot(lastPlayers.length);
      addBot.addEventListener("click", () => handleAddBot());

      const difficultySelect = el("select", "lobby-bot-difficulty");
      difficultySelect.setAttribute("aria-label", "Težina bota");
      // showMessage is defined below in the module; the handler reads the
      // value at click time, so the label does not need a live hint.
      difficultySelect.title = "Težina bota";
      for (const option of DIFFICULTY_OPTIONS) {
        const node = el("option", undefined, option.label);
        node.value = option.value;
        difficultySelect.append(node);
      }
      difficultySelect.value = botDifficulty;
      difficultySelect.addEventListener("change", () => {
        botDifficulty = normalizeDifficulty(difficultySelect.value);
      });

      botRow.append(addBot, difficultySelect);
      controls.append(botRow);

      // Always present, only ever enabled or disabled. Rendering it conditionally
      // made the column grow the moment the first bot arrived, which re-centred
      // the whole block and moved "Dodaj bota" out from under the pointer.
      const start = el(
        "button",
        "lobby-btn lobby-btn--start",
        "▶️ Pokreni igru",
      );
      start.type = "button";
      start.disabled = !canStartGame(lastPlayers.length);
      if (start.disabled) {
        start.title = `Potrebna su barem ${GAME_CONFIG.MIN_PLAYERS} igrača`;
      }
      start.addEventListener("click", () => {
        // Inside the gesture, so the browser accepts the fullscreen request.
        // The match itself starts later (the server broadcasts GAME_STARTED),
        // at which point it is far too late to ask.
        enterImmersive();
        start.disabled = true;
        networkManager?.startGame(selectedRounds);
      });
      controls.append(start);

      side.append(controls);
    }
    wrap.append(side);

    // --- players ---
    const playersSection = el("section", "lobby-players");
    playersSection.append(el("h2", "lobby-label", "Igrači:"));
    const list = el("ul", "lobby-player-list");
    playersSection.append(list);
    wrap.append(playersSection);

    renderPlayers(list, isHost);
    return wrap;
  }

  function renderPlayers(list: HTMLElement, isHost: boolean): void {
    list.replaceChildren();
    const myId = networkManager?.getPlayerId();

    for (const player of lastPlayers) {
      const row = el("li", "lobby-player");
      const icon = player.isHost ? "👑" : player.isBot ? "🤖" : "👤";
      const status = player.isConnected === false ? "🔴" : "🟢";
      const name = el("span", "lobby-player__name", `${icon} ${player.name}`);
      // The tier selector applies per bot, so the roster has to say which tier
      // each one actually has.
      const tier = botTierLabel(player);
      if (tier) {
        const badge = el("span", "lobby-player__tier", tier.text);
        badge.dataset.difficulty = tier.difficulty;
        badge.title = `Težina: ${tier.text}`;
        name.append(" ", badge);
      }
      row.append(name);
      row.append(el("span", "lobby-player__status", status));

      if (isHost && player.isBot) {
        const remove = el("button", "lobby-player__remove", "❌");
        remove.type = "button";
        remove.setAttribute("aria-label", `Ukloni ${player.name}`);
        remove.addEventListener("click", () => handleRemoveBot(player.id));
        row.append(remove);
      } else if (player.id === myId) {
        row.append(el("span", "lobby-player__you", "ti"));
      }

      list.append(row);
    }
  }

  /** Re-render just the player list and host controls, without tearing down chat. */
  function refreshWaiting(): void {
    if (state !== "waiting" || !body) return;
    const next = buildWaiting();
    // Preserve the chat messages element, which lives outside the body.
    body.replaceChildren(next);
  }

  /**
   * Tier for bots added from here.
   *
   * Lives next to the button rather than in a settings screen: it applies only
   * to bots added afterwards, and the host is the one choosing.
   */
  function handleAddBot(): void {
    if (!networkManager) {
      showMessage("Nisi u sobi — ponovno se poveži.");
      return;
    }
    // The server derives the room and the player from the socket.
    networkManager.emitToServer(
      SocketEvent.ADD_BOT,
      { botName: undefined, botDifficulty },
      (response: { success?: boolean; error?: string }) => {
        showMessage(
          response?.success
            ? "Bot dodan!"
            : (response?.error ?? "Dodavanje bota nije uspjelo"),
        );
      },
    );
  }

  function handleRemoveBot(botId: string): void {
    const roomId = networkManager?.getRoomId();
    if (!networkManager) return;
    networkManager.emitToServer(
      SocketEvent.REMOVE_BOT,
      { roomId, botId },
      (response: { success?: boolean; error?: string }) => {
        showMessage(
          response?.success
            ? "Bot uklonjen"
            : (response?.error ?? "Uklanjanje bota nije uspjelo"),
        );
      },
    );
  }

  // ── public rooms ──────────────────────────────────────────────────────────

  function buildPublic(): HTMLElement {
    const wrap = el("div", "lobby-public");
    wrap.append(el("h2", "lobby-title lobby-title--sub", "Dostupne sobe"));
    wrap.append(el("p", "lobby-label", "Unesi ime:"));

    const name = el("input", "lobby-input");
    name.type = "text";
    name.id = "publicPlayerNameInput";
    name.maxLength = GAME_CONFIG.PLAYER_NAME_MAX_LENGTH;
    name.autocomplete = "off";
    name.placeholder = "Ime";
    name.value = savedName;
    if (savedName) name.readOnly = true;
    wrap.append(name);

    const list = el("div", "lobby-room-list");
    list.id = "publicRoomsList";
    list.append(el("p", "lobby-hint", "Dohvaćam sobe..."));
    wrap.append(list);
    return wrap;
  }

  function renderPublicRooms(rooms: RoomListEntry[]): void {
    if (state !== "public" || !body) return;
    const list = body.querySelector<HTMLElement>("#publicRoomsList");
    if (!list) return;
    list.replaceChildren();

    if (rooms.length === 0) {
      list.append(el("p", "lobby-hint", "Nema dostupnih soba."));
      return;
    }

    const nameInput = body.querySelector<HTMLInputElement>(
      "#publicPlayerNameInput",
    );

    for (const room of rooms) {
      const btn = el(
        "button",
        "lobby-btn lobby-btn--room",
        `${room.hostName} (${room.playerCount}/${room.maxPlayers})`,
      );
      btn.type = "button";
      btn.addEventListener("click", () => {
        const playerName = nameInput?.value.trim() || "Player";
        if (playerName.length < GAME_CONFIG.PLAYER_NAME_MIN_LENGTH) {
          showMessage("Prvo unesi ime!");
          return;
        }
        cancelRestore();
        networkManager?.joinRoom(room.id, playerName);
      });
      list.append(btn);
    }
  }

  // ── waiting-room chat ─────────────────────────────────────────────────────

  function mountWaitingChat(): void {
    if (!networkManager) return;
    const roomId = networkManager.getRoomId();
    const playerId = networkManager.getPlayerId();

    voiceManager?.destroy();
    voiceManager =
      roomId && playerId
        ? new VoiceClipManager(networkManager, roomId, playerId)
        : null;

    chatMessages ??= createChatMessages();
    chatWheel?.destroy();
    chatWheel = createChatWheel(networkManager, WAITING_ROOM_CHAT_OPTIONS, {
      onStartTalking: () => voiceManager?.startTalking(),
      onStopTalking: () => voiceManager?.stopTalking(),
      onWheelOpen: () => voiceManager?.prepare(),
      onWheelClose: () => voiceManager?.release(),
    });
  }

  function unmountWaitingChat(): void {
    chatWheel?.destroy();
    chatWheel = null;
    voiceManager?.destroy();
    voiceManager = null;
  }

  // ── navigation ────────────────────────────────────────────────────────────

  async function handleBack(): Promise<void> {
    if (state === "waiting" && currentRoomId) {
      await networkManager?.leaveRoom();
      currentRoomId = null;
    }
    if (state === "main") {
      callbacks.onClose();
      return;
    }
    setState("main");
  }

  // ── network ───────────────────────────────────────────────────────────────

  function connect(): NetworkManager {
    const manager = new NetworkManager();
    manager.connect("").catch((error) => {
      console.error("Lobby: failed to connect", error);
      showMessage("Spajanje nije uspjelo. Pokušaj ponovno.");
    });
    return manager;
  }

  function setupNetworkListeners(manager: NetworkManager): void {
    manager.on(SocketEvent.ROOM_CREATED, (data: CreateRoomResponse) => {
      if (!data?.roomId) return;
      // The player chose a new room; any restore still in flight is moot.
      restoring = false;
      restoreGeneration++;
      clearSessionRestoreTimer();
      currentRoomId = data.roomId;
      setState("waiting");
      mountWaitingChat();
    });

    manager.on("reconnected", () => {
      if (state === "waiting") {
        showMessage("Ponovno povezano!", 1500);
        if (manager.getRoomId()) manager.rejoinRoom();
      }
    });

    manager.on(SocketEvent.ROOM_JOINED, (data: JoinRoomResponse) => {
      restoring = false;
      restoreGeneration++;
      clearSessionRestoreTimer();
      currentRoomId = data.roomId ?? null;
      setState("waiting");
      mountWaitingChat();
      manager.getGameState();
    });

    manager.on(SocketEvent.ROOM_UPDATED, (roomState: RoomState) => {
      if (roomState.hasStarted) {
        startGame();
        return;
      }
      lastPlayers = mergeRoster(lastPlayers, roomState.players);
      if (state === "waiting") refreshWaiting();
    });

    manager.on(SocketEvent.PLAYER_JOINED, (data: PlayerJoinedData) => {
      showMessage(`${data.playerName} se pridružio!`, 2000);
    });

    manager.on(SocketEvent.PLAYER_LEFT, (data: PlayerLeftData) => {
      const who = data.playerName || "Igrač";
      showMessage(
        data.disconnected
          ? `${who} je prekinuo vezu`
          : `${who} je napustio sobu`,
        data.disconnected ? 3000 : 4000,
      );
    });

    manager.on(SocketEvent.CHAT_MESSAGE, (message: ChatMessage) => {
      const isMe = message.playerId === manager.getPlayerId();
      chatMessages?.addMessage(message.playerName, message.message, isMe);
    });

    manager.on(SocketEvent.GAME_STARTED, () => {
      showMessage("Igra počinje...", 1000);
      window.setTimeout(() => startGame(), 1000);
    });

    manager.on(SocketEvent.ERROR, (error: ErrorResponse) => {
      console.error("Lobby: server error", error);

      // Not an error worth surfacing: the lobby probes for a live game when it
      // opens, and "no game running" is the normal answer between matches —
      // including right after "Igraj opet".
      if (error.code === "GAME_NOT_STARTED") return;

      // A stale saved session must be cleared, or the player loops forever.
      // The decision lives in lib/session-restore so it is testable and covers
      // every terminal rejoin failure, not just "room not found".
      if (shouldClearSavedSession(error.code, restoring)) {
        clearStaleSession(
          restoring
            ? "Prethodna sesija je istekla."
            : "Nevažeća sesija je očišćena.",
        );
      } else {
        showMessage(error.message || "Greška poslužitelja");
      }
    });

    manager.on(SocketEvent.ROOM_LIST, (rooms: RoomListEntry[]) => {
      renderPublicRooms(rooms);
    });

    manager.on(SocketEvent.GAME_STATE_UPDATE, (gameState: GameStateUpdate) => {
      const live =
        (gameState.currentRound != null && gameState.currentRound > 0) ||
        !!gameState.currentPlayerId ||
        gameState.phase === "DRAW" ||
        gameState.phase === "MELD" ||
        gameState.phase === "DISCARD";

      if (live && currentRoomId) {
        startGame();
        return;
      }

      if (state !== "waiting") setState("waiting");
      if (gameState.players) {
        // `PlayerState` has no bot/host/tier fields; keep what the roster knows.
        lastPlayers = mergeRoster(lastPlayers, gameState.players);
        refreshWaiting();
      }
    });
  }

  function clearSessionRestoreTimer(): void {
    window.clearTimeout(sessionRestoreTimer);
    sessionRestoreTimer = undefined;
  }

  /**
   * Abandon an in-flight restore.
   *
   * Called when the player does something that supersedes it (creates or joins
   * a room). Without this, a late rejoin of the old room could land after the
   * new room was created and drag the player back into it.
   */
  function cancelRestore(): void {
    if (!restoring) return;
    restoring = false;
    restoreGeneration++;
    clearSessionRestoreTimer();
  }

  /**
   * Drop the saved session and show the normal lobby.
   *
   * Called for every terminal restore failure, not just "room not found": a room
   * that outlived the player's seat (the usual outcome at a table full of bots,
   * once the reconnection grace period has removed the human) answers
   * PLAYER_NOT_FOUND, and ignoring that left the lobby waiting out its timeout.
   */
  function clearStaleSession(message: string): void {
    restoring = false;
    restoreGeneration++;
    clearSessionRestoreTimer();
    localStorage.removeItem("currentRoomId");
    currentRoomId = null;
    if (state === "waiting") setState("main");
    showMessage(message);
  }

  function restoreSession(manager: NetworkManager): void {
    const roomId = manager.getRoomId();
    if (!roomId) {
      setState("main");
      return;
    }

    restoring = true;
    const generation = ++restoreGeneration;
    const isCurrent = (): boolean =>
      restoring && generation === restoreGeneration;

    currentRoomId = roomId;
    showMessage("Vraćam tvoju sesiju...");

    if (manager.getConnectionStatus() === "connected") {
      manager.rejoinRoom();
    } else {
      // Cold boot: the socket may still be handshaking. A rejoin sent before the
      // handshake completes is discarded by the server, so wait for the socket.
      manager.once("connected", () => {
        if (!root || !networkManager) return;
        if (!isCurrent()) return;
        if (currentRoomId) networkManager.rejoinRoom();
      });
    }

    clearSessionRestoreTimer();
    sessionRestoreTimer = window.setTimeout(() => {
      sessionRestoreTimer = undefined;
      if (!isCurrent()) return;
      // No answer at all. Treat it as a lost session rather than leaving the
      // player on a lock: they can always rejoin from the room list.
      clearStaleSession("Prethodnu sesiju nije bilo moguće vratiti.");
    }, RESTORE_TIMEOUT_MS);
  }

  /** Hand the live socket to the engine and step out of the way. */
  function startGame(): void {
    // A closed lobby must never launch a match: this is reached from socket
    // events (ROOM_UPDATED / GAME_STATE_UPDATE) that can land after the player
    // already pressed "Nazad", and it used to open the game over the menu.
    if (!root || transitioning || !networkManager) return;
    // The table is taking over; the overlay must not survive the handoff.
    lounge?.close();
    transitioning = true;
    handedOff = true;

    const manager = networkManager;
    const roomId = currentRoomId;
    // The game scene owns the socket from here; drop our listeners first so we
    // never react to in-game events with lobby UI.
    removeNetworkListeners(manager);
    unmountWaitingChat();
    manager.leaveLobby();
    networkManager = null;

    callbacks.onStartGame(manager, roomId);
  }

  function removeNetworkListeners(manager: NetworkManager): void {
    const events = [
      SocketEvent.ROOM_CREATED,
      SocketEvent.ROOM_JOINED,
      SocketEvent.ROOM_UPDATED,
      SocketEvent.PLAYER_JOINED,
      SocketEvent.PLAYER_LEFT,
      SocketEvent.GAME_STARTED,
      SocketEvent.ERROR,
      SocketEvent.ROOM_LIST,
      SocketEvent.GAME_STATE_UPDATE,
      SocketEvent.CHAT_MESSAGE,
      "connected",
      "reconnected",
    ];
    for (const event of events) manager.removeAllListeners(event);
  }

  function applyTheme(): void {
    if (!root) return;
    const p = getActivePalette();
    const style = root.style;
    style.setProperty("--lob-text", hex(p.text));
    style.setProperty("--lob-dim", hex(p.textSecondary));
    style.setProperty("--lob-accent", hex(p.gold));
    style.setProperty("--lob-primary", hex(p.primary));
    style.setProperty("--lob-secondary", hex(p.secondary));
    style.setProperty("--lob-surface", hex(p.surface));
    style.setProperty("--lob-surface-alt", hex(p.surfaceAlt));
    style.setProperty("--lob-faint", hex(p.textFaint));
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && root) {
      event.preventDefault();
      void handleBack();
    }
  }

  return {
    isOpen: (): boolean => root !== null,

    open(existingManager?: NetworkManager, joinRoomCode?: string | null): void {
      if (root) return;
      pendingRoomCode = joinRoomCode ?? null;
      savedName = getCachedDisplayName();
      root = buildChrome();
      document.body.append(root);
      setOverlayOpen("lobby", true);
      applyTheme();

      // Nothing in this screen takes focus on open. A text field that arrives
      // focused (browser form restoration, a stray programmatic focus) pops the
      // mobile keyboard before the player has touched anything; the field should
      // only become active on a tap.
      const active = document.activeElement;
      if (active instanceof HTMLElement && !root.contains(active)) {
        active.blur();
      }

      transitioning = false;
      handedOff = false;

      networkManager = existingManager ?? connect();
      handedOff = false;
      setupNetworkListeners(networkManager);
      if (existingManager) {
        // Already connected and still in a room: jump straight back in.
        // The roster was cleared on close and this lobby has no listeners to
        // inherit, so ask the server for the room snapshot. This is the
        // "Igraj opet" path — the room itself stayed open on the server.
        currentRoomId = existingManager.getRoomId();
        setState("waiting");
        mountWaitingChat();
        existingManager.requestRoomState();
      } else {
        restoreSession(networkManager);
      }

      // A shared link wins over the main menu: open the join form with the code
      // in place. It is not auto-joined, because the server needs a name and the
      // player should see which room they are entering.
      if (pendingRoomCode) {
        prefillJoin(pendingRoomCode);
        pendingRoomCode = null;
      }

      window.addEventListener("keydown", onKeyDown);

      // Refine the name from the account when the request lands. The field is
      // already populated from the cache, so this only corrects it.
      void fetchCurrentUser().then((user) => {
        if (!root || !user?.displayName) return;
        savedName = user.displayName;
        const target = root.querySelector<HTMLInputElement>(
          "#playerNameInput, #publicPlayerNameInput, #playerNameJoinInput",
        );
        if (target && !target.value.trim()) {
          target.value = savedName;
          target.readOnly = true;
        }
      });
    },

    close(): void {
      if (!root) return;
      // Bump the generation too, so a restore whose response is already in
      // flight cannot act on a lobby that no longer exists.
      restoring = false;
      restoreGeneration++;
      clearSessionRestoreTimer();
      unmountWaitingChat();
      lounge?.destroy();
      lounge = null;
      chatMessages?.destroy();
      chatMessages = null;

      // Drop our listeners before tearing the socket down. Without this a
      // reply that was already in flight (a rejoin of an old room) could still
      // reach the handlers below and start a match from a closed lobby.
      if (networkManager) {
        // Also drops the deferred "connected" restore above.
        removeNetworkListeners(networkManager);
      }

      // Only disconnect when the socket was never handed to the game scene.
      if (networkManager && !handedOff) {
        networkManager.leaveLobby();
        networkManager.disconnect();
      }
      networkManager = null;

      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(toastTimer);
      root.remove();
      root = null;
      body = null;
      toast = null;
      state = "main";
      currentRoomId = null;
      lastPlayers = [];
      publicRoomsInitialized = false;
      setOverlayOpen("lobby", false);
    },

    applyTheme,

    destroy(): void {
      this.close();
    },
  };
}

/** Whether the lobby is on screen. Kept for symmetry with the other screens. */
export function isLobbyScreenOpen(): boolean {
  return isMenuOverlayOpen();
}
