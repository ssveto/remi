// client/settings-screen.ts
//
// The "Opcije" screen: profile, avatar, stats, match history, rankings and the
// chat wheel. Previously `scenes/settings-scene.ts` (1433 lines of Phaser
// Graphics/Text/DOMElement), now plain DOM.
//
// Most of this screen was already HTML — the two tables were rendered through
// `panelHtml` and hosted in Phaser DOM elements — so the port is mainly moving
// that markup home and replacing the canvas chrome around it.
//
// Data flow is unchanged and deliberately the same shape: render from the local
// cache immediately, then refine from the network without clobbering anything
// the player has typed.
import "./settings-screen.css";
import {
  deleteAvatar,
  fetchChatWheel,
  fetchCurrentUser,
  fetchLeaderboard,
  fetchMyMatches,
  fetchMyStats,
  saveChatWheel,
  updateDisplayName,
  uploadAvatar,
} from "./lib/auth";
import { humanAvatarDataUrl } from "./lib/avatar-2d";
import { processAvatarImage } from "./lib/avatar-processor";
import { getActivePalette, hex, uiColors } from "./lib/palette";
import { setOverlayOpen } from "./lib/overlay-state";
import { isValidAvatarUrl } from "./lib/utils";
import { computePanelSize } from "./lib/panel-size";
import {
  escapeHtml,
  formatMatchDate,
  panelHtml,
  positionLabel,
  skeletonRows,
} from "./lib/tables";

// ── Local cache so the screen renders before the network answers ────────────
const CACHE_IDENTITY = "remi.identity";
const CACHE_DISPLAY_NAME = "remi.displayName";
const CACHE_AVATAR_URL = "remi.avatarUrl";
const CACHE_STATS = "remi.stats";
const CACHE_RANKINGS_METRIC = "remi.rankingsMetric";

interface CachedIdentity {
  playerId?: string;
  accountId?: string;
  displayName: string;
  avatarUrl?: string;
}

interface CachedStats {
  elo: number;
  wins: number;
  games: number;
  winRate: number;
}

function readCachedIdentity(): CachedIdentity {
  const raw = localStorage.getItem(CACHE_IDENTITY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<CachedIdentity>;
      if (parsed && typeof parsed.displayName === "string") {
        return {
          playerId: parsed.playerId,
          accountId: parsed.accountId,
          displayName: parsed.displayName,
          avatarUrl: parsed.avatarUrl,
        };
      }
    } catch {
      /* corrupt cache — fall through to the individual keys */
    }
  }
  return {
    displayName: localStorage.getItem(CACHE_DISPLAY_NAME) ?? "",
    avatarUrl: localStorage.getItem(CACHE_AVATAR_URL) ?? undefined,
  };
}

function writeCachedIdentity(identity: Partial<CachedIdentity>): void {
  const current = readCachedIdentity();
  const next: CachedIdentity = {
    ...current,
    ...Object.fromEntries(
      Object.entries(identity).filter(([, value]) => value !== undefined),
    ),
  };
  localStorage.setItem(CACHE_IDENTITY, JSON.stringify(next));
  if (next.displayName) {
    localStorage.setItem(CACHE_DISPLAY_NAME, next.displayName);
  }
  if (next.avatarUrl) localStorage.setItem(CACHE_AVATAR_URL, next.avatarUrl);
}

/**
 * Forget the cached avatar URL. `writeCachedIdentity` can only add or replace
 * fields, so deletion needs its own path: leaving the URL inside
 * `remi.identity` made the next open paint the deleted photo again (and show
 * the remove button with it).
 */
function clearCachedAvatar(): void {
  localStorage.removeItem(CACHE_AVATAR_URL);
  const raw = localStorage.getItem(CACHE_IDENTITY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedIdentity>;
    if (!parsed || typeof parsed !== "object") return;
    delete parsed.avatarUrl;
    localStorage.setItem(CACHE_IDENTITY, JSON.stringify(parsed));
  } catch {
    /* corrupt cache — drop it rather than keep a stale avatar around */
    localStorage.removeItem(CACHE_IDENTITY);
  }
}

