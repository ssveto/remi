// client/lib/ui-helpers.ts
import * as Phaser from "phaser";
import { COLORS } from "../scenes/common";
import { FONT_FAMILIES } from "./fonts";
import { hex } from "./palette";
import { sliderValueFromLocalX } from "./slider-math";

/**
 * Shared corner-radius scale. Keep every rounded surface on one of these
 * steps so the UI reads as one hand rather than a pile of components.
 *   sm  — inputs, small badges
 *   md  — toasts, chat bubbles, cards
 *   lg  — buttons, modals, panels
 */
export const RADIUS = {
  sm: 8,
  md: 12,
  lg: 16,
} as const;

/** Shared toast surface tokens (rounded, bordered, lifted). */
const TOAST = {
  surface: 0x16161c,
  surfaceAlpha: 0.96,
  text: "#ffffff",
  shadow: 0x000000,
  radius: RADIUS.md,
  paddingX: 22,
  paddingY: 12,
} as const;

/** Muted treatment for disabled buttons, so they read as inert — not merely faded. */
const DISABLED = {
  border: 0x4a4f57,
  fill: 0x14161a,
  text: "#8a8f98",
} as const;

/**
 * A button container returned by {@link UIHelpers.createButton}. The helper
 * attaches these members so callers can update the button
 * live without reaching through `any`.
 */
export interface UIButtonContainer extends Phaser.GameObjects.Container {
  /** The rounded-rect Graphics (or Arc for circular buttons) behind the label. */
  background: Phaser.GameObjects.Graphics | Phaser.GameObjects.Arc;
  /** The button's text object. */
  label: Phaser.GameObjects.Text;
  /** Toggle the disabled look and pointer interactivity. */
  setDisabled: (disabled: boolean) => void;
  /** Present only on gradient-ring buttons: re-render the ring in new colours. */
  setBorderGradient?: (colors: number[]) => void;
}

/** A player-info card returned by {@link UIHelpers.createPlayerCard}. */
export interface UIPlayerCardContainer extends Phaser.GameObjects.Container {
  updateInfo: (
    name: string,
    active: boolean,
    cards: number,
    score: number,
  ) => void;
}

/**
 * The subset of a Game Object the tween helpers touch (position + alpha).
 * Phaser's base `GameObject` type does not declare these directly.
 */
type TweenTarget = Phaser.GameObjects.GameObject &
  Phaser.GameObjects.Components.Transform &
  Phaser.GameObjects.Components.Alpha;

/**
 * Helper functions for creating common UI elements
 */
