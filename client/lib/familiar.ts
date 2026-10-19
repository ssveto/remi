// client/lib/familiar.ts
//
// The theme's companion: a small creature that tags along on the menu. Like
// `eyes.ts` it uses no textures — only pen primitives — so it stays cheap and
// can be painted by either renderer. A familiar watches the same target the
// eyes do (so the face and its pet feel like one character), bobs, blinks, and
// can react to game/UI state through `setMood`.
//
// This module holds the art only. The runtime lives in `familiar-2d.ts`.
//
//   const pet = createFamiliar({ species: themeIdentity(p.id).familiar });
import { mix } from "./palette";
import type { Pen } from "./pen";
import type { Familiar as FamiliarSpecies } from "./theme-identity";

type G = Pen;

/** Emotional states the familiar can wear. */
export type FamiliarMood = "idle" | "curious" | "happy" | "sad";

/** How each species is drawn + where its eyes sit (fractions of R). */
export interface Species {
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

export const SPECIES: Record<FamiliarSpecies, Species> = {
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
