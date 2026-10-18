// client/lib/familiar.ts
//
// The theme's companion: a small Graphics-only creature that tags along on the
// menu. Like `eyes.ts` it uses no textures — just Graphics + transform-only
// animation — so it stays cheap. A familiar watches the same target the eyes
// do (so the face and its pet feel like one character), bobs, blinks, and can
// react to game/UI state through `setMood`.
//
//   const pet = createFamiliar(this, x, y, {
//     species: themeIdentity(p.id).familiar,
//     target: () => this.getGazeTarget(),
//   });
//   pet.setMood("happy");
import * as Phaser from "phaser";
import { getActivePalette, mix } from "./palette";
import type { Familiar as FamiliarSpecies } from "./theme-identity";

type G = Phaser.GameObjects.Graphics;
type Pt = { x: number; y: number };

/** Emotional states the familiar can wear. */
export type FamiliarMood = "idle" | "curious" | "happy" | "sad";

/** Per-mood animation dials. */
const MOODS: Record<
  FamiliarMood,
  {
    bob: number;
    speed: number;
    lean: number;
    pupil: number;
    droop: number;
    lid: number;
  }
> = {
  idle: { bob: 2.2, speed: 700, lean: 0.1, pupil: 1, droop: 0, lid: 0 },
  curious: { bob: 2.6, speed: 620, lean: 0.17, pupil: 1.4, droop: 0, lid: 0 },
  happy: { bob: 4, speed: 420, lean: 0.12, pupil: 1.1, droop: 0, lid: 0 },
  sad: { bob: 1.4, speed: 1100, lean: 0.05, pupil: 0.7, droop: 0.22, lid: 0.5 },
};

/** How each species is drawn + where its eyes sit (fractions of R). */
interface Species {
  /** Draw the body, centred on the origin, filling roughly a 2R box. */
  body: (g: G, R: number, color: number, accent: number) => void;
  /** Eye anchors as [x, y] fractions of R. */
  eyes: [number, number][];
  eyeR: number; // eye white radius as a fraction of R
  pupilR: number; // pupil radius as a fraction of R
}

const aura = (g: G, R: number, color: number): void => {
  for (let i = 5; i >= 1; i--) {
    g.fillStyle(color, 0.05 * i);
    g.fillCircle(0, 0, R * (0.55 + i * 0.16));
  }
};

