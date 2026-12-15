/************************************************************
 * DJ DIKKAT - Music Bot
 * Remote images
 * Safe download and decode for pictures the bot draws on its
 * cards (artwork, avatars, welcome backgrounds). The URLs come
 * from admins and track sources, so: https on a real host name,
 * no redirects, no compressed bodies, a running byte cap, and
 * a pixel cap read from the file header BEFORE decoding (a
 * small file can still claim 30000×30000 pixels).
 * Author: Yanoee
 ************************************************************/
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Image } from '@napi-rs/canvas';

/** Largest width or height the bot decodes. */
export const MAX_IMAGE_SIDE = 4096;

/** An https URL on a real host name (no IP literals, no localhost), else null. */
export function safeImageUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (!host || host === 'localhost' || host.endsWith('.localhost') || /^[\d.]+$|:/.test(host)) return null;
  return u;
}

const be16 = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const be32 = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
const le16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const le24 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

/** Pixel size from a PNG, JPEG, WebP or GIF header; null for anything else or a cut-off header. */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  // PNG: signature, then the IHDR chunk with width and height
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && ascii(b, 12, 4) === 'IHDR') {
    return { width: be32(b, 16), height: be32(b, 20) };
  }
  // GIF: logical screen size
  if (b.length >= 10 && ascii(b, 0, 4) === 'GIF8') return { width: le16(b, 6), height: le16(b, 8) };
  // WebP: lossy (VP8), lossless (VP8L) or extended (VP8X)
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const kind = ascii(b, 12, 4);
    if (kind === 'VP8 ') return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff };
    if (kind === 'VP8L' && b[20] === 0x2f) {
      const b1 = b[22]!, b2 = b[23]!, b3 = b[24]!;
      return { width: 1 + (((b1 & 0x3f) << 8) | b[21]!), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    }
    if (kind === 'VP8X') return { width: 1 + le24(b, 24), height: 1 + le24(b, 27) };
    return null;
  }
  // JPEG: walk the segments to the first frame header (SOF0..SOF15 except DHT, JPG, DAC)
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 3 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      if (marker === 0xff) { i++; continue; }                                    // fill byte
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; } // no length
      if (marker === 0xd9 || marker === 0xda) return null;                       // end / scan before a frame
      const len = be16(b, i + 2);
      if (len < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return i + 8 < b.length ? { width: be16(b, i + 7), height: be16(b, i + 5) } : null;
      }
      i += 2 + len;
    }
  }
  return null;
}

/** True when the header names a size the bot may decode. */
export function decodable(b: Uint8Array, maxSide = MAX_IMAGE_SIDE): boolean {
  const size = imageSize(b);
  return !!size && size.width > 0 && size.height > 0 && size.width <= maxSide && size.height <= maxSide;
}

/**
 * Downloads an image body. Throws on anything off: a bad URL, a redirect, a non-2xx,
 * a compressed body (a gzip bomb would get past the byte cap), or more than maxBytes.
 * `imageType` also requires an image/* content type.
 */
export async function fetchImageBytes(raw: string, opts: { timeoutMs: number; maxBytes: number; imageType?: boolean }): Promise<Buffer> {
  const url = safeImageUrl(raw);
  if (!url) throw new Error('image url refused');
  const res = await fetch(url, {
    signal: AbortSignal.timeout(opts.timeoutMs), redirect: 'error',
    headers: { 'Accept-Encoding': 'identity', Accept: 'image/*' }
  });
  const encoding = (res.headers.get('content-encoding') ?? '').trim().toLowerCase();
  const refuse = !res.ok || !res.body || (encoding !== '' && encoding !== 'identity')
    || (opts.imageType && !(res.headers.get('content-type') ?? '').startsWith('image/'))
    || Number(res.headers.get('content-length') ?? 0) > opts.maxBytes;
  if (refuse) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`image refused (${res.status}${encoding ? `, ${encoding}` : ''})`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body!) {
    size += chunk.byteLength;
    if (size > opts.maxBytes) throw new Error('image too big'); // leaving the loop cancels the stream
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Decodes only after the header passed the pixel cap; checks the decoded size again. */
export async function decodeCapped(buf: Buffer, maxSide = MAX_IMAGE_SIDE): Promise<Image | null> {
  if (!decodable(buf, maxSide)) return null;
  const img = await loadImage(buf);
  return img.width > 0 && img.height > 0 && img.width <= maxSide && img.height <= maxSide ? img : null;
}

/** The image scaled down so its longer side is at most `max` px (smaller ones are returned as they are). */
export async function shrink(img: Image, max: number): Promise<Image> {
  const scale = max / Math.max(img.width, img.height);
  if (scale >= 1) return img;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = createCanvas(w, h);
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  return loadImage(await canvas.encode('png'));
}
