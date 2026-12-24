/************************************************************
 * DJ DIKKAT - Music Bot
 * Banner images
 * The welcome card a server posts for new members, and the
 * launch banner. Same look as the now-playing card and the
 * website: warm dark, blue accent, square corners, film grain.
 * Author: Yanoee
 ************************************************************/
import { createCanvas } from '@napi-rs/canvas';
import { drawHollyCorner, drawSantaHat, drawSnow, drawStringLights, isFestive } from './festive.ts';
import type { Image, SKRSContext2D } from '@napi-rs/canvas';
import { C, MONO, SANS, fit } from './np-image.ts';
import { decodeCapped, fetchImageBytes } from '../lib/image-fetch.ts';

const FETCH_TIMEOUT_MS = 4000;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

/**
 * Loads an image for a card. Admin-supplied URLs must be https on a real host name
 * (no IPs, no localhost) so the bot can't be pointed at its own machine; the body is
 * capped while it streams and the picture's size is checked before it is decoded.
 */
export async function loadRemote(url: string | null): Promise<Image | null> {
  if (!url) return null;
  try {
    return await decodeCapped(await fetchImageBytes(url, { timeoutMs: FETCH_TIMEOUT_MS, maxBytes: MAX_IMAGE_BYTES, imageType: true }));
  } catch {
    return null;
  }
}

/** Film grain, like the website background. */
export function grain(ctx: SKRSContext2D, w: number, h: number, amount = 0.05): void {
  for (let i = 0; i < (w * h) / 90; i++) {
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${amount})` : `rgba(0,0,0,${amount * 1.6})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5);
  }
}

