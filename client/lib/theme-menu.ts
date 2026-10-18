// client/lib/theme-menu.ts
//
// The theme popup opened from the menu's "Tema" button. One place to pick the
// colour palette, switch the optional visual modules on/off, and set the
// backdrop brightness. It opens as a compact panel just above the button.
//
// Colour and brightness changes apply live through `onPreview`; palette and
// module changes apply live through `onChange` (re-creating the eyes / crest /
// familiar / ambience behind the popup) and are also remembered so the scene
// can fully rebuild once the popup closes (`onClose(changed)`).
import * as Phaser from "phaser";
import type { LayoutMetrics } from "./layout-manager";
import { FONT_FAMILIES } from "./fonts";
import {
  BACKGROUND_LIGHTEN_MAX,
  PALETTES,
  backgroundPreviewStops,
  getActivePalette,
  getBackgroundLighten,
  hex,
  setActivePalette,
  setBackgroundLighten,
} from "./palette";
import {
  THEME_MODULES,
  getEnabledModules,
  setModuleEnabled,
  type ThemeModule,
} from "./theme-modules";
import { UIHelpers } from "./ui-helpers";

export interface ThemeMenuCallbacks {
  /** Live re-tint of the backdrop + UI after a colour / brightness change. */
  onPreview: () => void;
  /**
   * Live structural change — a palette or module change that alters *which*
   * themed visuals are drawn (crest, familiar, eyes, ambience). Lets the scene
   * refresh them behind the popup without closing it.
   */
  onChange: () => void;
  /** Fired on close; `changed` is true when the scene should rebuild. */
  onClose: (changed: boolean) => void;
}

/** Where to anchor the panel (the Tema button), in world coordinates. */
export interface ThemeMenuAnchor {
  x: number;
  y: number;
  buttonWidth: number;
  buttonHeight: number;
}

/** Design size of the panel (the root scales down to fit small screens). */
const PANEL_W = 400;
const PANEL_H = 512;
const PAD = 26;
const SWATCH_R = 18;

