/************************************************************
 * DJ DIKKAT - Music Bot
 * Stats backfill
 * Makes the plays from before the public stats count too.
 * Runs once in the background after ready, in phases, and
 * picks up where it stopped after a restart (bot_config
 * "statsBackfill"):
 *   keys    — song_key + source for every old play
 *   meta    — one song_meta row per old song (first play, title)
 *   guilds  — join / leave events from the guilds table, once
 *   lengths — looks up old songs' lengths on NodeLink, slowly,
 *             forever (new songs come with theirs)
 * Author: Yanoee
 ************************************************************/
import type { Client } from 'discord.js';
import * as db from './db.ts';
import { HTTP_PATTERN, LOCAL_PATTERN, SOURCE_PATTERNS, knownLength, sourceFromUrl } from './song-key.ts';
import type { SourceKey } from './song-key.ts';
import { pickNode } from '../music/player.ts';
import { tracksOf } from '../music/search.ts';
import { getActiveGuildIds, peekState } from '../music/state.ts';
import { errMsg } from '../lib/errors.ts';

type Phase = 'keys' | 'meta' | 'guilds' | 'lengths';
interface Progress { phase: Phase; lastId?: number; maxId?: number }

const PROGRESS_NAME = 'statsBackfill';
const START_DELAY_MS = 60_000;        // after ready: restart resume and the directory sync go first
const BATCH_IDS = 5000;               // plays ids per statement (so ≤ 5000 rows)
const BATCH_PAUSE_MS = 500;
const RETRY_MS = 5 * 60_000;          // a phase that failed (DB away) tries again after this
const LOOKUP_EVERY_MS = 3000;         // one NodeLink lookup per 3 s
const LOOKUP_TIMEOUT_MS = 15_000;
const LOOKUP_BATCH = 200;
const BUSY_PLAYING = 15;              // more servers playing than this: lookups wait
const BUSY_WAIT_MS = 60_000;
const FAILS_IN_ROW = 5;
const FAIL_PAUSE_MS = 15 * 60_000;
const NO_NODE_WAIT_MS = 30_000;
const IDLE_RECHECK_MS = 60 * 60_000;  // all looked up: look for new ones hourly
const LOG_EVERY = 500;
const TRT_OFFSET_MS = 3 * 60 * 60_000; // Turkey: UTC+3, no DST
const QUIET_FROM_MIN = 3 * 60 + 50;    // 03:50–04:40 TRT: the NodeLink updater may restart it
const QUIET_TO_MIN = 4 * 60 + 40;
// Hosts NodeLink can look a link up on; anything else is marked 'skip'.
const LOOKUP_SOURCES: ReadonlySet<SourceKey> = new Set(['youtube', 'soundcloud', 'spotify', 'deezer']);

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref());

// ── SQL twins of song-key.ts ──────────────────────────────

/** songKey() in SQL, on a plays row. */
export const KEY_SQL = "UNHEX(MD5(IF(url IS NULL OR url = '', CONCAT('t:', LOWER(TRIM(title))), LOWER(TRIM(url)))))";

/** sourceFromUrl() in SQL, on a plays row: the same patterns, sent as parameters. */
export function sourceSql(): { sql: string; params: string[] } {
  const link = 'LOWER(TRIM(url))';
  const sql = `CASE WHEN url IS NULL OR url = '' THEN 'other' `
    + SOURCE_PATTERNS.map(() => `WHEN ${link} REGEXP ? THEN ? `).join('')
    + `WHEN ${link} REGEXP ? THEN 'http' WHEN ${link} REGEXP ? THEN 'local' ELSE 'other' END`;
  return { sql, params: [...SOURCE_PATTERNS.flatMap(([key, re]) => [re, key]), HTTP_PATTERN, LOCAL_PATTERN] };
}

// ── Pure rules (tested) ───────────────────────────────────

/** How long the length lookups should wait now (0 = go): the updater's window, or a busy bot. */
export function lookupPause(now: number, playing: number): number {
  const trt = new Date(now + TRT_OFFSET_MS);
  const minute = trt.getUTCHours() * 60 + trt.getUTCMinutes();
  if (minute >= QUIET_FROM_MIN && minute < QUIET_TO_MIN) {
    return (QUIET_TO_MIN - minute) * 60_000 - trt.getUTCSeconds() * 1000 - trt.getUTCMilliseconds();
  }
  return playing > BUSY_PLAYING ? BUSY_WAIT_MS : 0;
}

/** Whether an old song's link can be looked up on NodeLink. */
export const canLookUp = (url: string | null): boolean => LOOKUP_SOURCES.has(sourceFromUrl(url));

function parseProgress(raw: string | undefined): Progress {
  try {
    const p = JSON.parse(raw ?? '') as Progress;
    if (['keys', 'meta', 'guilds', 'lengths'].includes(p?.phase)) return p;
  } catch { /* a broken value starts over; every phase is idempotent */ }
  return { phase: 'keys' };
}

// ── Progress ──────────────────────────────────────────────

