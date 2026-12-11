// client/theme-panel.ts
//
// The theme popup opened from the menu's "Tema" button.
//
// This was the last piece of the menu that lived in Phaser (`lib/theme-menu.ts`).
// Rebuilding it as DOM means the engine is no longer involved in the menu at
// all: it loads only when the player enters a game.
//
// DOM is also simply the better home for this control: the labels are real text
// (so they use the already-preloaded fonts, scale crisply and stay selectable
// by assistive tech), and the switches and slider keep their native keyboard
// behaviour. The layout numbers are carried over from the canvas version so the
// panel looks the same.
import "./theme-panel.css";
import {
  BACKGROUND_LIGHTEN_MAX,
  PALETTES,
  backgroundPreviewStops,
  getActivePalette,
  getBackgroundLighten,
  hex,
  setActivePalette,
  setBackgroundLighten,
} from "./lib/palette";
import {
  THEME_MODULES,
  getEnabledModules,
  setModuleEnabled,
} from "./lib/theme-modules";
import {
  CARD_DECKS,
  getActiveCardDeck,
  setActiveCardDeck,
} from "./lib/card-decks";
import { atlasSize, SUIT_FRAMES } from "./lib/card-frames";
import {
  CARD_BACKS,
  CARD_BACK_LAYOUT,
  getActiveCardBack,
  setActiveCardBack,
} from "./lib/card-backs";

export interface ThemePanelCallbacks {
  /** Live re-tint of the backdrop + UI after a colour / brightness change. */
  onPreview: () => void;
  /**
   * Live structural change — a palette or module change that alters *which*
   * themed visuals are drawn. Lets the caller rebuild them behind the panel
   * without closing it.
   */
  onChange: () => void;
  /**
   * A different card deck was selected. The caller reloads the atlas; the panel
   * only records the choice.
   */
  onDeckChange?: (deckId: string) => void;
  /**
   * A different card back was selected. Independently chosen from the deck, so
   * any back combines with any deck.
   */
  onBackChange?: (backId: string) => void;
  /** Fired on close; `changed` is true when a palette or module changed. */
  onClose: (changed: boolean) => void;
}

export interface ThemePanel {
  isOpen(): boolean;
  open(anchor?: DOMRect | null): void;
  close(): void;
  toggle(anchor?: DOMRect | null): void;
  /** Re-derive colours after a change made elsewhere (e.g. a stored theme). */
  refresh(): void;
  destroy(): void;
}

/** Design size of the panel; a transform scales it down on small screens. */
const PANEL_W = 400;
const PANEL_H = 512;
const PAD = 26;
const SWATCH_R = 18;
const MARGIN = 12;
/** Gap between the panel's bottom edge and the Tema button. */
const GAP = 16;
/**
 * Module rows start here and step by this much.
 *
 * The tab bar sits in the slot the old "Tema" heading occupied, so every
 * control below it keeps the coordinates it had before tabs existed.
 */
const MODULE_ROW_TOP = 200;
const MODULE_ROW_STEP = 50;
/**
 * Width of a deck row's thumbnail; height follows the card's 110:156 ratio.
 *
 * Comfortably readable rather than sized to fit every deck at once: the list
 * scrolls, so eight decks can each keep a preview big enough to tell the art
 * apart at a glance.
 */
const DECK_THUMB_W = 44;
/**
 * Back thumbnails.
 *
 * Eight backs at 44px plus 6px gaps is 394px of the 348px strip, so the last one
 * is reached by scrolling horizontally — the strip is deliberately one line
 * rather than wrapping to a second row.
 */
const BACK_THUMB_W = 44;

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

const css = (color: number): string => hex(color);