export class ThemeMenu {
  private root: Phaser.GameObjects.Container | null = null;
  /** True once a palette or module change needs a scene rebuild. */
  private changed = false;
  private selected = getActivePalette().id;
  private swatches: {
    id: string;
    container: Phaser.GameObjects.Container;
    ring: Phaser.GameObjects.Arc;
  }[] = [];
  private toggles: {
    id: ThemeModule;
    knob: Phaser.GameObjects.Arc;
    track: Phaser.GameObjects.Graphics;
  }[] = [];
  private paletteName: Phaser.GameObjects.Text | null = null;

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly callbacks: ThemeMenuCallbacks,
  ) {}

  isOpen(): boolean {
    return this.root !== null;
  }

  toggle(metrics: LayoutMetrics, anchor?: ThemeMenuAnchor): void {
    if (this.isOpen()) this.close();
    else this.open(metrics, anchor);
  }

  open(metrics: LayoutMetrics, anchor?: ThemeMenuAnchor): void {
    if (this.root) return;
    this.changed = false;
    this.selected = getActivePalette().id;
    this.swatches = [];
    this.toggles = [];

    const { visibleArea } = metrics;
    const p = getActivePalette();

    // Place the panel just above the Tema button, left-aligned with it, and
    // clamp so it always stays on screen.
    const anchorX = anchor?.x ?? visibleArea.centerX;
    const anchorY = anchor?.y ?? visibleArea.centerY;
    const bw = anchor?.buttonWidth ?? 0;
    const bh = anchor?.buttonHeight ?? 0;
    const margin = 12;
    const left = Phaser.Math.Clamp(
      anchorX - bw / 2,
      visibleArea.left + margin,
      Math.max(visibleArea.left + margin, visibleArea.right - PANEL_W - margin),
    );
    const topWorld = Phaser.Math.Clamp(
      anchorY - bh / 2 - 16 - PANEL_H,
      visibleArea.top + margin,
      Math.max(visibleArea.top + margin, visibleArea.bottom - PANEL_H - margin),
    );

    const root = this.scene.add
      .container(left + PANEL_W / 2, topWorld + PANEL_H / 2)
      .setDepth(3000);
    this.root = root;
    root.setScale(
      Math.min(
        1,
        (visibleArea.height * 0.94) / PANEL_H,
        (visibleArea.width * 0.94) / PANEL_W,
      ),
    );

    const top = -PANEL_H / 2;
    const at = (offset: number): number => top + offset;

    const panel = this.scene.add.graphics();
    root.add(panel);

    // --- Title ---
    root.add(
      this.scene.add
        .text(0, at(32), "Tema", {
          fontFamily: FONT_FAMILIES.heading,
          fontSize: "24px",
          fontStyle: "bold",
          color: hex(p.text),
        })
        .setOrigin(0.5),
    );

    // --- Colour section ---
    root.add(this.sectionLabel("BOJA", at(66), p.primary));

    const count = PALETTES.length;
    const step = (PANEL_W - PAD * 2) / count;
    // Shrink the swatches as the palette list grows, so the single row still
    // fits and the selected ring never overlaps its neighbours.
    const swatchR = Phaser.Math.Clamp(step / (2 * 1.15) - 4, 11, SWATCH_R);
    PALETTES.forEach((pal, i) => {
      const x = -PANEL_W / 2 + PAD + step * (i + 0.5);
      const container = this.scene.add.container(x, at(108));
      const disc = this.scene.add.circle(0, 0, swatchR, pal.primary, 1);
      const inner = this.scene.add.circle(
        0,
        0,
        swatchR * 0.46,
        pal.secondary,
        1,
      );
      const ring = this.scene.add
        .circle(0, 0, swatchR + 4, 0x000000, 0)
        .setStrokeStyle(3, pal.gold, 1)
        .setVisible(false);
      container.add([disc, inner, ring]);
      container.setSize(swatchR * 2 + 12, swatchR * 2 + 12);
      container.setInteractive({ useHandCursor: true });
      container.on("pointerover", () =>
        container.setScale(ring.visible ? 1.15 : 1.08),
      );
      container.on("pointerout", () =>
        container.setScale(ring.visible ? 1.15 : 1),
      );
      container.on("pointerup", () => this.selectPalette(pal.id));
      root.add(container);
      this.swatches.push({ id: pal.id, container, ring });
    });

    this.paletteName = this.scene.add
      .text(0, at(142), "", {
        fontFamily: FONT_FAMILIES.data,
        fontSize: "14px",
        color: hex(p.textSecondary),
      })
      .setOrigin(0.5);
    root.add(this.paletteName);

    // --- Modules section ---
    root.add(this.sectionLabel("MODULI", at(172), p.primary));

    const enabled = new Set(getEnabledModules());
    const rowTop = 200;
    const rowH = 50;
    THEME_MODULES.forEach((mod, i) => {
      const y = at(rowTop + i * rowH);
      const on = enabled.has(mod.id);

      root.add(
        this.scene.add
          .text(-PANEL_W / 2 + PAD, y - 7, mod.name, {
            fontFamily: FONT_FAMILIES.heading,
            fontSize: "16px",
            color: hex(p.text),
          })
          .setOrigin(0, 0.5),
      );
      root.add(
        this.scene.add
          .text(-PANEL_W / 2 + PAD, y + 11, mod.description, {
            fontFamily: FONT_FAMILIES.data,
            fontSize: "11px",
            color: hex(p.textFaint),
          })
          .setOrigin(0, 0.5),
      );

      const { container, knob, track } = this.makeToggle(on, (next) =>
        this.onToggle(mod.id, next),
      );
      container.setPosition(PANEL_W / 2 - PAD - 24, y);
      root.add(container);
      this.toggles.push({ id: mod.id, knob, track });
    });

    // --- Brightness section ---
    root.add(this.sectionLabel("OSVETLJENJE", at(392), p.primary));

    const [previewFrom, previewMid, previewTo] = backgroundPreviewStops();
    const slider = UIHelpers.createSlider(
      this.scene,
      0,
      at(424),
      PANEL_W - PAD * 2,
      {
        min: 0,
        max: BACKGROUND_LIGHTEN_MAX,
        step: 0.01,
        value: getBackgroundLighten(),
        trackGradient: {
          from: previewFrom,
          mid: previewMid,
          to: previewTo,
        },
        fillColor: p.gold,
        knobColor: p.text,
        onChange: (value) => {
          setBackgroundLighten(value);
          this.callbacks.onPreview();
        },
      },
    );
    root.add(slider.container);

    // --- Close (a small stylized X in the top-right corner) ---
    const closeBtn = this.makeCloseButton();
    closeBtn.setPosition(PANEL_W / 2 - 32, top + 32);
    root.add(closeBtn);

    // Panel background, drawn behind the content. An interactive hit area over
    // the panel keeps clicks from falling through to the menu behind it.
    panel.fillStyle(p.surface, 0.98);
    panel.fillRoundedRect(-PANEL_W / 2, top, PANEL_W, PANEL_H, 18);
    panel.lineStyle(2, p.primary, 0.9);
    panel.strokeRoundedRect(-PANEL_W / 2, top, PANEL_W, PANEL_H, 18);

    const panelHit = this.scene.add
      .rectangle(0, 0, PANEL_W, PANEL_H, 0x000000, 0.001)
      .setInteractive();
    root.addAt(panelHit, 1);

    this.refreshSelection();
  }

  close(): void {
    if (!this.root) return;
    const changed = this.changed;
    this.root.destroy(true);
    this.root = null;
    this.swatches = [];
    this.toggles = [];
    this.paletteName = null;
    this.callbacks.onClose(changed);
  }

  /** Tear down without firing the close callback (used on scene shutdown). */
  destroy(): void {
    this.root?.destroy(true);
    this.root = null;
  }

  private sectionLabel(
    text: string,
    y: number,
    color: number,
  ): Phaser.GameObjects.Text {
    return this.scene.add
      .text(-PANEL_W / 2 + PAD, y, text, {
        fontFamily: FONT_FAMILIES.heading,
        fontSize: "12px",
        color: hex(color),
        letterSpacing: 2,
      })
      .setOrigin(0, 0.5);
  }

  /**
   * A small stylized "X" close control for the panel's top-right corner: a
   * themed disc with crossed strokes that fills with the accent on hover.
   */
  private makeCloseButton(): Phaser.GameObjects.Container {
    const R = 16;
    const container = this.scene.add.container(0, 0);
    const ring = this.scene.add.circle(0, 0, R, 0x000000, 0);
    const x = this.scene.add.graphics();

    const draw = (hover: boolean): void => {
      const p = getActivePalette();
      ring
        .setFillStyle(hover ? p.primary : p.surface, hover ? 1 : 0.85)
        .setStrokeStyle(1.5, hover ? p.gold : p.primary, hover ? 1 : 0.6);
      x.clear();
      // Dark ink on the accent disc, themed text on the neutral disc.
      x.lineStyle(2.5, hover ? 0x10141c : p.text, 0.95);
      x.beginPath();
      x.moveTo(-5.5, -5.5);
      x.lineTo(5.5, 5.5);
      x.moveTo(5.5, -5.5);
      x.lineTo(-5.5, 5.5);
      x.strokePath();
    };
    draw(false);

    container.add([ring, x]);
    container.setSize(R * 2 + 8, R * 2 + 8);
    container.setInteractive({ useHandCursor: true });
    container.on("pointerover", () => {
      draw(true);
      this.scene.tweens.add({
        targets: container,
        scale: 1.12,
        duration: 120,
        ease: "Power2",
      });
    });
    container.on("pointerout", () => {
      draw(false);
      this.scene.tweens.add({
        targets: container,
        scale: 1,
        duration: 120,
        ease: "Power2",
      });
    });
    container.on("pointerup", () => this.close());
    return container;
  }

  /** A small pill toggle; returns its parts so the track colour can be refreshed. */
  private makeToggle(
    on: boolean,
    onChange: (next: boolean) => void,
  ): {
    container: Phaser.GameObjects.Container;
    knob: Phaser.GameObjects.Arc;
    track: Phaser.GameObjects.Graphics;
  } {
    const w = 48;
    const h = 26;
    const track = this.scene.add.graphics();
    const knob = this.scene.add.circle(0, 0, 10, 0xffffff, 1);
    const container = this.scene.add.container(0, 0, [track, knob]);

    const draw = (value: boolean): void => {
      const p = getActivePalette();
      track.clear();
      track.fillStyle(value ? p.primary : 0x2a2f3a, 1);
      track.fillRoundedRect(-w / 2, -h / 2, w, h, h / 2);
      knob.setPosition(value ? w / 2 - h / 2 : -(w / 2 - h / 2), 0);
    };
    draw(on);

    container.setSize(w + 8, h + 8);
    container.setInteractive({ useHandCursor: true });
    let value = on;
    container.on("pointerup", () => {
      value = !value;
      draw(value);
      onChange(value);
    });
    return { container, knob, track };
  }

  private selectPalette(id: string): void {
    if (id === this.selected) return;
    setActivePalette(id);
    this.selected = id;
    this.changed = true;
    this.refreshSelection();
    this.callbacks.onPreview();
    this.callbacks.onChange();
  }

  private onToggle(id: ThemeModule, next: boolean): void {
    setModuleEnabled(id, next);
    this.changed = true;
    this.callbacks.onChange();
  }

  private refreshSelection(): void {
    for (const s of this.swatches) {
      const on = s.id === this.selected;
      s.ring.setVisible(on);
      s.container.setScale(on ? 1.15 : 1);
    }
    const name = PALETTES.find((p) => p.id === this.selected)?.name ?? "";
    this.paletteName?.setText(name);
  }
}

/** Convenience factory mirroring the other lib helpers. */
export function createThemeMenu(
  scene: Phaser.Scene,
  callbacks: ThemeMenuCallbacks,
): ThemeMenu {
  return new ThemeMenu(scene, callbacks);
}