/** Draws img to cover the box (center crop). */
function cover(ctx: SKRSContext2D, img: Image, x: number, y: number, w: number, h: number): void {
  const scale = Math.max(w / img.width, h / img.height);
  const sw = w / scale, sh = h / scale;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

export function glow(ctx: SKRSContext2D, x: number, y: number, r: number, color: string, alpha: number): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, hexAlpha(color, alpha));
  g.addColorStop(1, hexAlpha(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

export function hexAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// ── Welcome card ──────────────────────────────────────────

export interface WelcomeImage {
  kicker: string;          // "WELCOME" in the server's language
  name: string;            // the member's display name
  line: string;            // "Member #153 · OG Labs"
  avatarUrl: string;
  accent: string;          // #rrggbb
  background: string | null;
  locale: string;
}

const WW = 1100, WH = 400;

export async function renderWelcome(card: WelcomeImage): Promise<Buffer> {
  const canvas = createCanvas(WW, WH);
  const ctx = canvas.getContext('2d');
  const [bg, avatar] = await Promise.all([loadRemote(card.background), loadRemote(card.avatarUrl)]);

  // Background: the admin's picture under a dark veil, else the site's dark with a soft accent glow.
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, WW, WH);
  if (bg) {
    cover(ctx, bg, 0, 0, WW, WH);
    const veil = ctx.createLinearGradient(0, 0, WW, 0);
    veil.addColorStop(0, 'rgba(18,17,15,0.92)');
    veil.addColorStop(0.65, 'rgba(18,17,15,0.7)');
    veil.addColorStop(1, 'rgba(18,17,15,0.45)');
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, WW, WH);
  } else {
    const g = ctx.createLinearGradient(0, 0, WW, WH);
    g.addColorStop(0, C.panel);
    g.addColorStop(1, C.bg);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, WW, WH);
    glow(ctx, WW - 120, 40, 420, card.accent, 0.22);
    glow(ctx, 200, WH / 2, 260, card.accent, 0.12);
  }
  ctx.fillStyle = card.accent;
  ctx.fillRect(0, 0, 8, WH);
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, WW - 2, WH - 2);

  // Avatar in a ring
  const AX = 200, AY = WH / 2, AR = 112;
  ctx.strokeStyle = hexAlpha(card.accent, 0.25);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(AX, AY, AR + 22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.arc(AX, AY, AR, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = C.panel;
  ctx.fillRect(AX - AR, AY - AR, AR * 2, AR * 2);
  if (avatar) ctx.drawImage(avatar, AX - AR, AY - AR, AR * 2, AR * 2);
  ctx.restore();
  ctx.strokeStyle = card.accent;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(AX, AY, AR + 4, 0, Math.PI * 2);
  ctx.stroke();

  // Text column
  const TX = 380, TW = WW - TX - 60;
  ctx.textBaseline = 'alphabetic';
  ctx.letterSpacing = '8px';
  ctx.font = `26px ${MONO}`;
  ctx.fillStyle = card.accent;
  ctx.fillText(card.kicker.toLocaleUpperCase(card.locale), TX, 150);

  ctx.letterSpacing = '1px';
  ctx.font = `bold 92px ${SANS}`;
  ctx.fillStyle = C.text;
  ctx.fillText(fit(ctx, card.name, TW), TX, 245);

  ctx.fillStyle = card.accent;
  ctx.fillRect(TX, 272, 64, 4);

  ctx.letterSpacing = '2px';
  ctx.font = `24px ${MONO}`;
  ctx.fillStyle = C.muted;
  ctx.fillText(fit(ctx, card.line, TW), TX, 318);

  ctx.letterSpacing = '4px';
  ctx.font = `15px ${MONO}`;
  ctx.fillStyle = C.faint;
  ctx.textAlign = 'right';
  ctx.fillText('DJ DIKKAT', WW - 28, WH - 24);
  ctx.textAlign = 'left';

  if (isFestive()) {
    drawSnow(ctx, WW, WH, `welcome:${card.name}`, 24);
    drawStringLights(ctx, WW, 16);
    drawHollyCorner(ctx, WW, 1.05);
    drawSantaHat(ctx, AX, AY, AR);
  }
  grain(ctx, WW, WH);
  return canvas.encode('png');
}

// ── Support banner (weekly reminder) ──────────────────────

export const PINK = '#e8559a', PINK_HOT = '#ff7ab8';

export function heart(ctx: SKRSContext2D, x: number, y: number, s: number, fill: string, angle = 0): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(s / 32, s / 32);
  ctx.beginPath();
  ctx.moveTo(0, 10);
  ctx.bezierCurveTo(-26, -8, -14, -30, 0, -16);
  ctx.bezierCurveTo(14, -30, 26, -8, 0, 10);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

/** Pink twin of the launch banner: a big glowing heart where the record sits, small hearts drifting around it. */
export async function renderSupport(text: { kicker: string; tagline: string; locale: string }): Promise<Buffer> {
  const canvas = createCanvas(LW, LH);
  const ctx = canvas.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, LW, LH);
  g.addColorStop(0, '#2a1820');
  g.addColorStop(1, C.bg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, LW, LH);
  glow(ctx, 930, 250, 440, PINK, 0.32);
  glow(ctx, 120, 60, 300, PINK_HOT, 0.1);

  // Drifting hearts (fixed spots so every post looks the same)
  const drift: [number, number, number, number, number][] = [
    [700, 90, 26, -0.3, 0.35], [760, 400, 34, 0.25, 0.3], [1120, 80, 30, 0.35, 0.4], [1150, 420, 22, -0.2, 0.35],
    [640, 250, 16, 0.15, 0.25], [1080, 250, 18, -0.4, 0.3], [820, 40, 14, 0.2, 0.25], [520, 455, 18, -0.25, 0.2], [450, 60, 14, 0.3, 0.18]
  ];
  for (const [x, y, s, a, alpha] of drift) heart(ctx, x, y, s, hexAlpha(PINK_HOT, alpha), a);

  // Big heart with a soft halo and a shine
  ctx.shadowColor = hexAlpha(PINK, 0.8);
  ctx.shadowBlur = 60;
  heart(ctx, 930, 262, 300, PINK);
  ctx.shadowBlur = 0;
  heart(ctx, 930, 262, 220, PINK_HOT);
  heart(ctx, 900, 225, 54, 'rgba(255,255,255,0.22)', -0.35);

  ctx.fillStyle = PINK;
  ctx.fillRect(0, 0, 10, LH);

  const TX = 70;
  ctx.textBaseline = 'alphabetic';
  ctx.letterSpacing = '7px';
  ctx.font = `24px ${MONO}`;
  ctx.fillStyle = PINK_HOT;
  ctx.fillText(text.kicker.toLocaleUpperCase(text.locale), TX, 150);

  ctx.letterSpacing = '2px';
  ctx.font = `bold 150px ${SANS}`;
  ctx.fillStyle = C.text;
  ctx.fillText('DJ', TX, 292);
  ctx.fillStyle = PINK;
  ctx.fillText('DIKKAT', TX + ctx.measureText('DJ ').width, 292);

  ctx.letterSpacing = '0.5px';
  let size = 34;
  do ctx.font = `${size}px ${SANS}`; while (ctx.measureText(text.tagline).width > 600 && --size > 24);
  ctx.fillStyle = C.text;
  ctx.fillText(fit(ctx, text.tagline, 600), TX, 352);
  heart(ctx, TX + 12, 400, 26, PINK);

  grain(ctx, LW, LH, 0.045);
  return canvas.encode('png');
}