export class UIHelpers {
  /**
   * Create a styled button
   */
  static createButton(
    scene: Phaser.Scene,
    x: number,
    y: number,
    text: string,
    color: string | number = COLORS.PRIMARY,
    width: number = 400,
    height: number = 70,
    options?: {
      fillColor?: number; // default: 0x000000 (was 0x2e8b57 — this is the bug fix)
      fillAlpha?: number; // default: 0.8
      borderWidth?: number; // default: 3
      circle?: boolean; // circular variant for arrow buttons
      disabled?: boolean; // disables + dims
      noScale?: boolean; // skip scale tween on hover (for meld button)
      noHoverTint?: boolean; // skip the hover colour tint (e.g. gradient-ring buttons)
      textStyle?: Phaser.Types.GameObjects.Text.TextStyle;
      /**
       * When given, the border + outer glow are drawn as a horizontal gradient
       * (dark→...→bright) instead of a solid `color`, and a `setBorderGradient`
       * method is attached so the colours can be changed live.
       */
      borderGradient?: number[];
    },
  ): UIButtonContainer {
    const container = scene.add.container(x, y);

    // Convert hex string to number if needed
    const colorNum =
      typeof color === "string" ? parseInt(color.replace("#", "0x")) : color;

    const fillColor = options?.fillColor ?? 0x000000;
    const fillAlpha = options?.fillAlpha ?? 0.8;
    const borderWidth = options?.borderWidth ?? 3;
    const cornerRadius = RADIUS.lg;

    // Soft drop shadow, drawn once and never redrawn — gives the button lift off the felt
    let shadow: Phaser.GameObjects.Graphics | Phaser.GameObjects.Arc;
    if (options?.circle) {
      shadow = scene.add.circle(
        0,
        4,
        Math.min(width, height) / 2,
        0x000000,
        0.35,
      );
    } else {
      const shadowG = scene.add.graphics();
      shadowG.fillStyle(0x000000, 0.35);
      shadowG.fillRoundedRect(
        -width / 2,
        -height / 2 + 4,
        width,
        height,
        cornerRadius,
      );
      shadow = shadowG;
    }

    // Soft outer glow ring, layered rings of decreasing alpha fading outward from the border
    const glowLayers = 5;
    const glowRings: Phaser.GameObjects.Arc[] = [];
    if (options?.circle) {
      const radius = Math.min(width, height) / 2;
      for (let i = glowLayers; i >= 1; i--) {
        const ring = scene.add.circle(0, 0, radius + i * 3, 0x000000, 0);
        ring.setStrokeStyle(3, colorNum, 0.05 * (glowLayers - i + 1));
        glowRings.push(ring);
      }
    }

    // Background — Graphics for rounded rect, Arc for circular (arrow buttons)
    let bg: Phaser.GameObjects.Graphics | Phaser.GameObjects.Arc;
    // Redraw closure for the Graphics variant (undefined for circles). Held as a
    // typed local instead of a `_draw` property hung off the object.
    let redrawBackground:
      ((fill: number, alpha: number, border: number) => void) | null = null;
    if (options?.circle) {
      bg = scene.add.circle(
        0,
        0,
        Math.min(width, height) / 2,
        fillColor,
        fillAlpha,
      );
      (bg as Phaser.GameObjects.Arc).setStrokeStyle(borderWidth, colorNum, 0.9);
    } else {
      const graphics = scene.add.graphics();
      bg = graphics;
      const drawBg = (fill: number, alpha: number, border: number) => {
        graphics.clear();
        // Soft outer glow — several fading rounded-rect outlines behind the button.
        // Skipped when a gradient ring is used (it draws its own glow).
        if (!options?.borderGradient) {
          for (let i = glowLayers; i >= 1; i--) {
            graphics.lineStyle(3, border, 0.05 * (glowLayers - i + 1));
            graphics.strokeRoundedRect(
              -width / 2 - i * 2,
              -height / 2 - i * 2,
              width + i * 4,
              height + i * 4,
              cornerRadius + i * 2,
            );
          }
        }
        // Flat fill
        graphics.fillStyle(fill, alpha);
        graphics.fillRoundedRect(
          -width / 2,
          -height / 2,
          width,
          height,
          cornerRadius,
        );
        // Border
        if (!options?.borderGradient) {
          graphics.lineStyle(borderWidth, border, 0.9);
          graphics.strokeRoundedRect(
            -width / 2,
            -height / 2,
            width,
            height,
            cornerRadius,
          );
        }
        // Glossy top-edge highlight for a bit of polish
        graphics.lineStyle(1.5, 0xffffff, 0.18);
        graphics.beginPath();
        graphics.arc(
          -width / 2 + cornerRadius,
          -height / 2 + cornerRadius,
          cornerRadius - 2,
          Phaser.Math.DegToRad(180),
          Phaser.Math.DegToRad(270),
        );
        graphics.arc(
          width / 2 - cornerRadius,
          -height / 2 + cornerRadius,
          cornerRadius - 2,
          Phaser.Math.DegToRad(270),
          Phaser.Math.DegToRad(360),
        );
        graphics.strokePath();
      };
      redrawBackground = drawBg;
      drawBg(fillColor, fillAlpha, colorNum);
    }

    // Text, with a soft shadow so it lifts off the button rather than sitting flat
    const label = scene.add
      .text(0, 0, text, {
        fontSize: `${Math.floor(height * 0.4)}px`,
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
      })
      .setOrigin(0.5)
      .setShadow(0, 2, "rgba(0,0,0,0.5)", 2, true, true);

    // Optional gradient ring (border + glow) drawn as one baked texture.
    const borderGradient = options?.borderGradient;
    let borderRing: Phaser.GameObjects.Image | null = null;
    if (borderGradient && !options?.circle) {
      const key = UIHelpers.gradientRingTexture(
        scene,
        width,
        height,
        cornerRadius,
        borderWidth,
        borderGradient,
        glowLayers,
      );
      borderRing = scene.add.image(0, 0, key);
    }

    container.add([shadow, ...glowRings, bg]);
    if (borderRing) container.add(borderRing);
    container.add(label);
    container.setSize(width, height);
    container.setInteractive({ useHandCursor: true });

    const hoverScale = options?.noScale ? 1 : 1.05;
    const pressScale = Math.max(0.94, hoverScale - 0.08);

    // Hover effect
    container.on("pointerover", () => {
      if (options?.circle) {
        (bg as Phaser.GameObjects.Arc).setFillStyle(colorNum, 0.3);
        glowRings.forEach((ring) =>
          scene.tweens.add({ targets: ring, alpha: 1.6, duration: 120 }),
        );
      } else if (!options?.noHoverTint) {
        redrawBackground?.(colorNum, 0.3, colorNum);
      }
      scene.tweens.add({
        targets: container,
        scaleX: hoverScale,
        scaleY: hoverScale,
        duration: 120,
        ease: "Power2",
      });
    });

    container.on("pointerout", () => {
      if (options?.circle) {
        (bg as Phaser.GameObjects.Arc).setFillStyle(fillColor, fillAlpha);
        glowRings.forEach((ring) =>
          scene.tweens.add({ targets: ring, alpha: 1, duration: 120 }),
        );
      } else if (!options?.noHoverTint) {
        redrawBackground?.(fillColor, fillAlpha, colorNum);
      }
      scene.tweens.add({
        targets: container,
        scaleX: 1,
        scaleY: 1,
        duration: 120,
        ease: "Power2",
      });
    });

    // Tactile press feedback — a quick squash on down, springing back on release
    container.on("pointerdown", () => {
      scene.tweens.add({
        targets: container,
        scaleX: pressScale,
        scaleY: pressScale,
        duration: 70,
        ease: "Power2",
      });
    });

    container.on("pointerup", () => {
      scene.tweens.add({
        targets: container,
        scaleX: hoverScale,
        scaleY: hoverScale,
        duration: 90,
        ease: "Back.easeOut",
      });
    });

    // Attach the extension surface. `Object.assign` gives this a precise
    // intersection type so callers get `setDisabled`/`label`/… without casts.
    const button: UIButtonContainer = Object.assign(container, {
      background: bg,
      label,
      setDisabled: (disabled: boolean) => {
        if (disabled) {
          container.disableInteractive();
          container.setAlpha(1);
          // Muted surface + dimmed border + grey label: reads as inert at a glance.
          if (options?.circle) {
            (bg as Phaser.GameObjects.Arc).setFillStyle(
              DISABLED.fill,
              fillAlpha,
            );
            (bg as Phaser.GameObjects.Arc).setStrokeStyle(
              borderWidth,
              DISABLED.border,
              0.9,
            );
          } else {
            redrawBackground?.(DISABLED.fill, fillAlpha, DISABLED.border);
          }
          label.setColor(DISABLED.text);
        } else {
          container.setInteractive({ useHandCursor: true });
          container.setAlpha(1);
          if (options?.circle) {
            (bg as Phaser.GameObjects.Arc).setFillStyle(fillColor, fillAlpha);
            (bg as Phaser.GameObjects.Arc).setStrokeStyle(
              borderWidth,
              colorNum,
              0.9,
            );
          } else {
            redrawBackground?.(fillColor, fillAlpha, colorNum);
          }
          label.setColor("#ffffff");
        }
      },
    });

    if (borderRing) {
      button.setBorderGradient = (colors: number[]) => {
        const key = UIHelpers.gradientRingTexture(
          scene,
          width,
          height,
          cornerRadius,
          borderWidth,
          colors,
          glowLayers,
        );
        borderRing!.setTexture(key);
      };
    }

    return button;
  }

