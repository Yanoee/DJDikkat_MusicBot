/************************************************************
 * DJ DIKKAT - Music Bot
 * Programmatic Animated GIF Karaoke & Party Stage Invite Card
 * Rendered 100% natively with @napi-rs/canvas + ffmpeg 2-pass
 * optimal palette GIF encoding (zero AI images, zero disk IO).
 * Features: club room backdrop, sweeping volumetric spotlights,
 * spinning twinkling disco ball, isometric color-cycling disco
 * tiles, real animated chibi singer & dancer sprites, bouncing
 * neon equalizer, floating musical notes, racing border shimmer,
 * and pulsing LIVE beacon.
 * Author: Yanoee
 ************************************************************/
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Image, SKRSContext2D } from '@napi-rs/canvas';
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionsBitField } from 'discord.js';
import type { Client, Guild, Message, OverwriteResolvable } from 'discord.js';
import { MONO, SANS, fit } from './np-image.ts';
import { query, background } from '../services/db.ts';
import { clearStageRoom, getRoomPlayerCount, getStageRoomSnapshot, syncRoomEventConfig } from '../music/stage-hub.ts';
import { peekState } from '../music/state.ts';
import { config } from '../config.ts';

const W = 1100;
const H = 500;
const GIF_FRAMES = 18;
const GIF_FPS = 12;

const assetPath = (name: string) => fileURLToPath(new URL(`../../assets/${name}`, import.meta.url));

let cachedBg: Image | null | undefined;
let cachedChibis: Image | null | undefined;

async function getStageBg(): Promise<Image | null> {
  if (cachedBg !== undefined) return cachedBg;
  const candidates = [
    assetPath('stage-bg.webp'),
    '/home/apps/website/main/public/img/club/club-bg.webp'
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        cachedBg = await loadImage(p);
        return cachedBg;
      } catch {}
    }
  }
  cachedBg = null;
  return null;
}

async function getInviteChibis(): Promise<Image | null> {
  if (cachedChibis !== undefined) return cachedChibis;
  const p = assetPath('invite-chibis.png');
  if (existsSync(p)) {
    try {
      cachedChibis = await loadImage(p);
      return cachedChibis;
    } catch {}
  }
  cachedChibis = null;
  return null;
}

export interface StageInviteCardData {
  guildName: string;
  guildIconUrl: string | null;
  title: string;
  hostName: string;
  mode: 'karaoke' | 'party';
  theme: string;
  accessPolicy: 'member' | 'vc' | 'role';
  accessRoleName?: string | null;
  inviteNote?: string;
  livePlayers: number;
  nowPlaying?: string | null;
  ended?: boolean;
  peakPlayers?: number;
  songsPlayed?: number;
  locale?: string;
}

interface ThemePalette {
  primary: string;
  secondary: string;
  glow: string;
  tiles: string[];
  beamA: string;
  beamB: string;
}

const THEME_PALETTES: Record<string, ThemePalette> = {
  disco: {
    primary: '#ff47d1',
    secondary: '#00f5ff',
    glow: '#00f5ff',
    tiles: ['#00f5ff', '#ff47d1', '#b55cff', '#ffd147', '#4dabff'],
    beamA: 'rgba(0, 245, 255, 0.16)',
    beamB: 'rgba(255, 71, 209, 0.16)'
  },
  rust: {
    primary: '#e2533b',
    secondary: '#f5c542',
    glow: '#ff7a45',
    tiles: ['#e2533b', '#f5c542', '#ff9e44', '#4f97da', '#cd412b'],
    beamA: 'rgba(226, 83, 59, 0.18)',
    beamB: 'rgba(245, 197, 66, 0.15)'
  },
  lofi: {
    primary: '#ff7b54',
    secondary: '#c58bff',
    glow: '#ffb26b',
    tiles: ['#ff7b54', '#ffb26b', '#ffd56f', '#d46a9e', '#9370ff'],
    beamA: 'rgba(255, 178, 107, 0.16)',
    beamB: 'rgba(147, 112, 255, 0.16)'
  },
  festive: {
    primary: '#ff4757',
    secondary: '#2ed573',
    glow: '#ffd32a',
    tiles: ['#ff4757', '#2ed573', '#ffd32a', '#70a1ff', '#ffffff'],
    beamA: 'rgba(46, 213, 115, 0.16)',
    beamB: 'rgba(255, 71, 87, 0.16)'
  },
  cyber: {
    primary: '#00fff5',
    secondary: '#ff00c8',
    glow: '#00fff5',
    tiles: ['#00fff5', '#ff00c8', '#7b2cbf', '#ffe600', '#00b4d8'],
    beamA: 'rgba(0, 255, 245, 0.18)',
    beamB: 'rgba(255, 0, 200, 0.18)'
  },
  arcade: {
    primary: '#39ff14',
    secondary: '#ffe600',
    glow: '#39ff14',
    tiles: ['#39ff14', '#ffe600', '#00f0ff', '#ff2a6d', '#aaff00'],
    beamA: 'rgba(57, 255, 20, 0.17)',
    beamB: 'rgba(255, 230, 0, 0.15)'
  }
};

function encodeGifWithFfmpeg(frames: Buffer[], width: number, height: number, fps: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = [
      '-loglevel', 'error',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgba',
      '-s', `${width}x${height}`,
      '-r', String(fps),
      '-i', 'pipe:0',
      '-filter_complex',
      '[0:v]split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
      '-loop', '0',
      '-f', 'gif',
      'pipe:1'
    ];
    const proc = spawn('/usr/bin/ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    const errs: Buffer[] = [];
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('ffmpeg_timeout'));
    }, 10000);

    proc.stdin.on('error', () => {});
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stderr.on('data', (c: Buffer) => errs.push(c));
    proc.on('error', err => { clearTimeout(timer); reject(err); });
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
      else reject(new Error(Buffer.concat(errs).toString('utf8') || `ffmpeg_exit_${code}`));
    });
    for (const f of frames) proc.stdin.write(f);
    proc.stdin.end();
  });
}

