export interface ProcessedAvatar {
  canvas: HTMLCanvasElement;
  blob: Blob;
  dataUrl: string;
}

export type CartoonPreset = "vivid" | "comic" | "anime" | "sticker" | "popArt";

export interface AvatarStyleOptions {
  /** Named look — sets sensible defaults for the fields below. Explicit fields still override it. */
  preset?: CartoonPreset;
  levels?: number;
  contrast?: number;
  brightness?: number;
  saturation?: number;
  /** Sobel magnitude above which a pixel starts being treated as a contour line. */
  edgeThreshold?: number;
  /** Width of the ramp from "no line" to "full line" — higher = softer, less jagged. */
  edgeSoftness?: number;
  /** Fixed outline color, e.g. [40, 35, 55]. Pass null to darken the local color instead (adaptive). */
  inkColor?: [number, number, number] | null;
  /** When inkColor is null, how much to darken the local color for the line (0 = no darkening, 1 = black). */
  inkFactor?: number;
  /** Max opacity a contour line can reach, even on the strongest edges. Keeps lines from turning into solid black blobs. */
  edgeMaxBlend?: number;
  /** Lifts the darkest posterization bin off of near-black, so shadows read as rich color instead of murk. */
  brightnessFloor?: number;
  /** Adds a white ring, soft drop shadow, and a gloss highlight for a "sticker" pop-out look. */
  sticker?: boolean;
}

const PRESETS: Record<
  CartoonPreset,
  Required<Omit<AvatarStyleOptions, "preset">>
> = {
  // Bright, saturated, thin contour lines traced from the photo — the "colorful cartoon" default.
  vivid: {
    levels: 8,
    contrast: 1.05,
    brightness: 25,
    saturation: 2.1,
    edgeThreshold: 85,
    edgeSoftness: 12,
    inkColor: null,
    inkFactor: 0.55,
    edgeMaxBlend: 0.55,
    brightnessFloor: 35,
    sticker: false,
  },
  comic: {
    levels: 6,
    contrast: 1.15,
    brightness: 18,
    saturation: 1.6,
    edgeThreshold: 60,
    edgeSoftness: 16,
    inkColor: [35, 30, 50],
    inkFactor: 0.7,
    edgeMaxBlend: 0.8,
    brightnessFloor: 20,
    sticker: false,
  },
  anime: {
    levels: 6,
    contrast: 1.05,
    brightness: 28,
    saturation: 1.9,
    edgeThreshold: 75,
    edgeSoftness: 10,
    inkColor: null,
    inkFactor: 0.5,
    edgeMaxBlend: 0.5,
    brightnessFloor: 35,
    sticker: false,
  },
  sticker: {
    levels: 8,
    contrast: 1.1,
    brightness: 22,
    saturation: 1.8,
    edgeThreshold: 70,
    edgeSoftness: 12,
    inkColor: null,
    inkFactor: 0.55,
    edgeMaxBlend: 0.55,
    brightnessFloor: 30,
    sticker: true,
  },
  popArt: {
    levels: 4,
    contrast: 1.3,
    brightness: 12,
    saturation: 2.2,
    edgeThreshold: 50,
    edgeSoftness: 8,
    inkColor: [15, 15, 20],
    inkFactor: 0.85,
    edgeMaxBlend: 0.9,
    brightnessFloor: 15,
    sticker: false,
  },
};

export async function processAvatarImage(
  file: File,
  targetSize = 256,
  strokeColor = "#00e5ff",
  strokeWidth = 8,
  styleOptions: AvatarStyleOptions = {},
): Promise<ProcessedAvatar> {
  const preset = PRESETS[styleOptions.preset ?? "vivid"];
  const opts = { ...preset, ...styleOptions };

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.src = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(img.src);

      const canvas = document.createElement("canvas");
      canvas.width = targetSize;
      canvas.height = targetSize;
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject("Nije moguće dobiti kontekst platna");

      const radius = targetSize / 2;
      const center = radius;
      const drawRadius = radius - strokeWidth;

      // Circular clip
      ctx.save();
      ctx.beginPath();
      ctx.arc(center, center, drawRadius, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();

      // Cover-fit crop
      const scale = Math.max(targetSize / img.width, targetSize / img.height);
      const x = (targetSize - img.width * scale) / 2;
      const y = (targetSize - img.height * scale) / 2;
      ctx.drawImage(img, x, y, img.width * scale, img.height * scale);
      ctx.restore();

      // Stylize: contrast + saturation + posterization + soft contour lines
      stylize(ctx, targetSize, targetSize, opts);

      // Stroke ring
      ctx.beginPath();
      ctx.arc(center, center, drawRadius, 0, Math.PI * 2);
      ctx.lineWidth = strokeWidth;
      ctx.strokeStyle = strokeColor;
      ctx.stroke();

      if (opts.sticker) {
        drawStickerFinish(ctx, center, drawRadius, strokeWidth);
      }

      canvas.toBlob(
        (blob) => {
          if (!blob) return reject("Pretvaranje u blob nije uspjelo");
          const dataUrl = canvas.toDataURL("image/webp", 0.82);
          resolve({ canvas, blob, dataUrl });
        },
        "image/webp",
        0.82,
      );
    };

    img.onerror = () => reject("Učitavanje slike nije uspjelo");
  });
}