  /**
   * Build (once) a rounded, horizontally-gradiented texture and return its key.
   * `mid` is optional; when given it sits at `midT` (0..1). Shared by slider
   * tracks and the theme button's built-in colour display.
   */
  static gradientTexture(
    scene: Phaser.Scene,
    from: number,
    to: number,
    mid?: number,
    midT = 0.5,
  ): string {
    const key = `gradient-strip-${from.toString(16)}-${to.toString(16)}-${
      mid === undefined ? "n" : mid.toString(16)
    }-${midT}`;
    if (scene.textures.exists(key)) return key;

    const w = 256;
    const h = 32;
    const tex = scene.textures.createCanvas(key, w, h);
    if (!tex) return key;
    const ctx = tex.context;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(0, 0, w, h, h / 2);
    } else {
      ctx.rect(0, 0, w, h);
    }
    ctx.clip();
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, hex(from));
    if (mid !== undefined) grad.addColorStop(midT, hex(mid));
    grad.addColorStop(1, hex(to));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    tex.refresh();
    return key;
  }

  /**
   * Build/refresh a rounded, horizontally-gradiented *ring* texture — the
   * border plus its soft outward glow, with a transparent centre — and return
   * its key. The key is size-based and the texture is redrawn in place on every
   * call, so it can show a live colour change (e.g. a button edge that tracks a
   * brightness slider) without piling up textures.
   */
  static gradientRingTexture(
    scene: Phaser.Scene,
    width: number,
    height: number,
    radius: number,
    thickness: number,
    colors: number[],
    glowLayers = 5,
  ): string {
    // Outer margin must fit the widest glow ring (glowLayers * 2 out) plus the
    // stroke thickness, so nothing is clipped.
    const margin = glowLayers * 2 + thickness;
    const cw = Math.ceil(width + 2 * margin);
    const ch = Math.ceil(height + 2 * margin);
    const key = `gradient-ring-${cw}x${ch}-${radius}-${thickness}-${glowLayers}`;
    const tex = scene.textures.exists(key)
      ? (scene.textures.get(key) as Phaser.Textures.CanvasTexture)
      : scene.textures.createCanvas(key, cw, ch);
    if (!tex) return key;

    const ctx = tex.context;
    ctx.clearRect(0, 0, cw, ch);
    const cx = cw / 2;
    const cy = ch / 2;
    const grad = ctx.createLinearGradient(0, 0, cw, 0);
    const n = Math.max(1, colors.length - 1);
    colors.forEach((c, i) => grad.addColorStop(i / n, hex(c)));
    ctx.lineWidth = thickness;
    ctx.strokeStyle = grad;

    const rounded = (w: number, h: number, r: number): void => {
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(cx - w / 2, cy - h / 2, w, h, r);
      } else {
        ctx.rect(cx - w / 2, cy - h / 2, w, h);
      }
    };

    // Fading outward glow rings, mirroring createButton's soft border glow.
    for (let i = glowLayers; i >= 1; i--) {
      ctx.globalAlpha = 0.05 * (glowLayers - i + 1);
      rounded(width + i * 4, height + i * 4, radius + i * 2);
      ctx.stroke();
    }

    // Solid border on top.
    ctx.globalAlpha = 0.9;
    rounded(width, height, radius);
    ctx.stroke();
    ctx.globalAlpha = 1;

    tex.refresh();
    return key;
  }

  /**
   * Create a draggable horizontal slider. `onChange` fires continuously while
   * dragging; `onRelease` fires once when the pointer is lifted (handy for
   * persisting the value). Returns the container plus live accessors.
   *
   * The track is either a solid rounded bar (`trackColor`) or, when
   * `trackGradient` is given, a rounded gradient bar — useful for previewing
   * a colour scheme or a range (e.g. a brightness ramp).
   */
  static createSlider(
    scene: Phaser.Scene,
    x: number,
    y: number,
    width: number,
    options?: {
      min?: number;
      max?: number;
      value?: number;
      /** Quantise to this increment (0 = continuous). */
      step?: number;
      trackColor?: number;
      /** Rounded gradient track (from → mid → to) instead of a solid bar. */
      trackGradient?: { from: number; to: number; mid?: number; midT?: number };
      fillColor?: number;
      knobColor?: number;
      trackHeight?: number;
      knobRadius?: number;
      onChange?: (value: number) => void;
      onRelease?: (value: number) => void;
    },
  ): {
    container: Phaser.GameObjects.Container;
    setValue: (value: number) => void;
    getValue: () => number;
    /** Recolour a gradient track (no-op on solid tracks). */
    setTrackGradient: (gradient: {
      from: number;
      to: number;
      mid?: number;
      midT?: number;
    }) => void;
  } {
    const min = options?.min ?? 0;
    const max = options?.max ?? 1;
    const step = options?.step ?? 0;
    const trackColor = options?.trackColor ?? 0x1f2430;
    const fillColor = options?.fillColor ?? COLORS.PRIMARY;
    const knobColor = options?.knobColor ?? 0xffffff;

    const trackH = options?.trackHeight ?? 12;
    const knobR = options?.knobRadius ?? 14;

    const container = scene.add.container(x, y);

    // Track — a gradient image (preview) or a solid rounded bar.
    let track: Phaser.GameObjects.GameObject;
    if (options?.trackGradient) {
      const { from, to, mid, midT } = options.trackGradient;
      const key = UIHelpers.gradientTexture(scene, from, to, mid, midT);
      track = scene.add.image(0, 0, key).setDisplaySize(width, trackH);
    } else {
      const g = scene.add.graphics();
      g.fillStyle(trackColor, 1);
      g.fillRoundedRect(-width / 2, -trackH / 2, width, trackH, trackH / 2);
      track = g;
    }

    // Crisp outline so the bar reads as one control over any backdrop.
    const outline = scene.add.graphics();
    outline.lineStyle(2, 0x000000, 0.28);
    outline.strokeRoundedRect(
      -width / 2,
      -trackH / 2,
      width,
      trackH,
      trackH / 2,
    );

    const knob = scene.add
      .circle(0, 0, knobR, knobColor, 1)
      .setStrokeStyle(3, fillColor, 1);

    // Transparent hit strip, taller than the track so it's easy to grab.
    const zone = scene.add
      .zone(0, 0, width + knobR * 2, 48)
      .setInteractive({ useHandCursor: true });

    container.add([track, outline, knob, zone]);

    let value = Phaser.Math.Clamp(options?.value ?? min, min, max);

    const draw = (): void => {
      const t = max === min ? 0 : (value - min) / (max - min);
      knob.setPosition(-width / 2 + width * t, 0);
    };

    // Pointer → local track space. Using the container's *world* transform
    // (via getWorldTransformMatrix().applyInverse) keeps the slider correct
    // when it lives inside a positioned/scaled parent, e.g. the theme popup.
    // (NB: Container.pointToContainer drops ancestor transforms, so it's wrong
    // for nested containers — hence the explicit inverse here.)
    const localPoint = new Phaser.Math.Vector2();
    const setFromPointer = (pointer: Phaser.Input.Pointer): void => {
      container
        .getWorldTransformMatrix()
        .applyInverse(pointer.worldX, pointer.worldY, localPoint);
      const next = sliderValueFromLocalX(localPoint.x, width, min, max, step);
      if (next === value) return;
      value = next;
      draw();
      options?.onChange?.(value);
    };

    let dragging = false;
    zone.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      dragging = true;
      setFromPointer(pointer);
    });

    const onMove = (pointer: Phaser.Input.Pointer): void => {
      if (dragging) setFromPointer(pointer);
    };
    const onUp = (): void => {
      if (!dragging) return;
      dragging = false;
      options?.onRelease?.(value);
    };
    scene.input.on(Phaser.Input.Events.POINTER_MOVE, onMove);
    scene.input.on(Phaser.Input.Events.POINTER_UP, onUp);

    // Scene-level listeners outlive the object, so drop them when it dies.
    container.once(Phaser.GameObjects.Events.DESTROY, () => {
      scene.input.off(Phaser.Input.Events.POINTER_MOVE, onMove);
      scene.input.off(Phaser.Input.Events.POINTER_UP, onUp);
    });

    draw();

    return {
      container,
      setValue: (v: number) => {
        value = Phaser.Math.Clamp(v, min, max);
        draw();
      },
      getValue: () => value,
      setTrackGradient: (gradient) => {
        if (!(track instanceof Phaser.GameObjects.Image)) return;
        const key = UIHelpers.gradientTexture(
          scene,
          gradient.from,
          gradient.to,
          gradient.mid,
          gradient.midT,
        );
        track.setTexture(key).setDisplaySize(width, trackH);
      },
    };
  }

  /**
   * Create a text input field using DOM
   */
  static createTextInput(
    scene: Phaser.Scene,
    x: number,
    y: number,
    placeholder: string,
    id: string,
    width: number = 300,
    height: number = 50,
    maxLength: number = 20,
  ): Phaser.GameObjects.DOMElement {
    return scene.add.dom(x, y).createFromHTML(`
      <input type="text"
             id="${id}"
             placeholder="${placeholder}"
             maxlength="${maxLength}"
             style="
               width: ${width}px;
               height: ${height}px;
               font-size: ${Math.floor(height * 0.5)}px;
               text-align: center;
               border: 2px solid #4CAF50;
               border-radius: 8px;
               background: #1a1a1a;
               color: white;
               padding: 8px;
             ">
    `);
  }

  /**
   * Build a toast: a rounded, bordered, softly-lifted pill with an accent
   * edge. Returned as a container so callers own the lifecycle (fade/slide,
   * then destroy). Does not auto-destroy.
   */
  static createToast(
    scene: Phaser.Scene,
    message: string,
    x: number,
    y: number,
    options?: {
      accent?: number;
      fontSize?: string;
      maxWidth?: number;
      textColor?: string;
    },
  ): Phaser.GameObjects.Container {
    const accent = options?.accent ?? COLORS.SUCCESS;

    const label = scene.add
      .text(0, 0, message, {
        fontSize: options?.fontSize ?? "24px",
        fontFamily: FONT_FAMILIES.data,
        color: options?.textColor ?? TOAST.text,
        align: "center",
        wordWrap: { width: options?.maxWidth ?? 520 },
      })
      .setOrigin(0.5);

    const w = label.width + TOAST.paddingX * 2;
    const h = label.height + TOAST.paddingY * 2;

    const bg = scene.add.graphics();
    // Soft drop shadow so the toast lifts off the felt instead of sitting flat.
    bg.fillStyle(TOAST.shadow, 0.4);
    bg.fillRoundedRect(-w / 2, -h / 2 + 5, w, h, TOAST.radius);
    // Surface
    bg.fillStyle(TOAST.surface, TOAST.surfaceAlpha);
    bg.fillRoundedRect(-w / 2, -h / 2, w, h, TOAST.radius);
    // Accent border
    bg.lineStyle(2, accent, 0.9);
    bg.strokeRoundedRect(-w / 2, -h / 2, w, h, TOAST.radius);
    // Accent edge bar
    bg.fillStyle(accent, 1);
    bg.fillRoundedRect(-w / 2, -h / 2, 4, h, {
      tl: TOAST.radius,
      bl: TOAST.radius,
      tr: 0,
      br: 0,
    });

    return scene.add.container(x, y, [bg, label]);
  }

  /**
   * Show a toast message (rounded pill, fades up and destroys itself).
   */
  static showToast(
    scene: Phaser.Scene,
    message: string,
    duration: number = 2000,
    color: number = COLORS.SUCCESS,
  ): Phaser.GameObjects.Container {
    const toast = this.createToast(
      scene,
      message,
      scene.scale.width / 2,
      scene.scale.height - 50,
      { accent: color },
    ).setDepth(1000);

    scene.tweens.add({
      targets: toast,
      alpha: 0,
      y: toast.y - 30,
      duration: duration,
      ease: "Power2",
      onComplete: () => toast.destroy(),
    });

    return toast;
  }

  /**
   * Show a floating text message: no card chrome — a large, crisp Outfit label
   * with a short accent rule above it. It rises in quickly, holds for
   * `duration`, then fades up and destroys itself.
   *
   * The returned container is self-managed; keep a reference only if you need
   * to replace or cancel it early.
   */
  static showFloatingMessage(
    scene: Phaser.Scene,
    message: string,
    x: number,
    y: number,
    options?: {
      accent?: number;
      fontSize?: string;
      maxWidth?: number;
      /** How long the message stays fully visible, in ms. */
      duration?: number;
      depth?: number;
    },
  ): Phaser.GameObjects.Container {
    const accent = options?.accent ?? COLORS.SUCCESS;
    const duration = options?.duration ?? 5000;
    const maxWidth = options?.maxWidth ?? 900;
    const depth = options?.depth ?? 1000;

    const label = scene.add
      .text(0, 0, message, {
        fontSize: options?.fontSize ?? "34px",
        fontFamily: FONT_FAMILIES.heading,
        fontStyle: "bold",
        color: "#ffffff",
        align: "center",
        wordWrap: { width: maxWidth },
      })
      .setOrigin(0.5)
      // Crisp dark outline instead of a blur, so white type stays legible
      // over cards and felt without softening the glyphs.
      .setStroke("#000000", 3);

    const ruleWidth = 40;
    const ruleHeight = 3;
    const ruleGap = 12;
    const contentHeight = ruleHeight + ruleGap + label.height;
    const top = -contentHeight / 2;
    const ruleY = top + ruleHeight / 2;

    const ruleGlow = scene.add.rectangle(
      0,
      ruleY,
      ruleWidth + 26,
      10,
      accent,
      0.14,
    );
    const rule = scene.add.rectangle(
      0,
      ruleY,
      ruleWidth,
      ruleHeight,
      accent,
      1,
    );

    label.setY(top + ruleHeight + ruleGap + label.height / 2);

    const container = scene.add
      .container(x, y, [ruleGlow, rule, label])
      .setDepth(depth)
      .setAlpha(0)
      .setScale(0.98)
      .setY(y + 12);

    scene.tweens.add({
      targets: container,
      alpha: 1,
      scaleX: 1,
      scaleY: 1,
      y,
      duration: 240,
      ease: "Cubic.easeOut",
    });

    scene.time.delayedCall(240 + duration, () => {
      if (!container.active) return;
      scene.tweens.add({
        targets: container,
        alpha: 0,
        y: y - 26,
        duration: 380,
        ease: "Cubic.easeIn",
        onComplete: () => container.destroy(),
      });
    });

    return container;
  }

  /**
   * Create a modal dialog
   */
  static createModal(
    scene: Phaser.Scene,
    title: string,
    message: string,
    buttons: Array<{ text: string; callback: () => void; color?: number }>,
  ): Phaser.GameObjects.Container {
    const { width, height } = scene.scale;
    const container = scene.add.container(0, 0).setDepth(2000);

    // Overlay
    const overlay = scene.add.rectangle(
      width / 2,
      height / 2,
      width,
      height,
      0x000000,
      0.8,
    );
    overlay.setInteractive();

    // Modal background
    const modalWidth = Math.min(600, width * 0.9);

    // Title
    const titleText = scene.add
      .text(width / 2, 0, title, {
        fontSize: "36px",
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        fontStyle: "bold",
        align: "center",
        wordWrap: { width: modalWidth - 48 },
      })
      .setOrigin(0.5);

    // Message
    const messageText = scene.add
      .text(width / 2, 0, message, {
        fontSize: "24px",
        fontFamily: FONT_FAMILIES.data,
        color: "#c7ccd6",
        align: "center",
        wordWrap: { width: modalWidth - 48 },
      })
      .setOrigin(0.5);

    const modalHeight = Math.min(
      height * 0.85,
      Math.max(400, titleText.height + messageText.height + 200),
    );
    const modalTop = height / 2 - modalHeight / 2;
    const modalBottom = height / 2 + modalHeight / 2;

    const modal = scene.add.rectangle(
      width / 2,
      height / 2,
      modalWidth,
      modalHeight,
      0x1a1a1a,
    );
    modal.setStrokeStyle(3, COLORS.PRIMARY);

    titleText.y = modalTop + 54;
    const titleBottom = modalTop + 54 + titleText.height / 2;
    const buttonBandTop = modalBottom - 98;
    messageText.y = (titleBottom + buttonBandTop) / 2;

    container.add([overlay, modal, titleText, messageText]);

    // Buttons
    const buttonY = modalBottom - 58;
    const btnWidth = Math.min(
      200,
      Math.floor((modalWidth - 60) / Math.max(1, buttons.length)) - 16,
    );
    const btnStep = btnWidth + 28;

    buttons.forEach((btn, index) => {
      const x = width / 2 + (index - (buttons.length - 1) / 2) * btnStep;
      const button = this.createButton(
        scene,
        x,
        buttonY,
        btn.text,
        btn.color || COLORS.PRIMARY,
        btnWidth,
        60,
      );

      button.on("pointerup", () => {
        // Tear the modal down before the action: actions usually stop the
        // scene, and the scene shutdown destroys this container. Running the
        // callback first meant the handler then called destroy() on an object
        // the scene had already torn down (or skipped it entirely when the
        // async action rejected), leaving a dead screen behind the dialog.
        container.destroy();
        try {
          void Promise.resolve(btn.callback()).catch((err) =>
            console.error("Modal action failed", err),
          );
        } catch (err) {
          console.error("Modal action failed", err);
        }
      });

      container.add(button);
    });

    return container;
  }

  /**
   * Create a loading spinner
   */
  static createLoadingSpinner(
    scene: Phaser.Scene,
    x: number,
    y: number,
    size: number = 50,
  ): Phaser.GameObjects.Container {
    const container = scene.add.container(x, y);

    // Create circle segments
    const segments = 8;
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const x = Math.cos(angle) * size;
      const y = Math.sin(angle) * size;

      const segment = scene.add.circle(x, y, 4, 0xffffff, 1 - i / segments);
      container.add(segment);
    }

    // Rotate animation
    scene.tweens.add({
      targets: container,
      angle: 360,
      duration: 100,
      repeat: -1,
      ease: "Linear",
    });

    return container;
  }

  /**
   * Create a progress bar
   */
  static createProgressBar(
    scene: Phaser.Scene,
    x: number,
    y: number,
    width: number,
    height: number,
    fillColor: number = COLORS.SUCCESS,
  ): {
    container: Phaser.GameObjects.Container;
    setProgress: (value: number) => void;
  } {
    const container = scene.add.container(x, y);

    // Background
    const bg = scene.add.rectangle(0, 0, width, height, 0x333333);
    bg.setStrokeStyle(2, 0x666666);

    // Fill
    const fill = scene.add.rectangle(-width / 2, 0, 0, height, fillColor);
    fill.setOrigin(0, 0.5);

    container.add([bg, fill]);

    const setProgress = (value: number) => {
      value = Phaser.Math.Clamp(value, 0, 1);
      scene.tweens.add({
        targets: fill,
        width: width * value,
        duration: 200,
        ease: "Power2",
      });
    };

    return { container, setProgress };
  }

  /**
   * Create a player info card
   */
  static createPlayerCard(
    scene: Phaser.Scene,
    x: number,
    y: number,
    playerName: string,
    isActive: boolean = false,
    cardCount: number = 0,
    score: number = 0,
  ): UIPlayerCardContainer {
    const container = scene.add.container(x, y);

    const width = 250;
    const height = 100;

    // Background
    const bg = scene.add.rectangle(0, 0, width, height, 0x1a1a1a, 0.9);
    bg.setStrokeStyle(3, isActive ? COLORS.SUCCESS : 0x333333);

    // Name
    const nameText = scene.add
      .text(-width / 2 + 10, -height / 2 + 15, playerName, {
        fontSize: "24px",
        fontFamily: FONT_FAMILIES.heading,
        color: isActive ? hex(COLORS.SUCCESS) : "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0);

    // Card count
    const cardText = scene.add
      .text(-width / 2 + 10, 0, `🃏 ${cardCount} karata`, {
        fontSize: "18px",
        fontFamily: FONT_FAMILIES.data,
        color: "#c7ccd6",
      })
      .setOrigin(0);

    // Score
    const scoreText = scene.add
      .text(-width / 2 + 10, height / 2 - 15, `Poeni: ${score}`, {
        fontSize: "18px",
        fontFamily: FONT_FAMILIES.data,
        color: score >= 0 ? hex(COLORS.SUCCESS) : hex(COLORS.ERROR),
      })
      .setOrigin(0, 1);

    container.add([bg, nameText, cardText, scoreText]);

    // Attach the update surface with a precise type so callers don't cast.
    return Object.assign(container, {
      updateInfo: (
        name: string,
        active: boolean,
        cards: number,
        scr: number,
      ) => {
        nameText.setText(name);
        nameText.setColor(active ? hex(COLORS.SUCCESS) : "#ffffff");
        cardText.setText(`🃏 ${cards} karata`);
        scoreText.setText(`Poeni: ${scr}`);
        scoreText.setColor(scr >= 0 ? hex(COLORS.SUCCESS) : hex(COLORS.ERROR));
        bg.setStrokeStyle(3, active ? COLORS.SUCCESS : 0x333333);
      },
    });
  }

  /**
   * Shake effect for errors
   */
  static shake(scene: Phaser.Scene, target: TweenTarget): void {
    scene.tweens.add({
      targets: target,
      x: target.x + 10,
      duration: 50,
      yoyo: true,
      repeat: 3,
      ease: "Power2",
    });
  }

  /**
   * Pulse effect for emphasis
   */
  static pulse(
    scene: Phaser.Scene,
    target: Phaser.GameObjects.GameObject,
    scale: number = 1.1,
  ): void {
    scene.tweens.add({
      targets: target,
      scaleX: scale,
      scaleY: scale,
      duration: 300,
      yoyo: true,
      ease: "Sine.easeInOut",
    });
  }

  /**
   * Fade in animation
   */
  static fadeIn(
    scene: Phaser.Scene,
    target: TweenTarget,
    duration: number = 500,
  ): void {
    target.alpha = 0;
    scene.tweens.add({
      targets: target,
      alpha: 1,
      duration,
      ease: "Power2",
    });
  }

  /**
   * Fade out animation
   */
  static fadeOut(
    scene: Phaser.Scene,
    target: Phaser.GameObjects.GameObject,
    duration: number = 500,
    destroy: boolean = true,
  ): void {
    scene.tweens.add({
      targets: target,
      alpha: 0,
      duration,
      ease: "Power2",
      onComplete: () => {
        if (destroy) {
          target.destroy();
        }
      },
    });
  }

  /**
   * Slide in from side
   */
  static slideIn(
    scene: Phaser.Scene,
    target: TweenTarget,
    from: "left" | "right" | "top" | "bottom",
    duration: number = 500,
  ): void {
    const startPos: { x?: number; y?: number } = {};
    const endPos: { x?: number; y?: number } = {};

    switch (from) {
      case "left":
        startPos.x = -target.x - 100;
        endPos.x = target.x;
        break;
      case "right":
        startPos.x = scene.scale.width + 100;
        endPos.x = target.x;
        break;
      case "top":
        startPos.y = -target.y - 100;
        endPos.y = target.y;
        break;
      case "bottom":
        startPos.y = scene.scale.height + 100;
        endPos.y = target.y;
        break;
    }

    Object.assign(target, startPos);
    scene.tweens.add({
      targets: target,
      ...endPos,
      duration,
      ease: "Back.easeOut",
    });
  }
}
