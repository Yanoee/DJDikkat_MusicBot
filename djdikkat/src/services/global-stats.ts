/************************************************************
 * DJ DIKKAT - Music Bot
 * Global stats
 * The public, bot-wide numbers behind the website's /stats page:
 * plays, hours of music, new songs, servers joined / left, top
 * songs and artists, trends, records and milestones.
 * Author: Yanoee
 *
 * Built from MariaDB every 5 minutes (the all-time heavy parts
 * every 30), one statement at a time so the bot's own writes
 * never wait on a full pool. A failed build keeps the last good
 * snapshot. `live` is redone on every request from the client
 * cache. The snapshot never holds user IDs / names, guild IDs
 * or guild names.
 *
 * Days are Europe/Istanbul calendar days (fixed UTC+3: Turkey
 * has no DST since 2016, and named zones may be missing in
 * MariaDB). Plays are stored in UTC.
 *
 * bot_config names: statsPeaks and statsMilestones (written here),
 * statsHidden (read: lowercase title substrings kept off the public
 * lists).
 *
 * A play that failed before any audio (end_reason 'error' with 0 ms
 * listened) is not a play: every query leaves those rows out.
 ************************************************************/
import type { Client } from 'discord.js';
import * as db from './db.ts';
import type { SqlParam } from './db.ts';
import { sourceFromUrl } from './song-key.ts';
import { getFeatures, getTransitions } from './features.ts';
import { getWelcome } from './greeting.ts';
import { guildLocale } from './locale.ts';
import { totalPlays } from './stats.ts';
import { getActiveGuildIds, peekState } from '../music/state.ts';
import { errMsg } from '../lib/errors.ts';

// ── Public shape (the website codes against this) ─────────

export type RangeKey = 'day' | 'week' | 'month' | 'all';
export type SourceKey = 'youtube' | 'spotify' | 'soundcloud' | 'deezer' | 'applemusic' | 'bandcamp' | 'twitch' | 'http' | 'local' | 'other';
export interface SongRef { title: string; author: string | null; artwork: string | null; url: string | null; source: SourceKey }
export interface RangeStats {
  plays: number; newSongs: number;               // newSongs = song_meta.first_at inside the range
  listenedMs: number; estimatedMs: number;       // estimatedMs ⊆ listenedMs
  listeners: number;                             // distinct user_id
  activeServers: number;                         // distinct guild_id with ≥ 1 play
  serversJoined: number; serversLeft: number;    // guild_events (for 'all': all events incl. backfill)
  skips: number; finished: number;               // end_reason counts (only rows that have one)
  avgLengthMs: number;                           // avg known length of the range's plays (0 if none)
  autoplayPlays: number;
}
export interface DayPoint { d: string; plays: number; listenedMs: number; newSongs: number; joined: number; left: number; listeners: number }
export interface PublicStats {
  v: 1;
  generatedAt: string;                 // ISO UTC
  since: string | null;                // first play ever, ISO UTC
  live: { servers: number; members: number; playingServers: number; listeningNow: number;
          peakToday: number; peakEver: { n: number; at: string | null } };
  ranges: Record<RangeKey, RangeStats>;
  days: DayPoint[];                    // exactly 30, oldest first, last = today (zero-filled)
  growth: { d: string; servers: number }[];  // server count at the end of each TRT day from the first event to today, last = live
                                             // count; > 400 days → one point per week (keep the last day)
  heatmap: number[][];                 // [7][24] plays in the last 30 days; row 0 = Monday … 6 = Sunday; hour in TRT
  sources: Record<'month' | 'all', { key: SourceKey; plays: number }[]>;   // sorted desc, zeros dropped
  top: Record<RangeKey, { songs: (SongRef & { plays: number })[]; artists: { name: string; plays: number; artwork: string | null }[] }>; // 10 each
  trending: (SongRef & { plays: number; prev: number; rank: number; prevRank: number | null })[];  // this 7 days vs the 7 before, ≤ 10, rank asc
  records: {
    mostPlayed: (SongRef & { plays: number }) | null;          // all time
    longestSong: (SongRef & { lengthMs: number }) | null;      // non-stream, ≤ 12 h
    busiestDay: { d: string; plays: number } | null;
    peakListeners: { n: number; at: string | null };
    topDayToday: (SongRef & { plays: number }) | null;         // most replayed song today
  };
  features: { autoplay: number; transitions: number; radio: number; welcome: number;
              languages: { code: string; servers: number }[] };   // servers with each on; languages desc
  milestones: { kind: 'plays' | 'servers' | 'hours'; value: number; at: string }[];   // reached, oldest first
  next: { kind: 'plays' | 'servers' | 'hours'; value: number; current: number }[];    // one per kind
  backfill: { done: number; total: number };   // song_meta lookups finished vs to do (page shows "still counting old songs")
}

type SongStat = SongRef & { plays: number };
type ArtistStat = PublicStats['top'][RangeKey]['artists'][number];
type TrendStat = PublicStats['trending'][number];
type Milestone = PublicStats['milestones'][number];
type MilestoneKind = Milestone['kind'];

// ── Constants ─────────────────────────────────────────────

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TRT_MS = 3 * HOUR_MS;
const CAP_MS = 4 * HOUR_MS;                 // one play never counts more than 4 h
const LONGEST_MAX_MS = 12 * HOUR_MS;
const AVG_FALLBACK_MS = 210_000;
const FIRST_BUILD_MS = 20_000;
const BUILD_EVERY_MS = 5 * 60_000;
const HEAVY_EVERY_MS = 30 * 60_000;
const SAMPLE_EVERY_MS = 60_000;
const PERSIST_EVERY_MS = 5 * 60_000;
const TOP_N = 10;
const SONG_POOL = 60;     // candidates per list, so exclusions still leave 10
const ARTIST_POOL = 40;
const TREND_POOL = 100;
const PREV_POOL = 300;
const WEEKLY_AFTER = 400; // growth points before it thins to one per week
const LIGHT_S = 15;       // max_statement_time per statement
const HEAVY_S = 30;

