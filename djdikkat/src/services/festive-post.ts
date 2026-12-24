/************************************************************
 * DJ DIKKAT - Animated Christmas Card (GIF89a)
 * Single Components v2 card with an interactive language
 * picker (EN / TR) and one-click admin Remove button.
 * Pure @napi-rs/canvas animated GIF: twinkling top lights,
 * vector Christmas tree with glowing ornaments & star,
 * seamless falling snow, warm gold border frame.
 * Author: Yanoee
 ************************************************************/
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MediaGalleryBuilder,
  MessageFlags, SeparatorBuilder, SeparatorSpacingSize, StringSelectMenuBuilder, TextDisplayBuilder
} from 'discord.js';
import type { Client } from 'discord.js';
import { createCanvas } from '@napi-rs/canvas';
import type { SKRSContext2D } from '@napi-rs/canvas';
import { drawHollyCorner } from '../ui/festive.ts';
import { config } from '../config.ts';
import { LOCALES, t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { memoPromise } from '../lib/memo.ts';
import { errMsg } from '../lib/errors.ts';
import { findAnnouncementChannel } from './announcement.ts';
import { getGuildMemory } from './memory.ts';
import { guildLocale } from './locale.ts';
import { getConfig, setConfig } from './config-store.ts';
import { notifyOwner } from './owner-notify.ts';

const ACCENT = 0xd9a441;
const IMAGE = 'festive-holiday.gif';
const FLAGS: Record<Locale, string> = { en: '🇬🇧', tr: '🇹🇷' };
const SANS = '"Roboto Condensed", "Noto Sans JP", "Noto Sans KR", sans-serif';
const MONO = '"Roboto Mono", monospace';
const BULBS = ['#e5484d', '#30a46c', '#f5c542', '#3b82c4'] as const;
const banners = new Map<Locale, Promise<Buffer>>();

// ── Minimal zero-dependency GIF89a animated encoder ──────────
function buildPalette(): Uint8Array {
  const pal = new Uint8Array(256 * 3);
  let idx = 0;
  const levels = [0, 51, 102, 153, 204, 255];
  for (const r of levels) {
    for (const g of levels) {
      for (const b of levels) {
        pal[idx * 3] = r; pal[idx * 3 + 1] = g; pal[idx * 3 + 2] = b;
        idx++;
      }
    }
  }
  const extras: [number, number, number][] = [
    [17, 19, 24], [22, 25, 31], [28, 32, 40], [36, 41, 50], [46, 52, 62],
    [246, 241, 231], [230, 222, 208], [185, 178, 166], [135, 130, 122], [95, 92, 88],
    [217, 164, 65], [240, 192, 90], [250, 218, 130], [168, 122, 44], [120, 88, 34],
    [229, 72, 77], [245, 112, 116], [176, 44, 48], [120, 32, 36], [80, 24, 28],
    [48, 164, 108], [34, 132, 84], [24, 98, 62], [18, 74, 48], [14, 54, 36],
    [59, 130, 196], [93, 160, 220], [36, 86, 136], [26, 58, 92], [245, 197, 66],
    [255, 236, 170], [108, 72, 44], [78, 50, 30], [56, 36, 22], [190, 208, 228],
    [220, 232, 245], [255, 250, 240], [255, 240, 200], [64, 184, 126], [255, 255, 255]
  ];
  for (const [r, g, b] of extras) {
    if (idx >= 256) break;
    pal[idx * 3] = r; pal[idx * 3 + 1] = g; pal[idx * 3 + 2] = b;
    idx++;
  }
  return pal;
}

const PALETTE = buildPalette();

const LUT = (() => {
  const lut = new Uint8Array(32768);
  for (let r5 = 0; r5 < 32; r5++) {
    const r = (r5 << 3) | (r5 >> 2);
    for (let g5 = 0; g5 < 32; g5++) {
      const g = (g5 << 3) | (g5 >> 2);
      for (let b5 = 0; b5 < 32; b5++) {
        const b = (b5 << 3) | (b5 >> 2);
        let best = 0;
        let bestDist = Infinity;
        for (let i = 0; i < 256; i++) {
          const dr = r - PALETTE[i * 3]!;
          const dg = g - PALETTE[i * 3 + 1]!;
          const db = b - PALETTE[i * 3 + 2]!;
          const d = dr * dr + dg * dg + db * db;
          if (d < bestDist) { bestDist = d; best = i; }
        }
        lut[(r5 << 10) | (g5 << 5) | b5] = best;
      }
    }
  }
  return lut;
})();

function quantizeFrame(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const n = w * h;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[i] = LUT[((rgba[j]! >> 3) << 10) | ((rgba[j + 1]! >> 3) << 5) | (rgba[j + 2]! >> 3)]!;
  }
  return out;
}

