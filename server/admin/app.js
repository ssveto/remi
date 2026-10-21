// server/admin/app.js
//
// The admin panel. Plain ES module, no framework, no build step: the server
// serves this directory directly and the CSP allows same-origin scripts only.
//
// Two rules that matter here:
//
//  1. The access token lives in memory, never in localStorage. It expires in an
//     hour; a reload simply re-trades the refresh cookie for a new one.
//  2. Everything rendered that came from the server (player names, log lines,
//     room ids) goes through `textContent`, never `innerHTML`. Those strings are
//     user-controlled, and this page runs with admin privileges.

const POLL_MS = 4000;

const state = {
  token: null,
  session: null,
  paused: false,
  tab: "overview",
  expandedRoomId: null,
  logLevel: "",
  logQuery: "",
  lastOverview: null,
  lastRooms: [],
  lastLogs: null,
  inFlight: false,
};

// ── DOM helpers ────────────────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

/** A label/value pair, the unit every panel is built from. */
function stat(label, value, tone) {
  const wrap = el("div", "stat" + (tone ? ` is-${tone}` : ""));
  wrap.append(el("span", "stat-label", label), el("span", "stat-value", value));
  return wrap;
}

/** A simple two-column table. Cells are strings or nodes. */
function table(headers, rows) {
  const node = el("table", "grid");
  const thead = el("thead");
  const headRow = el("tr");
  for (const header of headers) headRow.append(el("th", null, header));
  thead.append(headRow);
  node.append(thead);

  const tbody = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    if (row.className) tr.className = row.className;
    for (const cell of row.cells) {
      const td = el("td");
      if (cell instanceof Node) td.append(cell);
      else
        td.textContent =
          cell === null || cell === undefined ? "—" : String(cell);
      tr.append(td);
    }
    tbody.append(tr);
  }
  node.append(tbody);
  return node;
}

function empty(message) {
  return el("p", "muted empty", message);
}

// ── Formatting ─────────────────────────────────────────────────────────────

function formatMs(ms) {
  if (ms === null || ms === undefined) return "—";
  const sign = ms < 0 ? "-" : "";
  const abs = Math.abs(ms);
  if (abs < 1000) return `${sign}${abs}ms`;
  if (abs < 60_000) return `${sign}${(abs / 1000).toFixed(1)}s`;
  return `${sign}${Math.round(abs / 60_000)}m`;
}

function formatBytes(bytes) {
  if (typeof bytes !== "number") return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds) {
  if (typeof seconds !== "number") return "—";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatMoneyish(value) {
  return typeof value === "number" ? value.toLocaleString() : "—";
}

// ── Auth ───────────────────────────────────────────────────────────────────

/**
 * Trade the httpOnly refresh cookie for an access token.
 *
 * The cookie is scoped to `path=/api/auth`, and the CSRF guard requires the
 * custom header on every `/api` POST, so both are load-bearing.
 */
async function refreshToken() {
  try {
    const res = await fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "include",
      headers: { "x-requested-with": "XMLHttpRequest" },
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body.accessToken ?? null;
  } catch {
    return null;
  }
}

async function api(path, { retry = true } = {}) {
  if (!state.token) state.token = await refreshToken();
  if (!state.token) {
    const err = new Error("no-session");
    err.code = "no-session";
    throw err;
  }

  const res = await fetch(path, {
    headers: { Authorization: `Bearer ${state.token}` },
  });

  if (res.status === 401 && retry) {
    // Expired access token: one silent re-trade, then give up.
    state.token = await refreshToken();
    if (state.token) return api(path, { retry: false });
  }

  if (res.status === 403) {
    const err = new Error("forbidden");
    err.code = "forbidden";
    // The server echoes the caller's own account id on a 403 so the first-time
    // setup can be done from this page instead of a database query.
    err.accountId = (await res.json().catch(() => null))?.details?.accountId;
    throw err;
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `${res.status} ${res.statusText}${text ? ` — ${text}` : ""}`,
    );
  }

  return res.json();
}

// ── Setup / session ────────────────────────────────────────────────────────

function showNotice(kind, nodes) {
  const notice = $("notice");
  notice.hidden = false;
  notice.className = `notice is-${kind}`;
  notice.replaceChildren(...nodes);
}

function hideNotice() {
  $("notice").hidden = true;
}

async function loadSession() {
  const session = await api("/admin/api/session");
  state.session = session;
  $("session-line").textContent =
    `${session.displayName} · ${session.accountId}`;
  hideNotice();
}