export const MILESTONES: Record<MilestoneKind, readonly number[]> = {
  plays: [1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 2500000, 5000000],
  servers: [10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
  hours: [10, 100, 500, 1000, 2500, 5000, 10000, 25000, 50000]
};

const SOURCE_KEYS: readonly SourceKey[] = ['youtube', 'spotify', 'soundcloud', 'deezer', 'applemusic', 'bandcamp', 'twitch', 'http', 'local', 'other'];
const PUBLIC_SOURCES: readonly SourceKey[] = ['youtube', 'spotify', 'soundcloud', 'deezer', 'applemusic', 'bandcamp', 'twitch'];
// Hosts a public song link may point to (subdomains too: www., m., artist.bandcamp.com …).
const PLAY_HOSTS = ['youtube.com', 'youtu.be', 'music.youtube.com', 'open.spotify.com', 'soundcloud.com', 'deezer.com', 'music.apple.com', 'bandcamp.com', 'twitch.tv'];
// The website's CSP img-src hosts; anything else would be a broken image (or a tracker).
const ART_HOSTS = ['i.ytimg.com', 'img.youtube.com', 'i.scdn.co', 'yt3.ggpht.com', 'lh3.googleusercontent.com', 'yt3.googleusercontent.com'];
const ART_WILDCARDS = ['.sndcdn.com', '.dzcdn.net'];

// ── Pure helpers (exported for the tests) ─────────────────

/** TRT calendar day of a UTC instant, YYYY-MM-DD. */
export function trtDay(ms: number): string {
  return new Date(ms + TRT_MS).toISOString().slice(0, 10);
}

/** The UTC instant a TRT day starts (00:00 TRT = 21:00 UTC the day before). */
export function dayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) - TRT_MS;
}

export function addDays(day: string, n: number): string {
  return trtDay(dayStartMs(day) + n * DAY_MS);
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayIndex(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** n days ending today, oldest first. */
export function lastDays(today: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));
}

/** Where each range starts (UTC ms); week/month count today as their last day. */
export function windows(nowMs: number) {
  const today = trtDay(nowMs);
  return {
    today,
    day: dayStartMs(today),
    week: dayStartMs(addDays(today, -6)),
    prevWeek: dayStartMs(addDays(today, -13)),
    month: dayStartMs(addDays(today, -29))
  };
}

/** A hours milestone is day-precise: noon TRT, so the date reads the same in every time zone ±9 h. */
const dayIso = (day: string) => new Date(dayStartMs(day) + 12 * HOUR_MS).toISOString();

export function normSource(raw: unknown): SourceKey {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[\s_-]/g, '') : '';
  if (s === 'ytmusic' || s === 'youtubemusic') return 'youtube';
  if (s === 'apple' || s === 'itunes') return 'applemusic';
  return SOURCE_KEYS.includes(s as SourceKey) ? s as SourceKey : 'other';
}

const parseUrl = (value: unknown): URL | null => {
  if (typeof value !== 'string' || !value || value.length > 1024) return null;
  try { return new URL(value); } catch { return null; }
};
const hostIn = (host: string, list: readonly string[]) => list.some(h => host === h || host.endsWith(`.${h}`));

/** A song link on one of the public music hosts (no credentials, no port). */
export function isPublicUrl(value: unknown): boolean {
  const u = parseUrl(value);
  return !!u && (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.port
    && hostIn(u.hostname.toLowerCase(), PLAY_HOSTS);
}

/** The link the page may show: public host and https, else null. The query is dropped (share
 *  links carry per-user tokens such as Spotify's ?si=), except the video id of a youtube.com/watch link. */
export function publicUrl(value: unknown): string | null {
  const u = isPublicUrl(value) ? parseUrl(value) : null;
  if (!u || u.protocol !== 'https:') return null;
  const v = u.pathname === '/watch' ? u.searchParams.get('v') : null;
  u.search = v ? `?v=${encodeURIComponent(v)}` : '';
  u.hash = '';
  return u.toString();
}

/** Artwork only from the CSP's image hosts, https only. */
export function publicArtwork(value: unknown): string | null {
  const u = parseUrl(value);
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  return ART_HOSTS.includes(host) || ART_WILDCARDS.some(w => host.endsWith(w)) ? value as string : null;
}

/** bot_config statsHidden: a JSON array of lowercase substrings; anything else = none. */
export function parseHidden(raw: unknown): string[] {
  let list: unknown = raw;
  if (typeof raw === 'string') { try { list = JSON.parse(raw); } catch { return []; } }
  return Array.isArray(list)
    ? [...new Set(list.filter((s): s is string => typeof s === 'string').map(s => s.trim().toLowerCase()).filter(Boolean))].slice(0, 500)
    : [];
}

export function isHidden(text: string | null | undefined, hidden: readonly string[]): boolean {
  if (!text || !hidden.length) return false;
  const low = text.toLowerCase();
  return hidden.some(h => low.includes(h));
}

/** "Artist - Topic" (YouTube's auto channels) → "Artist"; placeholders → null. */
export function cleanArtist(raw: string | null | undefined): string | null {
  const name = (raw ?? '').replace(/\s+-\s+topic$/i, '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return !name || /^(unknown( artist)?|various artists|-)$/i.test(name) ? null : name;
}

/** A played row of `plays` (the newest play of a song or an artist). */
export interface PlayRow { id: number; key: string | null; title: string; url: string | null; artwork: string | null; author: string | null; source: string | null }
/** A song_meta row (missing while the backfill hasn't reached the song). */
export interface MetaRow { title: string; author: string | null; url: string | null; artwork: string | null; source: string | null; lengthMs: number | null; isStream: boolean | null }
export interface CountRow { key: string; plays: number; lastId: number }
export interface ArtistRow { name: string; plays: number; lastId: number }
export type Ranked = SongStat & { key: string; rank: number };

/**
 * The public face of a song, or null when it must stay off the lists:
 * local / http sources, links off the music hosts (or none), hidden titles.
 */
export function songRef(play: PlayRow | undefined, meta: MetaRow | undefined, hidden: readonly string[]): SongRef | null {
  const title = (meta?.title || play?.title || '').trim();
  const url = play?.url || meta?.url || null;
  if (!title || !isPublicUrl(url)) return null;
  const source = normSource(play?.source ?? meta?.source ?? sourceFromUrl(url as string));
  if (source === 'local' || source === 'http') return null;
  if (isHidden(title, hidden) || isHidden(play?.title, hidden)) return null;
  return {
    title: title.slice(0, 200),
    author: cleanArtist(meta?.author ?? play?.author),
    artwork: publicArtwork(play?.artwork) ?? publicArtwork(meta?.artwork),
    url: publicUrl(url),
    source
  };
}

/** Counted songs (most played first) → the public ones, ranked 1.. after exclusions. */
export function rankSongs(rows: readonly CountRow[], plays: ReadonlyMap<number, PlayRow>, metas: ReadonlyMap<string, MetaRow>,
  hidden: readonly string[], limit: number): Ranked[] {
  const out: Ranked[] = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    const ref = songRef(plays.get(r.lastId), metas.get(r.key), hidden);
    if (ref) out.push({ ...ref, plays: r.plays, key: r.key, rank: out.length + 1 });
  }
  return out;
}

const stripRank = ({ key: _key, rank: _rank, ...song }: Ranked): SongStat => song;

/** Counted artist names → merged after cleaning ("X - Topic" = "X"), hidden names dropped, top `limit`. */
export function rankArtists(rows: readonly ArtistRow[], plays: ReadonlyMap<number, PlayRow>, metas: ReadonlyMap<string, MetaRow>,
  hidden: readonly string[], limit: number): ArtistStat[] {
  // artId = the play the artwork came from: the newest play with a usable picture wins.
  const merged = new Map<string, ArtistStat & { artId: number }>();
  for (const r of rows) {
    const name = cleanArtist(r.name);
    if (!name || isHidden(name, hidden)) continue;
    const play = plays.get(r.lastId);
    const art = publicArtwork(play?.artwork) ?? publicArtwork(play?.key ? metas.get(play.key)?.artwork : null);
    const id = name.toLowerCase();
    const seen = merged.get(id);
    if (!seen) { merged.set(id, { name, plays: r.plays, artwork: art, artId: art ? r.lastId : 0 }); continue; }
    seen.plays += r.plays;
    if (art && r.lastId > seen.artId) { seen.artwork = art; seen.artId = r.lastId; }
  }
  return [...merged.values()]
    .sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name, plays: n, artwork }) => ({ name, plays: n, artwork }));
}

