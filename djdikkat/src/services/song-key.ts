/************************************************************
 * DJ DIKKAT - Music Bot
 * Song key + play accounting
 * What the public stats count by: one key per song (the same
 * in JS and SQL), where a song comes from, how long it was
 * really listened to and why it ended. Pure, no DB.
 * Author: Yanoee
 ************************************************************/
import { createHash } from 'node:crypto';

// ── Song key ──────────────────────────────────────────────
// SQL twin (stats-backfill.ts, the stats queries):
//   UNHEX(MD5(IF(url IS NULL OR url = '', CONCAT('t:', LOWER(TRIM(title))), LOWER(TRIM(url)))))
// SQL TRIM only drops spaces, and `url = ''` is true for a url of spaces only
// (PAD SPACE collation), so the JS side trims spaces only, too.

const trimSpaces = (s: string) => s.replace(/^ +| +$/g, '');
// MariaDB's LOWER maps one letter to one letter: Turkish İ is a plain 'i' there
// (JS adds a combining dot) and Σ is always 'σ' (JS picks 'ς' at a word's end).
const lower = (s: string) => s.replace(/İ/g, 'i').replace(/Σ/g, 'σ').toLowerCase();

/** 16-byte key of a song: its link, or its title when it has none. */
export function songKey(title: string, url: string | null | undefined): Buffer {
  const link = url ? trimSpaces(url) : '';
  const input = link ? lower(link) : 't:' + lower(trimSpaces(title));
  return createHash('md5').update(input, 'utf8').digest();
}

// ── Source ────────────────────────────────────────────────

export type SourceKey = 'youtube' | 'spotify' | 'soundcloud' | 'deezer' | 'applemusic' | 'bandcamp' | 'twitch' | 'http' | 'local' | 'other';

/**
 * Link patterns per source, on the lower-cased link. The same strings go to
 * MariaDB's REGEXP (PCRE) in the backfill, so both sides always agree.
 */
const host = (names: string) => `^https?://([^/?#@]*\\.)?(${names})(:[0-9]+)?([/?#]|$)`;
export const SOURCE_PATTERNS: readonly (readonly [SourceKey, string])[] = [
  ['youtube',    host('youtube\\.com|youtu\\.be|youtube-nocookie\\.com')],
  ['spotify',    host('spotify\\.com|spotify\\.link')],
  ['soundcloud', host('soundcloud\\.com|snd\\.sc')],
  ['deezer',     host('deezer\\.com|deezer\\.page\\.link|dzr\\.page\\.link')],
  ['applemusic', host('music\\.apple\\.com')],
  ['bandcamp',   host('bandcamp\\.com')],
  ['twitch',     host('twitch\\.tv')]
];
export const HTTP_PATTERN = '^https?://';
export const LOCAL_PATTERN = '^(file:|local:|/)';

const compiled = SOURCE_PATTERNS.map(([key, re]) => [key, new RegExp(re)] as const);

/** Where a link points: a known service, another web link ('http'), a file ('local'), or 'other'. */
export function sourceFromUrl(url: string | null | undefined): SourceKey {
  const link = url ? trimSpaces(url).toLowerCase() : '';
  if (!link) return 'other';
  for (const [key, re] of compiled) if (re.test(link)) return key;
  if (new RegExp(HTTP_PATTERN).test(link)) return 'http';
  return new RegExp(LOCAL_PATTERN).test(link) ? 'local' : 'other';
}

// NodeLink's sourceName → our key (names it uses, and a few spellings it has had).
const SOURCE_NAMES: Record<string, SourceKey> = {
  youtube: 'youtube', ytmusic: 'youtube', youtubemusic: 'youtube',
  spotify: 'spotify', soundcloud: 'soundcloud', deezer: 'deezer',
  applemusic: 'applemusic', apple: 'applemusic', itunes: 'applemusic',
  bandcamp: 'bandcamp', twitch: 'twitch', http: 'http', https: 'http', local: 'local'
};

/** A live track's source: NodeLink's own name when we know it, else judged by its link. */
export function normaliseSource(sourceName: string | null | undefined, url: string | null | undefined): SourceKey {
  const name = (sourceName ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return SOURCE_NAMES[name] ?? sourceFromUrl(url);
}

// ── Listened time ─────────────────────────────────────────
// Real audio time: wall clock while not paused. A seek moves the position but
// not the clock, so it never adds or removes time.

export interface ListenClock {
  ms: number;            // time banked by earlier unpaused stretches
  since: number | null;  // when the current unpaused stretch began (null = paused)
}

export const startClock = (now: number, paused = false): ListenClock => ({ ms: 0, since: paused ? null : now });

export function setClockPaused(clock: ListenClock, paused: boolean, now: number): void {
  if (paused && clock.since !== null) {
    clock.ms += Math.max(0, now - clock.since);
    clock.since = null;
  } else if (!paused && clock.since === null) {
    clock.since = now;
  }
}

export const readClock = (clock: ListenClock, now: number): number =>
  clock.ms + (clock.since === null ? 0 : Math.max(0, now - clock.since));

export const MAX_LISTENED_MS = 24 * 60 * 60 * 1000;

/** What goes in plays.listened_ms: the clock, never past the song's length (streams: 24 h). */
export function listenedMs(clock: ListenClock, now: number, lengthMs: number | null): number {
  const cap = lengthMs && lengthMs > 0 ? Math.min(lengthMs, MAX_LISTENED_MS) : MAX_LISTENED_MS;
  return Math.round(Math.min(readClock(clock, now), cap));
}

/** A track's length for plays.length_ms / song_meta: null for streams and unknown lengths. */
export function knownLength(length: number | null | undefined, isStream: boolean): number | null {
  return !isStream && typeof length === 'number' && Number.isFinite(length) && length > 0 && length < 2 ** 32 ? Math.round(length) : null;
}

// ── End reason ────────────────────────────────────────────

export type EndReason = 'finished' | 'skipped' | 'stopped' | 'error';

/**
 * plays.end_reason from NodeLink's end event reason and what we asked for
 * (`asked`: skip → 'skipped', Stop → 'stopped', a stuck song → 'error').
 * A load failure is an error whatever was asked; a stop nobody asked for is a stop.
 */
export function endReasonFor(nodeReason: string, asked: EndReason | null): EndReason {
  const reason = nodeReason.toUpperCase().replace(/[^A-Z]/g, '');
  if (reason === 'LOADFAILED' || reason === 'CLEANUP') return 'error';
  if (asked) return asked;
  return reason === 'STOPPED' ? 'stopped' : 'finished';
}
