// client/lib/eyes.ts
// 24 mouse-tracking eye styles (no textures, no masks — only pen primitives).
// Styles may also declare transform-only `spin` (deg/s) and `pulse` (sine-driven
// scale/alpha) animation on the pupil — no per-frame redraw, so it stays cheap.
//
// This module holds the art only. The runtime that animates it lives in
// `eye-2d.ts`, and draws through `pen.ts`, so the same styles can be painted by
// Phaser or by a plain 2D canvas.
//
//   const eyes = createEyes({ style: "heart" });   // see eye-2d.ts
import type { Pen, Pt } from "./pen";
import { degToRad } from "./pen";

type G = Pen;
export type { Pt };
type Shape = "circle" | "rect" | "rrect" | "hex";

export interface EyeStyle {
  id: string;
  name: string;
  shape: Shape;
  corner?: number; // rrect corner radius as fraction of r
  pair?: boolean; // false = single eye (cyclops)
  scale?: number; // eye size multiplier
  pw: number; // pupil half-width as fraction of r (used to keep pupil inside)
  ph?: number; // pupil half-height (defaults to pw)
  room?: number; // how much of the free space the pupil may use (default .85)
  bounce?: boolean; // springy, overshooting pupil
  /** Pupil rotation in degrees/second (transform only — no redraw). */
  spin?: number;
  /**
   * Pupil breathing, driven by a sine wave (transform only — no redraw):
   * `scale` is the fractional swing, `alpha` the minimum opacity (1 = none),
   * `speed` the frequency in Hz (default 1).
   */
  pulse?: { scale?: number; alpha?: number; speed?: number };
  lid?: "angry" | "sleepy"; // static eyelid
  rim?: { color: number; glow?: boolean };
  /** Representative hue — used to tint the shared game background. */
  accent: number;
  socket: (g: G, r: number, st: EyeStyle) => void;
  pupil: (g: G, r: number) => void;
}

/* ---------- geometry helpers ---------- */
function outline(st: EyeStyle, r: number, s = 1): Pt[] {
  const R = r * s,
    P: Pt[] = [];
  if (st.shape === "hex")
    return [
      [-0.5, -0.9],
      [0.5, -0.9],
      [1, 0],
      [0.5, 0.9],
      [-0.5, 0.9],
      [-1, 0],
    ].map(([x, y]) => ({ x: x * R, y: y * R }));
  if (st.shape === "rect")
    return [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([x, y]) => ({ x: x * R, y: y * R }));
  if (st.shape === "rrect") {
    const c = (st.corner ?? 0.5) * R;
    for (let i = 0; i < 4; i++) {
      const cx = (i < 2 ? 1 : -1) * (R - c),
        cy = (i === 0 || i === 3 ? -1 : 1) * (R - c);
      for (let j = 0; j <= 6; j++) {
        const a = degToRad(-90 + 90 * i + (90 * j) / 6);
        P.push({ x: cx + Math.cos(a) * c, y: cy + Math.sin(a) * c });
      }
    }
    return P;
  }
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    P.push({ x: Math.cos(a) * R, y: Math.sin(a) * R });
  }
  return P;
}