// ── Panel invite banner (DM to someone given panel access) ─

export interface InviteImage { kicker: string; server: string; badge: string; level: 1 | 2; iconUrl: string | null; locale: string }

/** Server icon in a glowing frame on the right, the server name and a big level badge on the left. */
export async function renderInvite(card: InviteImage): Promise<Buffer> {
  const canvas = createCanvas(LW, LH);
  const ctx = canvas.getContext('2d');
  const tone = card.level === 1 ? '#c97425' : C.accentHot;
  const g = ctx.createLinearGradient(0, 0, LW, LH);
  g.addColorStop(0, C.panel);
  g.addColorStop(1, C.bg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, LW, LH);
  glow(ctx, 930, 250, 430, tone, 0.3);
  glow(ctx, 120, 60, 300, C.accent, 0.1);
  ctx.strokeStyle = 'rgba(226,219,211,0.035)';
  ctx.lineWidth = 1;
  for (let x = 0; x < LW; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, LH); ctx.stroke(); }
  for (let y = 0; y < LH; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(LW, y); ctx.stroke(); }

  // Server icon (or the first letter) in a framed square with two offset outlines
  const S = 230, IX = 930 - S / 2, IY = 250 - S / 2;
  for (const [d, a] of [[34, 0.18], [18, 0.4]] as const) {
    ctx.strokeStyle = hexAlpha(tone, a);
    ctx.lineWidth = 2;
    ctx.strokeRect(IX - d, IY - d, S + d * 2, S + d * 2);
  }
  ctx.shadowColor = hexAlpha(tone, 0.7);
  ctx.shadowBlur = 50;
  ctx.fillStyle = C.panel;
  ctx.fillRect(IX, IY, S, S);
  ctx.shadowBlur = 0;
  const icon = await loadRemote(card.iconUrl);
  if (icon) cover(ctx, icon, IX, IY, S, S);
  else {
    ctx.font = `bold 120px ${SANS}`;
    ctx.fillStyle = tone;
    ctx.textAlign = 'center';
    ctx.fillText([...card.server][0]?.toLocaleUpperCase(card.locale) ?? '?', 930, 292);
    ctx.textAlign = 'left';
  }
  ctx.strokeStyle = tone;
  ctx.lineWidth = 6;
  ctx.strokeRect(IX - 3, IY - 3, S + 6, S + 6);

  ctx.fillStyle = tone;
  ctx.fillRect(0, 0, 10, LH);

  const TX = 70, TW = 640;
  ctx.textBaseline = 'alphabetic';
  ctx.letterSpacing = '7px';
  ctx.font = `24px ${MONO}`;
  ctx.fillStyle = tone;
  ctx.fillText(card.kicker.toLocaleUpperCase(card.locale), TX, 140);

  ctx.letterSpacing = '1px';
  let size = 104;
  do ctx.font = `bold ${size}px ${SANS}`; while (ctx.measureText(card.server).width > TW && --size > 56);
  ctx.fillStyle = C.text;
  ctx.fillText(fit(ctx, card.server, TW), TX, 250);

  // Level badge
  ctx.letterSpacing = '4px';
  ctx.font = `bold 30px ${MONO}`;
  const label = card.badge.toLocaleUpperCase(card.locale);
  const bw = ctx.measureText(label).width + 56;
  ctx.fillStyle = hexAlpha(tone, 0.16);
  ctx.fillRect(TX, 296, bw, 70);
  ctx.strokeStyle = hexAlpha(tone, 0.7);
  ctx.lineWidth = 2;
  ctx.strokeRect(TX + 1, 297, bw - 2, 68);
  ctx.fillStyle = tone;
  ctx.fillRect(TX, 296, 6, 70);
  ctx.fillStyle = '#fff';
  ctx.fillText(label, TX + 30, 342);

  ctx.letterSpacing = '4px';
  ctx.font = `15px ${MONO}`;
  ctx.fillStyle = C.faint;
  ctx.fillText('DJ DIKKAT', TX, LH - 40);

  grain(ctx, LW, LH, 0.045);
  return canvas.encode('png');
}