function renderAuthProblem(err) {
  if (err.code === "no-session") {
    const link = el("a", null, "sign in to Remi");
    link.href = "/";
    showNotice("error", [
      el("strong", null, "Not signed in. "),
      document.createTextNode(
        "This panel reuses your game session. Sign in first, then return to /admin. ",
      ),
      link,
    ]);
    $("session-line").textContent = "no session";
    return;
  }

  if (err.code === "forbidden") {
    const nodes = [
      el("strong", null, "This account is not an admin. "),
      document.createTextNode(
        "Add this account id to ADMIN_ACCOUNT_IDS on the server, then restart it:",
      ),
    ];
    if (err.accountId) nodes.push(el("code", "account-id", err.accountId));
    showNotice("error", nodes);
    $("session-line").textContent = "not authorised";
    return;
  }

  showNotice("error", [el("strong", null, "Request failed: "), err.message]);
}

// ── Overview ───────────────────────────────────────────────────────────────

function renderOverview(data) {
  state.lastOverview = data;
  const { server, rooms, connections, aiPool, processingRooms } = data;

  const cards = $("overview-cards");
  cards.replaceChildren(
    stat("Rooms", formatMoneyish(rooms.totalRooms)),
    stat("Active games", formatMoneyish(rooms.activeGames)),
    stat("Players", formatMoneyish(rooms.totalPlayers)),
    stat("Humans", formatMoneyish(rooms.totalHumanPlayers)),
    stat("Sockets", formatMoneyish(connections.sockets)),
    stat("Unique IPs", formatMoneyish(connections.uniqueIps)),
    stat("Uptime", formatDuration(server.uptimeSeconds)),
    stat("Heap used", formatBytes(server.memory.heapUsed)),
    stat(
      "Processing",
      processingRooms.length === 0
        ? "idle"
        : `${processingRooms.length} room(s)`,
      processingRooms.length > 0 ? "warn" : undefined,
    ),
  );

  const conn = $("connections");
  const connRows = [
    { cells: ["Sockets", formatMoneyish(connections.sockets)] },
    { cells: ["Unique IPs", formatMoneyish(connections.uniqueIps)] },
    {
      cells: ["RSS", formatBytes(server.memory.rss)],
    },
    { cells: ["Node", server.nodeVersion] },
    { cells: ["PID", server.pid] },
  ];
  for (const ip of connections.topIps ?? []) {
    connRows.push({ cells: [ip.ip, `${ip.count} socket(s)`] });
  }
  conn.replaceChildren(table(["Metric", "Value"], connRows));

  const pool = $("ai-pool");
  if (!aiPool) {
    pool.replaceChildren(empty("AI worker pool is disabled."));
  } else {
    pool.replaceChildren(
      table(
        ["Metric", "Value"],
        [
          { cells: ["Queued", formatMoneyish(aiPool.queued)] },
          { cells: ["Active", formatMoneyish(aiPool.active)] },
          { cells: ["Idle", formatMoneyish(aiPool.idle)] },
        ],
      ),
    );
  }
}

// ── Rooms ──────────────────────────────────────────────────────────────────

function roomStatus(room, processing) {
  if (!room.hasStarted) return { label: "lobby", tone: "muted" };
  if (processing.has(room.id)) return { label: "processing", tone: "warn" };
  const remaining = room.game?.msRemaining;
  if (typeof remaining === "number" && remaining < 0) {
    return { label: "overdue", tone: "error" };
  }
  return { label: "playing", tone: "ok" };
}

function renderRooms(rooms, processingRooms) {
  state.lastRooms = rooms;
  const processing = new Set(processingRooms);
  $("rooms-count").textContent = `${rooms.length} total`;

  const container = $("rooms-table");
  if (rooms.length === 0) {
    container.replaceChildren(empty("No rooms."));
    $("room-detail").hidden = true;
    return;
  }

  const rows = rooms.map((room) => {
    const status = roomStatus(room, processing);
    const host = room.players.find((p) => p.isHost);

    const statusCell = el("span", `pill is-${status.tone}`, status.label);
    const idCell = el("button", "link", room.id);
    idCell.type = "button";
    idCell.addEventListener("click", () => toggleRoom(room.id));

    return {
      className: room.id === state.expandedRoomId ? "is-selected" : "",
      cells: [
        idCell,
        host?.name ?? "—",
        `${room.connectedPlayers}/${room.players.length}`,
        room.isPrivate ? "private" : "public",
        room.game?.phase ?? "—",
        room.game
          ? `#${room.game.turnNumber} · seat ${room.game.currentSeat}`
          : "—",
        room.game ? formatMs(room.game.msRemaining) : "—",
        `${room.idleSeconds}s`,
        statusCell,
      ],
    };
  });

  container.replaceChildren(
    table(
      [
        "Room",
        "Host",
        "Connected",
        "Kind",
        "Phase",
        "Turn",
        "Remaining",
        "Idle",
        "Status",
      ],
      rows,
    ),
  );

  renderRoomDetail(rooms.find((room) => room.id === state.expandedRoomId));
}

