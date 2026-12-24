/************************************************************
 * DJ DIKKAT - Music Bot
 * Synced Lyrics Engine (v2 Hardened)
 * Fetches time-synced LRC + plain lyrics from LRCLIB with
 * YouTube title cleanup, strict anti-mismatch ranking,
 * duration validation, and 30-minute LRU cache.
 * Author: Yanoee
 ************************************************************/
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
  source: 'lrclib' | null;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 300;
const FETCH_TIMEOUT_MS = 4500;

const cache = new Map<string, { at: number; data: LyricsResult }>();
const inflight = new Map<string, Promise<LyricsResult>>();

/** Strip common YouTube upload clutter so LRCLIB matches accurately. */
export function cleanTrackForLyrics(rawTitle: string, rawAuthor = ''): { title: string; artist: string } {
  let title = rawTitle
    .replace(/\s*[\(\[](?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics?|audio|hd|hq|4k|remastered|visualizer|mv|m\/v|topic|explicit|clean|live\s*performance|feat\.?[^\)\]]*|ft\.?[^\)\]]*)[\)\]]/gi, '')
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  let artist = rawAuthor
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/Official$/i, '')
    .trim();

  // If title is "Artist - Song Name", split cleanly
  const dash = title.match(/^(.{2,60}?)\s+[-–]\s+(.{2,100})$/);
  if (dash) {
    artist = dash[1]!.trim();
    title = dash[2]!.trim();
  }
  title = title.replace(/\s+(?:feat\.?|ft\.?)\s+.+$/i, '').trim();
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

async function fetchJson(url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'DJDIKKAT/8.2 (https://www.djdikkat.com)' }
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

async function lookup(title: string, artist: string, durationSec?: number): Promise<LyricsResult> {
  // 1. Try exact LRCLIB get when artist + title are known
  if (artist && title) {
    const qs = new URLSearchParams({ track_name: title, artist_name: artist });
    if (durationSec && durationSec > 10 && durationSec < 1800) qs.set('duration', String(Math.round(durationSec)));
    const exact = await fetchJson(`https://lrclib.net/api/get?${qs.toString()}`) as LrcLibItem | null;
    const mapped = exact ? toResult(exact) : null;
    if (mapped && mapped.synced) return mapped;
  }

  // 2. Fallback to LRCLIB search with strict title/artist/duration guard (prevents meme false positives!)
  const q = [artist, title].filter(Boolean).join(' ').slice(0, 120);
  if (!q) return EMPTY;
  const list = await fetchJson(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`) as LrcLibItem[] | null;
  if (!Array.isArray(list) || !list.length) return EMPTY;

  const ranked = list
    .map(item => {
      const tSim = tokenOverlap(title, item.trackName ?? '');
      const aSim = artist ? tokenOverlap(artist, item.artistName ?? '') : 0;
      const diff = (durationSec && item.duration) ? Math.abs(item.duration - durationSec) : 0;

      // Hard reject unrelated fuzzy hits (e.g., meme videos or wrong tracks)
      if (tSim < 0.52) return { item, score: -999 };
      if (artist && aSim < 0.25 && tSim < 0.85) return { item, score: -999 };
      if (durationSec && item.duration && diff > 35) return { item, score: -999 };

      let score = tSim * 40 + aSim * 25;
      if (item.syncedLyrics) score += 25;
      else if (item.plainLyrics) score += 5;
      if (durationSec && item.duration) {
        if (diff <= 5) score += 18;
        else if (diff <= 14) score += 10;
        else if (diff <= 24) score += 3;
      }
      return { item, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);

  for (const { item } of ranked) {
    const mapped = toResult(item);
    if (mapped) return mapped;
  }
  return EMPTY;
}

/** Fetch lyrics with 30-min LRU cache and in-flight request deduplication. */
export async function fetchLyrics(rawTitle: string, rawAuthor = '', durationMs = 0): Promise<LyricsResult> {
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

  const p = lookup(title, artist, durationMs > 0 ? durationMs / 1000 : undefined)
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
export function peekOrWarmLyrics(rawTitle: string, rawAuthor = '', durationMs = 0): LyricsResult | null {
  const { title, artist } = cleanTrackForLyrics(rawTitle, rawAuthor);
  const key = `${artist.toLowerCase()}::${title.toLowerCase()}::${Math.round(durationMs / 10000)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  void fetchLyrics(rawTitle, rawAuthor, durationMs);
  return null;
}