const SPECIES: Record<FamiliarSpecies, Species> = {
  wisp: {
    eyes: [
      [-0.24, -0.02],
      [0.24, -0.02],
    ],
    eyeR: 0.15,
    pupilR: 0.08,
    body: (g, R, color, accent) => {
      aura(g, R, color);
      g.fillStyle(color, 0.9);
      g.fillPoints(
        [
          [0, -1],
          [0.42, -0.1],
          [0.34, 0.55],
          [0, 0.8],
          [-0.34, 0.55],
          [-0.42, -0.1],
        ].map(([x, y]) => ({ x: x * R, y: y * R })),
        true,
      );
      g.fillStyle(accent, 0.9);
      g.fillCircle(0, -R * 0.22, R * 0.3);
    },
  },
  sprite: {
    eyes: [
      [-0.28, -0.04],
      [0.28, -0.04],
    ],
    eyeR: 0.16,
    pupilR: 0.085,
    body: (g, R, color, accent) => {
      aura(g, R, color);
      // little wings
      g.fillStyle(accent, 0.55);
      g.fillTriangle(
        -R * 0.3,
        -R * 0.05,
        -R * 1.05,
        -R * 0.5,
        -R * 0.5,
        R * 0.35,
      );
      g.fillTriangle(R * 0.3, -R * 0.05, R * 1.05, -R * 0.5, R * 0.5, R * 0.35);
      // body
      g.fillStyle(color, 1);
      g.fillCircle(0, 0, R * 0.72);
      // antennae
      g.lineStyle(Math.max(1, R * 0.06), color, 0.9);
      g.beginPath();
      g.moveTo(-R * 0.2, -R * 0.6);
      g.lineTo(-R * 0.34, -R * 0.95);
      g.moveTo(R * 0.2, -R * 0.6);
      g.lineTo(R * 0.34, -R * 0.95);
      g.strokePath();
      g.fillStyle(accent, 1);
      g.fillCircle(-R * 0.34, -R * 0.98, R * 0.08);
      g.fillCircle(R * 0.34, -R * 0.98, R * 0.08);
    },
  },
  drone: {
    eyes: [
      [-0.3, -0.04],
      [0.3, -0.04],
    ],
    eyeR: 0.15,
    pupilR: 0.08,
    body: (g, R, color, accent) => {
      aura(g, R, color);
      // antenna
      g.lineStyle(Math.max(1, R * 0.06), accent, 0.9);
      g.beginPath();
      g.moveTo(0, -R * 0.55);
      g.lineTo(0, -R * 1);
      g.strokePath();
      g.fillStyle(accent, 1);
      g.fillCircle(0, -R * 1.04, R * 0.1);
      // body
      g.fillStyle(color, 1);
      g.fillRoundedRect(-R * 0.82, -R * 0.55, R * 1.64, R * 1.2, R * 0.4);
      // visor band
      g.fillStyle(mix(color, 0x000000, 0.4), 0.9);
      g.fillRoundedRect(-R * 0.6, -R * 0.28, R * 1.2, R * 0.42, R * 0.16);
    },
  },
  jelly: {
    eyes: [
      [-0.25, 0.02],
      [0.25, 0.02],
    ],
    eyeR: 0.14,
    pupilR: 0.075,
    body: (g, R, color, accent) => {
      aura(g, R, color);
      // dome
      g.fillStyle(color, 0.95);
      g.fillEllipse(0, -R * 0.2, R * 1.5, R * 1.25);
      // tentacles
      g.lineStyle(Math.max(1, R * 0.07), mix(color, accent, 0.5), 0.85);
      for (let i = -2; i <= 2; i++) {
        g.beginPath();
        g.moveTo(i * R * 0.28, R * 0.2);
        g.lineTo(i * R * 0.34, R * 0.95);
        g.strokePath();
      }
    },
  },
  ember: {
    eyes: [
      [-0.2, 0.0],
      [0.2, 0.0],
    ],
    eyeR: 0.14,
    pupilR: 0.075,
    body: (g, R, color, accent) => {
      aura(g, R * 1.1, mix(0xff8a3c, color, 0.4));
      const flame = [
        [0, -1],
        [0.32, -0.32],
        [0.52, 0.14],
        [0.4, 0.62],
        [0, 0.9],
        [-0.4, 0.62],
        [-0.52, 0.14],
        [-0.32, -0.32],
      ];
      g.fillStyle(mix(0xff6a00, color, 0.35), 1);
      g.fillPoints(
        flame.map(([x, y]) => ({ x: x * R, y: y * R })),
        true,
      );
      g.fillStyle(accent, 0.9);
      g.fillPoints(
        flame.map(([x, y]) => ({ x: x * R * 0.55, y: y * R * 0.55 })),
        true,
      );
    },
  },
  hare: {
    eyes: [
      [-0.28, -0.08],
      [0.28, -0.08],
    ],
    eyeR: 0.15,
    pupilR: 0.08,
    body: (g, R, color, accent) => {
      aura(g, R, color);
      // ears
      g.fillStyle(color, 0.95);
      g.fillEllipse(-R * 0.34, -R * 0.95, R * 0.42, R * 1.1);
      g.fillEllipse(R * 0.34, -R * 0.95, R * 0.42, R * 1.1);
      g.fillStyle(accent, 0.6);
      g.fillEllipse(-R * 0.34, -R * 0.95, R * 0.2, R * 0.8);
      g.fillEllipse(R * 0.34, -R * 0.95, R * 0.2, R * 0.8);
      // body
      g.fillStyle(color, 1);
      g.fillCircle(0, -R * 0.05, R * 0.72);
    },
  },
  bee: {
    eyes: [
      [-0.26, -0.06],
      [0.26, -0.06],
    ],
    eyeR: 0.15,
    pupilR: 0.08,
    body: (g, R, color, accent) => {
      aura(g, R, color);
      // translucent wings
      g.fillStyle(mix(0xffffff, accent, 0.2), 0.5);
      g.fillEllipse(-R * 0.62, -R * 0.4, R * 0.72, R * 1.1);
      g.fillEllipse(R * 0.62, -R * 0.4, R * 0.72, R * 1.1);
      // striped body
      g.fillStyle(color, 1);
      g.fillEllipse(0, 0, R * 1.3, R * 1.55);
      g.fillStyle(mix(color, 0x000000, 0.55), 0.9);
      for (let i = -1; i <= 1; i++) {
        g.fillEllipse(0, i * R * 0.42, R * 1.22, R * 0.2);
      }
      // antennae
      g.lineStyle(Math.max(1, R * 0.06), mix(color, 0x000000, 0.4), 0.9);
      g.beginPath();
      g.moveTo(-R * 0.16, -R * 0.7);
      g.lineTo(-R * 0.3, -R * 1.02);
      g.moveTo(R * 0.16, -R * 0.7);
      g.lineTo(R * 0.3, -R * 1.02);
      g.strokePath();
      g.fillStyle(accent, 1);
      g.fillCircle(-R * 0.3, -R * 1.06, R * 0.07);
      g.fillCircle(R * 0.3, -R * 1.06, R * 0.07);
    },
  },
};

export interface CreateFamiliarOptions {
  species?: FamiliarSpecies; // default "wisp"
  radius?: number; // half-extent of the creature in px (default 26)
  color?: number; // body colour; defaults to the active theme primary
  accent?: number; // highlight; defaults to a lightened body colour
  lidColor?: number; // blink / sleepy-lid colour
  target?: () => Pt; // what to watch (defaults to the pointer)
  mood?: FamiliarMood;
  depth?: number;
}

/** A small mouse-aware companion. Transform-only animation (no redraws). */
export class Familiar extends Phaser.GameObjects.Container {
  private art: Phaser.GameObjects.Container;
  private pupil: G;
  private lid: G;
  private readonly R: number;
  private readonly pupilR: number;
  private mood: FamiliarMood;