function toggleRoom(roomId) {
  state.expandedRoomId = state.expandedRoomId === roomId ? null : roomId;
  renderRooms(state.lastRooms, state.lastOverview?.processingRooms ?? []);
}

function renderRoomDetail(room) {
  const detail = $("room-detail");
  if (!room) {
    detail.hidden = true;
    detail.replaceChildren();
    return;
  }
  detail.hidden = false;

  const header = el("h3", null, `Room ${room.id}`);
  const meta = el(
    "p",
    "muted hint",
    [
      room.isPrivate ? "private" : "public",
      `max ${room.maxPlayers}`,
      `created ${new Date(room.createdAt).toISOString().slice(11, 19)}`,
      room.gameStartedAt
        ? `started ${new Date(room.gameStartedAt).toISOString().slice(11, 19)}`
        : "not started",
      `idle ${room.idleSeconds}s`,
    ].join(" · "),
  );

  const playerRows = room.players.map((player) => {
    const melds = player.melds
      .map((meld) =>
        meld.map((card) => `${card.rank}${suitGlyph(card.suit)}`).join(" "),
      )
      .join(" | ");
    const flags = [
      player.isHost ? "host" : null,
      player.isBot
        ? `bot${player.botDifficulty ? `/${player.botDifficulty}` : ""}`
        : null,
      player.isConnected ? null : "disconnected",
      player.hasOpened ? "opened" : null,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      cells: [
        player.seat,
        player.name,
        flags || "—",
        player.handSize,
        player.score,
        melds || "—",
      ],
    };
  });

  const gameRows = room.game
    ? [
        { cells: ["Round", `${room.game.round} / ${room.game.totalRounds}`] },
        { cells: ["Phase", room.game.phase] },
        { cells: ["Turn number", room.game.turnNumber] },
        { cells: ["State version", room.game.version] },
        {
          cells: [
            "Current player",
            `${room.game.currentPlayerName} (seat ${room.game.currentSeat})`,
          ],
        },
        {
          cells: [
            "Turn deadline",
            room.game.turnDeadline
              ? `${formatMs(room.game.msRemaining)} remaining`
              : "none (AI turn)",
          ],
        },
        { cells: ["Draw pile", room.game.drawPileSize] },
        {
          cells: [
            "Discard top",
            room.game.discardTop
              ? `${room.game.discardTop.rank}${suitGlyph(room.game.discardTop.suit)}`
              : "—",
          ],
        },
        {
          cells: [
            "Finishing card drawn",
            room.game.finishingCardDrawn ? "yes" : "no",
          ],
        },
      ]
    : [];

  detail.replaceChildren(
    header,
    meta,
    table(["Seat", "Player", "Flags", "Hand", "Score", "Melds"], playerRows),
    ...(gameRows.length
      ? [el("h4", null, "Game state"), table(["Field", "Value"], gameRows)]
      : [empty("Lobby room — no game state yet.")]),
  );
}

const SUIT_GLYPHS = {
  HEART: "♥",
  DIAMOND: "♦",
  SPADE: "♠",
  CLUB: "♣",
  JOKER_RED: "★",
  JOKER_BLACK: "★",
};

function suitGlyph(suit) {
  return SUIT_GLYPHS[suit] ?? "";
}

// ── Protocol ───────────────────────────────────────────────────────────────

function renderProtocol(protocol) {
  const broadcastRows = Object.entries(protocol.broadcasts ?? {})
    .sort((a, b) => b[1].count - a[1].count)
    .map(([event, stat]) => ({
      cells: [event, formatMoneyish(stat.count), formatBytes(stat.bytes)],
    }));

  $("protocol-broadcasts").replaceChildren(
    broadcastRows.length
      ? table(["Event", "Count", "Bytes"], broadcastRows)
      : empty("No broadcasts since boot."),
  );

  const failureRows = Object.entries(protocol.ackFailures ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([code, count]) => ({ cells: [code, formatMoneyish(count)] }));

  const resyncRows = Object.entries(protocol.resyncs ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => ({ cells: [reason, formatMoneyish(count)] }));

  const drift = protocol.syncRequired ?? 0;
  const children = [];

  children.push(
    el("h3", null, "Ack failures"),
    failureRows.length
      ? table(["Code", "Count"], failureRows)
      : empty("No rejected actions."),
    el("h3", null, "Resyncs"),
    resyncRows.length
      ? table(["Reason", "Count"], resyncRows)
      : empty("No resyncs."),
    el("h3", null, "Decode drift"),
  );

  const driftValue = el(
    "p",
    drift > 0 ? "pill is-error" : "pill is-ok",
    drift > 0 ? `${drift} full snapshots requested` : "clean",
  );
  children.push(
    driftValue,
    el(
      "p",
      "muted hint",
      "A steady drift rate means the wire encoding regressed; a spike means clients are missing payloads.",
    ),
    el("h3", null, "Replayed acks"),
    el("p", null, formatMoneyish(protocol.ackReplays ?? 0)),
  );

  $("protocol-failures").replaceChildren(...children);
}