/**
 * Draws a soft drop shadow behind the avatar circle and a small gloss
 * highlight arc over it, so the icon reads as a die-cut sticker rather
 * than a filtered photo. Purely additive — safe to skip via opts.sticker.
 */
function drawStickerFinish(
  ctx: CanvasRenderingContext2D,
  center: number,
  drawRadius: number,
  strokeWidth: number,
) {
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  ctx.shadowColor = "rgba(0, 0, 0, 0.3)";
  ctx.shadowBlur = strokeWidth * 1.5;
  ctx.shadowOffsetY = strokeWidth * 0.4;
  ctx.beginPath();
  ctx.arc(center, center, drawRadius + strokeWidth * 0.6, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(center, center, drawRadius - strokeWidth * 0.2, 0, Math.PI * 2);
  ctx.clip();
  const gloss = ctx.createRadialGradient(
    center - drawRadius * 0.5,
    center - drawRadius * 0.6,
    drawRadius * 0.1,
    center - drawRadius * 0.5,
    center - drawRadius * 0.6,
    drawRadius * 0.9,
  );
  gloss.addColorStop(0, "rgba(255,255,255,0.35)");
  gloss.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gloss;
  ctx.fillRect(0, 0, center * 2, center * 2);
  ctx.restore();
}

/** Posterizes a channel value into `levels` bins spread between `floor` and 255. */
function quantize(value: number, levels: number, floor: number): number {
  const clamped = Math.min(255, Math.max(floor, value));
  const step = (255 - floor) / (levels - 1);
  return floor + Math.round((clamped - floor) / step) * step;
}

function stylize(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: Required<Omit<AvatarStyleOptions, "preset">>,
) {
  const {
    levels,
    contrast,
    brightness,
    saturation,
    edgeThreshold,
    edgeSoftness,
    inkColor,
    inkFactor,
    edgeMaxBlend,
    brightnessFloor,
  } = opts;

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  const original = new Uint8ClampedArray(data);
  const smoothed = new Uint8ClampedArray(data.length);

  // 1. Pass 1: 3x3 Median Filter (preserves sharp edges while flattening skin/noise)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      if (original[idx + 3] === 0) continue;

      const rVals: number[] = [];
      const gVals: number[] = [];
      const bVals: number[] = [];

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nIdx = ((y + dy) * width + (x + dx)) * 4;
          rVals.push(original[nIdx]);
          gVals.push(original[nIdx + 1]);
          bVals.push(original[nIdx + 2]);
        }
      }

      rVals.sort((a, b) => a - b);
      gVals.sort((a, b) => a - b);
      bVals.sort((a, b) => a - b);

      smoothed[idx] = rVals[4];
      smoothed[idx + 1] = gVals[4];
      smoothed[idx + 2] = bVals[4];
      smoothed[idx + 3] = original[idx + 3];
    }
  }

  // 2. Pass 2: Sobel contour detection & vivid color quantization
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      if (smoothed[idx + 3] === 0) continue;

      let gx = 0,
        gy = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nIdx = ((y + dy) * width + (x + dx)) * 4;
          const lum =
            0.299 * smoothed[nIdx] +
            0.587 * smoothed[nIdx + 1] +
            0.114 * smoothed[nIdx + 2];

          const weightX =
            (dx === 0 ? 0 : dx === -1 ? -1 : 1) * (dy === 0 ? 2 : 1);
          const weightY =
            (dy === 0 ? 0 : dy === -1 ? -1 : 1) * (dx === 0 ? 2 : 1);

          gx += lum * weightX;
          gy += lum * weightY;
        }
      }

      const edge = Math.sqrt(gx * gx + gy * gy);

      let r = smoothed[idx];
      let g = smoothed[idx + 1];
      let b = smoothed[idx + 2];

      // Contrast + brightness
      r = Math.min(255, Math.max(0, 128 + (r - 128) * contrast + brightness));
      g = Math.min(255, Math.max(0, 128 + (g - 128) * contrast + brightness));
      b = Math.min(255, Math.max(0, 128 + (b - 128) * contrast + brightness));

      // Saturation boost
      const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = Math.min(255, Math.max(0, gray + saturation * (r - gray)));
      g = Math.min(255, Math.max(0, gray + saturation * (g - gray)));
      b = Math.min(255, Math.max(0, gray + saturation * (b - gray)));

      // Posterize, with a floor so shadows land on rich color instead of near-black
      r = quantize(r, levels, brightnessFloor);
      g = quantize(g, levels, brightnessFloor);
      b = quantize(b, levels, brightnessFloor);

      // Contour line: soft ramp, capped at edgeMaxBlend so it tints rather than blacks out
      const ramp = Math.min(
        1,
        Math.max(0, (edge - edgeThreshold) / edgeSoftness),
      );
      const t = ramp * edgeMaxBlend;
      if (t > 0) {
        const inkR = inkColor ? inkColor[0] : r * (1 - inkFactor);
        const inkG = inkColor ? inkColor[1] : g * (1 - inkFactor);
        const inkB = inkColor ? inkColor[2] : b * (1 - inkFactor);
        r = r + (inkR - r) * t;
        g = g + (inkG - g) * t;
        b = b + (inkB - b) * t;
      }

      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
    }
  }

  ctx.putImageData(imgData, 0, 0);
}