/**
 * Trending: the 10 songs that gained most this 7 days over the 7 before (at least 2 plays, and more
 * than before), shown in this week's chart order. `prevRank` = last week's chart place, null = not in it.
 */
export function pickTrending(cur: readonly Ranked[], prevChart: readonly Ranked[], prevCounts: ReadonlyMap<string, number>, limit = TOP_N): TrendStat[] {
  const before = new Map(prevChart.map(r => [r.key, r]));
  return cur
    .map(r => ({ r, prev: before.get(r.key)?.plays ?? prevCounts.get(r.key) ?? 0, prevRank: before.get(r.key)?.rank ?? null }))
    .filter(x => x.r.plays >= 2 && x.r.plays > x.prev)
    .sort((a, b) => (b.r.plays - b.prev) - (a.r.plays - a.prev) || b.r.plays - a.r.plays || a.r.rank - b.r.rank)
    .slice(0, limit)
    .sort((a, b) => a.r.rank - b.r.rank)
    .map(({ r, prev, prevRank }) => ({ ...stripRank(r), prev, rank: r.rank, prevRank }));
}

/** Servers: the first moment the running join − leave count reached each threshold. */
export function serverMilestones(events: readonly EventRow[], thresholds: readonly number[] = MILESTONES.servers): Milestone[] {
  const out: Milestone[] = [];
  let count = 0;
  let next = 0;
  for (const e of events) {
    count += e.kind === 'join' ? 1 : -1;
    while (next < thresholds.length && count >= thresholds[next]!) out.push({ kind: 'servers', value: thresholds[next++]!, at: e.at.toISOString() });
  }
  return out;
}

/** Hours: the TRT day the running listened total crossed each threshold (day precision). */
export function hoursMilestones(days: readonly { d: string; ms: number }[], thresholds: readonly number[] = MILESTONES.hours): Milestone[] {
  const out: Milestone[] = [];
  let total = 0;
  let next = 0;
  for (const day of days) {
    total += day.ms;
    while (next < thresholds.length && total >= thresholds[next]! * HOUR_MS) out.push({ kind: 'hours', value: thresholds[next++]!, at: dayIso(day.d) });
  }
  return out;
}

/** The next goal per kind; past the last threshold it keeps doubling. */
export function nextMilestones(current: Record<MilestoneKind, number>): PublicStats['next'] {
  return (['plays', 'servers', 'hours'] as const).map(kind => {
    const list = MILESTONES[kind];
    let value = list.find(t => t > current[kind]) ?? list[list.length - 1]!;
    while (value <= current[kind]) value *= 2;
    return { kind, value, current: current[kind] };
  });
}

/**
 * Server count at the end of each TRT day since the first event, counted BACKWARD from the live count:
 * end of day d = live − joins after d + leaves after d (≥ 0). Missing old join events then only make
 * the early days lower, never the last day jump.
 */
export function growthSeries(events: readonly EventRow[], today: string, live: number): PublicStats['growth'] {
  const first = events.length ? trtDay(events[0]!.at.getTime()) : today;
  if (first >= today) return [{ d: today, servers: live }];
  const net = new Map<string, number>();
  for (const e of events) {
    const d = trtDay(e.at.getTime());
    net.set(d, (net.get(d) ?? 0) + (e.kind === 'join' ? 1 : -1));
  }
  const points: PublicStats['growth'] = [];
  let count = live;
  for (let d = today; d >= first; d = addDays(d, -1)) {
    points.push({ d, servers: Math.max(0, count) });
    count -= net.get(d) ?? 0; // the count at the end of the day before
  }
  points.reverse();
  if (points.length <= WEEKLY_AFTER) return points;
  const last = points.length - 1;
  return points.filter((_, i) => (last - i) % 7 === 0);
}

/** Listening peaks; `day` is the TRT day `today` belongs to. */
export interface Peaks { day: string; today: number; ever: { n: number; at: string | null } }

export function parsePeaks(raw: unknown): Peaks {
  let v: unknown = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { v = null; } }
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const ever = (o.ever && typeof o.ever === 'object' ? o.ever : {}) as Record<string, unknown>;
  const count = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
  return {
    day: typeof o.day === 'string' ? o.day : '',
    today: count(o.today),
    ever: { n: count(ever.n), at: typeof ever.at === 'string' ? ever.at : null }
  };
}

/** Folds a listener sample into the peaks; true when something changed (peakToday resets at TRT midnight). */
export function notePeak(peaks: Peaks, n: number, nowMs: number): boolean {
  let changed = false;
  const day = trtDay(nowMs);
  if (peaks.day !== day) { peaks.day = day; peaks.today = 0; changed = true; }
  if (n > peaks.today) { peaks.today = n; changed = true; }
  if (n > peaks.ever.n) { peaks.ever = { n, at: new Date(nowMs).toISOString() }; changed = true; }
  return changed;
}