// ── Logs ───────────────────────────────────────────────────────────────────

function renderLogs(data) {
  state.lastLogs = data;
  const { entries, files, truncated } = data;

  const meta = $("log-meta");
  const fileList = (files ?? []).map((file) => file.name).join(", ");
  meta.textContent = [
    `${entries.length} entr${entries.length === 1 ? "y" : "ies"}`,
    truncated ? "truncated to the newest" : null,
    fileList ? `from ${fileList}` : "no log files found",
  ]
    .filter(Boolean)
    .join(" · ");

  const container = $("log-entries");
  if (entries.length === 0) {
    container.replaceChildren(empty("Nothing matched."));
    return;
  }

  container.replaceChildren(
    ...entries.map((entry) => {
      const row = el("div", `log-row is-${entry.levelName}`);
      const head = el("div", "log-head");
      head.append(
        el("span", "log-time", (entry.time ?? "").slice(11, 23)),
        el("span", `log-level is-${entry.levelName}`, entry.levelName),
        el("span", "log-msg", entry.msg ?? "(no msg)"),
      );

      // Room, correlation and other context, kept on the collapsed row only if
      // it is short enough to be useful.
      const tags = el("div", "log-tags");
      for (const key of ["roomId", "correlationId", "socketId", "playerName"]) {
        const value = entry[key];
        if (typeof value === "string" && value !== "") {
          tags.append(el("span", "tag", `${key}=${value}`));
        }
      }
      if (tags.childElementCount > 0) head.append(tags);

      row.append(head);

      const details = el("pre", "log-json");
      details.textContent = JSON.stringify(entry, null, 2);
      details.hidden = true;
      row.append(details);

      row.addEventListener("click", () => {
        details.hidden = !details.hidden;
      });

      return row;
    }),
  );
}

// ── Refresh loop ───────────────────────────────────────────────────────────

async function refreshAll() {
  if (state.inFlight) return;
  state.inFlight = true;
  try {
    if (!state.session) await loadSession();

    const overview = await api("/admin/api/overview");
    renderOverview(overview);

    const rooms = await api("/admin/api/rooms");
    renderRooms(rooms.rooms ?? [], overview.processingRooms ?? []);

    renderProtocol(overview.protocol ?? {});

    if (state.tab === "logs") await refreshLogs();
  } catch (err) {
    renderAuthProblem(err);
  } finally {
    state.inFlight = false;
  }
}

async function refreshLogs() {
  const params = new URLSearchParams();
  if (state.logLevel) params.set("level", state.logLevel);
  if (state.logQuery) params.set("q", state.logQuery);
  params.set("limit", "200");

  const data = await api(`/admin/api/logs?${params.toString()}`);
  renderLogs(data);
}

// ── Wiring ─────────────────────────────────────────────────────────────────

function selectTab(tab) {
  state.tab = tab;
  for (const button of document.querySelectorAll(".tab")) {
    button.classList.toggle("is-active", button.dataset.tab === tab);
  }
  for (const panel of document.querySelectorAll(".panel")) {
    panel.hidden = panel.dataset.panel !== tab;
  }
  if (tab === "logs" && !state.paused)
    void refreshLogs().catch(renderAuthProblem);
}

function init() {
  for (const button of document.querySelectorAll(".tab")) {
    button.addEventListener("click", () => selectTab(button.dataset.tab));
  }

  $("pause-toggle").addEventListener("change", (event) => {
    state.paused = event.target.checked;
  });

  $("refresh-btn").addEventListener("click", () => void refreshAll());

  const applyLogFilter = () => {
    state.logLevel = $("log-level").value;
    state.logQuery = $("log-query").value.trim();
    void refreshLogs().catch(renderAuthProblem);
  };
  $("log-apply").addEventListener("click", applyLogFilter);
  $("log-query").addEventListener("keydown", (event) => {
    if (event.key === "Enter") applyLogFilter();
  });

  selectTab("overview");
  void refreshAll();

  window.setInterval(() => {
    if (state.paused) return;
    void refreshAll();
  }, POLL_MS);
}

init();
