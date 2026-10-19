// client/lib/menu-creatures-2d.ts
//
// The menu's face (eyes), its companion, the gaze wisp and the theme crest —
// drawn on the menu's 2D canvas instead of by Phaser.
//
// These were the last menu visuals that needed the engine (besides the theme
// popup), so moving them here takes Phaser off the menu's visual path entirely.
//
// The animation is a straight port of the old menu scene logic — the same gaze
// rule, saccade easing, idle bob, mood dials and intro fade — so it moves
// exactly as before.
import { drawCrest } from "./crest";
import { createEyes, eyesHalfHeight, type Eye2D } from "./eye-2d";
import { EYE_STYLES, pickRandomStyle } from "./eyes";
import { createFamiliar, type Familiar2D } from "./familiar-2d";
import type { FamiliarMood } from "./familiar";
import { LayoutManager, type LayoutMetrics } from "./layout-manager";
import { getActiveEyeId, getActivePalette } from "./palette";
import { createPen, paintPen, type Pt, type RecordingPen } from "./pen";
import { themeIdentity } from "./theme-identity";
import { isModuleEnabled } from "./theme-modules";

/** The game is authored at a fixed design size; `k` maps it to CSS px. */
const DESIGN_W = 1920;
const DESIGN_H = 1080;
const EYE_RADIUS = 43;
const LID_COLOR = 0x151a2b;
/** How long the old canvas menu took to fade the face in. */
const INTRO_MS = 500;

export interface MenuCreatures {
  /** Recompute positions for a viewport, in CSS px. */
  resize(width: number, height: number): void;
  /**
   * Advance the simulation. `time` is the rAF clock (`performance.now()`
   * compatible); `pointer` is in CSS px.
   */
  update(time: number, delta: number, pointer: Pt): void;
  /** Paint onto the menu canvas, in CSS px. */
  paint(ctx: CanvasRenderingContext2D, time: number): void;
  /** Rebuild after a palette or module change. */
  refresh(): void;
  setMood(mood: FamiliarMood): void;
  /** Whether the theme panel is open (drives the companion's mood). */
  setThemeOpen(open: boolean): void;
  /** Face centre in CSS px, from the HTML layout. */
  setAnchor(anchor: Pt | null): void;
  destroy(): void;
}

/** `Back.easeOut`, which the canvas menu used for the face's entrance. */
function backOut(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}