// ── Assembling the snapshot (pure) ────────────────────────

/** Sums of one group of plays (one TRT day, hour and source; or one day and source). */
export interface AggRow {
  d: string; h: number; s: string | null;
  plays: number; listened: number; estimated: number; skips: number; finished: number; auto: number; lenSum: number; lenN: number;
}
export interface EventRow { kind: 'join' | 'leave'; at: Date }

export interface AssembleInput {
  now: number;
  window: AggRow[];                     // the last 30 TRT days, by day + hour + source
  historic: AggRow[];                   // every play before the window, by day + source (h = 0)
  dayListeners: ReadonlyMap<string, number>;
  distinct: Record<RangeKey, { listeners: number; servers: number }>;
  newSongs: ReadonlyMap<string, number>; // song_meta.first_at per TRT day, last 30 days
  songTotal: number;
  events: EventRow[];                   // every guild event, oldest first
  top: PublicStats['top'];
  trending: PublicStats['trending'];
  longest: PublicStats['records']['longestSong'];
  since: string | null;
  playsReached: Milestone[];
  liveServers: number;
  peakEver: Peaks['ever'];
  backfill: PublicStats['backfill'];
  features: PublicStats['features'];
}

type Sums = Omit<AggRow, 'd' | 'h' | 's'>;
const emptySums = (): Sums => ({ plays: 0, listened: 0, estimated: 0, skips: 0, finished: 0, auto: 0, lenSum: 0, lenN: 0 });
function addSums(dst: Sums, src: Sums): Sums {
  for (const k of Object.keys(dst) as (keyof Sums)[]) dst[k] += src[k];
  return dst;
}

function rangeStats(sums: Sums, distinct: { listeners: number; servers: number }, newSongs: number, joined: number, left: number): RangeStats {
  return {
    plays: sums.plays, newSongs,
    listenedMs: Math.round(sums.listened), estimatedMs: Math.round(Math.min(sums.estimated, sums.listened)),
    listeners: distinct.listeners, activeServers: distinct.servers,
    serversJoined: joined, serversLeft: left,
    skips: sums.skips, finished: sums.finished,
    avgLengthMs: sums.lenN ? Math.round(sums.lenSum / sums.lenN) : 0,
    autoplayPlays: sums.auto
  };
}

function sourceList(counts: ReadonlyMap<SourceKey, number>): { key: SourceKey; plays: number }[] {
  return [...counts].filter(([, n]) => n > 0).map(([key, plays]) => ({ key, plays }))
    .sort((a, b) => b.plays - a.plays || a.key.localeCompare(b.key));
}

/** Everything but `live`, from the query results. */
export function assemble(input: AssembleInput): Omit<PublicStats, 'live'> {
  const { today } = windows(input.now);
  const days30 = lastDays(today, 30);
  const inWindow = new Set(days30);

  const perDay = new Map<string, Sums>();
  const heatmap = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const srcMonth = new Map<SourceKey, number>();
  for (const r of input.window) {
    if (!inWindow.has(r.d)) continue;
    addSums(perDay.get(r.d) ?? perDay.set(r.d, emptySums()).get(r.d)!, r);
    if (r.h >= 0 && r.h < 24) heatmap[weekdayIndex(r.d)]![r.h]! += r.plays;
    const s = normSource(r.s);
    srcMonth.set(s, (srcMonth.get(s) ?? 0) + r.plays);
  }
  const histDay = new Map<string, Sums>();
  const srcAll = new Map(srcMonth);
  const hist = emptySums();
  for (const r of input.historic) {
    if (inWindow.has(r.d)) continue; // never count a day twice
    addSums(histDay.get(r.d) ?? histDay.set(r.d, emptySums()).get(r.d)!, r);
    addSums(hist, r);
    const s = normSource(r.s);
    srcAll.set(s, (srcAll.get(s) ?? 0) + r.plays);
  }

  const joinedOn = new Map<string, number>();
  const leftOn = new Map<string, number>();
  let joinedAll = 0;
  let leftAll = 0;
  for (const e of input.events) {
    const d = trtDay(e.at.getTime());
    const map = e.kind === 'join' ? joinedOn : leftOn;
    map.set(d, (map.get(d) ?? 0) + 1);
    if (e.kind === 'join') joinedAll++; else leftAll++;
  }

  const days: DayPoint[] = days30.map(d => {
    const s = perDay.get(d) ?? emptySums();
    return { d, plays: s.plays, listenedMs: Math.round(s.listened), newSongs: input.newSongs.get(d) ?? 0,
      joined: joinedOn.get(d) ?? 0, left: leftOn.get(d) ?? 0, listeners: input.dayListeners.get(d) ?? 0 };
  });

  const span = (n: number) => {
    const list = days30.slice(-n);
    const sums = list.reduce((acc, d) => addSums(acc, perDay.get(d) ?? emptySums()), emptySums());
    const count = (pick: (p: DayPoint) => number) => days.slice(-n).reduce((a, p) => a + pick(p), 0);
    return { sums, newSongs: count(p => p.newSongs), joined: count(p => p.joined), left: count(p => p.left) };
  };
  const dayR = span(1);
  const weekR = span(7);
  const monthR = span(30);
  const allSums = addSums({ ...hist }, monthR.sums);
  const allDistinct = {
    listeners: Math.max(input.distinct.all.listeners, input.distinct.month.listeners),
    servers: Math.max(input.distinct.all.servers, input.distinct.month.servers)
  };
  const ranges: Record<RangeKey, RangeStats> = {
    day: rangeStats(dayR.sums, input.distinct.day, dayR.newSongs, dayR.joined, dayR.left),
    week: rangeStats(weekR.sums, input.distinct.week, weekR.newSongs, weekR.joined, weekR.left),
    month: rangeStats(monthR.sums, input.distinct.month, monthR.newSongs, monthR.joined, monthR.left),
    all: rangeStats(allSums, allDistinct, Math.max(input.songTotal, monthR.newSongs), joinedAll, leftAll)
  };

  // Every day with plays, oldest first: busiest day and the hours milestones.
  const allDays = [...histDay.entries(), ...days30.filter(d => perDay.has(d)).map(d => [d, perDay.get(d)!] as const)]
    .sort((a, b) => a[0].localeCompare(b[0]));
  let busiestDay: { d: string; plays: number } | null = null;
  for (const [d, s] of allDays) if (s.plays > 0 && (!busiestDay || s.plays > busiestDay.plays)) busiestDay = { d, plays: s.plays };

  const milestones = [
    ...input.playsReached,
    ...serverMilestones(input.events),
    ...hoursMilestones(allDays.map(([d, s]) => ({ d, ms: s.listened })))
  ].sort((a, b) => a.at.localeCompare(b.at) || a.kind.localeCompare(b.kind) || a.value - b.value);

  const todayTop = input.top.day.songs[0];
  return {
    v: 1,
    generatedAt: new Date(input.now).toISOString(),
    since: input.since,
    ranges,
    days,
    growth: growthSeries(input.events, today, input.liveServers),
    heatmap,
    sources: { month: sourceList(srcMonth), all: sourceList(srcAll) },
    top: input.top,
    trending: input.trending,
    records: {
      mostPlayed: input.top.all.songs[0] ?? null,
      longestSong: input.longest,
      busiestDay,
      peakListeners: { ...input.peakEver },
      topDayToday: todayTop && todayTop.plays >= 2 ? todayTop : null
    },
    features: input.features,
    milestones,
    next: nextMilestones({ plays: ranges.all.plays, servers: input.liveServers, hours: Math.floor(ranges.all.listenedMs / HOUR_MS) }),
    backfill: input.backfill
  };
}