// ── Launch banner ─────────────────────────────────────────

const LW = 1200, LH = 500;

/** Texts come translated (the banner always matches the message's language). */
export interface LaunchImage { kicker: string; tagline: string; chips: string[]; locale: string }

export async function renderLaunch(text: LaunchImage): Promise<Buffer> {
  const canvas = createCanvas(LW, LH);
  const ctx = canvas.getContext('2d');

  const g = ctx.createLinearGradient(0, 0, LW, LH);
  g.addColorStop(0, C.panel);
  g.addColorStop(1, C.bg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, LW, LH);
  glow(ctx, 930, 250, 420, C.accent, 0.28);
  glow(ctx, 120, 60, 300, '#b5651d', 0.1);

  // Faint grid, like a mixing desk
  ctx.strokeStyle = 'rgba(226,219,211,0.035)';
  ctx.lineWidth = 1;
  for (let x = 0; x < LW; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, LH); ctx.stroke(); }
  for (let y = 0; y < LH; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(LW, y); ctx.stroke(); }

  // Record on the right
  const RX = 930, RY = 250;
  ctx.fillStyle = '#0c0b0a';
  ctx.beginPath();
  ctx.arc(RX, RY, 190, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 1.5;
  for (let r = 70; r < 186; r += 9) {
    ctx.strokeStyle = `rgba(226,219,211,${r % 2 ? 0.05 : 0.09})`;
    ctx.beginPath();
    ctx.arc(RX, RY, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = C.accent;
  ctx.beginPath();
  ctx.arc(RX, RY, 62, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0c0b0a';
  ctx.beginPath();
  ctx.arc(RX, RY, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(RX, RY, 150, -2.4, -1.6);
  ctx.stroke();

  ctx.fillStyle = C.accent;
  ctx.fillRect(0, 0, 10, LH);

  const TX = 70;
  ctx.textBaseline = 'alphabetic';
  ctx.letterSpacing = '7px';
  ctx.font = `24px ${MONO}`;
  ctx.fillStyle = C.accentHot;
  ctx.fillText(text.kicker.toLocaleUpperCase(text.locale), TX, 120);

  ctx.letterSpacing = '2px';
  ctx.font = `bold 150px ${SANS}`;
  ctx.fillStyle = C.text;
  ctx.fillText('DJ', TX, 262);
  const dj = ctx.measureText('DJ ').width;
  ctx.fillStyle = C.accent;
  ctx.fillText('DIKKAT', TX + dj, 262);

  ctx.letterSpacing = '0.5px';
  // Shrink a long tagline (Turkish runs longer) so it stays clear of the record.
  let size = 34;
  do ctx.font = `${size}px ${SANS}`; while (ctx.measureText(text.tagline).width > 640 && --size > 24);
  ctx.fillStyle = C.text;
  ctx.fillText(fit(ctx, text.tagline, 640), TX, 322);

  // Feature chips
  ctx.letterSpacing = '3px';
  ctx.font = `17px ${MONO}`;
  let x = TX;
  let y = 372;
  for (const chip of text.chips.map(c => c.toLocaleUpperCase(text.locale))) {
    const w = ctx.measureText(chip).width + 32;
    if (x + w > 760) { x = TX; y += 54; }
    ctx.fillStyle = 'rgba(59,130,196,0.12)';
    ctx.fillRect(x, y, w, 40);
    ctx.strokeStyle = 'rgba(59,130,196,0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.75, y + 0.75, w - 1.5, 38.5);
    ctx.fillStyle = '#cfe4f7';
    ctx.fillText(chip, x + 16, y + 26);
    x += w + 12;
  }

  grain(ctx, LW, LH, 0.045);
  return canvas.encode('png');
}