async function loadProgress(): Promise<Progress> {
  const rows = await db.query<{ value: string }[]>('SELECT value FROM bot_config WHERE name = ?', [PROGRESS_NAME]);
  return parseProgress(rows[0]?.value);
}

async function saveProgress(p: Progress): Promise<void> {
  await db.query('INSERT INTO bot_config (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
    [PROGRESS_NAME, JSON.stringify(p)]);
}

// ── Phases ────────────────────────────────────────────────

/** Walks plays in id ranges up to the highest id when the phase began (newer rows are written complete). */
async function walkPlays(p: Progress, step: (from: number, to: number) => Promise<void>): Promise<void> {
  if (p.maxId === undefined) {
    const [row] = await db.query<{ m: number | null }[]>('SELECT MAX(id) AS m FROM plays');
    p.maxId = Number(row?.m ?? 0);
    p.lastId = 0;
    await saveProgress(p);
  }
  while ((p.lastId ?? 0) < p.maxId) {
    const from = p.lastId ?? 0;
    const to = Math.min(from + BATCH_IDS, p.maxId);
    await step(from, to);
    p.lastId = to;
    await saveProgress(p);
    await delay(BATCH_PAUSE_MS);
  }
}

async function keysPhase(p: Progress): Promise<void> {
  const source = sourceSql();
  await walkPlays(p, (from, to) => db.query(
    `UPDATE plays SET song_key = ${KEY_SQL}, source = COALESCE(source, ${source.sql})
     WHERE id > ? AND id <= ? AND song_key IS NULL`,
    [...source.params, from, to]).then(() => {}));
  console.log(`[STATS] backfill keys done (plays up to #${p.maxId})`);
  await saveProgress({ phase: 'meta' });
}

// The newest play of each song in the range names it (ranges go oldest first,
// so the last one wins), until a live play or a lookup took over (lookup set).
const META_FROM_PLAYS = `
  INSERT INTO song_meta (song_key, first_at, title, url, artwork, source)
  SELECT p.song_key, b.first_at, p.title, p.url, p.artwork, p.source
  FROM (SELECT song_key, MAX(id) AS id, MIN(played_at) AS first_at FROM plays
        WHERE id > ? AND id <= ? AND song_key IS NOT NULL GROUP BY song_key) b
  JOIN plays p ON p.id = b.id
  ON DUPLICATE KEY UPDATE
    first_at = LEAST(song_meta.first_at, VALUES(first_at)),
    title    = IF(song_meta.lookup IS NULL, VALUES(title), song_meta.title),
    url      = IF(song_meta.lookup IS NULL, COALESCE(VALUES(url), song_meta.url), COALESCE(song_meta.url, VALUES(url))),
    artwork  = IF(song_meta.lookup IS NULL, COALESCE(VALUES(artwork), song_meta.artwork), COALESCE(song_meta.artwork, VALUES(artwork))),
    source   = COALESCE(song_meta.source, VALUES(source))`;

async function metaPhase(p: Progress): Promise<void> {
  await walkPlays(p, (from, to) => db.query(META_FROM_PLAYS, [from, to]).then(() => {}));
  console.log(`[STATS] backfill songs done (plays up to #${p.maxId})`);
  await saveProgress({ phase: 'guilds' });
}

/**
 * Joins and leaves from before guild_events existed, once per kind. Only
 * what happened before the first live event, so nothing is counted twice.
 * A server with a live event of that kind is skipped too: guilds.joined_at is
 * Discord's join time, a moment before our own event's, so the first live
 * join would otherwise slip under the cutoff.
 */
async function guildsPhase(): Promise<void> {
  const [first] = await db.query<{ at: Date | null }[]>('SELECT MIN(at) AS at FROM guild_events WHERE backfill = 0');
  const cutoff = first?.at ?? new Date();
  const noLive = (kind: string) =>
    `NOT EXISTS (SELECT 1 FROM guild_events e WHERE e.guild_id = g.guild_id AND e.kind = '${kind}' AND e.backfill = 0)`;
  let added = 0;
  for (const [kind, sql] of [
    ['join',  `SELECT guild_id, 'join', member_count, joined_at, 1 FROM guilds g WHERE joined_at IS NOT NULL AND joined_at < ? AND ${noLive('join')}`],
    ['leave', `SELECT guild_id, 'leave', member_count, left_at, 1 FROM guilds g WHERE in_guild = 0 AND left_at IS NOT NULL AND left_at < ? AND ${noLive('leave')}`]
  ] as const) {
    const [done] = await db.query<{ n: number }[]>('SELECT COUNT(*) AS n FROM guild_events WHERE backfill = 1 AND kind = ?', [kind]);
    if (Number(done?.n ?? 0) > 0) continue;
    const res = await db.query<{ affectedRows: number }>(`INSERT INTO guild_events (guild_id, kind, member_count, at, backfill) ${sql}`, [cutoff]);
    added += Number(res.affectedRows) || 0;
  }
  console.log(`[STATS] backfill server events done (${added} added)`);
  await saveProgress({ phase: 'lengths' });
}

// ── Lengths (forever) ─────────────────────────────────────

const playingNow = () => getActiveGuildIds().filter(id => peekState(id)?.current).length;