  private px = 0;
  private py = 0;
  private lean = 0;
  private blinkT = -1;
  private blinkAt: number;

  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    species: FamiliarSpecies,
    color: number,
    accent: number,
    R: number,
    lidColor: number,
    mood: FamiliarMood,
    private getTarget?: () => Pt,
  ) {
    super(scene, x, y);
    this.R = R;
    this.mood = mood;

    const art = SPECIES[species];
    this.pupilR = art.pupilR;

    const body = scene.add.graphics();
    art.body(body, R, color, accent);

    const eyes = scene.add.graphics();
    eyes.fillStyle(0xffffff, 1);
    for (const [fx, fy] of art.eyes)
      eyes.fillCircle(fx * R, fy * R, art.eyeR * R);

    this.pupil = scene.add.graphics();
    this.pupil.fillStyle(0x0a0a12, 1);
    for (const [fx, fy] of art.eyes)
      this.pupil.fillCircle(fx * R, fy * R, art.pupilR * R);

    this.lid = scene.add.graphics();
    this.lid.fillStyle(lidColor, 1);
    for (const [fx, fy] of art.eyes)
      this.lid.fillEllipse(
        fx * R,
        fy * R,
        art.eyeR * R * 2.3,
        art.eyeR * R * 2.3,
      );
    this.lid.setAlpha(0);

    this.art = scene.add.container(0, 0, [body, eyes, this.pupil, this.lid]);
    this.add(this.art);

    this.blinkAt = scene.time.now + Phaser.Math.Between(1200, 4200);
    scene.events.on(Phaser.Scenes.Events.UPDATE, this.tick, this);
    this.once(Phaser.GameObjects.Events.DESTROY, () =>
      scene.events.off(Phaser.Scenes.Events.UPDATE, this.tick, this),
    );
  }

  /** Switch expression (e.g. "happy" while hovering the theme button). */
  setMood(mood: FamiliarMood): this {
    this.mood = mood;
    return this;
  }

  private tick(time: number, delta: number): void {
    if (!this.active) return;
    const spec = MOODS[this.mood];
    const R = this.R;
    const dt = Math.min(delta, 33) / 1000;

    // --- watch the target, springing the pupils toward it ---
    const m = this.getWorldTransformMatrix();
    const p = this.scene.input.activePointer;
    const t = this.getTarget ? this.getTarget() : { x: p.worldX, y: p.worldY };
    const dx = t.x - m.tx;
    const dy = t.y - m.ty;
    const a = Math.atan2(dy, dx);
    const k = Math.min(Math.hypot(dx, dy) / 200, 1);
    const rx = (1 - this.pupilR * 1.6) * R * 0.32 * spec.pupil * k;
    const ry = (1 - this.pupilR * 1.6) * R * 0.32 * spec.pupil * k;
    const approach = Math.min(1, dt * 8);
    this.px += (Math.cos(a) * rx - this.px) * approach;
    this.py += (Math.sin(a) * ry - this.py) * approach;
    this.pupil.setPosition(this.px, this.py);

    // --- lean toward the target (and droop when sad) ---
    const leanTarget =
      Math.cos(a) * k * spec.lean + (this.mood === "sad" ? -0.12 : 0);
    this.lean += (leanTarget - this.lean) * Math.min(1, dt * 6);
    this.art.rotation = this.lean;

    // --- idle bob (plus a slow whole-creature sway) ---
    const bob = Math.sin((time / spec.speed) * Math.PI * 2) * spec.bob;
    this.art.y = bob + spec.droop * R * 0.4;

    // --- blinking, sharing the lid with the sleepy (sad) half-lid ---
    if (this.blinkT < 0 && time >= this.blinkAt) this.blinkT = 0;
    let blinkPr = 0;
    if (this.blinkT >= 0) {
      this.blinkT += delta;
      blinkPr =
        this.blinkT < 70 ? this.blinkT / 70 : 1 - (this.blinkT - 70) / 100;
      if (this.blinkT >= 170) {
        blinkPr = 0;
        this.blinkT = -1;
        this.blinkAt = time + Phaser.Math.Between(2400, 6000);
      }
    }
    this.lid.setAlpha(Math.max(blinkPr, spec.lid));
  }
}

/** Create a themed companion. Returns the widget (already added to the scene). */
export function createFamiliar(
  scene: Phaser.Scene,
  x: number,
  y: number,
  o: CreateFamiliarOptions = {},
): Familiar {
  const palette = getActivePalette();
  const color = o.color ?? palette.primary;
  const accent = o.accent ?? mix(color, 0xffffff, 0.45);
  const pet = new Familiar(
    scene,
    x,
    y,
    o.species ?? "wisp",
    color,
    accent,
    o.radius ?? 26,
    o.lidColor ?? 0x151a2b,
    o.mood ?? "idle",
    o.target,
  );
  scene.add.existing(pet);
  if (o.depth !== undefined) pet.setDepth(o.depth);
  return pet;
}
