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

export interface ThemePanelCallbacks {
  /** Live re-tint of the backdrop + UI after a colour / brightness change. */
  onPreview: () => void;
  /**
   * Live structural change — a palette or module change that alters *which*
   * themed visuals are drawn. Lets the caller rebuild them behind the panel
   * without closing it.
   */
  onChange: () => void;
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

  function build(): HTMLElement {
    const panel = el("div", "theme-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Tema");
    panel.style.width = `${PANEL_W}px`;
    panel.style.height = `${PANEL_H}px`;

    // --- title ---
    const title = el("h2", "theme-title", "Tema");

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
      row.style.top = `${200 + i * 50}px`;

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

    panel.append(
      title,
      colorLabel,
      swatchRow,
      paletteName,
      modulesLabel,
      rows,
      lightLabel,
      slider,
      close,
    );

    return panel;
  }

  function open(anchor?: DOMRect | null): void {
    if (root) return;
    changed = false;
    selected = getActivePalette().id;
    lastAnchor = anchor ?? null;

    const panel = build();
    document.body.append(panel);
    root = panel;

    const scale = scaleFor();
    panel.style.transform = `scale(${scale})`;
    refresh();
    place(lastAnchor);

    window.addEventListener("resize", onResize);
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
    window.removeEventListener("keydown", onKeyDown);
    root?.remove();
    root = null;
    swatches = [];
    paletteName = null;
  }

  function onResize(): void {
    if (!root) return;
    root.style.transform = `scale(${scaleFor()})`;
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