function lzwEncode(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const out: number[] = [minCodeSize];
  const subBlock = new Uint8Array(255);
  let subLen = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const flushSub = () => {
    if (!subLen) return;
    out.push(subLen);
    for (let i = 0; i < subLen; i++) out.push(subBlock[i]!);
    subLen = 0;
  };
  const writeBits = (code: number, size: number) => {
    bitBuf |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitBuf & 0xff;
      if (subLen === 255) flushSub();
      bitBuf >>= 8;
      bitCount -= 8;
    }
  };

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let table = new Map<number, number>();
  writeBits(clearCode, codeSize);

  let prefix = indices[0]!;
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]!;
    const key = (prefix << 8) | k;
    const found = table.get(key);
    if (found !== undefined) {
      prefix = found;
    } else {
      writeBits(prefix, codeSize);
      if (nextCode < 4096) {
        table.set(key, nextCode++);
        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        writeBits(clearCode, codeSize);
        table = new Map<number, number>();
        codeSize = minCodeSize + 1;
        nextCode = eoiCode + 1;
      }
      prefix = k;
    }
  }
  writeBits(prefix, codeSize);
  writeBits(eoiCode, codeSize);
  if (bitCount > 0) subBlock[subLen++] = bitBuf & 0xff;
  flushSub();
  out.push(0);
  return Uint8Array.from(out);
}

function encodeGif(frames: Uint8Array[], w: number, h: number, delayCs: number): Buffer {
  const chunks: Uint8Array[] = [];
  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];

  chunks.push(Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    ...u16(w), ...u16(h),
    0xf7, 0x00, 0x00
  ]));
  chunks.push(PALETTE);
  chunks.push(Uint8Array.from([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00
  ]));

  for (const frame of frames) {
    chunks.push(Uint8Array.from([0x21, 0xf9, 0x04, 0x04, ...u16(delayCs), 0x00, 0x00]));
    chunks.push(Uint8Array.from([0x2c, 0x00, 0x00, 0x00, 0x00, ...u16(w), ...u16(h), 0x00]));
    chunks.push(lzwEncode(frame, 8));
  }
  chunks.push(Uint8Array.from([0x3b]));
  return Buffer.concat(chunks);
}

