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
import { GAME_CONFIG } from "@shared/index";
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
import { fetchCurrentUser, getCachedDisplayName } from "./lib/auth";
import { createChatMessages, type ChatMessages } from "./lib/chat-messages-dom";
import { createChatWheel, type ChatWheel } from "./lib/chat-wheel-dom";
import { enterImmersive } from "./lib/display-mode";
import { NetworkManager } from "./lib/network-manager";
import { isMenuOverlayOpen, setOverlayOpen } from "./lib/overlay-state";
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
   */
  open(networkManager?: NetworkManager): void;
  close(): void;
  applyTheme(): void;
  destroy(): void;
}

type LobbyState = "main" | "create" | "join" | "waiting" | "public";

/** A row in the waiting-room list. */
interface LobbyPlayer {
  id: string;
  name: string;
  isConnected: boolean;
  isHost?: boolean;
  isBot?: boolean;
}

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
const RESTORE_TIMEOUT_MS = 6000;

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
  let liftFrame = 0;

  let networkManager: NetworkManager | null = null;
  let state: LobbyState = "main";
  let currentRoomId: string | null = null;
  let lastPlayers: LobbyPlayer[] = [];
  let selectedRounds: number = GAME_CONFIG.MIN_PLAYERS;
  let publicRoomsInitialized = false;
  let sessionRestoreTimer: number | undefined;
  /** True once ownership of the manager went to the game scene. */
  let handedOff = false;
  let transitioning = false;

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

    scheduleContentLift();
  }

  /**
   * Pull the centred body content one third of the way toward the title.
   *
   * The gap is measured from the title's bottom to where the content would sit
   * without the lift, so re-measuring never compounds: the offset is read from
   * layout (`offsetHeight`/rects), all of which ignore the content transform.
   */
  function applyContentLift(): void {
    if (!root || !body) return;
    const content = body.firstElementChild as HTMLElement | null;
    const title = root.querySelector<HTMLElement>(".lobby-title");
    if (!content || !title) {
      body.style.setProperty("--lobby-content-lift", "0px");
      return;
    }

    const style = getComputedStyle(body);
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const paddingBottom = parseFloat(style.paddingBottom) || 0;
    const available = body.clientHeight - paddingTop - paddingBottom;
    const free = available - content.offsetHeight;

    const gap =
      body.getBoundingClientRect().top -
      title.getBoundingClientRect().bottom +
      paddingTop +
      Math.max(0, free) / 2;
    const lift = Math.max(0, Math.round(gap / 3));
    body.style.setProperty("--lobby-content-lift", `${lift}px`);
  }

  function scheduleContentLift(): void {
    cancelAnimationFrame(liftFrame);
    liftFrame = requestAnimationFrame(applyContentLift);
  }

  function setState(next: LobbyState): void {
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

    networkManager?.joinRoom(roomCode, playerName);
    showMessage("Pridružujem se...");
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
    codeBox.append(copy);
    side.append(codeBox);
    side.append(el("p", "lobby-hint", "Podijeli ovaj kod sa prijateljima!"));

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

      const addBot = el(
        "button",
        "lobby-btn lobby-btn--small",
        "🤖 Dodaj bota",
      );
      addBot.type = "button";
      addBot.disabled = lastPlayers.length > GAME_CONFIG.MAX_PLAYERS;
      addBot.addEventListener("click", () => handleAddBot());
      controls.append(addBot);

      if (lastPlayers.length >= 2) {
        const start = el(
          "button",
          "lobby-btn lobby-btn--start",
          "▶️ Pokreni igru",
        );
        start.type = "button";
        start.addEventListener("click", () => {
          // Inside the gesture, so the browser accepts the fullscreen request.
          // The match itself starts later (the server broadcasts GAME_STARTED),
          // at which point it is far too late to ask.
          enterImmersive();
          start.disabled = true;
          networkManager?.startGame(selectedRounds);
        });
        controls.append(start);
      }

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
      row.append(el("span", "lobby-player__name", `${icon} ${player.name}`));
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
    scheduleContentLift();
  }

  function handleAddBot(): void {
    const roomId = networkManager?.getRoomId();
    if (!roomId || !networkManager) {
      showMessage("Nisi u sobi — ponovno se poveži.");
      return;
    }
    networkManager.emitToServer(
      SocketEvent.ADD_BOT,
      { roomId, playerId: networkManager.getPlayerId(), botName: undefined },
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
        networkManager?.joinRoom(room.id, playerName);
      });
      list.append(btn);
    }
    scheduleContentLift();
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
      lastPlayers = roomState.players as LobbyPlayer[];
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
      if (
        error.code === "ROOM_NOT_FOUND" ||
        error.code === "INVALID_ROOM" ||
        error.code === "UNAUTHORIZED"
      ) {
        localStorage.removeItem("currentRoomId");
        currentRoomId = null;
        if (state === "waiting") {
          setState("main");
          showMessage("Prethodna sesija je istekla.");
        } else {
          showMessage("Nevažeća sesija je očišćena.");
        }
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
        lastPlayers = gameState.players as LobbyPlayer[];
        refreshWaiting();
      }
    });
  }

  function clearSessionRestoreTimer(): void {
    window.clearTimeout(sessionRestoreTimer);
    sessionRestoreTimer = undefined;
  }

  function restoreSession(manager: NetworkManager): void {
    const roomId = manager.getRoomId();
    if (!roomId) {
      setState("main");
      return;
    }

    currentRoomId = roomId;
    showMessage("Vraćam tvoju sesiju...");

    if (manager.getConnectionStatus() === "connected") {
      manager.rejoinRoom();
    } else {
      // Cold boot: the socket may still be handshaking.
      manager.once("connected", onRestoreConnected);
    }

    clearSessionRestoreTimer();
    sessionRestoreTimer = window.setTimeout(() => {
      if (state !== "waiting") {
        localStorage.removeItem("currentRoomId");
        currentRoomId = null;
        showMessage("Prethodnu sesiju nije bilo moguće vratiti.", 3000);
        setState("main");
      }
    }, RESTORE_TIMEOUT_MS);
  }

  /**
   * Deferred restore: the socket handshakes after the lobby was opened. Dropped
   * on close, and guarded in case the screen went away in between.
   */
  function onRestoreConnected(): void {
    if (!root || !networkManager) return;
    if (currentRoomId) networkManager.rejoinRoom();
  }

  /** Hand the live socket to the engine and step out of the way. */
  function startGame(): void {
    // A closed lobby must never launch a match: this is reached from socket
    // events (ROOM_UPDATED / GAME_STATE_UPDATE) that can land after the player
    // already pressed "Nazad", and it used to open the game over the menu.
    if (!root || transitioning || !networkManager) return;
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

  function onResize(): void {
    // Re-measure only: re-rendering here would wipe a field mid-typing when a
    // mobile keyboard resizes the viewport. DOM reflows itself otherwise.
    scheduleContentLift();
  }

  return {
    isOpen: (): boolean => root !== null,

    open(existingManager?: NetworkManager): void {
      if (root) return;
      savedName = getCachedDisplayName();
      root = buildChrome();
      document.body.append(root);
      setOverlayOpen("lobby", true);
      applyTheme();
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

      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("resize", onResize);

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
      clearSessionRestoreTimer();
      unmountWaitingChat();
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
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(liftFrame);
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
