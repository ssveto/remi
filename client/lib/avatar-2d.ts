// client/lib/avatar-2d.ts
//
// The default player avatar, drawn with Canvas 2D.
//
// The menu shell renders before Phaser loads, so it cannot ask the engine for
// the `human_avatar` texture. This is a direct port of
// `lib/avatar-generator.ts` (same coordinates, same strokes) so the profile
// circle looks identical whether it is drawn by the game or by the DOM. Keep
// the two in sync if the artwork changes.

const SIZE = 220;
const CX = SIZE / 2;
const CY = SIZE / 2 - 10;
const WHITE = "#ffffff";
const OUTLINE = 2;
const BACKGROUND = "#444444";

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
  ctx.stroke();
}

function line(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

/** Paint the avatar into an existing context, `size` px square. */
export function paintHumanAvatar(
  ctx: CanvasRenderingContext2D,
  size = SIZE,
): void {
  const scale = size / SIZE;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Disc behind the line art, so the white strokes stay readable.
  ctx.fillStyle = BACKGROUND;
  ctx.beginPath();
  ctx.arc(CX, CY + 10, CX - 2, 0, Math.PI * 2);
  ctx.fill();

  // Face. The canvas generator leaves the fillStyle at BACKGROUND here, so the
  // face blends into the disc and only the white line art reads — the eyes,
  // glasses and moustache are white-on-dark. Keep that: filling the face white
  // would hide all of them.
  ctx.fillStyle = BACKGROUND;
  ctx.beginPath();
  ctx.ellipse(CX, CY - 8, 43, 40, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = OUTLINE;
  ctx.strokeStyle = WHITE;
  ctx.stroke();

  // Hairline
  ctx.lineWidth = OUTLINE;
  line(ctx, CX - 13, CY - 47, CX + 11, CY - 45);

  // Ears
  ctx.beginPath();
  ctx.arc(
    CX - 45,
    CY - 6,
    7,
    (70 * Math.PI) / 180,
    (270 * Math.PI) / 180,
    true,
  );
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(
    CX + 44,
    CY - 2,
    6,
    (-110 * Math.PI) / 180,
    (80 * Math.PI) / 180,
    true,
  );
  ctx.stroke();

  // Hair tufts
  ctx.lineWidth = 2;
  line(ctx, CX - 32, CY - 44, CX - 39, CY - 42);
  line(ctx, CX - 39, CY - 42, CX - 34, CY - 36);
  line(ctx, CX - 34, CY - 36, CX - 41, CY - 33);
  line(ctx, CX - 41, CY - 33, CX - 29, CY - 31);
  line(ctx, CX + 30, CY - 46, CX + 38, CY - 41);
  line(ctx, CX + 38, CY - 41, CX + 32, CY - 37);
  line(ctx, CX + 32, CY - 37, CX + 40, CY - 34);
  line(ctx, CX + 40, CY - 34, CX + 28, CY - 30);

  // Glasses
  ctx.lineWidth = 4;
  roundedRect(ctx, CX - 34, CY - 26, 26, 22, 6);
  roundedRect(ctx, CX + 6, CY - 22, 22, 18, 4);
  line(ctx, CX - 8, CY - 13, CX + 8, CY - 16);
  line(ctx, CX - 34, CY - 15, CX - 44, CY - 10);
  line(ctx, CX + 28, CY - 13, CX + 42, CY - 14);

  // Eyes
  ctx.fillStyle = WHITE;
  ctx.beginPath();
  ctx.ellipse(CX - 22, CY - 13, 3, 2.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(CX + 15, CY - 15, 2, 2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Nose
  ctx.beginPath();
  ctx.arc(CX - 3, CY + 1, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(CX + 3, CY + 1, 2, 0, Math.PI * 2);
  ctx.fill();

  // Mustache
  const MX = CX - 2;
  const MY = CY + 16;
  const points: Array<[number, number]> = [
    [MX - 24, MY - 1],
    [MX - 17, MY - 6],
    [MX - 8, MY - 3],
    [MX - 2, MY - 8],
    [MX + 7, MY - 2],
    [MX + 19, MY - 5],
    [MX + 25, MY + 3],
    [MX + 21, MY + 8],
    [MX + 14, MY + 2],
    [MX + 9, MY + 7],
    [MX + 3, MY + 3],
    [MX - 3, MY + 6],
    [MX - 10, MY + 2],
    [MX - 18, MY + 7],
    [MX - 22, MY + 4],
    [MX - 26, MY + 2],
  ];
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fill();

  // Shoulders
  ctx.lineWidth = OUTLINE;
  ctx.beginPath();
  ctx.arc(CX - 20, CY + 48, 10, Math.PI, (270 * Math.PI) / 180, false);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(CX + 22, CY + 50, 9, (270 * Math.PI) / 180, Math.PI * 2, false);
  ctx.stroke();

  ctx.restore();
}

let cachedUrl: string | null = null;

/**
 * The avatar as a data URL, generated once per session.
 *
 * Used as the profile image when the signed-in player has not uploaded one —
 * the same default the canvas menu used.
 */
export function humanAvatarDataUrl(size = SIZE): string {
  if (cachedUrl) return cachedUrl;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  paintHumanAvatar(ctx, size);
  cachedUrl = canvas.toDataURL("image/png");
  return cachedUrl;
}