export function createThemePanel(callbacks: ThemePanelCallbacks): ThemePanel {
  let root: HTMLElement | null = null;
  let changed = false;
  let selected = getActivePalette().id;
  let swatches: { id: string; node: HTMLButtonElement }[] = [];
  let paletteName: HTMLElement | null = null;
  /** Last anchor, so the panel can be repositioned without reopening. */
  let lastAnchor: DOMRect | null = null;

  /** Which tab is showing. Not persisted: the panel opens on "Tema" every time. */
  let tab: "theme" | "cards" = "theme";
  let tabButtons: { id: "theme" | "cards"; node: HTMLButtonElement }[] = [];
  let themePane: HTMLElement | null = null;
  let cardsPane: HTMLElement | null = null;
  let deckButtons: { id: string; node: HTMLButtonElement }[] = [];
  let backButtons: { id: string; node: HTMLButtonElement }[] = [];

  const isOpen = (): boolean => root !== null;

  /** Fit the design box to the viewport, like the canvas version's setScale. */
  function scaleFor(): number {
    return Math.min(
      1,
      (window.innerHeight * 0.94) / PANEL_H,
      (window.innerWidth * 0.94) / PANEL_W,
    );
  }

  function place(anchor: DOMRect | null): void {
    if (!root) return;
    const scale = scaleFor();
    const width = PANEL_W * scale;
    const height = PANEL_H * scale;

    // Anchor above the Tema button, left-aligned with it, clamped on screen.
    const anchorLeft = anchor ? anchor.left : (window.innerWidth - width) / 2;
    const anchorTop = anchor
      ? anchor.top - GAP - height
      : (window.innerHeight - height) / 2;

    const left = Math.min(
      Math.max(anchorLeft, MARGIN),
      Math.max(MARGIN, window.innerWidth - width - MARGIN),
    );
    const top = Math.min(
      Math.max(anchorTop, MARGIN),
      Math.max(MARGIN, window.innerHeight - height - MARGIN),
    );

    root.style.left = `${Math.round(left)}px`;
    root.style.top = `${Math.round(top)}px`;
  }

  /** Paint every colour from the active palette. */
  function refresh(): void {
    if (!root) return;
    const p = getActivePalette();
    const style = root.style;
    style.setProperty("--panel-surface", css(p.surface));
    style.setProperty("--panel-primary", css(p.primary));
    style.setProperty("--panel-gold", css(p.gold));
    style.setProperty("--panel-text", css(p.text));
    style.setProperty("--panel-text-secondary", css(p.textSecondary));
    style.setProperty("--panel-text-faint", css(p.textFaint));

    for (const s of swatches) {
      const pal = PALETTES.find((x) => x.id === s.id);
      if (!pal) continue;
      s.node.style.setProperty("--swatch", css(pal.primary));
      s.node.style.setProperty("--swatch-inner", css(pal.secondary));
      s.node.style.setProperty("--swatch-ring", css(pal.gold));
    }

    refreshSelection();
  }

  function refreshSelection(): void {
    for (const s of swatches) {
      s.node.setAttribute("aria-pressed", s.id === selected ? "true" : "false");
    }
    if (paletteName) {
      paletteName.textContent =
        PALETTES.find((p) => p.id === selected)?.name ?? "";
    }
    // The slider's gradient tracks the palette, so rebuild it on every change.
    const slider = root?.querySelector<HTMLInputElement>(".theme-slider");
    if (slider) {
      const [from, mid, to] = backgroundPreviewStops();
      slider.style.setProperty(
        "--track-gradient",
        `linear-gradient(90deg, ${css(from)}, ${css(mid)}, ${css(to)})`,
      );
    }
  }

  function selectPalette(id: string): void {
    if (id === selected) return;
    setActivePalette(id);
    selected = id;
    changed = true;
    refreshSelection();
    callbacks.onPreview();
    callbacks.onChange();
  }

  /** Show one tab and hide the other. */
  function ensureCardsPane(): void {
    if (cardsPane || !root) return;
    cardsPane = buildCardsPane();
    const close = root.querySelector(".theme-close");
    if (close) root.insertBefore(cardsPane, close);
    else root.append(cardsPane);
    refreshBackSelection();
    refreshDeckSelection();
  }

  function selectTab(next: "theme" | "cards"): void {
    tab = next;
    if (tab === "cards") ensureCardsPane();
    for (const t of tabButtons) {
      const on = t.id === tab;
      t.node.setAttribute("aria-selected", String(on));
      t.node.tabIndex = on ? 0 : -1;
    }
    if (themePane) themePane.hidden = tab !== "theme";
    if (cardsPane) cardsPane.hidden = tab !== "cards";
  }

  /** Record a deck choice. The caller reloads the atlas. */
  function selectDeck(id: string): void {
    if (id === getActiveCardDeck().id) return;
    setActiveCardDeck(id);
    refreshDeckSelection();
    callbacks.onDeckChange?.(id);
  }

  function refreshDeckSelection(): void {
    const active = getActiveCardDeck();
    for (const d of deckButtons) {
      d.node.setAttribute("aria-pressed", String(d.id === active.id));
    }
  }

  /** Record a back choice. The caller reloads the back texture. */
  function selectBack(id: string): void {
    if (id === getActiveCardBack().id) return;
    setActiveCardBack(id);
    refreshBackSelection();
    callbacks.onBackChange?.(id);
  }

  function refreshBackSelection(): void {
    const active = getActiveCardBack();
    for (const b of backButtons) {
      b.node.setAttribute("aria-pressed", String(b.id === active.id));
    }
  }

  /** The tab bar: Tema | Karte. */
  function buildTabs(): HTMLElement {
    const bar = el("div", "theme-tabs");
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", "Tema");

    tabButtons = [];
    for (const [id, label] of [
      ["theme", "Tema"],
      ["cards", "Karte"],
    ] as const) {
      const btn = el("button", "theme-tab", label);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.addEventListener("click", () => selectTab(id));
      // Arrow keys move within the tablist, as a native tablist does.
      btn.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = id === "theme" ? "cards" : "theme";
        selectTab(next);
        tabButtons.find((t) => t.id === next)?.node.focus();
      });
      bar.append(btn);
      tabButtons.push({ id, node: btn });
    }
    return bar;
  }

  /**
   * Position a thumbnail element over one frame of a deck's atlas.
   *
   * No separate thumbnail art: every atlas carries every suit, so a preview is a
   * scaled window onto the sheet the game downloads anyway.
   */
  function positionThumb(
    node: HTMLElement,
    deck: (typeof CARD_DECKS)[number],
    frame: number,
    width: number,
  ): void {
    const sheet = atlasSize(deck.layout);
    const col = frame % deck.layout.columns;
    const row = Math.floor(frame / deck.layout.columns);
    // The element's box comes from the same constants as the background scale,
    // so the window always lands exactly on the frame it was aimed at. Setting
    // them separately (CSS width vs. a JS constant) cropped the thumbnails.
    const scale = width / deck.layout.frameWidth;
    const height = Math.round(
      width * (deck.layout.frameHeight / deck.layout.frameWidth),
    );

    node.style.width = `${width}px`;
    node.style.height = `${height}px`;
    node.style.backgroundImage = `url(${deck.atlasUrl})`;
    node.style.backgroundSize = `${sheet.width * scale}px ${sheet.height * scale}px`;
    node.style.backgroundPosition =
      `${-col * (deck.layout.frameWidth + deck.layout.spacing) * scale}px ` +
      `${-row * (deck.layout.frameHeight + deck.layout.spacing) * scale}px`;
  }

  /**
   * One deck row: the name and an ace of each suit.
   *
   * The back is deliberately not shown here: it is chosen separately and
   * combines with any deck, so previewing a deck's baked back would advertise a
   * pairing the player may not have.
   */
  function buildDeckRow(deck: (typeof CARD_DECKS)[number]): HTMLButtonElement {
    const btn = el("button", "theme-deck");
    btn.type = "button";
    btn.title = deck.name;
    btn.setAttribute("aria-label", deck.name);
    btn.setAttribute("aria-pressed", "false");

    btn.append(el("span", "theme-deck__name", deck.name));

    const strip = el("span", "theme-deck__cards");
    const frames = [
      SUIT_FRAMES.SPADE,
      SUIT_FRAMES.HEART,
      SUIT_FRAMES.DIAMOND,
      SUIT_FRAMES.CLUB,
    ];
    for (const frame of frames) {
      const thumb = el("span", "theme-deck__thumb");
      positionThumb(thumb, deck, frame, DECK_THUMB_W);
      strip.append(thumb);
    }

    btn.append(strip);
    btn.addEventListener("click", () => selectDeck(deck.id));
    return btn;
  }

  /** The "POLEĐINA" strip: every back in one horizontally scrollable line. */
  function buildBackStrip(): HTMLElement {
    const strip = el("div", "theme-backs");
    // A horizontal scroller needs its own tab stop to be reachable by keyboard:
    // the chips inside it are focusable, but scrolling with arrows otherwise
    // requires a pointer.
    strip.tabIndex = 0;
    strip.setAttribute("role", "listbox");
    strip.setAttribute("aria-label", "Poledina");

    backButtons = CARD_BACKS.map((back) => {
      const btn = el("button", "theme-back");
      btn.type = "button";
      btn.title = back.name;
      btn.setAttribute("aria-label", back.name);
      btn.setAttribute("aria-pressed", "false");

      const thumb = el("span", "theme-back__thumb");
      // A back is a single 110x156 image already, so it needs no frame window —
      // just the right box, scaled from the same constants as the deck thumbs.
      const height = Math.round(
        BACK_THUMB_W *
          (CARD_BACK_LAYOUT.frameHeight / CARD_BACK_LAYOUT.frameWidth),
      );
      thumb.style.width = `${BACK_THUMB_W}px`;
      thumb.style.height = `${height}px`;
      thumb.style.backgroundImage = `url(${back.url})`;

      btn.append(thumb);
      btn.addEventListener("click", () => selectBack(back.id));
      strip.append(btn);
      return { id: back.id, node: btn };
    });

    // A range input drives the same scrollLeft, because the strip has no visible
    // scrollbar (it would eat 8px of a 70px row) and a trackbar is a much
    // clearer "there is more this way" signal than a clipped card edge.
    const slider = el("input", "theme-backs__slider");
    slider.type = "range";
    slider.min = "0";
    slider.max = "1000";
    slider.value = "0";
    slider.setAttribute("aria-label", "Pomak poledina");
    slider.addEventListener("input", () => {
      const max = strip.scrollWidth - strip.clientWidth;
      strip.scrollLeft = (Number(slider.value) / 1000) * Math.max(0, max);
    });
    // Keep the thumb in step when the strip is scrolled by wheel, drag or keys.
    strip.addEventListener("scroll", () => {
      const max = strip.scrollWidth - strip.clientWidth;
      slider.value =
        max > 0 ? String(Math.round((strip.scrollLeft / max) * 1000)) : "0";
    });

    const wrap = el("div", "theme-backs-wrap");
    wrap.append(strip, slider);
    return wrap;
  }

  function buildCardsPane(): HTMLElement {
    const pane = el("div", "theme-pane theme-pane--cards");

    pane.append(
      el("p", "theme-section theme-section--backs", "POLEĐINA"),
      buildBackStrip(),
      el("p", "theme-section theme-section--cards", "ŠPIL KARATA"),
    );

    // Stacked, not wrapped: each deck gets a full row so its preview cards can
    // be read at a glance. The list scrolls if decks outgrow it.
    const list = el("div", "theme-decks");
    deckButtons = CARD_DECKS.map((deck) => {
      const row = buildDeckRow(deck);
      list.append(row);
      return { id: deck.id, node: row };
    });

    const note = el("p", "theme-deck-note", "Primjenjuje se od sljedeće igre.");

    pane.append(list, note);
    return pane;
  }

  function build(): HTMLElement {
    const panel = el("div", "theme-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Tema");
    panel.style.width = `${PANEL_W}px`;
    panel.style.height = `${PANEL_H}px`;

    // --- tabs (they are the header: no separate title) ---
    const tabs = buildTabs();

    // --- theme pane (colour + modules) ---
    themePane = el("div", "theme-pane theme-pane--theme");

    // --- colour ---
    const colorLabel = el("p", "theme-section theme-section--color", "BOJA");

    const swatchRow = el("div", "theme-swatches");
    const count = PALETTES.length;
    const step = (PANEL_W - PAD * 2) / count;
    // Shrink the swatches as the palette list grows, so one row still fits and
    // the selected ring never overlaps its neighbours (same rule as before).
    const swatchR = Math.min(SWATCH_R, Math.max(11, step / (2 * 1.15) - 4));
    swatchRow.style.left = `${PAD}px`;
    swatchRow.style.width = `${PANEL_W - PAD * 2}px`;
    swatchRow.style.gridTemplateColumns = `repeat(${count}, 1fr)`;

    swatches = PALETTES.map((pal) => {
      const node = el("button", "theme-swatch");
      node.type = "button";
      node.title = pal.name;
      node.setAttribute("aria-label", pal.name);
      node.setAttribute("aria-pressed", "false");
      node.style.width = `${swatchR * 2}px`;
      node.style.height = `${swatchR * 2}px`;
      node.addEventListener("click", () => selectPalette(pal.id));
      swatchRow.append(node);
      return { id: pal.id, node };
    });

    paletteName = el("p", "theme-palette-name");

    // --- modules ---
    const modulesLabel = el(
      "p",
      "theme-section theme-section--modules",
      "MODULI",
    );

    const rows = el("div", "theme-modules");
    const enabled = new Set(getEnabledModules());
    THEME_MODULES.forEach((mod, i) => {
      const row = el("div", "theme-module");
      // The tab bar takes the first row, so the module rows start one step
      // lower than the original 200px.
      row.style.top = `${MODULE_ROW_TOP + i * MODULE_ROW_STEP}px`;

      const labels = el("div", "theme-module__labels");
      labels.append(
        el("span", "theme-module__name", mod.name),
        el("span", "theme-module__desc", mod.description),
      );

      const on = enabled.has(mod.id);
      const toggle = el("button", "theme-toggle");
      toggle.type = "button";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", on ? "true" : "false");
      toggle.setAttribute("aria-label", mod.name);
      toggle.append(
        el("span", "theme-toggle__track"),
        el("span", "theme-toggle__knob"),
      );
      toggle.addEventListener("click", () => {
        const next = toggle.getAttribute("aria-checked") !== "true";
        toggle.setAttribute("aria-checked", next ? "true" : "false");
        setModuleEnabled(mod.id, next);
        changed = true;
        callbacks.onChange();
      });

      row.append(labels, toggle);
      rows.append(row);
    });

    // --- brightness ---
    // Lives inside the theme pane, so it disappears with it on the Karte tab.
    const lightLabel = el(
      "p",
      "theme-section theme-section--light",
      "OSVETLJENJE",
    );

    const slider = el("input", "theme-slider");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(BACKGROUND_LIGHTEN_MAX);
    slider.step = "0.01";
    slider.value = String(getBackgroundLighten());
    slider.setAttribute("aria-label", "Osvetljenje");
    slider.addEventListener("input", () => {
      setBackgroundLighten(Number(slider.value));
      callbacks.onPreview();
    });

    // --- close ---
    const close = el("button", "theme-close");
    close.type = "button";
    close.setAttribute("aria-label", "Zatvori");
    close.append(el("span", "theme-close__x"));
    close.addEventListener("click", () => closePanel());

    themePane.append(
      colorLabel,
      swatchRow,
      paletteName,
      modulesLabel,
      rows,
      lightLabel,
      slider,
    );

    panel.append(tabs, themePane, close);

    // Lazily build the Cards pane on first tab selection so opening "Tema"
    // does not eagerly fetch all deck atlases and card backs.
    selectTab(tab);

    return panel;
  }

  function open(anchor?: DOMRect | null): void {
    if (root) return;
    changed = false;
    selected = getActivePalette().id;
    lastAnchor = anchor ?? null;
    // Always reopen on the theme tab; the deck choice is a rarer errand and
    // the colour controls are what this popup is for.
    tab = "theme";

    const panel = build();
    document.body.append(panel);
    root = panel;

    const scale = scaleFor();
    panel.style.transform = `scale(${scale})`;
    refresh();
    place(lastAnchor);

    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    window.addEventListener("keydown", onKeyDown);
    // Focus the first control so the panel is reachable without a mouse.
    swatches[0]?.node.focus({ preventScroll: true });
  }

  function closePanel(): void {
    if (!root) return;
    const wasChanged = changed;
    unmount();
    callbacks.onClose(wasChanged);
  }

  function unmount(): void {
    window.removeEventListener("resize", onResize);
    window.removeEventListener("orientationchange", onResize);
    window.removeEventListener("keydown", onKeyDown);
    root?.remove();
    root = null;
    swatches = [];
    paletteName = null;
    tabButtons = [];
    themePane = null;
    cardsPane = null;
    deckButtons = [];
    backButtons = [];
  }

  function onResize(): void {
    if (!root) return;
    root.style.transform = `scale(${scaleFor()})`;
    const liveBtn = document.querySelector<HTMLElement>(".shell-theme");
    lastAnchor = liveBtn ? liveBtn.getBoundingClientRect() : lastAnchor;
    place(lastAnchor);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && isOpen()) {
      event.preventDefault();
      closePanel();
    }
  }

  return {
    isOpen,

    open(anchor?: DOMRect | null): void {
      open(anchor);
    },

    close(): void {
      closePanel();
    },

    toggle(anchor?: DOMRect | null): void {
      if (isOpen()) closePanel();
      else open(anchor);
    },

    refresh(): void {
      refresh();
    },

    destroy(): void {
      unmount();
    },
  };
}

let singleton: ThemePanel | null = null;

/**
 * The one panel for the session. The menu shell's Tema button and the menu
 * creatures' "happy" mood both need it, and neither should own a second copy.
 */
export function getThemePanel(callbacks: ThemePanelCallbacks): ThemePanel {
  singleton ??= createThemePanel(callbacks);
  return singleton;
}
