/************************************************************
 * DJ DIKKAT - Festive Canvas Overlays
 * Pure @napi-rs/canvas vector decorations for the holiday
 * window (Dec 15 to Jan 5 UTC+3): multi-color string lights
 * (red, green, yellow, blue), deterministic snowflakes,
 * holly/mistletoe corner sprigs, and a Santa hat for the
 * Welcome card avatar ring. Zero external assets, < 2 ms.
 * Author: Yanoee
 ************************************************************/
import type { SKRSContext2D } from '@napi-rs/canvas';
import { getConfig } from '../services/config-store.ts';

const BULB_COLORS = ['#e5484d', '#30a46c', '#f5c542', '#3b82c4'] as const;

/** True during Dec 15 to Jan 5 (UTC+3), overridable via COMMON_FESTIVE=1|0. */
export function isFestive(now = new Date()): boolean {
  const saved = getConfig('theme');
  if (saved === 'festive') return true;
  if (saved === 'normal') return false;
  const override = process.env.COMMON_FESTIVE;
  if (override === '1') return true;
  if (override === '0') return false;
  const tr = new Date(now.getTime() + 3 * 3600_000);
  const m = tr.getUTCMonth() + 1;
  const d = tr.getUTCDate();
  return (m === 12 && d >= 15) || (m === 1 && d <= 5);
}

/** Deterministic PRNG so 25 s progress redraws never flicker snow positions. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Crisp 6-point crystal snowflake. */
function drawCrystal(ctx: SKRSContext2D, x: number, y: number, r: number, alpha: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = `rgba(220, 238, 255, ${alpha})`;
  ctx.lineWidth = Math.max(1, r * 0.16);
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    ctx.moveTo(0, -r * 0.58);
    ctx.lineTo(r * 0.28, -r * 0.8);
    ctx.moveTo(0, -r * 0.58);
    ctx.lineTo(-r * 0.28, -r * 0.8);
    ctx.stroke();
  }
  ctx.restore();
}

/** Soft snow dust + sparse crystal flakes across the card background. */
export function drawSnow(ctx: SKRSContext2D, w: number, h: number, seedText: string, count = 28): void {
  const rand = mulberry32(hashSeed(seedText));
  ctx.save();
  for (let i = 0; i < count; i++) {
    const x = 16 + rand() * (w - 32);
    const y = 24 + rand() * (h - 40);
    if (i < 6) {
      drawCrystal(ctx, x, y, 6 + rand() * 5, 0.22 + rand() * 0.22);
    } else {
      const r = 1.2 + rand() * 2.4;
      ctx.fillStyle = `rgba(225, 240, 255, ${0.14 + rand() * 0.28})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/** Multi-color (red, green, yellow, blue) fairy light string draped along the top edge. */
export function drawStringLights(ctx: SKRSContext2D, w: number, bulbs = 18): void {
  const padX = 24;
  const span = w - padX * 2;
  const step = span / (bulbs - 1);
  const sag = (x: number) => {
    const seg = ((x - padX) / (span / 3)) % 1;
    return 7 + Math.sin(seg * Math.PI) * 12;
  };

  ctx.save();
  // Wire
  ctx.strokeStyle = 'rgba(210, 205, 198, 0.32)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  for (let x = padX; x <= w - padX; x += 12) {
    const y = sag(x);
    if (x === padX) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Glowing bulbs
  for (let i = 0; i < bulbs; i++) {
    const x = padX + i * step;
    const y = sag(x);
    const color = BULB_COLORS[i % BULB_COLORS.length]!;

    // Socket
    ctx.fillStyle = '#2d2b28';
    ctx.fillRect(x - 2.5, y - 1, 5, 4);

    // Outer halo
    const halo = ctx.createRadialGradient(x, y + 8, 1, x, y + 8, 22);
    halo.addColorStop(0, `${color}aa`);
    halo.addColorStop(0.45, `${color}38`);
    halo.addColorStop(1, `${color}00`);
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y + 8, 22, 0, Math.PI * 2);
    ctx.fill();

    // Bulb body
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y + 8, 4.5, 6.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Hot specular core
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    ctx.arc(x - 1.2, y + 6.5, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Frosted pine, holly leaves, and red + mistletoe berries tucked in the top-right corner. */
export function drawHollyCorner(ctx: SKRSContext2D, w: number, scale = 1): void {
  ctx.save();
  ctx.translate(w - 8, 8);
  ctx.scale(-scale, scale);

  // Pine needles
  ctx.strokeStyle = 'rgba(61, 122, 82, 0.85)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  const needles: [number, number, number, number][] = [
    [10, 12, 78, 18], [14, 14, 24, 78], [26, 13, 44, 4], [46, 15, 66, 6],
    [62, 16, 86, 12], [16, 30, 6, 48], [19, 48, 8, 66], [22, 64, 14, 84]
  ];
  for (const [x1, y1, x2, y2] of needles) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // Holly leaves
  const leaf = (x1: number, y1: number, cx1: number, cy1: number, x2: number, y2: number, cx2: number, cy2: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.strokeStyle = '#328250';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(cx1, cy1, x2, y2);
    ctx.quadraticCurveTo(cx2, cy2, x1, y1);
    ctx.fill();
    ctx.stroke();
  };
  leaf(18, 18, 48, 8, 66, 34, 40, 38, '#1e5c37');
  leaf(20, 20, 10, 48, 34, 68, 38, 42, '#184d2e');
  leaf(34, 14, 62, 2, 86, 18, 60, 26, '#23693f');

  // Red holly berries
  const berries: [number, number, number, string][] = [
    [28, 24, 5.5, '#e5484d'], [38, 19, 5, '#d13035'], [32, 33, 4.8, '#c42b2e'],
    [54, 30, 3.2, '#e6f0f8'], [60, 34, 2.8, '#cde2f5']
  ];
  for (const [bx, by, br, col] of berries) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.beginPath();
    ctx.arc(bx - br * 0.3, by - br * 0.3, br * 0.28, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Crisp crimson Santa hat perched on the top-left of a circular avatar. */
export function drawSantaHat(ctx: SKRSContext2D, cx: number, cy: number, r: number): void {
  ctx.save();
  ctx.translate(cx - r * 0.38, cy - r * 0.78);
  ctx.rotate(-0.42);

  // Hat body (crimson gradient)
  const grad = ctx.createLinearGradient(-r * 0.55, -r * 0.55, r * 0.55, r * 0.2);
  grad.addColorStop(0, '#e5484d');
  grad.addColorStop(0.65, '#b8252a');
  grad.addColorStop(1, '#85181c');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-r * 0.58, r * 0.1);
  ctx.bezierCurveTo(-r * 0.35, -r * 0.62, r * 0.25, -r * 0.65, r * 0.58, r * 0.1);
  ctx.closePath();
  ctx.fill();

  // Drooping tail on the left
  ctx.beginPath();
  ctx.moveTo(-r * 0.25, -r * 0.42);
  ctx.quadraticCurveTo(-r * 0.72, -r * 0.35, -r * 0.74, r * 0.08);
  ctx.quadraticCurveTo(-r * 0.56, r * 0.08, -r * 0.45, -r * 0.15);
  ctx.closePath();
  ctx.fill();

  // Fluffy white fur trim
  ctx.fillStyle = '#f4f6f9';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.roundRect(-r * 0.64, -r * 0.02, r * 1.28, r * 0.24, r * 0.12);
  ctx.fill();

  // Pom-pom
  ctx.beginPath();
  ctx.arc(-r * 0.72, r * 0.12, r * 0.17, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}