// ── SQL ───────────────────────────────────────────────────

/** One statement, with a hard time limit so a slow plan can never pile up. */
function sql<T>(text: string, params: SqlParam[] = [], seconds = LIGHT_S): Promise<T> {
  return db.query<T>(`SET STATEMENT max_statement_time = ${seconds} FOR ${text}`, params);
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const hex = (v: unknown) => Buffer.isBuffer(v) ? v.toString('hex') : null;
const trt = (col: string) => `CONVERT_TZ(${col}, '+00:00', '+03:00')`;
const dayOf = (col: string) => `DATE_FORMAT(${trt(col)}, '%Y-%m-%d')`;
const PUBLIC_SOURCE_SQL = PUBLIC_SOURCES.map(s => `'${s}'`).join(', ');
/** The plays that count: not a song that failed before a second of it played. `p` = the table alias with its dot. */
export const COUNTED = (p = '') => `NOT (${p}end_reason <=> 'error' AND ${p}listened_ms <=> 0)`;
const BACKFILL_EVERY_MS = 6 * HOUR_MS;

/**
 * The per-group sums. Listened per play: the real time, else the song length (play, then song_meta unless it's a
 * stream), else the average song length; capped at 4 h. A play without a real time counts as estimated.
 */
function aggColumns(avgMs: number): string {
  const avg = Math.round(avgMs);
  const listened = `LEAST(COALESCE(p.listened_ms, NULLIF(p.length_ms, 0), IF(m.is_stream = 1, NULL, NULLIF(m.length_ms, 0)), ${avg}), ${CAP_MS})`;
  const known = `LEAST(IF(COALESCE(p.is_stream, m.is_stream) = 1, NULL, NULLIF(COALESCE(NULLIF(p.length_ms, 0), m.length_ms), 0)), ${CAP_MS})`;
  return `COUNT(*) AS plays, SUM(${listened}) AS listened, SUM(IF(p.listened_ms IS NULL, ${listened}, 0)) AS estimated,
    SUM(p.end_reason = 'skipped') AS skips, SUM(p.end_reason = 'finished') AS finished, SUM(p.autoplay = 1) AS auto,
    SUM(${known}) AS len_sum, COUNT(${known}) AS len_n`;
}

type RawAgg = Record<'d' | 'h' | 's' | 'plays' | 'listened' | 'estimated' | 'skips' | 'finished' | 'auto' | 'len_sum' | 'len_n', unknown>;
const toAgg = (r: RawAgg): AggRow => ({
  d: String(r.d), h: num(r.h), s: typeof r.s === 'string' ? r.s : null,
  plays: num(r.plays), listened: num(r.listened), estimated: num(r.estimated), skips: num(r.skips),
  finished: num(r.finished), auto: num(r.auto), lenSum: num(r.len_sum), lenN: num(r.len_n)
});

/** Play counts per song (song_key) in [from, to), most played first. */
async function countSongs(limit: number, from: number | null, to: number | null = null): Promise<CountRow[]> {
  const where = ['song_key IS NOT NULL', COUNTED()];
  const params: SqlParam[] = [];
  if (from !== null) { where.push('played_at >= ?'); params.push(new Date(from)); }
  if (to !== null) { where.push('played_at < ?'); params.push(new Date(to)); }
  params.push(limit);
  const rows = await sql<{ k: Buffer; n: unknown; last_id: unknown }[]>(
    `SELECT song_key AS k, COUNT(*) AS n, MAX(id) AS last_id FROM plays WHERE ${where.join(' AND ')}
     GROUP BY song_key ORDER BY n DESC, last_id DESC LIMIT ?`, params, from === null ? HEAVY_S : LIGHT_S);
  return rows.map(r => ({ key: hex(r.k) ?? '', plays: num(r.n), lastId: num(r.last_id) })).filter(r => r.key);
}

/** Play counts per artist name since `from` (null = all time); public sources only. */
async function countArtists(from: number | null): Promise<ArtistRow[]> {
  const params: SqlParam[] = from === null ? [] : [new Date(from)];
  params.push(ARTIST_POOL);
  const rows = await sql<{ a: unknown; n: unknown; last_id: unknown }[]>(
    `SELECT COALESCE(NULLIF(p.author, ''), m.author) AS a, COUNT(*) AS n, MAX(p.id) AS last_id
     FROM plays p LEFT JOIN song_meta m ON m.song_key = p.song_key
     WHERE ${from === null ? '' : 'p.played_at >= ? AND '}${COUNTED('p.')} AND COALESCE(p.source, m.source) IN (${PUBLIC_SOURCE_SQL})
     GROUP BY a HAVING a IS NOT NULL AND a <> '' ORDER BY n DESC, last_id DESC LIMIT ?`, params, from === null ? HEAVY_S : LIGHT_S);
  return rows.map(r => ({ name: String(r.a), plays: num(r.n), lastId: num(r.last_id) }));
}

/** The newest play rows and the song_meta rows behind a set of lists (two primary-key lookups). */
async function describe(lastIds: Iterable<number>, keys: Iterable<string>): Promise<{ plays: Map<number, PlayRow>; metas: Map<string, MetaRow> }> {
  const plays = new Map<number, PlayRow>();
  const metas = new Map<string, MetaRow>();
  const ids = [...new Set(lastIds)].filter(id => id > 0);
  if (ids.length) {
    const rows = await sql<{ id: unknown; song_key: unknown; title: unknown; url: unknown; artwork: unknown; author: unknown; source: unknown }[]>(
      'SELECT id, song_key, title, url, artwork, author, source FROM plays WHERE id IN (?)', [ids]);
    for (const r of rows) {
      plays.set(num(r.id), { id: num(r.id), key: hex(r.song_key), title: String(r.title ?? ''), url: strOrNull(r.url),
        artwork: strOrNull(r.artwork), author: strOrNull(r.author), source: strOrNull(r.source) });
    }
  }
  const wanted = new Set(keys);
  for (const p of plays.values()) if (p.key) wanted.add(p.key);
  if (wanted.size) {
    const rows = await sql<MetaRaw[]>(`SELECT ${META_COLS} FROM song_meta WHERE song_key IN (?)`, [[...wanted].map(k => Buffer.from(k, 'hex'))]);
    for (const r of rows) { const k = hex(r.song_key); if (k) metas.set(k, toMeta(r)); }
  }
  return { plays, metas };
}

const strOrNull = (v: unknown) => typeof v === 'string' && v ? v : null;
const META_COLS = 'song_key, title, author, url, artwork, source, length_ms, is_stream';
type MetaRaw = Record<'song_key' | 'title' | 'author' | 'url' | 'artwork' | 'source' | 'length_ms' | 'is_stream', unknown>;
const toMeta = (r: MetaRaw): MetaRow => ({
  title: String(r.title ?? ''), author: strOrNull(r.author), url: strOrNull(r.url), artwork: strOrNull(r.artwork),
  source: strOrNull(r.source), lengthMs: r.length_ms === null ? null : num(r.length_ms), isStream: r.is_stream === null ? null : num(r.is_stream) === 1
});

const toEvents = (rows: { kind: unknown; at: unknown }[]): EventRow[] =>
  rows.filter(r => (r.kind === 'join' || r.kind === 'leave') && r.at instanceof Date).map(r => ({ kind: r.kind as EventRow['kind'], at: r.at as Date }));

async function readConfig(name: string): Promise<string | null> {
  const rows = await sql<{ value: string }[]>('SELECT value FROM bot_config WHERE name = ?', [name]);
  return rows[0]?.value ?? null;
}

// ── Heavy part (all time, every 30 min) ───────────────────

interface Heavy {
  at: number;
  boundary: number;            // the window start it was built for: everything before it is "historic"
  hiddenSig: string;
  avgMs: number;
  historic: AggRow[];
  histEvents: EventRow[];
  distinctAll: { listeners: number; servers: number };
  topAll: PublicStats['top']['all'];
  longest: PublicStats['records']['longestSong'];
  since: string | null;
}

async function buildHeavy(boundary: number, hidden: string[], hiddenSig: string): Promise<Heavy> {
  const [avg] = await sql<{ a: unknown }[]>(
    `SELECT AVG(length_ms) AS a FROM song_meta WHERE length_ms > 0 AND length_ms <= ${CAP_MS} AND (is_stream IS NULL OR is_stream = 0)`, [], HEAVY_S);
  const avgMs = num(avg?.a) > 0 ? Math.min(num(avg?.a), CAP_MS) : AVG_FALLBACK_MS;

  const historic = (await sql<RawAgg[]>(
    `SELECT ${dayOf('p.played_at')} AS d, 0 AS h, COALESCE(p.source, m.source) AS s, ${aggColumns(avgMs)}
     FROM plays p LEFT JOIN song_meta m ON m.song_key = p.song_key
     WHERE p.played_at < ? AND ${COUNTED('p.')} GROUP BY d, s`, [new Date(boundary)], HEAVY_S)).map(toAgg);

  const histEvents = toEvents(await sql<{ kind: unknown; at: unknown }[]>(
    'SELECT kind, at FROM guild_events WHERE at < ? ORDER BY at, id', [new Date(boundary)], HEAVY_S));

  // Two statements: each COUNT(DISTINCT) can walk its own index.
  const [users] = await sql<{ n: unknown }[]>(`SELECT COUNT(DISTINCT user_id) AS n FROM plays WHERE ${COUNTED()}`, [], HEAVY_S);
  const [guilds] = await sql<{ n: unknown }[]>(`SELECT COUNT(DISTINCT guild_id) AS n FROM plays WHERE ${COUNTED()}`, [], HEAVY_S);
  const [first] = await sql<{ t: unknown }[]>(`SELECT MIN(played_at) AS t FROM plays WHERE ${COUNTED()}`, [], HEAVY_S);

  const songRows = await countSongs(SONG_POOL, null);
  const artistRows = await countArtists(null);
  const longRows = await sql<MetaRaw[]>(
    `SELECT ${META_COLS} FROM song_meta WHERE length_ms > 0 AND length_ms <= ${LONGEST_MAX_MS} AND (is_stream IS NULL OR is_stream = 0)
     ORDER BY length_ms DESC LIMIT 30`, [], HEAVY_S);
  const { plays, metas } = await describe([...songRows, ...artistRows].map(r => r.lastId), songRows.map(r => r.key));

  let longest: Heavy['longest'] = null;
  for (const r of longRows) {
    const meta = toMeta(r);
    const ref = songRef(undefined, meta, hidden);
    if (ref && meta.lengthMs) { longest = { ...ref, lengthMs: meta.lengthMs }; break; }
  }

  return {
    at: Date.now(), boundary, hiddenSig, avgMs, historic, histEvents,
    distinctAll: { listeners: num(users?.n), servers: num(guilds?.n) },
    topAll: { songs: rankSongs(songRows, plays, metas, hidden, TOP_N).map(stripRank), artists: rankArtists(artistRows, plays, metas, hidden, TOP_N) },
    longest,
    since: db.toIso(first?.t)
  };
}

// ── The build (every 5 min) ───────────────────────────────

let heavy: Heavy | null = null;
let snapshot: Omit<PublicStats, 'live'> | null = null;
const playsReached = new Map<number, string>(); // plays threshold → when (never changes once found)
let milestonesLoaded = false;
let backfillSeen: { at: number; total: number; done: number } | null = null;

/** bot_config statsMilestones: {"<plays threshold>": "<ISO time>"}; anything else = none. */
export function parseMilestones(raw: unknown): Map<number, string> {
  let v: unknown = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { v = null; } }
  const out = new Map<number, string>();
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, at] of Object.entries(v)) {
    const value = Number(k);
    if (MILESTONES.plays.includes(value) && typeof at === 'string' && Number.isFinite(Date.parse(at))) out.set(value, at);
  }
  return out;
}

