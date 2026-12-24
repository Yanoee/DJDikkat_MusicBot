/************************************************************
 * DJ DIKKAT - Music Bot
 * Synced Lyrics Engine (v3 Hardened Multi-Pass)
 * Fetches time-synced LRC + plain lyrics from LRCLIB with
 * aggressive YouTube/soundtrack/remaster cleanup, primary
 * artist retry, strict anti-mismatch ranking, NodeLink
 * /loadlyrics fallback, and 30-minute LRU cache.
 * Author: Yanoee
 ************************************************************/
import type { Node } from 'shoukaku';
import { tokenOverlap } from './karaoke-eligibility.ts';

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface LyricsResult {
  found: boolean;
  synced: boolean;
  instrumental: boolean;
  trackName: string;
  artistName: string;
  durationSec: number;
  lines: LyricLine[];
  plain: string;
  source: 'lrclib' | 'nodelink' | null;
}

export interface LyricsLookupOpts {
  encodedTrack?: string;
  node?: Node | null;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 350;
const FETCH_TIMEOUT_MS = 4500;

const cache = new Map<string, { at: number; data: LyricsResult }>();
const inflight = new Map<string, Promise<LyricsResult>>();

const PAREN_NOISE_RE = /\s*[\(\[](?:[^()\[\]]*(?:official|music\s*video|lyric|video|audio|hd|hq|4k|8k|remaster|visualizer|mv|m\/v|topic|explicit|clean|live|acoustic|radio\s*edit|album\s*version|single\s*version|soundtrack|from\s*"|from\s*'|motion\s*picture|karaoke|instrumental|edit|version|mix|feat\.?|ft\.?|prod\.?)[^()\[\]]*|\d{4}\s*(?:remaster(?:ed)?|mix|version))[\)\]]/gi;

/** Strip YouTube/soundtrack/remaster clutter so LRCLIB matches studio timings accurately. */
export function cleanTrackForLyrics(rawTitle: string, rawAuthor = ''): { title: string; artist: string } {
  let title = rawTitle
    .replace(PAREN_NOISE_RE, '')
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s*\/\/\s*.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  let artist = rawAuthor
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s*Official$/i, '')
    .replace(/\s*Music$/i, '')
    .trim();

  // If title is "Artist - Song Name", split cleanly on hyphen / en-dash / em-dash
  const dash = title.match(/^(.{2,60}?)\s+[-\u2013\u2014]\s+(.{2,100})$/);
  if (dash) {
    artist = dash[1]!.trim();
    title = dash[2]!.trim();
  }
  title = title
    .replace(PAREN_NOISE_RE, '')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '')
    .replace(/\s*-\s*(?:\d{4}\s*)?remaster(?:ed)?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  artist = artist.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '').trim();
  return { title: title || rawTitle.trim(), artist };
}

/** Parse LRC text ("[01:23.45] Line") into sorted millisecond lyric lines. */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    if (!matches.length) continue;
    const text = rawLine.replace(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g, '').trim();
    for (const m of matches) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(m[3].padEnd(3, '0')) : 0;
      out.push({ timeMs: min * 60_000 + sec * 1000 + frac, text });
    }
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

interface LrcLibItem {
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

async function fetchJson(url: string, headers?: Record<string, string>): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'DJDIKKAT/8.2 (https://www.djdikkat.com)', ...(headers ?? {}) }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function toResult(item: LrcLibItem): LyricsResult | null {
  if (!item) return null;
  const durationSec = typeof item.duration === 'number' && Number.isFinite(item.duration) ? Math.round(item.duration) : 0;
  if (item.instrumental) {
    return {
      found: true, synced: false, instrumental: true,
      trackName: item.trackName ?? '', artistName: item.artistName ?? '',
      durationSec, lines: [], plain: '', source: 'lrclib'
    };
  }
  const lines = item.syncedLyrics ? parseLrc(item.syncedLyrics) : [];
  const plain = (item.plainLyrics ?? lines.map(l => l.text).join('\n')).trim();
  if (!lines.length && !plain) return null;
  return {
    found: true,
    synced: lines.length > 0,
    instrumental: false,
    trackName: item.trackName ?? '',
    artistName: item.artistName ?? '',
    durationSec,
    lines,
    plain,
    source: 'lrclib'
  };
}

const EMPTY: LyricsResult = {
  found: false, synced: false, instrumental: false,
  trackName: '', artistName: '', durationSec: 0, lines: [], plain: '', source: null
};

function pickBestLrcItem(list: LrcLibItem[], title: string, artist: string, durationSec?: number): LyricsResult | null {
  const ranked = list
    .map(item => {
      const tSim = tokenOverlap(title, item.trackName ?? '');
      const aSim = artist ? tokenOverlap(artist, item.artistName ?? '') : 0;
      const diff = (durationSec && item.duration) ? Math.abs(item.duration - durationSec) : 0;

      // Hard reject unrelated fuzzy hits (e.g., meme videos or wrong tracks)
      if (tSim < 0.50) return { item, score: -999 };
      if (artist && aSim < 0.22 && tSim < 0.85) return { item, score: -999 };
      const maxDurDiff = (tSim >= 0.78 && aSim >= 0.45) ? 45 : 35;
      if (durationSec && item.duration && diff > maxDurDiff) return { item, score: -999 };

      let score = tSim * 42 + aSim * 26;
      if (item.syncedLyrics) score += 28;
      else if (item.plainLyrics) score += 5;
      if (durationSec && item.duration) {
        if (diff <= 5) score += 18;
        else if (diff <= 14) score += 10;
        else if (diff <= 25) score += 4;
      }
      return { item, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);

  for (const { item } of ranked) {
    const mapped = toResult(item);
    if (mapped) return mapped;
  }
  return null;
}

async function fetchNodeLinkLyrics(node: Node, encodedTrack: string, title: string, artist: string, durationSec?: number): Promise<LyricsResult | null> {
  try {
    const rest = node.rest as unknown as { url?: string; auth?: string };
    const baseUrl = rest?.url;
    const auth = rest?.auth;
    if (!baseUrl || !auth) return null;
    const raw = await fetchJson(
      `${baseUrl}/loadlyrics?encodedTrack=${encodeURIComponent(encodedTrack)}`,
      { Authorization: auth }
    ) as { loadType?: string; data?: { synced?: boolean; lines?: { time?: number; text?: string; line?: string }[] } } | null;
    if (!raw || raw.loadType !== 'lyrics' || !raw.data || !Array.isArray(raw.data.lines)) return null;
    const lines: LyricLine[] = raw.data.lines
      .map(l => ({ timeMs: Number(l.time) || 0, text: String(l.text ?? l.line ?? '').trim() }))
      .filter(l => l.text.length > 0);
    if (!lines.length) return null;
    const hasTiming = lines.some(l => l.timeMs > 0);
    return {
      found: true,
      synced: hasTiming && lines.length >= 4,
      instrumental: false,
      trackName: title,
      artistName: artist,
      durationSec: durationSec ? Math.round(durationSec) : 0,
      lines: hasTiming ? lines : [],
      plain: lines.map(l => l.text).join('\n'),
      source: 'nodelink'
    };
  } catch {
    return null;
  }
}

async function lookup(title: string, artist: string, durationSec?: number, opts?: LyricsLookupOpts): Promise<LyricsResult> {
  let bestPlain: LyricsResult | null = null;

  // Pass 1: exact LRCLIB get when artist + title are known
  if (artist && title) {
    const qs = new URLSearchParams({ track_name: title, artist_name: artist });
    if (durationSec && durationSec > 10 && durationSec < 1800) qs.set('duration', String(Math.round(durationSec)));
    const exact = await fetchJson(`https://lrclib.net/api/get?${qs.toString()}`) as LrcLibItem | null;
    const mapped = exact ? toResult(exact) : null;
    if (mapped?.synced) return mapped;
    if (mapped) bestPlain = mapped;
  }

  // Pass 2: LRCLIB search with artist + cleaned title
  const q = [artist, title].filter(Boolean).join(' ').slice(0, 120);
  if (q) {
    const list = await fetchJson(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`) as LrcLibItem[] | null;
    if (Array.isArray(list) && list.length) {
      const hit = pickBestLrcItem(list, title, artist, durationSec);
      if (hit?.synced) return hit;
      if (hit && !bestPlain) bestPlain = hit;
    }
  }

  // Pass 3: primary artist retry (handles "Tom Jobim, Frank Sinatra", "Queen & David Bowie")
  const primaryArtist = artist.split(/\s*(?:,|&|\bx\b|×|\band\b|\bwith\b)\s*/i)[0]?.trim() ?? '';
  if (primaryArtist && primaryArtist.toLowerCase() !== artist.toLowerCase() && title) {
    const q2 = `${primaryArtist} ${title}`.slice(0, 120);
    const list2 = await fetchJson(`https://lrclib.net/api/search?q=${encodeURIComponent(q2)}`) as LrcLibItem[] | null;
    if (Array.isArray(list2) && list2.length) {
      const hit2 = pickBestLrcItem(list2, title, primaryArtist, durationSec);
      if (hit2?.synced) return hit2;
      if (hit2 && !bestPlain) bestPlain = hit2;
    }
  }

  // Pass 4: title-only search with artist verification (catches mismatched channel uploaders)
  if (title && artist) {
    const list3 = await fetchJson(`https://lrclib.net/api/search?track_name=${encodeURIComponent(title.slice(0, 100))}`) as LrcLibItem[] | null;
    if (Array.isArray(list3) && list3.length) {
      const hit3 = pickBestLrcItem(list3, title, primaryArtist || artist, durationSec);
      if (hit3?.synced) return hit3;
      if (hit3 && !bestPlain) bestPlain = hit3;
    }
  }

  // Pass 5: NodeLink built-in /loadlyrics fallback
  if (opts?.node && opts?.encodedTrack) {
    const nl = await fetchNodeLinkLyrics(opts.node, opts.encodedTrack, title, artist, durationSec);
    if (nl?.synced) return nl;
    if (nl && !bestPlain) bestPlain = nl;
  }

  return bestPlain ?? EMPTY;
}

/** Fetch lyrics with 30-min LRU cache and in-flight request deduplication. */
export async function fetchLyrics(rawTitle: string, rawAuthor = '', durationMs = 0, opts?: LyricsLookupOpts): Promise<LyricsResult> {
  const { title, artist } = cleanTrackForLyrics(rawTitle, rawAuthor);
  const key = `${artist.toLowerCase()}::${title.toLowerCase()}::${Math.round(durationMs / 10000)}`;
  const now = Date.now();

  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.data;
  }

  const running = inflight.get(key);
  if (running) return running;

  const p = lookup(title, artist, durationMs > 0 ? durationMs / 1000 : undefined, opts)
    .then(data => {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), data });
      return data;
    })
    .catch(() => EMPTY)
    .finally(() => { inflight.delete(key); });

  inflight.set(key, p);
  return p;
}

/** Synchronous cache read for fast Stage polls (kicks off background fetch if not cached yet). */
export function peekOrWarmLyrics(rawTitle: string, rawAuthor = '', durationMs = 0, opts?: LyricsLookupOpts): LyricsResult | null {
  const { title, artist } = cleanTrackForLyrics(rawTitle, rawAuthor);
  const key = `${artist.toLowerCase()}::${title.toLowerCase()}::${Math.round(durationMs / 10000)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  void fetchLyrics(rawTitle, rawAuthor, durationMs, opts);
  return null;
}