function drawMusicNote(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  scale: number,
  beamed: boolean,
  color: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.strokeStyle = '#0c0b0a';
  ctx.lineWidth = 1.6;

  // Note head 1
  ctx.beginPath();
  ctx.ellipse(0, 0, 5.2, 3.8, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Stem 1
  ctx.fillRect(3.2, -16, 2.4, 16);

  if (beamed) {
    // Note head 2
    ctx.beginPath();
    ctx.ellipse(11, -3, 5.2, 3.8, -0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Stem 2
    ctx.fillRect(14.2, -19, 2.4, 16);
    // Connecting angled beam
    ctx.beginPath();
    ctx.moveTo(3.2, -16);
    ctx.lineTo(16.6, -19.5);
    ctx.lineTo(16.6, -15.5);
    ctx.lineTo(3.2, -12);
    ctx.closePath();
    ctx.fill();
  } else {
    // Curved eighth-note flag
    ctx.beginPath();
    ctx.moveTo(5.2, -16);
    ctx.quadraticCurveTo(13, -13, 10.5, -5.5);
    ctx.quadraticCurveTo(9.5, -10.5, 5.2, -11.5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawSparkleStar(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  r: number,
  color: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.quadraticCurveTo(0, 0, 0, r);
  ctx.quadraticCurveTo(0, 0, -r, 0);
  ctx.quadraticCurveTo(0, 0, 0, -r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawIsoDiamond(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: string,
  stroke: string
): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - ry);
  ctx.lineTo(cx + rx, cy);
  ctx.lineTo(cx, cy + ry);
  ctx.lineTo(cx - rx, cy);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function wrapPosterLines(ctx: SKRSContext2D, text: string, maxW: number, maxLines = 2): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  if (ctx.measureText(text).width <= maxW) return [text];

  // Try balanced 2-line split first for punchy concert poster typography
  if (maxLines === 2 && words.length >= 2) {
    let best: [string, string] | null = null;
    let bestDiff = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' ');
      const b = words.slice(i).join(' ');
      const wa = ctx.measureText(a).width;
      const wb = ctx.measureText(b).width;
      if (wa <= maxW && wb <= maxW) {
        const diff = Math.abs(wa - wb);
        if (diff < bestDiff) { bestDiff = diff; best = [a, b]; }
      }
    }
    if (best) return best;
  }

  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width <= maxW || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (cur) {
    const usedCount = lines.join(' ').split(/\s+/).filter(Boolean).length;
    const rem = words.slice(usedCount).join(' ');
    lines.push(rem || cur);
  }
  return lines.slice(0, maxLines);
}

function drawCardFrame(
  ctx: SKRSContext2D,
  d: StageInviteCardData,
  bg: Image | null,
  chibis: Image | null,
  frameIdx: number,
  totalFrames: number
): void {
  const isTr = (d.locale ?? 'en').toLowerCase().startsWith('tr');
  const pal = THEME_PALETTES[d.theme] ?? THEME_PALETTES.disco!;
  const accent = d.mode === 'karaoke' ? '#e2533b' : '#4f97da';
  const phase = (frameIdx / totalFrames) * Math.PI * 2;
  const tNorm = frameIdx / totalFrames;

  // 1. Full-Bleed Animated Nightclub Stage Backdrop (No clunky split boxes!)
  ctx.fillStyle = '#0b0a10';
  ctx.fillRect(0, 0, W, H);

  if (bg) {
    ctx.save();
    ctx.globalAlpha = 0.56;
    const z = 1.06 + Math.sin(phase) * 0.014;
    const dw = W * z;
    const dh = (bg.height / bg.width) * dw;
    ctx.drawImage(bg, (W - dw) / 2 + 24, (H - dh) / 2 - 12, dw, dh);
    ctx.restore();
  }

  // Smooth cinematic vignette: darker rich velvet on left for razor-sharp titles, open vibrant club on right
  const wash = ctx.createLinearGradient(0, 0, W, 0);
  wash.addColorStop(0, 'rgba(10, 9, 14, 0.90)');
  wash.addColorStop(0.54, 'rgba(14, 12, 20, 0.76)');
  wash.addColorStop(0.76, 'rgba(14, 12, 22, 0.44)');
  wash.addColorStop(1, 'rgba(10, 9, 15, 0.68)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);

  // Top & bottom subtle cinematic letterbox depth shadow
  const vWash = ctx.createLinearGradient(0, 0, 0, H);
  vWash.addColorStop(0, 'rgba(8, 7, 12, 0.62)');
  vWash.addColorStop(0.22, 'rgba(0, 0, 0, 0)');
  vWash.addColorStop(0.76, 'rgba(0, 0, 0, 0)');
  vWash.addColorStop(1, 'rgba(8, 7, 12, 0.88)');
  ctx.fillStyle = vWash;
  ctx.fillRect(0, 0, W, H);

  // Vivid neon ambient pools uniting left & right halves
  const g1 = ctx.createRadialGradient(180, H * 0.44, 16, 180, H * 0.44, 420);
  g1.addColorStop(0, `${accent}44`);
  g1.addColorStop(0.55, `${pal.primary}1e`);
  g1.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, W, H);

  const g2 = ctx.createRadialGradient(W - 220, H - 90, 20, W - 220, H - 90, 390);
  g2.addColorStop(0, `${pal.secondary}44`);
  g2.addColorStop(0.6, `${pal.primary}22`);
  g2.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, W, H);

  // 2. Sweeping Volumetric Concert Spotlight Beams across the whole poster
  ctx.save();
  const beams = [
    { ox: W * 0.16, ang: -0.22 + Math.sin(phase) * 0.22, col: pal.beamA, w: 155 },
    { ox: W * 0.48, ang: 0.16 + Math.cos(phase) * 0.20, col: pal.beamB, w: 170 },
    { ox: W * 0.78, ang: -0.14 + Math.sin(phase + 1.5) * 0.18, col: pal.beamA, w: 145 },
    { ox: W * 0.92, ang: 0.22 + Math.cos(phase + 0.8) * 0.16, col: pal.beamB, w: 120 }
  ];
  for (const b of beams) {
    ctx.save();
    ctx.translate(b.ox, -14);
    ctx.rotate(b.ang);
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H + 70);
    bgGrad.addColorStop(0, b.col);
    bgGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bgGrad;
    ctx.beginPath();
    ctx.moveTo(-16, 0);
    ctx.lineTo(16, 0);
    ctx.lineTo(b.w, H + 60);
    ctx.lineTo(-b.w, H + 60);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  // 3. Seamless Full-Width Bottom Ambient Spectrum Wave (ties left titles & right stage together!)
  const waveBars = 36;
  const barW = 14;
  const barGap = 8;
  const waveStart = 44;
  for (let i = 0; i < waveBars; i++) {
    const bx = waveStart + i * (barW + barGap);
    if (bx > W - 52) break;
    const isRight = bx > 630;
    const amp = isRight ? 112 : 44;
    const v = 0.22 + 0.78 * Math.abs(Math.sin(phase + i * 0.42 + (i % 3) * 0.5));
    const bh = Math.round(v * amp);
    const segs = Math.max(2, Math.floor(bh / 10));
    for (let s = 0; s < segs; s++) {
      const sy = H - 24 - (s + 1) * 10;
      ctx.fillStyle = s >= segs - 1 ? '#ffe66d' : (i % 2 === 0 ? pal.primary : pal.secondary);
      ctx.globalAlpha = (isRight ? 0.26 : 0.13) + (s / (segs + 2)) * (isRight ? 0.34 : 0.16);
      ctx.fillRect(bx, sy, barW, 6);
    }
  }
  ctx.globalAlpha = 1;

  // 4. Right Integrated Disco Stage (No hard wall — blends right into the concert room!)
  const stageCx = W - 236;
  const floorCy = H - 102;
  const tileRx = 52;
  const tileRy = 23;

  // Soft dark radial floor anchor so the neon tiles pop like crazy
  const fGlow = ctx.createRadialGradient(stageCx, floorCy + 6, 20, stageCx, floorCy + 6, 210);
  fGlow.addColorStop(0, `${pal.secondary}48`);
  fGlow.addColorStop(0.55, `${pal.primary}22`);
  fGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = fGlow;
  ctx.beginPath();
  ctx.ellipse(stageCx, floorCy + 6, 210, 92, 0, 0, Math.PI * 2);
  ctx.fill();

  // 3x3 Isometric Color-Cycling Disco Floor Tiles
  for (let u = -1; u <= 1; u++) {
    for (let v = -1; v <= 1; v++) {
      const tx = stageCx + (u - v) * tileRx;
      const ty = floorCy + (u + v) * tileRy;
      const colIdx = (Math.abs(u * 2 + v * 3) + Math.floor(frameIdx / 2)) % pal.tiles.length;
      const tileCol = pal.tiles[colIdx]!;
      const bright = 0.42 + 0.38 * Math.abs(Math.sin(phase + u * 1.1 + v * 0.9));
      ctx.save();
      ctx.globalAlpha = bright;
      drawIsoDiamond(ctx, tx, ty, tileRx - 2.5, tileRy - 2.5, tileCol, '#ffffff');
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = 0.85;
      drawIsoDiamond(ctx, tx, ty, tileRx - 2.5, tileRy - 2.5, 'rgba(0,0,0,0)', tileCol);
      ctx.restore();
    }
  }

  // Hanging Spinning Disco Ball right from the top neon bar!
  const dbX = stageCx;
  const dbY = 58;
  ctx.fillStyle = '#9aa5b8';
  ctx.fillRect(dbX - 1.5, 16, 3, 22);
  const dg = ctx.createRadialGradient(dbX, dbY, 6, dbX, dbY, 76);
  dg.addColorStop(0, `${pal.glow}99`);
  dg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = dg;
  ctx.beginPath(); ctx.arc(dbX, dbY, 76, 0, Math.PI * 2); ctx.fill();

  ctx.save();
  ctx.translate(dbX, dbY);
  for (let r = 0; r < 8; r++) {
    const ang = phase * 0.5 + (r * Math.PI) / 4;
    const len = 54 + Math.sin(phase * 2 + r) * 22;
    ctx.strokeStyle = r % 2 === 0 ? `${pal.secondary}77` : `${pal.primary}77`;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(Math.cos(ang) * 25, Math.sin(ang) * 25);
    ctx.lineTo(Math.cos(ang) * (25 + len), Math.sin(ang) * (25 + len));
    ctx.stroke();
  }
  ctx.restore();

  ctx.fillStyle = '#252a38';
  ctx.beginPath(); ctx.arc(dbX, dbY, 24, 0, Math.PI * 2); ctx.fill();
  const facetShift = (frameIdx * 3) % 14;
  for (let fy = -18; fy <= 15; fy += 7) {
    for (let fx = -20; fx <= 18; fx += 7) {
      const rxp = fx + (facetShift % 7) - 3;
      if (rxp * rxp + fy * fy <= 400) {
        const spark = ((Math.abs(fx + fy + frameIdx * 2)) % 5 === 0);
        ctx.fillStyle = spark ? '#ffffff' : ((fx + fy) % 14 === 0 ? pal.secondary : pal.primary);
        ctx.fillRect(Math.round(dbX + rxp - 2.5), Math.round(dbY + fy - 2.5), 5, 5);
      }
    }
  }
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(dbX, dbY, 24, 0, Math.PI * 2); ctx.stroke();

  // Golden Spotlight Cone onto our Animated Chibi Singer!
  const singerCx = stageCx - 80;
  const dancerCx = stageCx + 80;
  const cone = ctx.createLinearGradient(singerCx, 18, singerCx, floorCy + 26);
  cone.addColorStop(0, 'rgba(255, 224, 102, 0.04)');
  cone.addColorStop(1, 'rgba(255, 224, 102, 0.30)');
  ctx.fillStyle = cone;
  ctx.beginPath();
  ctx.moveTo(singerCx - 24, 18);
  ctx.lineTo(singerCx + 24, 18);
  ctx.lineTo(singerCx + 86, floorCy + 26);
  ctx.lineTo(singerCx - 86, floorCy + 26);
  ctx.closePath();
  ctx.fill();

  // Exact 4x pixel-perfect animated chibi Singer & Angel-Wing Dancer!
  if (chibis) {
    const chFrame = Math.floor(frameIdx / 3) % 6;
    const hopS = Math.abs(Math.sin(phase * 2)) * 6;
    const hopD = Math.abs(Math.cos(phase * 2)) * 11;

    // Glowing floor rings + shadows
    ctx.strokeStyle = `${pal.secondary}bb`;
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.ellipse(singerCx, floorCy + 14, 46, 15, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = `${pal.primary}bb`;
    ctx.beginPath(); ctx.ellipse(dancerCx, floorCy + 12, 46, 15, 0, 0, Math.PI * 2); ctx.stroke();

    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.beginPath(); ctx.ellipse(singerCx, floorCy + 14, 38, 12, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(dancerCx, floorCy + 12, 38, 12, 0, 0, Math.PI * 2); ctx.fill();

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(chibis, chFrame * 72, 0, 72, 128, Math.round(singerCx - 72), Math.round(floorCy - 232 - hopS), 144, 256);
    ctx.drawImage(chibis, chFrame * 72, 128, 72, 128, Math.round(dancerCx - 72), Math.round(floorCy - 234 - hopD), 144, 256);
    ctx.imageSmoothingEnabled = true;
  }

  // Floating Vector Musical Notes & Twinkling Stars across the stage & poster
  const particles: Array<{ x: number; off: number; kind: 'n1' | 'n2' | 'star'; col: string; sz: number }> = [
    { x: stageCx - 170, off: 0.00, kind: 'n1', col: pal.secondary, sz: 1.2 },
    { x: stageCx + 168, off: 0.33, kind: 'n2', col: pal.primary, sz: 1.1 },
    { x: stageCx,       off: 0.66, kind: 'star', col: '#ffe66d', sz: 13 },
    { x: stageCx - 110, off: 0.50, kind: 'star', col: '#ffffff', sz: 10 },
    { x: stageCx + 112, off: 0.18, kind: 'n1', col: '#ffe66d', sz: 1.0 },
    { x: 560,           off: 0.42, kind: 'star', col: pal.secondary, sz: 9 },
    { x: 110,           off: 0.78, kind: 'star', col: pal.primary, sz: 8 }
  ];
  for (const p of particles) {
    const prog = (tNorm + p.off) % 1;
    const py = H - 80 - prog * 340;
    const px = p.x + Math.sin(prog * Math.PI * 2) * 14;
    const alpha = Math.sin(prog * Math.PI);
    ctx.save();
    ctx.globalAlpha = Math.max(0, alpha * 0.92);
    if (p.kind === 'star') drawSparkleStar(ctx, px, py, p.sz, p.col);
    else drawMusicNote(ctx, px, py, p.sz, p.kind === 'n2', p.col);
    ctx.restore();
  }

  // Sleek Floating Live Audience Pill neatly centered under the dance floor
  const statLine = isTr ? `${d.livePlayers} KISI SAHNEDE` : `${d.livePlayers} ON STAGE NOW`;
  ctx.font = `700 18px ${MONO}`;
  const stW = ctx.measureText(statLine).width;
  const pillW = stW + 52;
  const pillH = 34;
  const pillX = Math.round(stageCx - pillW / 2);
  const pillY = H - 56;
  ctx.fillStyle = 'rgba(10, 10, 15, 0.88)';
  ctx.fillRect(pillX, pillY, pillW, pillH);
  ctx.strokeStyle = `${pal.secondary}99`;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);
  const dotR = 5 + Math.sin(phase * 2) * 1.4;
  ctx.fillStyle = '#2ed573';
  ctx.beginPath(); ctx.arc(pillX + 20, pillY + pillH / 2, dotR, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(statLine, pillX + 34, pillY + 23);

  // 5. Left Hero 2-Title Poster Typography (ZERO extra text, ZERO ugly box!)
  const LX = 60;
  const LW = 565;

  // Title 1: Massive Concert Headline (auto-wraps cleanly to 1 or 2 bold lines!)
  const rawT1 = (d.title || 'KARAOKE NIGHT').toLocaleUpperCase(isTr ? 'tr-TR' : 'en-US');
  let t1Size = 84;
  ctx.font = `700 ${t1Size}px ${SANS}`;
  let t1Lines = wrapPosterLines(ctx, rawT1, LW, 2);
  while (t1Size > 52 && t1Lines.some(ln => ctx.measureText(ln).width > LW)) {
    t1Size -= 4;
    ctx.font = `700 ${t1Size}px ${SANS}`;
    t1Lines = wrapPosterLines(ctx, rawT1, LW, 2);
  }
  const lineGap = Math.round(t1Size * 1.06);
  const t1BlockH = t1Lines.length * lineGap;

  // Title 2: Sleek Glowing Poster Subtitle directly below laser divider (no clunky dark box!)
  const rawT2 = (d.inviteNote && d.inviteNote.trim())
    ? d.inviteNote.trim()
    : (isTr ? 'Mikrofonu kap ve sahneye katil!' : 'Grab the mic and join the live stage!');
  let t2Size = 36;
  const t2MaxW = LW - 46;
  ctx.font = `700 ${t2Size}px ${SANS}`;
  while (t2Size > 24 && ctx.measureText(rawT2).width > t2MaxW) {
    t2Size -= 2;
    ctx.font = `700 ${t2Size}px ${SANS}`;
  }

  // Vertically center the entire 2-title composition cleanly in the poster!
  const totalBlockH = t1BlockH + 34 + t2Size + 10;
  const startY = Math.round((H - totalBlockH) / 2) + Math.round(t1Size * 0.82) - 8;

  // Render Title 1 with rich concert neon glow + crisp dark drop shadow
  ctx.font = `700 ${t1Size}px ${SANS}`;
  for (let i = 0; i < t1Lines.length; i++) {
    const lineText = fit(ctx, t1Lines[i]!, LW);
    const ly = startY + i * lineGap;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(lineText, LX, ly);
    ctx.restore();

    ctx.save();
    ctx.shadowColor = `${accent}cc`;
    ctx.shadowBlur = 24;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(lineText, LX, ly);
    ctx.restore();
  }

  // Animated Neon Laser Divider with racing white glint between Title 1 and Title 2
  const divY = startY + (t1Lines.length - 1) * lineGap + 24;
  const divW = 380;
  const divGrad = ctx.createLinearGradient(LX, 0, LX + divW, 0);
  divGrad.addColorStop(0, accent);
  divGrad.addColorStop(0.5, pal.primary);
  divGrad.addColorStop(0.85, pal.secondary);
  divGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = divGrad;
  ctx.fillRect(LX, divY, divW, 4);

  const glintX = LX + ((tNorm * 1.2) % 1) * (divW - 40);
  const gSweep = ctx.createLinearGradient(glintX - 45, 0, glintX + 45, 0);
  gSweep.addColorStop(0, 'rgba(255,255,255,0)');
  gSweep.addColorStop(0.5, 'rgba(255,255,255,0.95)');
  gSweep.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gSweep;
  ctx.fillRect(LX, divY, divW, 4);

  // Render Title 2 with live 4-bar equalizer accent + clean luminous subtitle typography
  const t2Y = divY + 46;
  for (let i = 0; i < 4; i++) {
    const bh = 8 + Math.round(Math.abs(Math.sin(phase * 2 + i * 1.15)) * 24);
    ctx.fillStyle = i % 2 === 0 ? pal.secondary : pal.primary;
    ctx.fillRect(LX + i * 7, t2Y + 2 - bh, 4, bh);
  }
  ctx.save();
  ctx.font = `700 ${t2Size}px ${SANS}`;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
  ctx.shadowBlur = 12;
  ctx.fillStyle = '#f2ede7';
  ctx.fillText(fit(ctx, rawT2, t2MaxW), LX + 38, t2Y);
  ctx.restore();

  // 6. Full-Bleed Perimeter Rust Neon Frame + Racing Top Shimmer + Corner Brackets
  const FX = 14;
  const FY = 14;
  const FW = W - FX * 2;
  const FH = H - FY * 2;
  ctx.strokeStyle = 'rgba(226, 219, 211, 0.18)';
  ctx.lineWidth = 2;
  ctx.strokeRect(FX + 1, FY + 1, FW - 2, FH - 2);

  const topBar = ctx.createLinearGradient(FX, FY, FX + FW, FY);
  topBar.addColorStop(0, accent);
  topBar.addColorStop(0.5, pal.primary);
  topBar.addColorStop(1, pal.secondary);
  ctx.fillStyle = topBar;
  ctx.fillRect(FX, FY, FW, 5);

  const sweepX = FX + ((tNorm * 1.4 - 0.2) * FW);
  const shGrad = ctx.createLinearGradient(sweepX - 120, FY, sweepX + 120, FY);
  shGrad.addColorStop(0, 'rgba(255,255,255,0)');
  shGrad.addColorStop(0.5, 'rgba(255,255,255,0.95)');
  shGrad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = shGrad;
  ctx.fillRect(FX, FY, FW, 5);

  // Tactical Rust corner ticks at bottom-left and bottom-right
  ctx.fillStyle = pal.secondary;
  ctx.fillRect(FX, FY + FH - 4, 64, 4);
  ctx.fillStyle = accent;
  ctx.fillRect(FX + FW - 64, FY + FH - 4, 64, 4);
}

/** Render either an animated GIF (live events) or a static PNG (ended events / fallback). */
export async function renderStageInviteMedia(d: StageInviteCardData): Promise<{ buffer: Buffer; filename: string }> {
  const [bg, chibis] = await Promise.all([getStageBg(), getInviteChibis()]);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // Ended events stay clean static PNG
  if (d.ended) {
    drawCardFrame(ctx, d, bg, chibis, 0, 1);
    return { buffer: canvas.toBuffer('image/png'), filename: 'karaoke-stage-ended.png' };
  }

  // Live events render a flashy 18-frame seamless animated GIF via ffmpeg palettegen/paletteuse!
  try {
    const frames: Buffer[] = [];
    for (let f = 0; f < GIF_FRAMES; f++) {
      drawCardFrame(ctx, d, bg, chibis, f, GIF_FRAMES);
      const rgba = ctx.getImageData(0, 0, W, H).data;
      frames.push(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
    }
    const gifBuf = await encodeGifWithFfmpeg(frames, W, H, GIF_FPS);
    return { buffer: gifBuf, filename: 'karaoke-stage-invite.gif' };
  } catch (err) {
    console.warn('[STAGE] GIF encode fallback to PNG:', err instanceof Error ? err.message : String(err));
    drawCardFrame(ctx, d, bg, chibis, 0, 1);
    return { buffer: canvas.toBuffer('image/png'), filename: 'karaoke-stage-invite.png' };
  }
}

/** Backwards-compatible PNG helper */
export async function renderStageInviteCard(d: StageInviteCardData): Promise<Buffer> {
  const res = await renderStageInviteMedia(d);
  return res.buffer;
}

export interface PublishInviteOpts {
  guild: Guild;
  channelId: string;
  messageId?: string | null;
  slug: string;
  title: string;
  hostName: string;
  mode: 'karaoke' | 'party';
  theme: string;
  accessPolicy: 'member' | 'vc' | 'role';
  accessRoleId?: string | null;
  inviteNote?: string;
  pingRoleId?: string | null;
  ended?: boolean;
  peakPlayers?: number;
  songsPlayed?: number;
  locale?: string;
}

const activeCardByChannel = new Map<string, string>();

export async function postOrUpdateStageInviteCard(
  opts: PublishInviteOpts
): Promise<{ ok: boolean; channelId: string; messageId: string | null; error?: string }> {
  const ch = opts.guild.channels.cache.get(opts.channelId)
    ?? await opts.guild.channels.fetch(opts.channelId).catch(() => null);
  if (!ch || !ch.isSendable()) {
    return { ok: false, channelId: opts.channelId, messageId: opts.messageId ?? null, error: 'channel_unavailable' };
  }

  const chanKey = `${opts.guild.id}:${opts.channelId}`;
  const targetMessageId = opts.messageId || activeCardByChannel.get(chanKey) || null;

  // When an event ends, delete the invite card message cleanly instead of leaving an ended card behind.
  if (opts.ended) {
    activeCardByChannel.delete(chanKey);
    if (targetMessageId && 'messages' in ch) {
      try {
        const msg: Message = await ch.messages.fetch(targetMessageId);
        await msg.delete();
      } catch {}
    }
    return { ok: true, channelId: opts.channelId, messageId: null };
  }

  const isTr = (opts.locale ?? 'en').toLowerCase().startsWith('tr');
  const state = peekState(opts.guild.id);
  const roleName = opts.accessRoleId ? (opts.guild.roles.cache.get(opts.accessRoleId)?.name ?? null) : null;
  const livePlayers = getRoomPlayerCount(opts.guild.id);
  const media = await renderStageInviteMedia({
    guildName: opts.guild.name,
    guildIconUrl: opts.guild.iconURL({ extension: 'png', size: 128 }),
    title: opts.title,
    hostName: opts.hostName,
    mode: opts.mode,
    theme: opts.theme,
    accessPolicy: opts.accessPolicy,
    accessRoleName: roleName,
    inviteNote: opts.inviteNote,
    livePlayers,
    nowPlaying: state?.current?.info.title ?? null,
    ended: false,
    peakPlayers: Math.max(opts.peakPlayers ?? 0, livePlayers),
    songsPlayed: opts.songsPlayed ?? 0,
    locale: opts.locale
  });

  const file = new AttachmentBuilder(media.buffer, { name: media.filename });
  const url = `${config.publicUrl}/k/${opts.slug}`;

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setEmoji(opts.mode === 'karaoke' ? '🎤' : '🪩')
      .setLabel(opts.mode === 'karaoke'
        ? (isTr ? 'Karaoke Sahnesine Katil' : 'Join Karaoke Stage')
        : (isTr ? 'Parti Sahnesine Katil' : 'Join Party Stage'))
      .setURL(url)
  );

  let content = '';
  if (opts.pingRoleId) {
    if (opts.pingRoleId === 'here') content = '@here';
    else if (/^\d{17,20}$/.test(opts.pingRoleId)) content = `<@&${opts.pingRoleId}>`;
  }

  // Always reuse and edit the existing card message in place when present.
  if (targetMessageId && 'messages' in ch) {
    try {
      const msg: Message = await ch.messages.fetch(targetMessageId);
      await msg.edit({ content: content || undefined, files: [file], attachments: [], components: [row] });
      activeCardByChannel.set(chanKey, msg.id);
      return { ok: true, channelId: opts.channelId, messageId: msg.id };
    } catch (err) {
      const code = (err as { code?: number } | null)?.code;
      // Only fall back to sending a new message if the old message was manually deleted (10008 Unknown Message).
      if (code !== 10008) {
        return { ok: false, channelId: opts.channelId, messageId: targetMessageId, error: err instanceof Error ? err.message : 'edit_failed' };
      }
      activeCardByChannel.delete(chanKey);
    }
  }

  try {
    const sent = await ch.send({
      ...(content ? { content } : {}),
      files: [file],
      components: [row],
      allowedMentions: opts.pingRoleId === 'here'
        ? { parse: ['everyone'] }
        : (opts.pingRoleId && /^\d{17,20}$/.test(opts.pingRoleId) ? { roles: [opts.pingRoleId] } : { parse: [] })
    });
    activeCardByChannel.set(chanKey, sent.id);
    return { ok: true, channelId: opts.channelId, messageId: sent.id };
  } catch (err) {
    return { ok: false, channelId: opts.channelId, messageId: null, error: err instanceof Error ? err.message : 'send_failed' };
  }
}

export interface StageVoiceRoomOpts {
  guild: Guild;
  title: string;
  mode: 'karaoke' | 'party';
  accessPolicy: 'member' | 'vc' | 'role';
  accessRoleId?: string | null;
  hostUserId?: string | null;
  inviteChannelId?: string | null;
  existingVoiceChannelId?: string | null;
  roomName?: string | null;
  categoryId?: string | null;
  userLimit?: number | null;
  bitrateKbps?: number | null;
}

/** Auto-create (or update) a dedicated Karaoke/Party voice channel with safe intersected permissions. */
export async function createOrUpdateStageVoiceChannel(
  opts: StageVoiceRoomOpts
): Promise<{ ok: boolean; id: string | null; name: string | null; error?: string }> {
  const me = opts.guild.members.me ?? await opts.guild.members.fetchMe().catch(() => null);
  if (!me || !me.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
    return { ok: false, id: opts.existingVoiceChannelId ?? null, name: null, error: 'missing_manage_channels' };
  }

  const isAdmin = me.permissions.has(PermissionsBitField.Flags.Administrator);
  const canSetOverwrites = isAdmin || me.permissions.has(PermissionsBitField.Flags.ManageRoles);
  const safeBits = (bits: bigint[]): bigint[] => isAdmin ? bits : bits.filter(b => me.permissions.has(b));

  const prefix = opts.mode === 'karaoke' ? '🎤' : '🪩';
  const cleanTitle = (opts.title || (opts.mode === 'karaoke' ? 'Karaoke Night' : 'Party Stage')).trim().slice(0, 88);
  const customName = (opts.roomName ?? '').trim().slice(0, 96);
  const chanName = customName || `${prefix} ${cleanTitle}`;

  const overwrites: OverwriteResolvable[] = [];
  if (canSetOverwrites) {
    const botAllow = safeBits([
      PermissionsBitField.Flags.ViewChannel,
      PermissionsBitField.Flags.Connect,
      PermissionsBitField.Flags.Speak,
      PermissionsBitField.Flags.ManageChannels,
      PermissionsBitField.Flags.MoveMembers,
      PermissionsBitField.Flags.MuteMembers
    ]);
    if (botAllow.length) overwrites.push({ id: me.id, allow: botAllow });

    if (opts.hostUserId && /^\d{17,20}$/.test(opts.hostUserId) && opts.hostUserId !== me.id) {
      const hostAllow = safeBits([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.Connect,
        PermissionsBitField.Flags.Speak,
        PermissionsBitField.Flags.PrioritySpeaker,
        PermissionsBitField.Flags.MuteMembers,
        PermissionsBitField.Flags.MoveMembers
      ]);
      if (hostAllow.length) overwrites.push({ id: opts.hostUserId, allow: hostAllow });
    }

    const hasTargetRole = opts.accessPolicy === 'role'
      && !!opts.accessRoleId
      && /^\d{17,20}$/.test(opts.accessRoleId)
      && opts.guild.roles.cache.has(opts.accessRoleId);

    if (hasTargetRole && opts.accessRoleId) {
      const denyAll = safeBits([PermissionsBitField.Flags.Connect]);
      const roleAllow = safeBits([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.Connect,
        PermissionsBitField.Flags.Speak,
        PermissionsBitField.Flags.UseVAD,
        PermissionsBitField.Flags.Stream
      ]);
      if (denyAll.length) overwrites.push({ id: opts.guild.id, deny: denyAll });
      if (roleAllow.length) overwrites.push({ id: opts.accessRoleId, allow: roleAllow });
    } else {
      const everyoneAllow = safeBits([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.Connect,
        PermissionsBitField.Flags.Speak,
        PermissionsBitField.Flags.UseVAD
      ]);
      if (everyoneAllow.length) overwrites.push({ id: opts.guild.id, allow: everyoneAllow });
    }
  }

  // Update existing voice room in place if one was already created for this event
  if (opts.existingVoiceChannelId && /^\d{17,20}$/.test(opts.existingVoiceChannelId)) {
    const existing = opts.guild.channels.cache.get(opts.existingVoiceChannelId)
      ?? await opts.guild.channels.fetch(opts.existingVoiceChannelId).catch(() => null);
    if (existing && existing.type === ChannelType.GuildVoice) {
      try {
        await existing.edit({
          name: chanName,
          ...(overwrites.length ? { permissionOverwrites: overwrites } : {}),
          reason: 'DJ DIKKAT Stage event updated'
        });
        return { ok: true, id: existing.id, name: existing.name };
      } catch (err) {
        console.warn('[STAGE-VC] edit failed:', err instanceof Error ? err.message : err);
        return { ok: false, id: existing.id, name: existing.name, error: err instanceof Error ? err.message : 'vc_edit_failed' };
      }
    }
  }

  // Pick parent category: explicit selection -> existing voice category -> invite channel category
  let parentId: string | undefined;
  if (opts.categoryId === 'none') {
    parentId = undefined;
  } else if (opts.categoryId && /^\d{17,20}$/.test(opts.categoryId)) {
    const cat = opts.guild.channels.cache.get(opts.categoryId);
    if (cat && cat.type === ChannelType.GuildCategory) parentId = cat.id;
  } else {
    const sampleVc = opts.guild.channels.cache.find(c => c.type === ChannelType.GuildVoice && !!c.parentId);
    if (sampleVc && 'parentId' in sampleVc && sampleVc.parentId) {
      parentId = sampleVc.parentId;
    } else if (opts.inviteChannelId && /^\d{17,20}$/.test(opts.inviteChannelId)) {
      const refCh = opts.guild.channels.cache.get(opts.inviteChannelId);
      if (refCh && 'parentId' in refCh && refCh.parentId) parentId = refCh.parentId;
    }
  }

  const guildMaxBitrate = opts.guild.maximumBitrate || 64000;
  const requestedBitrate = typeof opts.bitrateKbps === 'number' && opts.bitrateKbps >= 8
    ? Math.round(opts.bitrateKbps * 1000)
    : Math.min(guildMaxBitrate, 96000);
  const bitrate = Math.max(8000, Math.min(guildMaxBitrate, requestedBitrate));
  const userLimit = typeof opts.userLimit === 'number' && opts.userLimit >= 0 && opts.userLimit <= 99
    ? Math.floor(opts.userLimit)
    : 0;

  const basePayload = {
    name: chanName,
    type: ChannelType.GuildVoice as const,
    bitrate,
    userLimit,
    reason: 'DJ DIKKAT Stage event auto-created voice room'
  };

  try {
    const created = await opts.guild.channels.create({
      ...basePayload,
      parent: parentId,
      ...(overwrites.length ? { permissionOverwrites: overwrites } : {})
    });
    return { ok: true, id: created.id, name: created.name };
  } catch (err1) {
    console.warn('[STAGE-VC] create with overwrites failed, retrying without overwrites:', err1 instanceof Error ? err1.message : err1);
    try {
      const created = await opts.guild.channels.create({
        ...basePayload,
        parent: parentId
      });
      return { ok: true, id: created.id, name: created.name };
    } catch (err2) {
      if (parentId) {
        console.warn('[STAGE-VC] create inside category failed, retrying top-level:', err2 instanceof Error ? err2.message : err2);
        try {
          const created = await opts.guild.channels.create(basePayload);
          return { ok: true, id: created.id, name: created.name };
        } catch (err3) {
          console.warn('[STAGE-VC] top-level create failed:', err3 instanceof Error ? err3.message : err3);
          return { ok: false, id: null, name: null, error: err3 instanceof Error ? err3.message : 'vc_create_failed' };
        }
      }
      console.warn('[STAGE-VC] create failed:', err2 instanceof Error ? err2.message : err2);
      return { ok: false, id: null, name: null, error: err2 instanceof Error ? err2.message : 'vc_create_failed' };
    }
  }
}

/** Delete an auto-created temporary Karaoke/Party voice channel when the event ends. */
export async function deleteStageVoiceChannel(guild: Guild, voiceChannelId: string | null | undefined): Promise<void> {
  if (!voiceChannelId || !/^\d{17,20}$/.test(voiceChannelId)) return;
  const ch = guild.channels.cache.get(voiceChannelId)
    ?? await guild.channels.fetch(voiceChannelId).catch(() => null);
  if (ch && ch.type === ChannelType.GuildVoice) {
    await ch.delete('DJ DIKKAT Stage event ended').catch(() => {});
  }
}

interface ActiveStageEventRow {
  id: number;
  slug: string;
  guild_id: string;
  host_name: string;
  title: string;
  mode: 'karaoke' | 'party';
  theme: string;
  strict_karaoke: number;
  access_policy: 'member' | 'vc' | 'role';
  access_role_id: string | null;
  room_locked: number;
  invite_channel_id: string | null;
  invite_message_id: string | null;
  voice_channel_id: string | null;
  invite_note: string;
  lyrics_offset_ms: number;
  auto_close_mins: number;
  peak_players: number;
  songs_played: number;
  last_activity_at: Date | string;
}

const lastCardRefresh = new Map<number, number>();
const CARD_REFRESH_MS = 3 * 60 * 1000;

/** Background 60s monitor: syncs active events into stage-hub, refreshes Invite Cards, and auto-closes idle zombie events. */
export function startStageEventMonitor(client: Client): void {
  const tick = async () => {
    try {
      const rows = await query<ActiveStageEventRow[]>(
        "SELECT * FROM stage_events WHERE status = 'active' LIMIT 100"
      );
      const now = Date.now();
      for (const ev of rows) {
        const guild = client.guilds.cache.get(ev.guild_id);
        if (!guild) continue;

        syncRoomEventConfig(ev.guild_id, {
          mode: ev.mode,
          theme: ev.theme,
          strictKaraoke: !!ev.strict_karaoke,
          roomLocked: !!ev.room_locked,
          lyricsOffsetMs: ev.lyrics_offset_ms
        });

        const snap = getStageRoomSnapshot(ev.guild_id, 0);
        const players = snap.players.length;
        const peak = Math.max(ev.peak_players, snap.peakPlayers, players);
        const state = peekState(ev.guild_id);
        const isPlaying = !!state?.current && !state.paused;

        if (peak > ev.peak_players) {
          background(query('UPDATE stage_events SET peak_players = ? WHERE id = ?', [peak, ev.id]), 'stage peak');
        }
        if (players > 0 || isPlaying) {
          background(query('UPDATE stage_events SET last_activity_at = UTC_TIMESTAMP(3) WHERE id = ?', [ev.id]), 'stage touch');
        }

        const lastMs = ev.last_activity_at instanceof Date
          ? ev.last_activity_at.getTime()
          : Date.parse(String(ev.last_activity_at) + 'Z');
        if (ev.auto_close_mins > 0 && players === 0 && !isPlaying && Number.isFinite(lastMs)) {
          if (now - lastMs >= ev.auto_close_mins * 60_000) {
            await query("UPDATE stage_events SET status = 'ended', ended_at = UTC_TIMESTAMP(3), peak_players = ? WHERE id = ?", [peak, ev.id]);
            await query("UPDATE stage_sessions SET status = 'ended' WHERE event_id = ? AND status = 'active'", [ev.id]);
            clearStageRoom(ev.guild_id);
            if (ev.voice_channel_id) {
              await deleteStageVoiceChannel(guild, ev.voice_channel_id);
            }
            if (ev.invite_channel_id && ev.invite_message_id) {
              await postOrUpdateStageInviteCard({
                guild,
                channelId: ev.invite_channel_id,
                messageId: ev.invite_message_id,
                slug: ev.slug,
                title: ev.title,
                hostName: ev.host_name,
                mode: ev.mode,
                theme: ev.theme,
                accessPolicy: ev.access_policy,
                accessRoleId: ev.access_role_id,
                inviteNote: ev.invite_note,
                ended: true,
                peakPlayers: peak,
                songsPlayed: ev.songs_played
              }).catch(() => {});
            }
            lastCardRefresh.delete(ev.id);
            continue;
          }
        }

        if (ev.invite_channel_id && ev.invite_message_id) {
          const prevRef = lastCardRefresh.get(ev.id) ?? 0;
          if (now - prevRef >= CARD_REFRESH_MS) {
            lastCardRefresh.set(ev.id, now);
            await postOrUpdateStageInviteCard({
              guild,
              channelId: ev.invite_channel_id,
              messageId: ev.invite_message_id,
              slug: ev.slug,
              title: ev.title,
              hostName: ev.host_name,
              mode: ev.mode,
              theme: ev.theme,
              accessPolicy: ev.access_policy,
              accessRoleId: ev.access_role_id,
              inviteNote: ev.invite_note,
              ended: false,
              peakPlayers: peak,
              songsPlayed: ev.songs_played
            }).catch(() => {});
          }
        }
      }
    } catch (err) {
      console.error('[STAGE] Event monitor error:', err instanceof Error ? err.message : String(err));
    }
  };

  setInterval(() => { void tick(); }, 60_000).unref?.();
  setTimeout(() => { void tick(); }, 8_000).unref?.();
}