async function build(client: Client): Promise<void> {
  const now = Date.now();
  const w = windows(now);
  const hidden = parseHidden(await readConfig('statsHidden'));
  const hiddenSig = hidden.join('\n');
  if (!heavy || heavy.boundary !== w.month || heavy.hiddenSig !== hiddenSig || now - heavy.at >= HEAVY_EVERY_MS) {
    try {
      heavy = await buildHeavy(w.month, hidden, hiddenSig);
    } catch (err) {
      // An old heavy part for another window would count a day twice or not at all.
      if (!heavy || heavy.boundary !== w.month) throw err;
      console.warn(`[STATS] all-time stats refresh failed, keeping the last one: ${errMsg(err)}`);
    }
  }
  const h = heavy;
  const from = new Date(w.month);

  const window = (await sql<RawAgg[]>(
    `SELECT ${dayOf('p.played_at')} AS d, HOUR(${trt('p.played_at')}) AS h, COALESCE(p.source, m.source) AS s, ${aggColumns(h.avgMs)}
     FROM plays p LEFT JOIN song_meta m ON m.song_key = p.song_key
     WHERE p.played_at >= ? AND ${COUNTED('p.')} GROUP BY d, h, s`, [from])).map(toAgg);

  const dayListeners = new Map((await sql<{ d: string; n: unknown }[]>(
    `SELECT ${dayOf('played_at')} AS d, COUNT(DISTINCT user_id) AS n FROM plays WHERE played_at >= ? AND ${COUNTED()} GROUP BY d`, [from]))
    .map(r => [String(r.d), num(r.n)] as const));

  const [dist] = await sql<Record<string, unknown>[]>(
    `SELECT COUNT(DISTINCT IF(played_at >= ?, user_id, NULL)) AS ud, COUNT(DISTINCT IF(played_at >= ?, guild_id, NULL)) AS gd,
            COUNT(DISTINCT IF(played_at >= ?, user_id, NULL)) AS uw, COUNT(DISTINCT IF(played_at >= ?, guild_id, NULL)) AS gw,
            COUNT(DISTINCT user_id) AS um, COUNT(DISTINCT guild_id) AS gm
     FROM plays WHERE played_at >= ? AND ${COUNTED()}`, [new Date(w.day), new Date(w.day), new Date(w.week), new Date(w.week), from]);

  const newSongs = new Map((await sql<{ d: string; n: unknown }[]>(
    `SELECT ${dayOf('first_at')} AS d, COUNT(*) AS n FROM song_meta WHERE first_at >= ? GROUP BY d`, [from]))
    .map(r => [String(r.d), num(r.n)] as const));
  // The backfill progress scans all of song_meta and moves slowly: every 6 h is plenty.
  if (!backfillSeen || now - backfillSeen.at >= BACKFILL_EVERY_MS) {
    const [row] = await sql<{ total: unknown; done: unknown }[]>(
      'SELECT COUNT(*) AS total, SUM(lookup IS NOT NULL OR length_ms IS NOT NULL) AS done FROM song_meta');
    backfillSeen = { at: now, total: num(row?.total), done: num(row?.done) };
  }
  const songs = backfillSeen;

  const events = [...h.histEvents, ...toEvents(await sql<{ kind: unknown; at: unknown }[]>(
    'SELECT kind, at FROM guild_events WHERE at >= ? ORDER BY at, id', [from]))];

  // Top lists for today / 7 days / 30 days, the trending chart, then one lookup for all of them.
  const dayRows = await countSongs(SONG_POOL, w.day);
  const weekRows = await countSongs(TREND_POOL, w.week);
  const monthRows = await countSongs(SONG_POOL, w.month);
  const prevRows = await countSongs(PREV_POOL, w.prevWeek, w.week);
  const artistDay = await countArtists(w.day);
  const artistWeek = await countArtists(w.week);
  const artistMonth = await countArtists(w.month);
  const counted = [...dayRows, ...weekRows, ...monthRows, ...prevRows];
  const { plays, metas } = await describe(
    [...counted, ...artistDay, ...artistWeek, ...artistMonth].map(r => r.lastId),
    [...dayRows, ...weekRows, ...monthRows].map(r => r.key));

  const songsOf = (rows: CountRow[], limit = TOP_N) => rankSongs(rows, plays, metas, hidden, limit);
  const weekChart = songsOf(weekRows, TREND_POOL);
  const prevChart = songsOf(prevRows, PREV_POOL);
  const prevKnown = new Set(prevRows.map(r => r.key));
  const missing = weekChart.map(r => r.key).filter(k => !prevKnown.has(k));
  const prevCounts = new Map<string, number>();
  if (missing.length) {
    for (const r of await sql<{ k: Buffer; n: unknown }[]>(
      `SELECT song_key AS k, COUNT(*) AS n FROM plays WHERE song_key IN (?) AND played_at >= ? AND played_at < ? AND ${COUNTED()} GROUP BY song_key`,
      [missing.map(k => Buffer.from(k, 'hex')), new Date(w.prevWeek), new Date(w.week)])) {
      const k = hex(r.k);
      if (k) prevCounts.set(k, num(r.n));
    }
  }

  // Plays milestones: the Nth play by id, looked up once when first reached and saved (a restart
  // doesn't repeat the OFFSET scans).
  const totalPlays = [...h.historic, ...window].reduce((a, r) => a + r.plays, 0);
  if (!milestonesLoaded) {
    for (const [value, at] of parseMilestones(await readConfig('statsMilestones'))) if (!playsReached.has(value)) playsReached.set(value, at);
    milestonesLoaded = true;
  }
  let found = false;
  for (const value of MILESTONES.plays) {
    if (value > totalPlays || playsReached.has(value)) continue;
    const [row] = await sql<{ t: unknown }[]>(`SELECT played_at AS t FROM plays WHERE ${COUNTED()} ORDER BY id LIMIT 1 OFFSET ?`, [value - 1], HEAVY_S);
    const at = db.toIso(row?.t);
    if (at) { playsReached.set(value, at); found = true; }
  }
  if (found) {
    db.background(db.query('INSERT INTO bot_config (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
      ['statsMilestones', JSON.stringify(Object.fromEntries(playsReached))]), 'save stats milestones');
  }

  snapshot = assemble({
    now, window, historic: h.historic, dayListeners,
    distinct: {
      day: { listeners: num(dist?.ud), servers: num(dist?.gd) },
      week: { listeners: num(dist?.uw), servers: num(dist?.gw) },
      month: { listeners: num(dist?.um), servers: num(dist?.gm) },
      all: h.distinctAll
    },
    newSongs, songTotal: num(songs?.total), events,
    top: {
      day: { songs: songsOf(dayRows).map(stripRank), artists: rankArtists(artistDay, plays, metas, hidden, TOP_N) },
      week: { songs: weekChart.slice(0, TOP_N).map(stripRank), artists: rankArtists(artistWeek, plays, metas, hidden, TOP_N) },
      month: { songs: songsOf(monthRows).map(stripRank), artists: rankArtists(artistMonth, plays, metas, hidden, TOP_N) },
      all: h.topAll
    },
    trending: pickTrending(weekChart, prevChart, prevCounts),
    longest: h.longest,
    since: h.since,
    playsReached: [...playsReached].filter(([v]) => v <= totalPlays).map(([value, at]) => ({ kind: 'plays' as const, value, at })),
    liveServers: client.guilds.cache.size,
    peakEver: peaks.ever,
    backfill: { done: Math.min(num(songs?.done), num(songs?.total)), total: num(songs?.total) },
    features: featureCounts(client)
  });
}