// ── Clean Christmas Card Vector Renderer ─────────────────────
function drawAnimatedLights(ctx: SKRSContext2D, w: number, count: number, phase: number): void {
  const step = w / count;
  ctx.save();
  ctx.strokeStyle = 'rgba(217, 164, 65, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i <= count; i++) {
    const x = i * step;
    if (i === 0) ctx.moveTo(0, 6);
    if (i < count) ctx.quadraticCurveTo(x + step / 2, 16, x + step, 6);
  }
  ctx.stroke();

  for (let i = 0; i < count; i++) {
    const x = i * step + step / 2;
    const y = 14;
    const color = BULBS[i % BULBS.length]!;
    const pulse = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(phase + i * 1.55));

    ctx.fillStyle = '#3a3732';
    ctx.fillRect(x - 2, y - 4, 4, 4);

    ctx.globalAlpha = 0.22 + 0.38 * pulse;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y + 3, 6 + 3.5 * pulse, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.78 + 0.22 * pulse;
    ctx.beginPath();
    ctx.arc(x, y + 3, 3.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.6 + 0.4 * pulse;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x - 1, y + 1.8, 1.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawChristmasTree(ctx: SKRSContext2D, cx: number, baseY: number, phase: number): void {
  ctx.save();
  // Trunk
  ctx.fillStyle = '#6c482c';
  ctx.fillRect(cx - 11, baseY - 22, 22, 22);

  // Three layered pine tiers
  const tiers: [yTop: number, yBot: number, halfW: number, fill: string][] = [
    [baseY - 122, baseY - 20, 74, '#184a30'],
    [baseY - 156, baseY - 62, 58, '#1d5e3c'],
    [baseY - 186, baseY - 104, 40, '#24754b']
  ];
  for (const [yTop, yBot, hw, fill] of tiers) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(cx, yTop);
    ctx.lineTo(cx + hw, yBot);
    ctx.lineTo(cx - hw, yBot);
    ctx.closePath();
    ctx.fill();

    // Soft snow trim along bottom edge of tier
    ctx.strokeStyle = 'rgba(246, 241, 231, 0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - hw + 6, yBot - 1);
    ctx.lineTo(cx + hw - 6, yBot - 1);
    ctx.stroke();
  }

  // Golden garland arcs
  ctx.strokeStyle = 'rgba(240, 192, 90, 0.55)';
  ctx.lineWidth = 1.6;
  const garlands: [y: number, hw: number][] = [[baseY - 118, 28], [baseY - 82, 44], [baseY - 46, 58]];
  for (const [gy, hw] of garlands) {
    ctx.beginPath();
    ctx.moveTo(cx - hw, gy - 4);
    ctx.quadraticCurveTo(cx, gy + 12, cx + hw, gy - 4);
    ctx.stroke();
  }

  // Twinkling ornaments
  const ornaments: [dx: number, dy: number, cIdx: number][] = [
    [-14, -138, 0], [12, -124, 2], [-24, -100, 3], [0, -92, 0], [26, -96, 2],
    [-36, -64, 2], [-10, -56, 3], [18, -62, 0], [42, -52, 2], [-44, -32, 0], [8, -30, 2], [32, -28, 3]
  ];
  for (let i = 0; i < ornaments.length; i++) {
    const [dx, dy, cIdx] = ornaments[i]!;
    const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(phase + i * 1.1));
    const color = BULBS[cIdx % BULBS.length]!;
    ctx.globalAlpha = 0.28 + 0.35 * pulse;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx + dx, baseY + dy, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(cx + dx, baseY + dy, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx + dx - 1, baseY + dy - 1, 1.1, 0, Math.PI * 2);
    ctx.fill();
  }

  // Glowing 5-point star on top
  const starY = baseY - 194;
  const starPulse = 0.65 + 0.35 * (0.5 + 0.5 * Math.sin(phase));
  ctx.globalAlpha = 0.25 + 0.25 * starPulse;
  ctx.fillStyle = '#f5c542';
  ctx.beginPath();
  ctx.arc(cx, starY, 15, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 1;
  ctx.fillStyle = '#f5c542';
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 11 : 4.8;
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const sx = cx + Math.cos(a) * r;
    const sy = starY + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawAnimatedSnow(ctx: SKRSContext2D, w: number, h: number, frame: number, totalFrames: number): void {
  const tNorm = frame / totalFrames;
  ctx.save();
  for (let i = 0; i < 38; i++) {
    const s1 = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
    const s2 = Math.sin(i * 93.9898 + 11.123) * 24634.6345;
    const r1 = s1 - Math.floor(s1);
    const r2 = s2 - Math.floor(s2);
    const baseX = r1 * w;
    const baseY = r2 * h;
    const speedY = i % 3 === 0 ? 1 : 2;
    const y = (baseY + tNorm * h * speedY * 0.5) % h;
    const x = (baseX + Math.sin(tNorm * Math.PI * 2 + i) * (5 + (i % 4) * 2) + w) % w;
    const radius = 1.2 + (i % 3) * 0.75;
    ctx.globalAlpha = 0.35 + (i % 4) * 0.14;
    ctx.fillStyle = '#f6f1e7';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSparkle(ctx: SKRSContext2D, x: number, y: number, size: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = '#f5c542';
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.quadraticCurveTo(x, y, x + size, y);
  ctx.quadraticCurveTo(x, y, x, y + size);
  ctx.quadraticCurveTo(x, y, x - size, y);
  ctx.quadraticCurveTo(x, y, x, y - size);
  ctx.fill();
  ctx.restore();
}

async function renderFestiveGif(locale: Locale): Promise<Buffer> {
  const W = 900, H = 300;
  const FRAMES = 16;
  const DELAY_CS = 11;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const isTr = locale === 'tr';
  const indexedFrames: Uint8Array[] = [];

  for (let f = 0; f < FRAMES; f++) {
    const phase = (f / FRAMES) * Math.PI * 2;
    const breathe = 0.5 + 0.5 * Math.sin(phase);

    // Crisp solid dark winter midnight card background (zero radial banding!)
    ctx.fillStyle = '#111318';
    ctx.fillRect(0, 0, W, H);

    // Subtle snow ground hill at bottom
    ctx.fillStyle = '#191d26';
    ctx.beginPath();
    ctx.moveTo(0, H);
    ctx.lineTo(0, H - 26);
    ctx.quadraticCurveTo(W * 0.35, H - 42, W * 0.68, H - 24);
    ctx.quadraticCurveTo(W * 0.85, H - 16, W, H - 30);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    // Elegant thin gold inner Christmas card frame
    ctx.strokeStyle = 'rgba(217, 164, 65, 0.38)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(14, 14, W - 28, H - 28);

    // Falling snow + Christmas tree on the right + twinkling top string lights + holly corners
    drawAnimatedSnow(ctx, W, H, f, FRAMES);
    drawChristmasTree(ctx, W - 155, H - 22, phase);
    drawAnimatedLights(ctx, W, 16, phase);
    drawHollyCorner(ctx, W, 0.85);
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
    drawHollyCorner(ctx, W, 0.85);
    ctx.restore();

    // Subtle golden star sparkles
    drawSparkle(ctx, W - 255, 86, 5 + 2.5 * breathe, 0.35 + 0.6 * breathe);
    drawSparkle(ctx, W - 62, 108, 4.5 + 2 * (1 - breathe), 0.35 + 0.6 * (1 - breathe));
    drawSparkle(ctx, 52, 86, 4 + 2 * (1 - breathe), 0.3 + 0.55 * (1 - breathe));

    // Clean, warm Christmas card typography (no repetitive slogans, no clunky pills)
    const TX = 68;
    ctx.font = `500 14px ${MONO}`;
    ctx.fillStyle = '#d9a441';
    ctx.fillText(isTr ? 'DJ DIKKAT  ·  KIŞ 2026' : 'DJ DIKKAT  ·  WINTER 2026', TX, 96);

    ctx.font = `700 58px ${SANS}`;
    ctx.fillStyle = '#f6f1e7';
    ctx.fillText(isTr ? 'MUTLU YILLAR' : 'MERRY CHRISTMAS', TX, 156);
    ctx.fillStyle = '#f0c05a';
    ctx.fillText(isTr ? 'VE İYİ TATİLLER!' : '& HAPPY HOLIDAYS!', TX, 212);

    ctx.font = `400 18px ${SANS}`;
    ctx.fillStyle = '#b9b2a6';
    ctx.fillText(
      isTr ? 'Sunucunuza bol müzik, huzur ve keyifli anlar dileriz.' : 'Warm wishes, cozy nights, and great music for your server.',
      TX, 250
    );

    const img = ctx.getImageData(0, 0, W, H);
    indexedFrames.push(quantizeFrame(img.data, W, H));
  }

  return encodeGif(indexedFrames, W, H, DELAY_CS);
}

export async function buildFestivePost(guildId: string, locale: Locale) {
  const gif = await memoPromise(banners, locale, () => renderFestiveGif(locale));
  const isTr = locale === 'tr';
  const site = config.publicUrl;
  const panelUrl = /^\d{17,20}$/.test(guildId) ? `${site}/dashboard/${guildId}` : `${site}/dashboard`;

  const heading = isTr
    ? '🎄 Mutlu Yıllar ve İyi Tatiller!'
    : '🎄 Merry Christmas & Happy Holidays!';
  const body = isTr
    ? 'Sunucunuzdaki herkese sıcacık, huzurlu ve müzik dolu bir tatil dileriz! Arkadaşlarınızla güzel vakit geçirmenizi ve DJ DIKKAT ile yılbaşı şarkılarının tadını çıkarmanızı umuyoruz.\n\n`/play yılbaşı şarkıları` veya `/play christmas jingles` yazarak hemen başlayabilirsiniz.'
    : 'Wishing everyone in your server a warm, cozy, and joyful holiday season! We hope you have a great time together, enjoy the music, and spin some Christmas jingles.\n\nTry `/play christmas jingles` or `/play winter lofi` anytime to set the mood.';

  const links = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(isTr ? 'Web Panelini Aç' : 'Open Web Panel').setEmoji('🎛️').setURL(panelUrl),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(isTr ? 'Topluluk Sunucusu' : 'Community Server').setEmoji('💬').setURL(`${site}/discord`),
    new ButtonBuilder().setStyle(ButtonStyle.Secondary).setCustomId('festive:delete').setLabel(isTr ? 'Kaldır' : 'Remove').setEmoji('🗑️')
  );
  const language = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`festive:lang:${guildId || '0'}`).addOptions(LOCALES.map(l => ({
      label: t(l, `language.name.${l}`), value: l, emoji: FLAGS[l], default: l === locale
    })))
  );

  const card = new ContainerBuilder().setAccentColor(ACCENT)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(item => item.setURL(`attachment://${IMAGE}`)))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${heading}\n${body}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(links)
    .addActionRowComponents(language);

  const file = new AttachmentBuilder(gif, { name: IMAGE });
  return { components: [card], files: [file], attachments: [], flags: MessageFlags.IsComponentsV2 as const };
}

