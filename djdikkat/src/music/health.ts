/************************************************************
 * DJ DIKKAT - Music Bot
 * Playback health
 * Counts songs whose audio really started and songs that
 * failed (load failed, NodeLink exception, stuck, playTrack
 * refused), so a broken NodeLink shows up in numbers: the
 * internal /health routes, the updater's watch window and the
 * owner alarm read them. Separates NodeLink/source failures
 * from user/guild noise (unavailable videos, DRM, single-guild
 * UDP timeouts). Kept in memory for 2 h; every failure is also
 * written to playback_failures (30 days) for the panel.
 * Author: Yanoee
 ************************************************************/
import * as db from '../services/db.ts';
import { notifyOwner } from '../services/owner-notify.ts';

export type FailReason = 'load_failed' | 'exception' | 'stuck' | 'play_error' | 'dropped';

interface PlaybackEvent {
  at: number;
  ok: boolean;
  source: string;
  reason: FailReason | null;
  guildId?: string;
  noise?: boolean;
  replacesStart?: boolean;
}

export interface PlaybackCounts {
  starts: number;
  failures: number;
  infraFailures: number;
  noiseFailures: number;
  failGuilds: number;
  activeGuilds: number;
  byReason: Record<string, number>;
  bySource: Record<string, { starts: number; failures: number }>;
}

export interface PlaybackHealth {
  starts10m: number;
  failures10m: number;
  starts60m: number;
  failures60m: number;
  ratio10m: number | null; // failures / (starts + failures); null with nothing in the window
  infraFailures10m?: number;
  infraRatio10m?: number | null;
  failGuilds10m?: number;
  activeGuilds10m?: number;
  byReason10m?: Record<string, number>;
}

const KEEP_MS = 2 * 60 * 60_000;
const MAX_EVENTS = 50_000;                    // a runaway loop can't grow the buffer without end
const ALARM_EVERY_MS = 60_000;
const ALARM_MIN_FAILURES = 6;
const ALARM_MIN_RATIO = 0.5;
const ALARM_GAP_MS = 15 * 60_000;
const PRUNE_EVERY_MS = 6 * 60 * 60_000;
const PRUNE_AFTER_DAYS = 30;

// Errors caused by user input, region/DRM locks or a single guild's voice connection,
// rather than a broken NodeLink build.
const NOISE_PATTERNS = [
  /this video is not available/i,
  /uploader has not made/i,
  /drm-protected/i,
  /voice connection timed out/i,
  /player concurrency limit reached/i,
  /status:\s*404/i,
  /private video/i,
  /age[- ]restricted/i
];

export function isNoiseFailure(detail: string | null | undefined): boolean {
  if (!detail) return false;
  return NOISE_PATTERNS.some(re => re.test(detail));
}