type Lookup = 'ok' | 'fail' | 'retry';

async function lookUp(client: Client, key: Buffer, url: string): Promise<Lookup> {
  const node = pickNode(client);
  if (!node) return 'retry';
  const res = await Promise.race([
    node.rest.resolve(url).catch(() => 'error' as const),
    delay(LOOKUP_TIMEOUT_MS).then(() => 'error' as const)
  ]);
  if (res === 'error') return 'retry';
  const track = tracksOf(res)[0];
  if (!track) {
    await db.query("UPDATE song_meta SET lookup = 'fail', looked_at = ? WHERE song_key = ? AND lookup IS NULL", [new Date(), key]);
    return 'fail';
  }
  const { info } = track;
  await db.query(
    `UPDATE song_meta SET length_ms = ?, is_stream = ?, author = COALESCE(author, ?), artwork = COALESCE(artwork, ?),
       lookup = 'ok', looked_at = ? WHERE song_key = ? AND lookup IS NULL`,
    [knownLength(info.length, info.isStream), info.isStream ? 1 : 0, info.author?.slice(0, 255) || null,
     info.artworkUrl?.slice(0, 1024) || null, new Date(), key]);
  return 'ok';
}

async function logLengths(): Promise<void> {
  const [row] = await db.query<{ total: number; done: number | null }[]>(
    'SELECT COUNT(*) AS total, SUM(lookup IS NOT NULL) AS done FROM song_meta');
  console.log(`[STATS] backfill lengths ${Number(row?.done ?? 0)}/${Number(row?.total ?? 0)}`);
}

/** Never returns and never throws: every problem waits and tries again. */
async function lengthsLoop(client: Client): Promise<void> {
  let failsInRow = 0;
  let handled = 0;
  const retries = new Map<string, number>(); // song key (hex) -> lookups that timed out / errored
  for (;;) {
    try {
      // Most played first, newest next: those move the numbers most.
      const rows = await db.query<{ k: Buffer; url: string | null }[]>(
        `SELECT m.song_key AS k, m.url FROM song_meta m WHERE m.lookup IS NULL
         ORDER BY (SELECT COUNT(*) FROM plays p WHERE p.song_key = m.song_key) DESC, m.first_at DESC LIMIT ?`,
        [LOOKUP_BATCH]);
      if (!rows.length) {
        await delay(IDLE_RECHECK_MS);
        continue;
      }
      for (const row of rows) {
        if (!row.url || !canLookUp(row.url)) {
          await db.query("UPDATE song_meta SET lookup = 'skip', looked_at = ? WHERE song_key = ? AND lookup IS NULL", [new Date(), row.k]);
        } else {
          for (let wait = lookupPause(Date.now(), playingNow()); wait > 0; wait = lookupPause(Date.now(), playingNow())) await delay(wait);
          if (!pickNode(client)) {
            await delay(NO_NODE_WAIT_MS);
            break; // fetch the batch again afterwards
          }
          const hex = row.k.toString('hex');
          let result = await lookUp(client, row.k, row.url);
          if (result === 'retry') {
            const tries = (retries.get(hex) ?? 0) + 1;
            retries.set(hex, tries);
            // A link that keeps timing out is given up on, so it can't block the rest.
            if (tries >= 2) {
              await db.query("UPDATE song_meta SET lookup = 'fail', looked_at = ? WHERE song_key = ? AND lookup IS NULL", [new Date(), row.k]);
              retries.delete(hex);
              result = 'fail';
            }
          } else retries.delete(hex);
          failsInRow = result === 'ok' ? 0 : failsInRow + 1;
          if (failsInRow >= FAILS_IN_ROW) {
            console.warn(`[STATS] backfill lengths: ${failsInRow} failed lookups in a row, pausing 15 min`);
            failsInRow = 0;
            await delay(FAIL_PAUSE_MS);
          } else await delay(LOOKUP_EVERY_MS);
        }
        if (++handled % LOG_EVERY === 0) await logLengths();
      }
    } catch (err) {
      console.warn(`[STATS] backfill lengths paused: ${errMsg(err)}`);
      await delay(RETRY_MS);
    }
  }
}

// ── Start ─────────────────────────────────────────────────

let started = false;

async function run(client: Client): Promise<void> {
  for (;;) {
    let phase: Phase = 'keys';
    try {
      const p = await loadProgress();
      phase = p.phase;
      if (phase === 'keys') await keysPhase(p);
      else if (phase === 'meta') await metaPhase(p);
      else if (phase === 'guilds') await guildsPhase();
      else return await lengthsLoop(client);
    } catch (err) {
      console.warn(`[STATS] backfill ${phase} paused, trying again in 5 min: ${errMsg(err)}`);
      await delay(RETRY_MS);
    }
  }
}

/** Once, after ready: fills the stats for old plays in the background. */
export function startStatsBackfill(client: Client): void {
  if (started) return;
  started = true;
  setTimeout(() => {
    run(client).catch(err => console.error(`[STATS] backfill stopped: ${errMsg(err)}`));
  }, START_DELAY_MS).unref();
}