/** Servers with each feature on, and the language each server's messages use. */
function featureCounts(client: Client): PublicStats['features'] {
  const out = { autoplay: 0, transitions: 0, radio: 0, welcome: 0 };
  const langs = new Map<string, number>();
  for (const guild of client.guilds.cache.values()) {
    if (getFeatures(guild.id).autoplay.enabled) out.autoplay++;
    if (getTransitions(guild.id).enabled) out.transitions++;
    if (getFeatures(guild.id).radio.enabled) out.radio++;
    if (getWelcome(guild.id).enabled) out.welcome++;
    const code = guildLocale(guild.id, guild);
    langs.set(code, (langs.get(code) ?? 0) + 1);
  }
  const languages = [...langs].map(([code, servers]) => ({ code, servers })).sort((a, b) => b.servers - a.servers || a.code.localeCompare(b.code));
  return { ...out, languages };
}

// ── Live numbers and peaks ────────────────────────────────

const peaks: Peaks = { day: '', today: 0, ever: { n: 0, at: null } };
let peaksLoaded = false;
let peaksDirty = false;
let peaksSavedAt = 0;

/** Servers playing right now and the people (not bots) in those voice channels. */
function listening(client: Client): { playing: number; listeners: number } {
  let playing = 0;
  let listeners = 0;
  for (const id of getActiveGuildIds()) {
    const state = peekState(id);
    if (!state?.current || !state.voiceChannelId) continue;
    playing++;
    const channel = client.guilds.cache.get(id)?.channels.cache.get(state.voiceChannelId);
    if (channel?.isVoiceBased()) listeners += channel.members.filter(m => !m.user.bot).size;
  }
  return { playing, listeners };
}

