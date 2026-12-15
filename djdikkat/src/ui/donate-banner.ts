/************************************************************
 * DJ DIKKAT - Music Bot
 * Donate banner
 * The weekly donation card's picture: warm dark, a pink to
 * orange "free forever" headline, a glowing heart and the two
 * coins we take (Bitcoin, Tether), drawn by hand at 2x.
 * Author: Yanoee
 ************************************************************/
import { createCanvas } from '@napi-rs/canvas';
import type { SKRSContext2D } from '@napi-rs/canvas';
import { C, MONO, SANS, fit } from './np-image.ts';
import { PINK, PINK_HOT, glow, grain, heart, hexAlpha } from './banner-image.ts';

/** Texts come translated, so the banner always matches the message's language. */
export interface DonateBannerText { kicker: string; line1: string; line2: string; tagline: string; locale: string }

const W = 1200, H = 500, SCALE = 2;
const ORANGE = '#f0883e';
const BTC = '#f7931a', USDT = '#26a17b';

/** A flat coin: soft drop shadow, darker rim, face, a thin shine arc, then the mark on top. */
function coin(ctx: SKRSContext2D, x: number, y: number, r: number, face: string, angle: number, mark: (r: number) => void): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 14;
  ctx.fillStyle = face;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = r * 0.08;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.88, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = r * 0.05;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.74, -2.5, -1.7);
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  mark(r);
  ctx.restore();
}