/** A source name as one short lower-case word ("youtube", "spotify" ...); "unknown" without one. */
export function sourceKey(name: string | null | undefined): string {
  const clean = (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
  return clean || 'unknown';
}

/**
 * The event log (pure, tests/health.test.ts). Events are appended in time
 * order, so everything older than `keepMs` sits at the front.
 */
export function createPlaybackLog(keepMs = KEEP_MS, maxEvents = MAX_EVENTS) {
  let events: PlaybackEvent[] = [];
  const prune = (now: number) => {
    const cutoff = now - keepMs;
    let drop = 0;
    while (drop < events.length && events[drop]!.at < cutoff) drop++;
    if (events.length - drop > maxEvents) drop = events.length - maxEvents;
    if (drop) events = events.slice(drop);
  };
  return {
    add(event: PlaybackEvent): void {
      events.push(event);
      // Pruning on every add would copy the array each time; every 256th is plenty.
      if (events.length > maxEvents || (events.length & 255) === 0) prune(event.at);
    },
    since(sinceMs: number, now = Date.now()): PlaybackCounts {
      prune(now);
      const out: PlaybackCounts = {
        starts: 0, failures: 0, infraFailures: 0, noiseFailures: 0,
        failGuilds: 0, activeGuilds: 0, byReason: {}, bySource: {}
      };
      const failGuildSet = new Set<string>();
      const activeGuildSet = new Set<string>();
      for (const e of events) {
        if (e.at < sinceMs) continue;
        if (e.guildId) activeGuildSet.add(e.guildId);
        const src = out.bySource[e.source] ??= { starts: 0, failures: 0 };
        if (e.ok) {
          out.starts++;
          src.starts++;
        } else {
          if (e.replacesStart) {
            if (out.starts > 0) out.starts--;
            if (src.starts > 0) src.starts--;
          }
          out.failures++;
          src.failures++;
          if (e.noise) {
            out.noiseFailures++;
          } else {
            out.infraFailures++;
            if (e.guildId) failGuildSet.add(e.guildId);
          }
          if (e.reason) out.byReason[e.reason] = (out.byReason[e.reason] ?? 0) + 1;
        }
      }
      out.failGuilds = failGuildSet.size;
      out.activeGuilds = activeGuildSet.size;
      return out;
    },
    health(now = Date.now()): PlaybackHealth {
      prune(now);
      let starts10m = 0, failures10m = 0, infraFailures10m = 0, starts60m = 0, failures60m = 0;
      const failGuildSet = new Set<string>();
      const activeGuildSet = new Set<string>();
      const byReason10m: Record<string, number> = {};
      for (const e of events) {
        const age = now - e.at;
        if (age > 60 * 60_000) continue;
        if (e.ok) {
          starts60m++;
        } else {
          if (e.replacesStart && starts60m > 0) starts60m--;
          failures60m++;
        }
        if (age > 10 * 60_000) continue;
        if (e.guildId) activeGuildSet.add(e.guildId);
        if (e.ok) {
          starts10m++;
        } else {
          if (e.replacesStart && starts10m > 0) starts10m--;
          failures10m++;
          if (!e.noise) {
            infraFailures10m++;
            if (e.guildId) failGuildSet.add(e.guildId);
            if (e.reason) byReason10m[e.reason] = (byReason10m[e.reason] ?? 0) + 1;
          }
        }
      }
      const total = starts10m + failures10m;
      const infraTotal = starts10m + infraFailures10m;
      return {
        starts10m, failures10m, starts60m, failures60m,
        ratio10m: total ? failures10m / total : null,
        infraFailures10m,
        infraRatio10m: infraTotal ? infraFailures10m / infraTotal : null,
        failGuilds10m: failGuildSet.size,
        activeGuilds10m: activeGuildSet.size,
        byReason10m
      };
    },
    size: () => events.length
  };
}

/**
 * True when the owner should hear about it: many NodeLink/source failures in 10 min,
 * most songs failing, and not isolated to a single broken guild when multiple guilds are active.
 */
export function alarmDue(h: PlaybackHealth): boolean {
  const fails = h.infraFailures10m ?? h.failures10m;
  const ratio = h.infraRatio10m !== undefined ? h.infraRatio10m : h.ratio10m;
  if (fails < ALARM_MIN_FAILURES || (ratio ?? 0) < ALARM_MIN_RATIO) return false;
  if ((h.activeGuilds10m ?? 0) >= 2 && h.failGuilds10m !== undefined && h.failGuilds10m < 2) return false;
  return true;
}

const log = createPlaybackLog();
let started = false;
let lastAlarmAt = 0;
let inAlarm = false;

/** A song's audio really started (NodeLink's TrackStartEvent for the song we play). */
export function recordStart(guildId: string, sourceName: string | undefined): void {
  log.add({ at: Date.now(), ok: true, source: sourceKey(sourceName), reason: null, guildId });
}

/** A song failed; also written to playback_failures in the background (errors are swallowed). */
export function recordFailure(
  guildId: string, info: { title?: string; uri?: string; sourceName?: string }, reason: FailReason, detail?: string
): void {
  const at = Date.now();
  const source = sourceKey(info.sourceName);
  log.add({ at, ok: false, source, reason, guildId, noise: isNoiseFailure(detail) });
  const cut = (v: string | undefined, max: number) => (v ? v.slice(0, max) : null);
  db.query(
    'INSERT INTO playback_failures (at, guild_id, source, reason, title, uri, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [new Date(at), guildId.slice(0, 20), source, reason, cut(info.title, 255), cut(info.uri, 512), cut(detail, 255)]
  ).catch(() => {});
}

/**
 * A normal-length song (>= 45 s) ended as "finished" in under 15 s without being
 * skipped or stopped: silent/premature stream drop (broken NodeLink / YouTube cutoff).
 */
export function recordSilentDrop(
  guildId: string, info: { title?: string; uri?: string; sourceName?: string }, listenedMs: number, lengthMs: number
): void {
  const at = Date.now();
  const source = sourceKey(info.sourceName);
  const detail = `Silent/premature drop: ended after ${Math.round(listenedMs / 1000)}s of ${Math.round(lengthMs / 1000)}s`;
  log.add({ at, ok: false, source, reason: 'dropped', guildId, noise: false, replacesStart: true });
  const cut = (v: string | undefined, max: number) => (v ? v.slice(0, max) : null);
  db.query(
    'INSERT INTO playback_failures (at, guild_id, source, reason, title, uri, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [new Date(at), guildId.slice(0, 20), source, 'dropped', cut(info.title, 255), cut(info.uri, 512), detail]
  ).catch(() => {});
}

/** Starts and failures since `sinceMs` (epoch ms; at most the last 2 h are kept). */
export function playbackSince(sinceMs: number): PlaybackCounts {
  return log.since(Number.isFinite(sinceMs) ? sinceMs : 0);
}

/** The last 10 and 60 minutes. */
export function playbackHealth(): PlaybackHealth {
  return log.health();
}

function pruneTable(): void {
  db.query('DELETE FROM playback_failures WHERE at < ?', [new Date(Date.now() - PRUNE_AFTER_DAYS * 24 * 60 * 60_000)]).catch(() => {});
}

function checkAlarm(): void {
  const h = log.health();
  const due = alarmDue(h);
  if (!due) {
    if (inAlarm && h.starts10m >= 3 && (h.infraRatio10m ?? 0) < 0.25) {
      inAlarm = false;
      const msg = `✅ **PLAYBACK RECOVERED**\n`
        + `Audio playback is healthy again (${h.starts10m} normal starts in the last 10 min, ${h.infraFailures10m ?? 0} failures).`;
      void notifyOwner('playback-recovered', msg, 10 * 60_000).catch(() => 0);
    }
    return;
  }
  if (Date.now() - lastAlarmAt < ALARM_GAP_MS) return;
  lastAlarmAt = Date.now();
  inAlarm = true;
  const fails = h.infraFailures10m ?? h.failures10m;
  const ratio = h.infraRatio10m ?? h.ratio10m ?? 0;
  const pct = Math.round(ratio * 100);
  const guilds = h.failGuilds10m ? `${h.failGuilds10m} server(s)` : '1+ server';
  const reasons = Object.entries(h.byReason10m ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ');
  const text = `🚨 **URGENT: MUSIC PLAYBACK OUTAGE DETECTED**\n`
    + `• **Failures (10m):** ${fails} failed vs ${h.starts10m} healthy (**${pct}% failing**) across ${guilds}\n`
    + (reasons ? `• **Breakdown:** ${reasons}\n` : '')
    + `• **Auto-status:** The status monitor will mark Music Playback as down on /status and #status if this persists.\n`
    + `• **Action:** Open **/admin -> Updates** to roll back NodeLink or check **Logs**.`;
  void notifyOwner('playback-failures', text, 15 * 60_000).catch(() => 0);
}

/** Once, after the DB is loaded: the table prune (now and every 6 h) and the owner alarm check (every minute). */
export function startPlaybackHealth(): void {
  if (started) return;
  started = true;
  pruneTable();
  setInterval(pruneTable, PRUNE_EVERY_MS).unref();
  setInterval(checkAlarm, ALARM_EVERY_MS).unref();
}