/** Keep the part of polygon p where nx*x + ny*y <= d (Sutherland-Hodgman, one plane). */
function clip(p: Pt[], nx: number, ny: number, d: number): Pt[] {
  const out: Pt[] = [],
    f = (q: Pt) => nx * q.x + ny * q.y - d;
  for (let i = 0; i < p.length; i++) {
    const a = p[i],
      b = p[(i + 1) % p.length],
      fa = f(a),
      fb = f(b);
    if (fa <= 0) out.push(a);
    if ((fa < 0 && fb > 0) || (fa > 0 && fb < 0)) {
      const t = fa / (fa - fb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

const mix = (a: number, b: number, t: number) => {
  const c = (s: number) =>
    Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * t);
  return (c(16) << 16) | (c(8) << 8) | c(0);
};
const grad = (cols: number[], t: number) => {
  const p = t * (cols.length - 1),
    i = Math.min(Math.floor(p), cols.length - 2);
  return mix(cols[i], cols[i + 1], p - i);
};

function fillShape(g: G, st: EyeStyle, r: number, s = 1) {
  if (st.shape === "circle") g.fillCircle(0, 0, r * s);
  else g.fillPoints(outline(st, r, s), true);
}
function strokeShape(g: G, st: EyeStyle, r: number) {
  if (st.shape === "circle") g.strokeCircle(0, 0, r);
  else g.strokePoints(outline(st, r), true, true);
}
/** Radial gradient: cols go from outer edge to centre. */
function radial(g: G, st: EyeStyle, r: number, cols: number[], steps = 12) {
  for (let i = 0; i < steps; i++) {
    g.fillStyle(grad(cols, i / (steps - 1)), 1);
    fillShape(g, st, r, 1 - i / steps);
  }
}
const circ = (g: G, r: number, col: number, f: number, a = 1) => {
  g.fillStyle(col, a);
  g.fillCircle(0, 0, r * f);
};
const ell = (g: G, r: number, col: number, fx: number, fy: number, a = 1) => {
  g.fillStyle(col, a);
  g.fillEllipse(0, 0, fx * r * 2, fy * r * 2);
};
const poly = (
  g: G,
  r: number,
  col: number,
  pts: number[][],
  f: number,
  a = 1,
) => {
  g.fillStyle(col, a);
  g.fillPoints(
    pts.map(([x, y]) => ({ x: x * f * r, y: y * f * r })),
    true,
  );
};
function scanlines(g: G, r: number, col: number) {
  const h = r * 0.07;
  for (let y = -r; y < r; y += h * 2) {
    const yy = Math.abs(y + h / 2),
      w = Math.sqrt(Math.max(0, r * r - yy * yy));
    g.fillStyle(col, 1);
    g.fillRect(-w, y, w * 2, h);
  }
}
const norm = (a: number[][], cx: number, cy: number, s: number) =>
  a.map(([x, y]) => [(x - cx) / s, (y - cy) / s]);
const STAR = norm(
  [
    [50, 0],
    [61, 35],
    [98, 35],
    [68, 57],
    [79, 91],
    [50, 70],
    [21, 91],
    [32, 57],
    [2, 35],
    [39, 35],
  ],
  50,
  50,
  50,
);
const HEART = norm(
  [
    [50, 100],
    [0, 40],
    [5, 15],
    [25, 0],
    [50, 20],
    [75, 0],
    [95, 15],
    [100, 40],
  ],
  50,
  50,
  50,
);

/* ---------- the 24 styles ---------- */
export const EYE_STYLES: EyeStyle[] = [
  {
    id: "cyber",
    name: "Sajber crvena",
    accent: 0xff0055,
    shape: "circle",
    pw: 0.35,
    rim: { color: 0x00f3ff, glow: true },
    socket: (g, r, s) => {
      radial(g, s, r, [0x05070c, 0x111625]);
      g.lineStyle(1, 0x00f3ff, 0.3);
      g.strokeCircle(0, 0, r * 0.8);
    },
    pupil: (g, r) => {
      circ(g, r, 0xff0055, 0.62, 0.15);
      circ(g, r, 0xff0055, 0.5, 0.3);
      circ(g, r, 0xff0055, 0.35);
      circ(g, r, 0xffffff, 0.1);
    },
  },

  {
    id: "classic",
    name: "Klasična plava",
    accent: 0x2a7fff,
    shape: "circle",
    pw: 0.44,
    rim: { color: 0xccccdd },
    socket: (g, r, s) => {
      g.fillStyle(0xffffff);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      circ(g, r, 0x0a3a8a, 0.44);
      circ(g, r, 0x2a7fff, 0.3);
      circ(g, r, 0x000000, 0.27);
    },
  },

  {
    id: "alien",
    name: "Vanzemaljac",
    accent: 0x33ff66,
    shape: "circle",
    pw: 0.24,
    ph: 0.54,
    rim: { color: 0x006633 },
    socket: (g, r, s) => radial(g, s, r, [0x00aa33, 0x77ff77]),
    pupil: (g, r) => ell(g, r, 0x000000, 0.24, 0.54),
  },

  {
    id: "cat",
    name: "Mačje zenice",
    accent: 0xffcc33,
    shape: "circle",
    pw: 0.12,
    ph: 0.8,
    rim: { color: 0x7a5200 },
    socket: (g, r, s) => radial(g, s, r, [0xe0a800, 0xffe44d]),
    pupil: (g, r) => ell(g, r, 0x000000, 0.12, 0.8),
  },

  {
    id: "pixel",
    name: "Piksel",
    accent: 0xdfe7f5,
    shape: "rect",
    scale: 0.93,
    pw: 0.33,
    room: 0.8,
    rim: { color: 0x000000 },
    socket: (g, r, s) => {
      g.fillStyle(0xffffff);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      g.fillStyle(0x000000);
      g.fillRect(-0.33 * r, -0.33 * r, 0.66 * r, 0.66 * r);
    },
  },

  {
    id: "angry",
    name: "Ljutito",
    accent: 0xcc2222,
    shape: "circle",
    pw: 0.4,
    lid: "angry",
    rim: { color: 0x222222 },
    socket: (g, r, s) => {
      g.fillStyle(0xffffff);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      circ(g, r, 0x660000, 0.4);
      circ(g, r, 0xcc2222, 0.3);
      circ(g, r, 0x000000, 0.24);
    },
  },

  {
    id: "sleepy",
    name: "Pospano",
    accent: 0x2a9d6a,
    shape: "circle",
    pw: 0.4,
    lid: "sleepy",
    rim: { color: 0x222222 },
    socket: (g, r, s) => {
      g.fillStyle(0xffffff);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      circ(g, r, 0x0a4a30, 0.4);
      circ(g, r, 0x2a9d6a, 0.3);
      circ(g, r, 0x000000, 0.24);
    },
  },

  {
    id: "radar",
    name: "Radar",
    accent: 0x00ff66,
    pulse: { scale: 0.08, speed: 1.2 },
    shape: "circle",
    pw: 0.17,
    rim: { color: 0x00ff66, glow: true },
    socket: (g, r, s) => {
      g.fillStyle(0x002211);
      fillShape(g, s, r);
      g.lineStyle(1, 0x00ff66, 0.5);
      for (let f = 0.85; f > 0.2; f -= 0.15) g.strokeCircle(0, 0, r * f);
    },
    pupil: (g, r) => {
      circ(g, r, 0x00ff66, 0.35, 0.2);
      circ(g, r, 0x00ff66, 0.17);
    },
  },

  {
    id: "hypno",
    name: "Hipno",
    accent: 0x9a7bff,
    pulse: { scale: 0.1, speed: 0.55 },
    shape: "circle",
    pw: 0.65,
    rim: { color: 0x222222 },
    socket: (g, r, s) => {
      g.fillStyle(0xffffff);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      for (let i = 7; i >= 1; i--)
        circ(g, r, i % 2 ? 0x000000 : 0xffffff, (i / 7) * 0.65);
    },
  },

  {
    id: "cyclops",
    name: "Kiklop",
    accent: 0xff2222,
    pulse: { scale: 0.08, speed: 0.9 },
    shape: "circle",
    pair: false,
    scale: 1.3,
    pw: 0.5,
    rim: { color: 0xff2222, glow: true },
    socket: (g, r, s) => radial(g, s, r, [0x110000, 0x330000]),
    pupil: (g, r) => {
      circ(g, r, 0xff2222, 0.62, 0.2);
      circ(g, r, 0x990000, 0.5);
      circ(g, r, 0xff3333, 0.4);
      circ(g, r, 0xffffff, 0.08);
    },
  },

  {
    id: "googly",
    name: "Razrogačene oči",
    accent: 0xdfe7f5,
    shape: "circle",
    pw: 0.53,
    bounce: true,
    rim: { color: 0x222222 },
    socket: (g, r, s) => {
      g.fillStyle(0xffffff);
      fillShape(g, s, r);
    },
    pupil: (g, r) => circ(g, r, 0x000000, 0.53),
  },

  {
    id: "heart",
    name: "Srce",
    accent: 0xff4d94,
    pulse: { scale: 0.14, speed: 1.25 },
    shape: "circle",
    pw: 0.4,
    rim: { color: 0xff4d94, glow: true },
    socket: (g, r, s) => {
      g.fillStyle(0x1a0a14);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      poly(g, r, 0xff4d94, HEART, 0.52, 0.2);
      poly(g, r, 0xff4d94, HEART, 0.42);
    },
  },

  {
    id: "star",
    name: "Zvijezda",
    accent: 0xffcc33,
    spin: 25,
    pulse: { scale: 0.08, speed: 0.8 },
    shape: "circle",
    pw: 0.5,
    rim: { color: 0xffcc33, glow: true },
    socket: (g, r, s) => {
      g.fillStyle(0x0b0b20);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      poly(g, r, 0xffcc33, STAR, 0.62, 0.2);
      poly(g, r, 0xffcc33, STAR, 0.5);
    },
  },

  {
    id: "matrix",
    name: "Matrica",
    accent: 0x00ff00,
    spin: 60,
    shape: "circle",
    pw: 0.35,
    rim: { color: 0x00ff00, glow: true },
    socket: (g, r, s) => {
      g.fillStyle(0x000000);
      fillShape(g, s, r);
      scanlines(g, r, 0x001a00);
    },
    pupil: (g, r) => {
      const d = [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ];
      poly(g, r, 0x00ff00, d, 0.45, 0.2);
      poly(g, r, 0x00ff00, d, 0.35);
    },
  },

  {
    id: "led",
    name: "LED matrica",
    accent: 0xffb300,
    shape: "circle",
    pw: 0.56,
    rim: { color: 0x4a3000 },
    socket: (g, r, s) => {
      g.fillStyle(0x000000);
      fillShape(g, s, r);
      const st = r * 0.16;
      g.fillStyle(0x4a3000);
      for (let x = -r; x <= r; x += st)
        for (let y = -r; y <= r; y += st)
          if (Math.hypot(x, y) < r * 0.93) g.fillCircle(x, y, r * 0.032);
    },
    pupil: (g, r) => {
      const st = r * 0.16,
        R = r * 0.56;
      g.fillStyle(0xffb300);
      for (let x = -R; x <= R; x += st)
        for (let y = -R; y <= R; y += st)
          if (Math.hypot(x, y) <= R) g.fillCircle(x, y, r * 0.042);
    },
  },

  {
    id: "robot",
    name: "Robotski vizir",
    accent: 0xff9800,
    shape: "rrect",
    corner: 0.55,
    pw: 0.5,
    ph: 0.28,
    rim: { color: 0xff9800, glow: true },
    socket: (g, r, s) => {
      g.fillStyle(0x111111);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      g.fillStyle(0xff9800, 0.25);
      g.fillRoundedRect(-0.6 * r, -0.38 * r, 1.2 * r, 0.76 * r, 0.25 * r);
      g.fillStyle(0xff9800);
      g.fillRoundedRect(-0.5 * r, -0.28 * r, r, 0.56 * r, 0.19 * r);
    },
  },

  {
    id: "terminator",
    name: "Terminator",
    accent: 0xff0000,
    shape: "circle",
    pw: 0.65,
    ph: 0.12,
    rim: { color: 0x880000, glow: true },
    socket: (g, r, s) => {
      g.fillStyle(0x000000);
      fillShape(g, s, r);
      scanlines(g, r, 0x220000);
    },
    pupil: (g, r) => {
      g.fillStyle(0xff0000, 0.25);
      g.fillRoundedRect(-0.75 * r, -0.22 * r, 1.5 * r, 0.44 * r, 0.22 * r);
      g.fillStyle(0xff3333);
      g.fillRoundedRect(-0.65 * r, -0.12 * r, 1.3 * r, 0.24 * r, 0.12 * r);
    },
  },

  {
    id: "cartoon",
    name: "Crtano",
    accent: 0xdfe7f5,
    shape: "circle",
    pw: 0.56,
    socket: (g, r, s) => {
      g.fillStyle(0xf5f5f5);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      circ(g, r, 0x000000, 0.56);
      g.fillStyle(0xffffff);
      g.fillCircle(-0.19 * r, -0.21 * r, 0.14 * r);
    },
  },

  {
    id: "demon",
    name: "Demon",
    accent: 0xff5500,
    pulse: { scale: 0.09, speed: 1.1 },
    shape: "circle",
    pw: 0.23,
    ph: 0.75,
    rim: { color: 0xff0000, glow: true },
    socket: (g, r, s) => radial(g, s, r, [0x110000, 0x440000]),
    pupil: (g, r) => {
      ell(g, r, 0xff5500, 0.32, 0.75, 0.3);
      ell(g, r, 0xff5500, 0.23, 0.72);
      ell(g, r, 0x000000, 0.09, 0.65);
    },
  },

  {
    id: "hex",
    name: "Heksagonalni kristal",
    accent: 0x66ccff,
    shape: "hex",
    pw: 0.35,
    room: 0.55,
    rim: { color: 0x99eeff },
    socket: (g, r, s) => {
      g.fillStyle(0x99eeff);
      fillShape(g, s, r);
    },
    pupil: (g, r) => {
      circ(g, r, 0x003366, 0.35);
      circ(g, r, 0x66ccff, 0.12);
    },
  },

  {
    id: "steam",
    name: "Steampunk",
    accent: 0xb87333,
    shape: "circle",
    pw: 0.42,
    rim: { color: 0x5a3a14 },
    socket: (g, r, s) => {
      g.fillStyle(0xb87333);
      fillShape(g, s, r);
      g.fillStyle(0xe8b86d);
      const n = 24;
      for (let i = 0; i < n; i += 2) {
        const a0 = (i / n) * Math.PI * 2,
          a1 = ((i + 1) / n) * Math.PI * 2;
        g.fillTriangle(
          0,
          0,
          Math.cos(a0) * r,
          Math.sin(a0) * r,
          Math.cos(a1) * r,
          Math.sin(a1) * r,
        );
      }
    },
    pupil: (g, r) => {
      circ(g, r, 0x000000, 0.42);
      g.lineStyle(r * 0.03, 0xccaaaa);
      g.strokeCircle(0, 0, r * 0.35);
    },
  },

  {
    id: "galaxy",
    name: "Galaksija",
    accent: 0xa855f7,
    pulse: { scale: 0.12, speed: 0.45 },
    shape: "circle",
    pw: 0.55,
    rim: { color: 0xa855f7, glow: true },
    socket: (g, r, s) => {
      radial(g, s, r, [0x05010f, 0x1b0a3a]);
      for (let i = 0; i < 10; i++) {
        const a = Math.random() * 6.283,
          d = Math.sqrt(Math.random()) * r * 0.85;
        g.fillStyle(0xffffff, 0.3 + Math.random() * 0.5);
        g.fillCircle(Math.cos(a) * d, Math.sin(a) * d, r * 0.02);
      }
    },
    pupil: (g, r) => {
      circ(g, r, 0x6d28d9, 0.55, 0.3);
      circ(g, r, 0x6d28d9, 0.45, 0.6);
      circ(g, r, 0xc084fc, 0.3);
      circ(g, r, 0xffffff, 0.07);
    },
  },

  {
    id: "eclipse",
    name: "Pomračenje",
    accent: 0xff9a1f,
    pulse: { scale: 0.1, speed: 0.7 },
    shape: "circle",
    pw: 0.56,
    rim: { color: 0xff6a00, glow: true },
    socket: (g, r, s) => radial(g, s, r, [0xff9a1f, 0xfff3b0]),
    pupil: (g, r) => {
      circ(g, r, 0xffcf6a, 0.78, 0.25);
      circ(g, r, 0xffcf6a, 0.66, 0.4);
      circ(g, r, 0x000000, 0.56);
    },
  },

  {
    id: "blood",
    name: "Krvave oči",
    accent: 0xee5555,
    shape: "circle",
    pw: 0.35,
    rim: { color: 0xaa3333 },
    socket: (g, r, s) =>
      radial(g, s, r, [0xee5555, 0xffcccc, 0xffffff, 0xffffff]),
    pupil: (g, r) => {
      circ(g, r, 0x000000, 0.35);
      circ(g, r, 0xffffff, 0.08);
    },
  },
];

export const pickRandomStyle = (): EyeStyle =>
  EYE_STYLES[Math.floor(Math.random() * EYE_STYLES.length)];

/* ---------- drawing helpers used by the runtime ---------- */
export { clip, outline, strokeShape };