export function createMenuCreatures(): MenuCreatures {
  const layout = new LayoutManager(DESIGN_W, DESIGN_H);

  let metrics: LayoutMetrics = layout.getMetrics();
  let viewport = { width: window.innerWidth, height: window.innerHeight };
  /** Design px -> CSS px, from the game canvas's ENVELOP fit. */
  let k = 1;
  /** Design origin in CSS px: ENVELOP centres a possibly-cropped canvas. */
  let offsetX = 0;
  let offsetY = 0;
  let anchor: Pt | null = null;

  let crest: RecordingPen = createPen();
  let orb: RecordingPen = createPen();
  let eyes: Eye2D[] = [];
  let eyeHalf = EYE_RADIUS;
  let pet: Familiar2D | null = null;

  // Gaze wisp — a drifting stand-in for the cursor when it is still.
  const orbPos: Pt = { x: 0, y: 0 };
  const orbAnchor: Pt = { x: 0, y: 0 };
  const orbOffset: Pt = { x: 0, y: 0 };
  const orbTarget: Pt = { x: 0, y: 0 };
  let orbNextAt = 0;

  let mood: FamiliarMood = "idle";
  let themeOpen = false;
  const pointer: Pt = { x: 0, y: 0 };
  let lastMoveAt = Number.NEGATIVE_INFINITY;
  const created = performance.now();

  const reducedMotion = (): boolean =>
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Cursor while it moves, otherwise the drifting wisp (same 1.5s rule). */
  function gazeTarget(): Pt {
    return performance.now() - lastMoveAt >= 1500 ? orbPos : pointer;
  }

  /** Design-space point -> CSS px (ENVELOP scale plus centring offset). */
  const toCss = (x: number, y: number): Pt => ({
    x: offsetX + x * k,
    y: offsetY + y * k,
  });

  function buildTheme(): void {
    const p = getActivePalette();

    crest = createPen();
    if (isModuleEnabled("crest")) {
      drawCrest(crest, themeIdentity(p.id).crest, 460, {
        primary: p.primary,
        gold: p.gold,
      });
    }

    // The wisp: six fading halo rings, a bright core and a highlight.
    orb = createPen();
    if (isModuleEnabled("familiar")) {
      const accent = p.primary;
      for (let i = 6; i >= 1; i--) {
        orb.fillStyle(accent, 0.045 * i);
        orb.fillCircle(0, 0, 3 + i * 3);
      }
      orb.fillStyle(accent, 1);
      orb.fillCircle(0, 0, 5.5);
      orb.fillStyle(0xffffff, 0.85);
      orb.fillCircle(-1.6, -1.6, 2);
    }

    eyes = isModuleEnabled("eyes")
      ? createEyes({
          // The palette pairs each theme with an eye style. Falling back to a
          // random one only happens if that pairing is missing.
          style:
            EYE_STYLES.find((s) => s.id === getActiveEyeId()) ??
            pickRandomStyle(),
          radius: EYE_RADIUS,
          lidColor: LID_COLOR,
          target: gazeTarget,
        })
      : [];
    eyeHalf = eyes.length ? eyesHalfHeight(eyes, EYE_RADIUS) : 0;

    pet = isModuleEnabled("familiar")
      ? createFamiliar({
          species: themeIdentity(p.id).familiar,
          radius: 26,
          target: gazeTarget,
        })
      : null;
    pet?.setMood(mood);
  }

  function faceCentre(): Pt {
    return anchor ?? toCss(metrics.safeZone.centerX, metrics.safeZone.centerY);
  }

  function scaleFactor(): number {
    return metrics.uiScale * k;
  }

  function orbAnchorFor(face: Pt, halfCss: number): Pt {
    return { x: face.x, y: face.y - halfCss * 0.3 };
  }

  function petPosition(face: Pt, halfCss: number): Pt {
    return {
      x: face.x - metrics.safeZone.width * 0.3 * k,
      y: face.y + halfCss * 0.25,
    };
  }

  function applyLayout(): void {
    // Phaser's ENVELOP scale: the larger of the two ratios, so one axis is
    // cropped and the canvas is centred on the other. Recomputing it here keeps
    // design-space positions (the crest, the safe zone) where the engine would
    // have drawn them.
    k = Math.max(viewport.width / DESIGN_W, viewport.height / DESIGN_H);
    offsetX = (viewport.width - DESIGN_W * k) / 2;
    offsetY = (viewport.height - DESIGN_H * k) / 2;
    metrics = layout.getMetrics();

    const face = faceCentre();
    const halfCss = eyeHalf * scaleFactor();
    const a = orbAnchorFor(face, halfCss);
    orbAnchor.x = a.x;
    orbAnchor.y = a.y;
    orbPos.x = a.x;
    orbPos.y = a.y;
    orbNextAt = 0;
  }

  buildTheme();
  applyLayout();

  return {
    resize(width: number, height: number): void {
      viewport = { width: Math.max(1, width), height: Math.max(1, height) };
      applyLayout();
    },

    setAnchor(next: Pt | null): void {
      anchor = next;
      applyLayout();
    },

    refresh(): void {
      buildTheme();
      applyLayout();
    },

    setMood(next: FamiliarMood): void {
      mood = next;
      pet?.setMood(next);
    },

    /** The theme panel is open: the companion perks up, as it always has. */
    setThemeOpen(open: boolean): void {
      themeOpen = open;
    },

    update(time: number, delta: number, nextPointer: Pt): void {
      // `nextPointer` is the backdrop's live pointer object, not a copy. Holding
      // a reference to it would make the comparison below read the same object
      // twice — always "unchanged" — so the gaze would never leave the wisp.
      if (
        Math.abs(nextPointer.x - pointer.x) > 0.5 ||
        Math.abs(nextPointer.y - pointer.y) > 0.5
      ) {
        lastMoveAt = time;
      }
      pointer.x = nextPointer.x;
      pointer.y = nextPointer.y;

      // Mood lives here now that the panel is DOM: nobody else has to drive it.
      const mood: FamiliarMood = themeOpen
        ? "happy"
        : time - lastMoveAt < 1200
          ? "curious"
          : "idle";
      pet?.setMood(mood);

      const face = faceCentre();
      const scale = scaleFactor();
      const halfCss = eyeHalf * scale;

      // --- the wisp darts to a fresh spot, then eases there like a saccade ---
      if (time >= orbNextAt) {
        const r = 12 + Math.random() * 34;
        const a = Math.random() * Math.PI * 2;
        orbTarget.x = Math.cos(a) * r;
        orbTarget.y = Math.sin(a) * r * 0.7;
        orbNextAt = time + 1500 + Math.random() * 2300;
      }
      const dt = Math.min(delta, 33) / 1000;
      const ease = Math.min(1, 9 * dt);
      orbOffset.x += (orbTarget.x - orbOffset.x) * ease;
      orbOffset.y += (orbTarget.y - orbOffset.y) * ease;
      const bob = Math.sin(time / 900) * 3;
      orbPos.x = orbAnchor.x + orbOffset.x;
      orbPos.y = orbAnchor.y + orbOffset.y + bob;

      for (const eye of eyes) {
        eye.tick(time, delta, face.x + eye.offsetX * scale, face.y);
      }

      if (pet) {
        const p = petPosition(face, halfCss);
        pet.tick(time, delta, p.x, p.y);
      }
    },

    paint(ctx: CanvasRenderingContext2D, time: number): void {
      const face = faceCentre();
      const scale = scaleFactor();
      const halfCss = eyeHalf * scale;
      const { safeZone } = metrics;

      const intro = reducedMotion()
        ? 1
        : Math.min(
            1,
            Math.max(0, backOut(Math.min(1, (time - created) / INTRO_MS))),
          );
      if (intro <= 0) return;

      ctx.save();
      // One group fade: `paintPen` multiplies by the inherited alpha.
      ctx.globalAlpha = intro;

      // Crest: a faint, oversized emblem behind the face.
      if (isModuleEnabled("crest")) {
        const crestAt = toCss(
          safeZone.centerX,
          safeZone.top + safeZone.height * 0.34,
        );
        paintPen(ctx, crest.commands, {
          x: crestAt.x,
          y: crestAt.y,
          scale: k,
          alpha: 0.06,
        });
      }

      // Wisp: the old 2000ms yoyo tween, i.e. a 4s full cycle.
      if (orb.commands.length > 0) {
        const wave = 0.5 - 0.5 * Math.cos(((time / 1000) * (Math.PI * 2)) / 4);
        paintPen(ctx, orb.commands, {
          x: orbPos.x,
          y: orbPos.y,
          scale,
          alpha: 0.7 + 0.3 * wave,
        });
      }

      // Companion sits behind the eyes (old depth -4 vs the eyes' 0).
      if (pet) {
        pet.draw(
          ctx,
          petPosition(face, halfCss).x,
          petPosition(face, halfCss).y,
          scale,
        );
      }

      for (const eye of eyes) {
        eye.draw(ctx, face.x + eye.offsetX * scale, face.y, scale);
      }

      ctx.restore();
    },

    destroy(): void {
      eyes = [];
      pet = null;
    },
  };
}

let singleton: MenuCreatures | null = null;

/**
 * The one creature layer for the session.
 *
 * Both `main.ts` (which attaches it to the menu canvas at boot) and `MenuScene`
 * (which re-attaches it after a transition and drives the mood) need it, and
 * neither should own a second copy: two instances would draw the face twice.
 */
export function getMenuCreatures(): MenuCreatures {
  singleton ??= createMenuCreatures();
  return singleton;
}