function readCachedStats(): CachedStats | null {
  const raw = localStorage.getItem(CACHE_STATS);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedStats>;
    if (typeof parsed?.elo !== "number") return null;
    return {
      elo: parsed.elo,
      wins: parsed.wins ?? 0,
      games: parsed.games ?? 0,
      winRate: parsed.winRate ?? 0,
    };
  } catch {
    return null;
  }
}

function statRowsFrom(stats: CachedStats | null): Array<[string, string]> {
  return [
    ["Poeni", String(stats?.elo ?? 1000)],
    ["Pobjede", String(stats?.wins ?? 0)],
    ["Mečeva", String(stats?.games ?? 0)],
    ["Uspješnost", `${stats?.winRate ?? 0}%`],
  ];
}

export interface SettingsScreenCallbacks {
  /** Back from the main screen. */
  onClose: () => void;
  /** The player signed out; the caller clears the session and returns. */
  onLogout: () => void;
}

export interface SettingsScreen {
  isOpen(): boolean;
  open(): void;
  close(): void;
  applyTheme(): void;
  destroy(): void;
}

type ScreenState = "main" | "history" | "rankings" | "chat";

/** Heading shown under the title for each sub-screen. */
const STATE_HEADINGS: Record<ScreenState, string> = {
  main: "",
  history: "Istorija mečeva",
  rankings: "Rang lista",
  chat: "Tvoje poruke",
};

const CHAT_DEFAULTS = ["Djes", "Ide li?", "LOL", "Mrs", "Botina", "GG"];
const CHAT_SLOTS = 6;
/** Vertical space the rankings tabs take above the panel (tabs + gap). */
const RANKINGS_TABS_RESERVE = 76;
const NAME_SANITY_REGEX =
  /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Extended_Pictographic}]/u;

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