// ── Broadcast to all servers (paced, resumable, one-time per guild) ──
const PACE_MS = 1200;
const status = { running: false, total: 0, posted: 0, noChannel: 0, failed: 0, stopRequested: false, finishedAt: null as string | null };
export const festivePostStatus = () => status;

export function stopFestivePost(): void {
  if (status.running) status.stopRequested = true;
}

const todo = (client: Client<true>) => {
  const done = new Set(getConfig('festive2026Posted') ?? []);
  return [...client.guilds.cache.values()].filter(g => !done.has(g.id));
};

export function festivePostPlan(client: Client<true>) {
  const guilds = todo(client);
  return { servers: guilds.length, noChannel: guilds.filter(g => !findAnnouncementChannel(g, getGuildMemory(g.id).settings)).length };
}

export function startFestivePost(client: Client<true>): boolean {
  if (status.running) return false;
  Object.assign(status, { running: true, total: 0, posted: 0, noChannel: 0, failed: 0, stopRequested: false, finishedAt: null });
  runBroadcast(client).catch(err => console.error(`[FESTIVE] stopped: ${errMsg(err)}`))
    .finally(() => { status.running = false; status.finishedAt = new Date().toISOString(); });
  return true;
}

async function runBroadcast(client: Client<true>): Promise<void> {
  const guilds = todo(client);
  const done = new Set(getConfig('festive2026Posted') ?? []);
  status.total = guilds.length;
  console.log(`[FESTIVE] starting animated holiday card broadcast to ${guilds.length} servers`);
  let unsaved = 0;
  for (const guild of guilds) {
    if (status.stopRequested) break;
    const channel = findAnnouncementChannel(guild, getGuildMemory(guild.id).settings);
    if (!channel) {
      status.noChannel++;
    } else {
      try {
        await channel.send(await buildFestivePost(guild.id, guildLocale(guild.id, guild)));
        status.posted++;
      } catch (err) {
        status.failed++;
        console.warn(`[FESTIVE] guild=${guild.id} post failed: ${errMsg(err)}`);
      }
    }
    done.add(guild.id);
    if (++unsaved >= 10) {
      await setConfig('festive2026Posted', [...done]);
      unsaved = 0;
    }
    await new Promise(r => setTimeout(r, PACE_MS));
  }
  if (unsaved > 0) await setConfig('festive2026Posted', [...done]);
  console.log(`[FESTIVE] done: posted=${status.posted} noChannel=${status.noChannel} failed=${status.failed} total=${status.total}`);
  const note = `🎄 **Festive holiday card broadcast finished**\n• Posted: **${status.posted}** servers\n• No writable channel: **${status.noChannel}**\n• Failed: **${status.failed}**`;
  await notifyOwner('festive-2026-done', note, 0).catch(() => 0);
}