/** Bitcoin: a bold, tilted B with the two short strokes through its top and bottom. */
function btcMark(ctx: SKRSContext2D): (r: number) => void {
  return r => {
    ctx.rotate(0.24);
    const fs = r * 1.25;
    ctx.font = `bold ${fs}px ${SANS}`;
    ctx.letterSpacing = '0px';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('B', r * 0.02, r * 0.04);
    const top = -fs * 0.36, bottom = fs * 0.4, sw = r * 0.09, len = r * 0.17;
    for (const sx of [-r * 0.17, r * 0.05]) {
      ctx.fillRect(sx, top - len, sw, len + r * 0.04);
      ctx.fillRect(sx, bottom - r * 0.04, sw, len);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  };
}

/** Tether: the wide-topped T with the flat ring around its stem. */
function usdtMark(ctx: SKRSContext2D): (r: number) => void {
  return r => {
    ctx.fillRect(-r * 0.56, -r * 0.52, r * 1.12, r * 0.22);
    ctx.fillRect(-r * 0.14, -r * 0.52, r * 0.28, r * 1.12);
    ctx.lineWidth = r * 0.08;
    ctx.beginPath();
    ctx.ellipse(0, -r * 0.08, r * 0.6, r * 0.17, 0, 0, Math.PI * 2);
    ctx.stroke();
  };
}

const softShadow = (ctx: SKRSContext2D, blur: number, y: number): void => {
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = y;
};
const noShadow = (ctx: SKRSContext2D): void => {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
};

/** A banknote: muted green paper, darker frame and a round seal. */
function bill(ctx: SKRSContext2D, x: number, y: number, w: number, angle: number): void {
  const h = w * 0.5;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  softShadow(ctx, 14, 5);
  ctx.fillStyle = '#7fae86';
  ctx.fillRect(-w / 2, -h / 2, w, h);
  noShadow(ctx);
  ctx.strokeStyle = '#4f7d58';
  ctx.lineWidth = w * 0.03;
  ctx.strokeRect(-w / 2 + w * 0.07, -h / 2 + h * 0.14, w * 0.86, h * 0.72);
  ctx.fillStyle = '#5f8f68';
  ctx.beginPath();
  ctx.arc(0, 0, h * 0.24, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Money bag: a gold sack with a flared, tied neck and a $ on the front, lit from the upper left. */
function moneyBag(ctx: SKRSContext2D, x: number, y: number, s: number): void {
  ctx.save();
  ctx.translate(x, y);
  const body = () => {
    ctx.beginPath();
    ctx.moveTo(-0.2 * s, -0.5 * s);
    ctx.bezierCurveTo(-0.75 * s, -0.2 * s, -0.75 * s, 0.6 * s, -0.25 * s, 0.62 * s);
    ctx.lineTo(0.25 * s, 0.62 * s);
    ctx.bezierCurveTo(0.75 * s, 0.6 * s, 0.75 * s, -0.2 * s, 0.2 * s, -0.5 * s);
    ctx.closePath();
  };
  const shade = ctx.createRadialGradient(-0.25 * s, -0.05 * s, s * 0.05, 0, 0.1 * s, s * 0.8);
  shade.addColorStop(0, '#e6c47e');
  shade.addColorStop(0.6, '#c9a25a');
  shade.addColorStop(1, '#9c7838');
  softShadow(ctx, 30, 12);
  ctx.fillStyle = shade;
  body();
  ctx.fill();
  noShadow(ctx);
  // Flared top above the tie
  ctx.fillStyle = '#d4ae68';
  ctx.beginPath();
  ctx.moveTo(-0.17 * s, -0.52 * s);
  ctx.lineTo(-0.36 * s, -0.8 * s);
  ctx.quadraticCurveTo(-0.12 * s, -0.7 * s, 0, -0.82 * s);
  ctx.quadraticCurveTo(0.12 * s, -0.7 * s, 0.36 * s, -0.8 * s);
  ctx.lineTo(0.17 * s, -0.52 * s);
  ctx.closePath();
  ctx.fill();
  // Rope
  ctx.fillStyle = '#7a5626';
  ctx.fillRect(-0.25 * s, -0.58 * s, 0.5 * s, 0.11 * s);
  // Shine and the dollar sign
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = s * 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0.1 * s, s * 0.42, -2.7, -2.0);
  ctx.stroke();
  ctx.lineCap = 'butt';
  ctx.font = `bold ${s * 0.62}px ${SANS}`;
  ctx.letterSpacing = '0px';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#6b4a1a';
  ctx.fillText('$', 0, 0.16 * s);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.restore();
}

/** Coffee mug: cream cup with a pink heart, dark coffee in the rim, steam curling up. */
function coffee(ctx: SKRSContext2D, x: number, y: number, s: number): void {
  ctx.save();
  ctx.translate(x, y);
  const top = -0.42 * s, bottom = 0.45 * s, half = 0.48 * s, r = 0.16 * s;
  // Handle behind the body
  ctx.strokeStyle = '#d9c3ae';
  ctx.lineWidth = s * 0.13;
  ctx.beginPath();
  ctx.arc(half - 0.02 * s, 0, s * 0.22, -Math.PI / 2, Math.PI / 2);
  ctx.stroke();
  const shade = ctx.createLinearGradient(-half, 0, half, 0);
  shade.addColorStop(0, '#fbf1e6');
  shade.addColorStop(0.7, '#ecdccb');
  shade.addColorStop(1, '#cdb59e');
  softShadow(ctx, 24, 10);
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.moveTo(-half, top);
  ctx.lineTo(half, top);
  ctx.lineTo(half * 0.94, bottom - r);
  ctx.quadraticCurveTo(half * 0.94, bottom, half * 0.94 - r, bottom);
  ctx.lineTo(-half * 0.94 + r, bottom);
  ctx.quadraticCurveTo(-half * 0.94, bottom, -half * 0.94, bottom - r);
  ctx.closePath();
  ctx.fill();
  noShadow(ctx);
  // Rim and coffee
  ctx.fillStyle = '#e4d2bf';
  ctx.beginPath();
  ctx.ellipse(0, top, half, 0.11 * s, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#5a3524';
  ctx.beginPath();
  ctx.ellipse(0, top + 0.01 * s, half * 0.84, 0.075 * s, 0, 0, Math.PI * 2);
  ctx.fill();
  heart(ctx, -0.02 * s, 0.06 * s, s * 0.42, PINK);
  // Steam
  ctx.strokeStyle = 'rgba(255,255,255,0.42)';
  ctx.lineWidth = s * 0.06;
  ctx.lineCap = 'round';
  for (const sx of [-0.18 * s, 0.14 * s]) {
    ctx.beginPath();
    ctx.moveTo(sx, top - 0.16 * s);
    ctx.bezierCurveTo(sx - 0.16 * s, top - 0.3 * s, sx + 0.16 * s, top - 0.42 * s, sx, top - 0.6 * s);
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  ctx.restore();
}

/** 2400×1000 PNG: headline on the left, heart and coins on the right. */
export async function renderDonateBanner(text: DonateBannerText): Promise<Buffer> {
  const canvas = createCanvas(W * SCALE, H * SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);

  // Warm dark ground with a pink bloom right and an orange one low left
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#2a1820');
  g.addColorStop(0.6, '#1a1513');
  g.addColorStop(1, C.bg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  glow(ctx, 930, 240, 460, PINK, 0.3);
  glow(ctx, 1060, 420, 260, ORANGE, 0.14);
  glow(ctx, 80, 520, 340, ORANGE, 0.12);

  // Drifting hearts (fixed spots so every post looks the same)
  const drift: [number, number, number, number, number][] = [
    [700, 80, 22, -0.3, 0.3], [1140, 70, 26, 0.35, 0.35], [1170, 250, 16, -0.2, 0.3],
    [800, 30, 12, 0.2, 0.22], [905, 470, 16, -0.35, 0.22], [600, 250, 12, 0.15, 0.18]
  ];
  for (const [x, y, s, a, alpha] of drift) heart(ctx, x, y, s, hexAlpha(PINK_HOT, alpha), a);

  // Big soft heart behind the coins
  ctx.shadowColor = hexAlpha(PINK, 0.7);
  ctx.shadowBlur = 70;
  heart(ctx, 935, 250, 330, hexAlpha(PINK, 0.55));
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  heart(ctx, 935, 250, 250, hexAlpha(PINK_HOT, 0.35));

  // Supporting cast: cash and a money bag low left, a coffee low right; the coins sit on top
  bill(ctx, 742, 352, 92, -0.42);
  bill(ctx, 770, 340, 92, -0.12);
  moneyBag(ctx, 768, 398, 74);
  coffee(ctx, 1124, 412, 70);
  coin(ctx, 870, 225, 96, BTC, -0.08, btcMark(ctx));
  coin(ctx, 1010, 300, 80, USDT, 0.1, usdtMark(ctx));
  heart(ctx, 1050, 150, 46, PINK_HOT, 0.25);
  heart(ctx, 1043, 141, 12, 'rgba(255,255,255,0.35)', -0.3);

  // Pink to orange edge
  const bar = ctx.createLinearGradient(0, 0, 0, H);
  bar.addColorStop(0, PINK);
  bar.addColorStop(1, ORANGE);
  ctx.fillStyle = bar;
  ctx.fillRect(0, 0, 10, H);

  const TX = 70, TW = 600;
  ctx.textBaseline = 'alphabetic';
  ctx.letterSpacing = '7px';
  ctx.font = `22px ${MONO}`;
  ctx.fillStyle = PINK_HOT;
  ctx.fillText(fit(ctx, text.kicker.toLocaleUpperCase(text.locale), TW), TX, 112);

  // Headline: one size for both lines, as big as the longer one allows
  const line1 = text.line1.toLocaleUpperCase(text.locale), line2 = text.line2.toLocaleUpperCase(text.locale);
  ctx.letterSpacing = '2px';
  let size = 128;
  do ctx.font = `bold ${size}px ${SANS}`; while (Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) > TW && --size > 64);
  // Centred between kicker and tagline; the line gap leaves room for Ü / İ marks.
  const gap = size * 0.98, y1 = Math.round(250 - (size * 0.71 + gap) / 2 + size * 0.71);
  ctx.fillStyle = C.text;
  ctx.fillText(fit(ctx, line1, TW), TX, y1);
  const hot = ctx.createLinearGradient(TX, 0, TX + Math.min(TW, ctx.measureText(line2).width), 0);
  hot.addColorStop(0, PINK);
  hot.addColorStop(1, ORANGE);
  ctx.fillStyle = hot;
  ctx.fillText(fit(ctx, line2, TW), TX, y1 + gap);

  ctx.letterSpacing = '0.5px';
  let tsize = 32;
  do ctx.font = `${tsize}px ${SANS}`; while (ctx.measureText(text.tagline).width > TW && --tsize > 22);
  ctx.fillStyle = C.text;
  ctx.fillText(fit(ctx, text.tagline, TW), TX, 410);

  // Coins we take, same in every language
  ctx.letterSpacing = '4px';
  ctx.font = `15px ${MONO}`;
  ctx.fillStyle = C.muted;
  heart(ctx, TX + 9, 458, 18, PINK);
  ctx.fillText('BTC · USDT', TX + 30, 464);

  grain(ctx, W, H, 0.04);
  return canvas.encode('png');
}