export function createSettingsScreen(
  callbacks: SettingsScreenCallbacks,
): SettingsScreen {
  let root: HTMLElement | null = null;
  let body: HTMLElement | null = null;
  let heading: HTMLElement | null = null;
  let toast: HTMLElement | null = null;
  let toastTimer: number | undefined;
  let shiftFrame = 0;
  let state: ScreenState = "main";
  let rankingsMetric: "wins" | "elo" = "wins";
  let avatarFileInput: HTMLInputElement | null = null;
  /** The processed avatar awaiting upload, kept so a re-render can show it. */
  let previewUrl: string | null = null;

  // ── chrome ────────────────────────────────────────────────────────────────

  function buildChrome(): HTMLElement {
    const shell = el("div", "settings-screen");
    shell.setAttribute("role", "dialog");
    shell.setAttribute("aria-label", "Opcije");

    const back = el("button", "settings-back", "← Nazad");
    back.type = "button";
    back.addEventListener("click", () => goBack());

    const title = el("h1", "settings-title", "Opcije");

    heading = el("p", "settings-heading");
    heading.hidden = true;

    body = el("div", "settings-body");

    // The dialog itself takes initial focus (see `open`). A div is only
    // focusable with an explicit tabindex, and `-1` keeps it out of tab order
    // while still allowing programmatic focus.
    shell.tabIndex = -1;

    const header = el("header", "settings-header");
    header.append(title, heading);

    shell.append(back, header, body);
    return shell;
  }

  function setState(next: ScreenState): void {
    state = next;
    render();
  }

  function render(): void {
    if (!body || !heading) return;
    const text = STATE_HEADINGS[state];
    heading.textContent = text;
    heading.hidden = text.length === 0;

    body.replaceChildren();
    body.dataset.state = state;

    if (state === "main") body.append(buildMain());
    else if (state === "history") body.append(buildHistory());
    else if (state === "rankings") body.append(buildRankings());
    else body.append(buildChat());

    schedulePanelShift();
  }

  /**
   * Lift the history/rankings content 50px, unless the header is closer than
   * that — then lift only as far as the gap allows. Measured from layout
   * (`offsetHeight`, the body's own rect), all of which ignore the content's
   * transform, so re-measuring never compounds.
   */
  function applyPanelShift(): void {
    if (!root || !body) return;
    const content = body.firstElementChild as HTMLElement | null;
    const header = root.querySelector<HTMLElement>(".settings-header");
    if (!content || !header) {
      body.style.removeProperty("--settings-panel-shift");
      return;
    }

    const style = getComputedStyle(body);
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const paddingBottom = parseFloat(style.paddingBottom) || 0;
    const available = body.clientHeight - paddingTop - paddingBottom;
    const free = Math.max(0, available - content.offsetHeight);

    const gap =
      body.getBoundingClientRect().top -
      header.getBoundingClientRect().bottom +
      paddingTop +
      free / 2;
    const shift = Math.min(50, Math.max(0, Math.round(gap - 8)));
    body.style.setProperty("--settings-panel-shift", `${shift}px`);
  }

  function schedulePanelShift(): void {
    cancelAnimationFrame(shiftFrame);
    shiftFrame = requestAnimationFrame(applyPanelShift);
  }

  function goBack(): void {
    if (state === "main") {
      callbacks.onClose();
    } else {
      setState("main");
    }
  }

  // ── toast ─────────────────────────────────────────────────────────────────

  function showMessage(text: string): void {
    if (!root) return;
    if (toast) {
      toast.remove();
      toast = null;
    }
    window.clearTimeout(toastTimer);
    toast = el("div", "settings-toast", text);
    toast.setAttribute("role", "status");
    root.append(toast);
    toastTimer = window.setTimeout(() => {
      toast?.remove();
      toast = null;
    }, 4000);
  }

  // ── main ──────────────────────────────────────────────────────────────────

  function buildMain(): HTMLElement {
    const wrap = el("div", "settings-main");

    // --- profile column ---
    const profile = el("section", "settings-profile");
    profile.append(el("h2", "settings-label", "Profil"));

    const cached = readCachedIdentity();
    const nameInput = el("input", "settings-input");
    nameInput.type = "text";
    nameInput.maxLength = 30;
    nameInput.id = "displayNameInput";
    nameInput.autocomplete = "off";
    nameInput.spellcheck = false;
    nameInput.value = cached.displayName;
    // Track edits so a late fetch never overwrites what the player typed.
    nameInput.addEventListener("input", () => {
      nameInput.dataset.dirty = "1";
    });
    profile.append(nameInput);

    const saveName = el("button", "settings-btn", "💾 Sačuvaj");
    saveName.type = "button";
    saveName.addEventListener("click", () => {
      void handleSaveDisplayName(nameInput);
    });
    profile.append(saveName);

    const idText = el("p", "settings-id", formatAccountId(cached.accountId));
    profile.append(idText);

    const statRows = el("dl", "settings-stats");
    const statValues: HTMLElement[] = [];
    for (const [label, value] of statRowsFrom(readCachedStats())) {
      const row = el("div", "settings-stat");
      row.append(el("dt", undefined, label), el("dd", undefined, value));
      statValues.push(row.lastElementChild as HTMLElement);
      statRows.append(row);
    }
    profile.append(statRows);

    const logout = el(
      "button",
      "settings-btn settings-btn--danger",
      "Odjavi se",
    );
    logout.type = "button";
    logout.addEventListener("click", () => callbacks.onLogout());
    profile.append(logout);

    // --- avatar column ---
    const avatarCol = el("section", "settings-avatar");
    const frame = el("div", "settings-avatar__frame");

    const img = el("img", "settings-avatar__img");
    img.alt = "";
    img.src = previewUrl ?? avatarSrcFor(cached.avatarUrl);
    frame.append(img);

    const remove = el("button", "settings-avatar__remove", "✕");
    remove.type = "button";
    remove.setAttribute("aria-label", "Obriši avatar");
    remove.hidden = !cached.avatarUrl && !previewUrl;
    remove.addEventListener("click", () => {
      void handleDeleteAvatar(img, remove, choose);
    });
    frame.append(remove);

    const choose = el(
      "button",
      "settings-btn settings-btn--ghost",
      "📷 Odaberi sliku",
    );
    choose.type = "button";
    choose.hidden = Boolean(cached.avatarUrl || previewUrl);
    choose.addEventListener("click", () => avatarFileInput?.click());

    avatarCol.append(frame, choose);

    // --- navigation column ---
    const nav = el("nav", "settings-nav");
    const navItems: Array<[string, ScreenState]> = [
      ["📜 Istorija mečeva", "history"],
      ["🏆 Rang lista", "rankings"],
      ["💬 Tvoje poruke", "chat"],
    ];
    for (const [label, target] of navItems) {
      const btn = el("button", "settings-btn settings-btn--nav", label);
      btn.type = "button";
      btn.addEventListener("click", () => setState(target));
      nav.append(btn);
    }

    wrap.append(profile, avatarCol, nav);

    // Everything above is on screen; now refine it from the network.
    void hydrateMain(nameInput, idText, statValues, img, remove, choose);

    return wrap;
  }

  function formatAccountId(accountId: string | undefined): string {
    if (!accountId) return "";
    const trimmed = accountId.slice(0, 20);
    return `ID: ${trimmed}${accountId.length > 20 ? "…" : ""}`;
  }

  function avatarSrcFor(url: string | undefined): string {
    const safe = url ? isValidAvatarUrl(url) : null;
    if (safe) return safe;
    return humanAvatarDataUrl();
  }

  async function hydrateMain(
    nameInput: HTMLInputElement,
    idText: HTMLElement,
    statValues: HTMLElement[],
    img: HTMLImageElement,
    remove: HTMLButtonElement,
    choose: HTMLButtonElement,
  ): Promise<void> {
    const [user, stats] = await Promise.all([
      fetchCurrentUser(),
      fetchMyStats(),
    ]);
    if (!root) return;

    if (user) {
      localStorage.setItem(CACHE_DISPLAY_NAME, user.displayName);
      if (user.avatarUrl) {
        localStorage.setItem(CACHE_AVATAR_URL, user.avatarUrl);
        writeCachedIdentity({ avatarUrl: user.avatarUrl });
        // Only adopt the server copy when the local preview has not replaced it.
        if (!previewUrl) {
          img.src = avatarSrcFor(user.avatarUrl);
          remove.hidden = false;
          choose.hidden = true;
        }
      } else if (!previewUrl) {
        // The server has no avatar for this account, so any locally cached URL
        // is stale (e.g. deleted in another tab or on another device).
        clearCachedAvatar();
        img.src = humanAvatarDataUrl();
        remove.hidden = true;
        choose.hidden = false;
      }
      if (!nameInput.dataset.dirty) nameInput.value = user.displayName;
      idText.textContent = formatAccountId(user.accountId);
      writeCachedIdentity({
        displayName: user.displayName,
        accountId: user.accountId,
      });
    }

    if (stats) {
      localStorage.setItem(CACHE_STATS, JSON.stringify(stats));
      statRowsFrom(stats).forEach(([, value], i) => {
        if (statValues[i]) statValues[i].textContent = value;
      });
    }
  }

  async function handleSaveDisplayName(input: HTMLInputElement): Promise<void> {
    const next = input.value.trim();
    if (next.length < 2) {
      showMessage("Ime je prekratko");
      return;
    }
    if (next.length > 15) {
      showMessage("Ime je predugo (najviše 15 znakova)");
      return;
    }
    if (NAME_SANITY_REGEX.test(next)) {
      showMessage("Ime ne može sadržavati emoji");
      return;
    }

    const updated = await updateDisplayName(next);
    if (updated) {
      input.value = updated.displayName;
      // Cache so the next open paints the name before the network answers.
      writeCachedIdentity({ displayName: updated.displayName });
      showMessage("Sačuvano");
    } else {
      showMessage("Čuvanje nije uspjelo");
    }
  }

  async function handleDeleteAvatar(
    img: HTMLImageElement,
    remove: HTMLButtonElement,
    choose: HTMLButtonElement,
  ): Promise<void> {
    const ok = await deleteAvatar();
    if (!ok) {
      showMessage("Greška pri brisanju");
      return;
    }
    clearCachedAvatar();
    previewUrl = null;
    // Fall back to the generated human avatar — never to the URL captured when
    // the screen was built, which is the photo the server just deleted.
    img.src = humanAvatarDataUrl();
    remove.hidden = true;
    choose.hidden = false;
    showMessage("Avatar obrisan");
  }

  // ── avatar upload ─────────────────────────────────────────────────────────

  function ensureFileInput(): void {
    if (avatarFileInput) return;
    const input = el("input", "settings-file");
    input.type = "file";
    input.accept = "image/*";
    input.addEventListener("change", () => void handleAvatarFile(input));
    document.body.append(input);
    avatarFileInput = input;
  }

  async function handleAvatarFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    showMessage("Obrada slike...");

    let processed;
    try {
      processed = await processAvatarImage(file, 256, "#00e5ff", 8);
    } catch {
      showMessage("Greška pri obradi slike");
      return;
    }

    previewUrl = processed.dataUrl;
    // Re-render main so the preview replaces the fallback cleanly.
    if (state === "main") render();

    showMessage("Postavljam avatar...");
    try {
      const result = await uploadAvatar(processed.blob);
      if (result) {
        localStorage.setItem(CACHE_AVATAR_URL, result.avatarUrl);
        writeCachedIdentity({ avatarUrl: result.avatarUrl });
        previewUrl = null;
        showMessage("Avatar sačuvan");
      } else {
        showMessage("Greška pri čuvanju");
      }
    } catch {
      showMessage("Greška pri postavljanju avatara");
    } finally {
      // Allow picking the same file again.
      input.value = "";
      if (state === "main") render();
    }
  }

  // ── match history ─────────────────────────────────────────────────────────

  /**
   * 70% of the viewport width and 60% of its height, capped to whatever fits
   * under the header once `reserve` px is set aside for sibling chrome (the
   * rankings tabs). Without the cap a short landscape phone has more content
   * than viewport and the tabs ride up over the title.
   */
  function panelSize(reserve = 0): { width: number; height: number } {
    const header = root?.querySelector<HTMLElement>(".settings-header");
    return computePanelSize({
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      // A landscape phone has almost no height to spare, so the measured
      // header position matters more than the percentage default.
      headerBottom: header?.getBoundingClientRect().bottom,
      reserve,
    });
  }

  function panelShell(inner: string, reserve = 0): HTMLElement {
    const { width, height } = panelSize(reserve);
    const host = el("div", "settings-panel-host");
    host.innerHTML = panelHtml({
      width,
      height,
      fontFamily: '"DM Sans", "Arial", sans-serif',
      colors: uiColors(),
      body: inner,
    });
    return host;
  }

  function buildHistory(): HTMLElement {
    const host = panelShell(skeletonRows(4, "skeleton card"));
    void loadHistory(host);
    return host;
  }

  async function loadHistory(host: HTMLElement): Promise<void> {
    const matches = await fetchMyMatches();
    if (!root || !host.isConnected) return;

    const me = readCachedIdentity().displayName;
    const { width, height } = panelSize();
    const colors = uiColors();

    if (matches.length === 0) {
      host.innerHTML = panelHtml({
        width,
        height,
        fontFamily: '"DM Sans", "Arial", sans-serif',
        colors,
        body: `<div class="empty"><span class="icon">🃏</span>
          Još nema odigranih mečeva.<br>Odigraj prvu partiju i rezultat će se pojaviti ovdje.
        </div>`,
      });
      return;
    }

    const cards = matches.map((m, cardIndex) => {
      const winnerRow = m.participants.find((p) => p.position === 1);
      const iWon = !!winnerRow && winnerRow.displayName === me;
      const visible = m.participants.slice(0, 5);
      const extra = m.participants.slice(5);
      const groupId = `extra-${cardIndex}`;

      const rowHtml = (p: (typeof m.participants)[number]): string => {
        const isMe = me.length > 0 && p.displayName === me;
        const delta = p.eloDelta ?? 0;
        const deltaChip =
          delta === 0
            ? ""
            : `<span class="chip ${delta > 0 ? "chip--up" : "chip--down"}">${delta > 0 ? "+" : "−"}${Math.abs(delta)}</span>`;
        return `<div class="participant-row${isMe ? " is-me" : ""}">
          <span class="pos">${positionLabel(p.position)}</span>
          <span class="name">${escapeHtml(p.displayName)}</span>
          <span class="score">${p.finalScore}</span>
          <span class="delta">${deltaChip}</span>
        </div>`;
      };

      return `<div class="match-card${iWon ? " win" : ""}" style="animation-delay:${Math.min(cardIndex * 40, 240)}ms">
        <div class="match-meta">
          <span>${formatMatchDate(m.playedAt)}</span>
          <span class="chip">🏁 ${m.rounds} rundi</span>
          <span class="winner">🏆 ${escapeHtml(m.winnerDisplayName)}</span>
        </div>
        ${visible.map(rowHtml).join("")}
        ${
          extra.length
            ? `<div class="extra-rows" id="${groupId}">${extra.map(rowHtml).join("")}</div>
               <button class="rows-toggle" data-target="${groupId}" data-count="${extra.length}">
                 Još ${extra.length} igrača ▾
               </button>`
            : ""
        }
      </div>`;
    });

    host.innerHTML = panelHtml({
      width,
      height,
      fontFamily: '"DM Sans", "Arial", sans-serif',
      colors,
      body: `<div class="table-head"><span>Istorija</span><span class="chip">${matches.length} mečeva</span></div>${cards.join("")}`,
    });

    // Reveal extra participants without re-rendering (pure DOM toggle).
    host.querySelectorAll<HTMLButtonElement>(".rows-toggle").forEach((btn) => {
      const count = Number(btn.dataset.count ?? "0");
      btn.addEventListener("click", () => {
        const target = btn.dataset.target;
        if (!target) return;
        const rows = host.querySelector<HTMLElement>(`#${target}`);
        if (!rows) return;
        const isOpen = rows.classList.toggle("open");
        btn.textContent = isOpen ? "Sakrij igrače ▴" : `Još ${count} igrača ▾`;
      });
    });
  }

  // ── rankings ──────────────────────────────────────────────────────────────

  function buildRankings(): HTMLElement {
    const stored = localStorage.getItem(CACHE_RANKINGS_METRIC);
    rankingsMetric = stored === "elo" ? "elo" : "wins";

    const wrap = el("div", "settings-rankings");

    const tabs = el("div", "settings-tabs");
    tabs.setAttribute("role", "tablist");
    const tabButtons = new Map<"wins" | "elo", HTMLButtonElement>();
    for (const [metric, label] of [
      ["wins", "🏆 Pobjede"],
      ["elo", "⚡ Poeni"],
    ] as const) {
      const btn = el("button", "settings-tab", label);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(rankingsMetric === metric));
      btn.addEventListener("click", () => {
        if (rankingsMetric === metric) return;
        rankingsMetric = metric;
        localStorage.setItem(CACHE_RANKINGS_METRIC, metric);
        setState("rankings");
      });
      tabButtons.set(metric, btn);
      tabs.append(btn);
    }

    const host = panelShell(skeletonRows(6), RANKINGS_TABS_RESERVE);
    wrap.append(tabs, host);
    void loadRankings(host, rankingsMetric);
    return wrap;
  }

  async function loadRankings(
    host: HTMLElement,
    metric: "wins" | "elo",
  ): Promise<void> {
    const entries = await fetchLeaderboard(metric);
    if (!root || !host.isConnected) return;
    // The player may have switched tabs while this was in flight.
    if (metric !== rankingsMetric) return;

    const me = readCachedIdentity().displayName;
    const colors = uiColors();
    const { width, height } = panelSize(RANKINGS_TABS_RESERVE);
    const valueOf = (e: (typeof entries)[number]): number =>
      metric === "elo" ? (e.elo ?? 1000) : e.wins;

    const body = entries.length
      ? `<div class="table-head">
           <span>${metric === "elo" ? "Poeni (ELO)" : "Pobjede"}</span>
           <span class="chip chip--gold">${entries.length} igrača</span>
         </div>
         <table class="rank-table">
           <thead><tr><th>#</th><th>Igrač</th><th>${metric === "elo" ? "ELO" : "Pobjede"}</th></tr></thead>
           <tbody>
             ${entries
               .map((entry, index) => {
                 const isMe = me.length > 0 && entry.displayName === me;
                 return `<tr class="${isMe ? "is-me" : ""}">
                   <td>${positionLabel(index + 1)}</td>
                   <td>${escapeHtml(entry.displayName)}</td>
                   <td>${valueOf(entry)}</td>
                 </tr>`;
               })
               .join("")}
           </tbody>
         </table>`
      : `<div class="empty"><span class="icon">🏆</span>Rang lista je još prazna.</div>`;

    host.innerHTML = panelHtml({
      width,
      height,
      fontFamily: '"DM Sans", "Arial", sans-serif',
      colors,
      body,
    });
  }

  // ── chat wheel ────────────────────────────────────────────────────────────

  function buildChat(): HTMLElement {
    const wrap = el("div", "settings-chat");

    const inputs: HTMLInputElement[] = [];
    for (let i = 0; i < CHAT_SLOTS; i++) {
      const input = el("input", "settings-input settings-input--chat");
      input.type = "text";
      input.id = `chatWheel${i}`;
      input.maxLength = 24;
      input.value = CHAT_DEFAULTS[i];
      input.autocomplete = "off";
      input.spellcheck = false;
      input.addEventListener("input", () => {
        input.dataset.dirty = "1";
      });
      inputs.push(input);
    }
    wrap.append(...inputs);

    const save = el("button", "settings-btn", "💾 Sačuvaj");
    save.type = "button";
    save.addEventListener("click", () => {
      void handleSaveChat(inputs, save);
    });
    wrap.append(save);

    // Fill in the saved messages once they arrive; the grid is already visible.
    void loadChat(inputs);
    return wrap;
  }

  async function loadChat(inputs: HTMLInputElement[]): Promise<void> {
    const saved = await fetchChatWheel();
    if (!root) return;
    if (saved.length !== CHAT_SLOTS) return;
    inputs.forEach((input, i) => {
      if (!input.dataset.dirty) input.value = saved[i] ?? CHAT_DEFAULTS[i];
    });
  }

  async function handleSaveChat(
    inputs: HTMLInputElement[],
    save: HTMLButtonElement,
  ): Promise<void> {
    save.disabled = true;
    try {
      const saved = await saveChatWheel(inputs.map((i) => i.value));
      showMessage(
        saved.length === CHAT_SLOTS ? "Sačuvano" : "Greška pri čuvanju",
      );
    } finally {
      save.disabled = false;
    }
  }

  // ── theme + lifecycle ─────────────────────────────────────────────────────

  function applyTheme(): void {
    if (!root) return;
    const p = getActivePalette();
    const style = root.style;
    style.setProperty("--set-text", hex(p.text));
    style.setProperty("--set-dim", hex(p.textSecondary));
    style.setProperty("--set-accent", hex(p.gold));
    style.setProperty("--set-primary", hex(p.primary));
    style.setProperty("--set-surface", hex(p.surface));
    style.setProperty("--set-surface-alt", hex(p.surfaceAlt));
    style.setProperty("--set-faint", hex(p.textFaint));
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && root) {
      event.preventDefault();
      goBack();
    }
  }

  /**
   * Re-render on resize so the table panels keep their proportions. Skipped
   * while an input has focus: a mobile keyboard would otherwise wipe typing.
   */
  function onResize(): void {
    if (!root) return;
    if (document.activeElement instanceof HTMLInputElement) return;
    render();
  }

  return {
    isOpen: (): boolean => root !== null,

    open(): void {
      if (root) return;
      ensureFileInput();
      root = buildChrome();
      document.body.append(root);
      setOverlayOpen("settings", true);
      applyTheme();
      setState("main");
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("resize", onResize);

      // Focus the dialog, never a text field. Focusing the first `.settings-input`
      // put the caret in the display-name box the moment the screen opened, so
      // on a phone the keyboard covered the settings and on desktop the field
      // looked pre-selected. Focusing the container still makes the screen
      // reachable by keyboard and lets Tab move into the form.
      root.focus({ preventScroll: true });
    },

    close(): void {
      if (!root) return;
      setOverlayOpen("settings", false);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(shiftFrame);
      window.clearTimeout(toastTimer);
      root.remove();
      root = null;
      body = null;
      heading = null;
      toast = null;
      previewUrl = null;
      state = "main";
      avatarFileInput?.remove();
      avatarFileInput = null;
    },

    applyTheme,

    destroy(): void {
      setOverlayOpen("settings", false);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(shiftFrame);
      window.clearTimeout(toastTimer);
      root?.remove();
      root = null;
      avatarFileInput?.remove();
      avatarFileInput = null;
    },
  };
}