function liveView(client: Client): PublicStats['live'] {
  let members = 0;
  for (const guild of client.guilds.cache.values()) members += guild.memberCount || 0;
  const now = listening(client);
  if (notePeak(peaks, now.listeners, Date.now())) peaksDirty = true;
  return {
    servers: client.guilds.cache.size, members, playingServers: now.playing, listeningNow: now.listeners,
    peakToday: peaks.today, peakEver: { ...peaks.ever }
  };
}

async function loadPeaks(): Promise<void> {
  const saved = parsePeaks(await readConfig('statsPeaks'));
  // Samples taken before the load only raise the saved numbers.
  if (saved.ever.n > peaks.ever.n) peaks.ever = saved.ever;
  if (saved.day === peaks.day || !peaks.day) { peaks.day = saved.day || peaks.day; peaks.today = Math.max(peaks.today, saved.today); }
  peaksLoaded = true;
}

/** At most every 5 min, and never before the saved peaks were read (that would overwrite peakEver). */
async function persistPeaks(): Promise<void> {
  if (!peaksLoaded) { await loadPeaks(); peaksDirty = true; }
  if (!peaksDirty || Date.now() - peaksSavedAt < PERSIST_EVERY_MS) return;
  peaksDirty = false;
  peaksSavedAt = Date.now();
  await db.query('INSERT INTO bot_config (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
    ['statsPeaks', JSON.stringify(peaks)]);
}

// ── Public API ────────────────────────────────────────────

let started = false;
let building = false;

/** The snapshot plus fresh live numbers, or null before the first build. */
export function publicStats(client: Client): PublicStats | null {
  if (!snapshot) return null;
  const live = liveView(client);
  // Keep /stats All-Time Songs Played 100% aligned with the sidebar counter (stat_counters total)
  const allPlays = Math.max(snapshot.ranges.all.plays, totalPlays());
  const ranges = allPlays === snapshot.ranges.all.plays
    ? snapshot.ranges
    : { ...snapshot.ranges, all: { ...snapshot.ranges.all, plays: allPlays } };
  return { ...snapshot, live, ranges, records: { ...snapshot.records, peakListeners: { ...live.peakEver } } };
}

/** Starts the 5-minute builds (first one 20 s from now) and the 1-minute listener sampling. Once per process. */
export function startGlobalStats(client: Client): void {
  if (started) return;
  started = true;
  const run = async () => {
    if (building) return; // never two builds at once
    building = true;
    const t0 = Date.now();
    try {
      const first = !snapshot;
      await build(client);
      if (first) console.log(`[STATS] public stats ready (${Date.now() - t0} ms)`);
    } catch (err) {
      console.error(`[STATS] public stats build failed: ${errMsg(err)}`);
    } finally {
      building = false;
    }
  };
  setTimeout(run, FIRST_BUILD_MS).unref();
  setInterval(run, BUILD_EVERY_MS).unref();
  db.background(loadPeaks(), 'load stats peaks');
  setInterval(() => {
    liveView(client);
    db.background(persistPeaks(), 'save stats peaks');
  }, SAMPLE_EVERY_MS).unref();
}
