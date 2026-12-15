/************************************************************
 * DJ DIKKAT - Music Bot
 * Memory store
 * Per-guild storage (history / settings / messages) in MariaDB
 * Author: Yanoee
 *
 * Tables:
 *   guilds — settings + UI / stats message IDs (one row per guild)
 *   plays  — every track played (history = newest HISTORY_MAX per guild,
 *            after the guild's last history reset: the rows stay for stats)
 *   song_meta, guild_events — public stats (one row per song, joins/leaves)
 *
 * Everything is preloaded into memory by loadAll() at startup, so
 * all getters stay synchronous. Writes update the cache first and
 * then go to the DB in the background.
 *
 * Each guild is fully isolated. Resetting one guild never
 * touches another guild's rows.
 ************************************************************/
import type { Client, Guild } from 'discord.js';
import * as db from './db.ts';
import { getConfig, setConfig } from './config-store.ts';
import { knownLength, normaliseSource, songKey } from './song-key.ts';
import type { EndReason } from './song-key.ts';
import type { GuildPermissions } from './access.ts';
import type { WelcomeConfig } from './greeting.ts';
import type { GuildFeatures } from './features.ts';

export interface GuildSettings {
  defaultTextChannelId: string | null; // last channel a command was used in
  announceChannelId: string | null;    // admin-pinned announcement channel
  locale: string | null;               // /language choice (null = Discord server language)
  permissions: GuildPermissions | null; // web panel: who may use what, where (null = open)
  welcome: WelcomeConfig | null;       // web panel: member greeting (null = off)
  features: GuildFeatures | null;      // web panel: leave messages, auto-role, AutoMod (null = all off)
  inviterId: string | null;            // who added the bot (audit log), for the setup card / launch DM
  cardAccent: string | null;           // web panel: player card colour, #rrggbb (null = site blue)
  lastCommandTime: string | null;
  lastAnnouncementAt: string | null;
}

export interface HistoryEntry {
  title: string;
  url: string | null;
  userId: string | null;
  userTag: string | null;
  ts: string;
}

export interface GuildMemory {
  settings: GuildSettings;
  history: HistoryEntry[];
}

export interface GuildMessages {
  uiMessageId: string | null;
  uiChannelId: string | null;
  statsMessageId: string | null;
  statsChannelId: string | null;
  statsPostedAt: string | null;
}

interface GuildRow {
  guild_id: string;
  default_text_channel_id: string | null;
  announce_channel_id: string | null;
  locale: string | null;
  permissions: string | null;
  welcome: string | null;
  features: string | null;
  inviter_id: string | null;
  card_accent: string | null;
  last_command_at: Date | null;
  last_announcement_at: Date | null;
  ui_message_id: string | null;
  ui_channel_id: string | null;
  stats_message_id: string | null;
  stats_channel_id: string | null;
  stats_posted_at: Date | null;
}

export const HISTORY_MAX = 200;
const WRITE_DEBOUNCE = 250; // ms

const memCache = new Map<string, GuildMemory>();
const msgCache = new Map<string, GuildMessages>();

// Per-guild debounced row writes
const rowTimers   = new Map<string, NodeJS.Timeout>();
const rowInFlight = new Map<string, Promise<unknown>>();

const emptyMemory = (): GuildMemory => ({
  settings: { defaultTextChannelId: null, announceChannelId: null, locale: null, permissions: null, welcome: null, features: null, inviterId: null, cardAccent: null, lastCommandTime: null, lastAnnouncementAt: null },
  history: []
});

const emptyMessages = (): GuildMessages => ({
  uiMessageId: null, uiChannelId: null, statsMessageId: null, statsChannelId: null, statsPostedAt: null
});

function loadMemory(guildId: string): GuildMemory {
  let mem = memCache.get(guildId);
  if (!mem) memCache.set(guildId, mem = emptyMemory());
  return mem;
}

function loadMessages(guildId: string): GuildMessages {
  let msg = msgCache.get(guildId);
  if (!msg) msgCache.set(guildId, msg = emptyMessages());
  return msg;
}

/** A JSON settings column; a broken value falls back to the defaults. */
function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}

export async function loadAll(): Promise<{ guilds: number; plays: number }> {
  memCache.clear();
  msgCache.clear();

  for (const r of await db.query<GuildRow[]>('SELECT * FROM guilds')) {
    memCache.set(r.guild_id, {
      settings: {
        defaultTextChannelId: r.default_text_channel_id,
        announceChannelId:    r.announce_channel_id,
        locale:               r.locale,
        permissions:          parseJson(r.permissions),
        welcome:              parseJson(r.welcome),
        features:             parseJson(r.features),
        inviterId:            r.inviter_id,
        cardAccent:           r.card_accent,
        lastCommandTime:      db.toIso(r.last_command_at),
        lastAnnouncementAt:   db.toIso(r.last_announcement_at)
      },
      history: []
    });
    msgCache.set(r.guild_id, {
      uiMessageId:    r.ui_message_id,
      uiChannelId:    r.ui_channel_id,
      statsMessageId: r.stats_message_id,
      statsChannelId: r.stats_channel_id,
      statsPostedAt:  db.toIso(r.stats_posted_at)
    });
  }

  // config-store loads in parallel with this, so the reset times are read here directly.
  const [cleared] = await db.query<{ value: string }[]>("SELECT value FROM bot_config WHERE name = 'historyCleared'");
  const clearedAt = parseJson<Record<string, string>>(cleared?.value ?? null) ?? {};
  // Only the columns the history needs, and only the newest HISTORY_MAX rows per guild.
  const rows = await db.query<{ guild_id: string; title: string; url: string | null; user_id: string | null; user_tag: string | null; played_at: Date }[]>(
    `SELECT guild_id, title, url, user_id, user_tag, played_at FROM (
       SELECT guild_id, title, url, user_id, user_tag, played_at, id,
              ROW_NUMBER() OVER (PARTITION BY guild_id ORDER BY id DESC) AS rn
       FROM plays
       WHERE guild_id IN (SELECT guild_id FROM guilds WHERE in_guild = 1)
     ) t WHERE rn <= ? ORDER BY guild_id, id DESC`,
    [HISTORY_MAX]
  );
  let shown = 0;
  for (const r of rows) {
    if (hiddenByReset(r.played_at, clearedAt[r.guild_id])) continue;
    shown++;
    loadMemory(r.guild_id).history.push({
      title: r.title, url: r.url, userId: r.user_id, userTag: r.user_tag, ts: r.played_at.toISOString()
    });
  }

  return { guilds: memCache.size, plays: shown };
}

/** True for a play from before the guild's last history reset (`clearedAt` ISO, or none). */
export function hiddenByReset(playedAt: Date, clearedAt: string | undefined): boolean {
  const at = clearedAt ? Date.parse(clearedAt) : NaN;
  return Number.isFinite(at) && playedAt.getTime() <= at;
}

// ── Debounced guild row writer ────────────────────────────

const UPSERT_GUILD_ROW = `
  INSERT INTO guilds (guild_id, default_text_channel_id, announce_channel_id, locale, permissions, welcome, features, inviter_id, card_accent,
                      last_command_at, last_announcement_at,
                      ui_message_id, ui_channel_id, stats_message_id, stats_channel_id, stats_posted_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE
    default_text_channel_id = VALUES(default_text_channel_id),
    announce_channel_id = VALUES(announce_channel_id), locale = VALUES(locale),
    permissions = VALUES(permissions), welcome = VALUES(welcome), features = VALUES(features),
    inviter_id = COALESCE(VALUES(inviter_id), inviter_id), card_accent = VALUES(card_accent),
    last_command_at = VALUES(last_command_at), last_announcement_at = VALUES(last_announcement_at),
    ui_message_id = VALUES(ui_message_id), ui_channel_id = VALUES(ui_channel_id),
    stats_message_id = VALUES(stats_message_id), stats_channel_id = VALUES(stats_channel_id),
    stats_posted_at = VALUES(stats_posted_at)`;

function writeGuildRow(guildId: string): Promise<unknown> {
  // snapshot now, not when the chain gets to it
  const s = loadMemory(guildId).settings;
  const m = loadMessages(guildId);
  const params = [
    guildId, s.defaultTextChannelId, s.announceChannelId, s.locale,
    s.permissions ? JSON.stringify(s.permissions) : null, s.welcome ? JSON.stringify(s.welcome) : null,
    s.features ? JSON.stringify(s.features) : null, s.inviterId, s.cardAccent,
    db.toDate(s.lastCommandTime), db.toDate(s.lastAnnouncementAt),
    m.uiMessageId, m.uiChannelId, m.statsMessageId, m.statsChannelId, db.toDate(m.statsPostedAt)
  ];
  const next = (rowInFlight.get(guildId) ?? Promise.resolve())
    .then(() => db.query(UPSERT_GUILD_ROW, params))
    .catch((err: Error) => console.error(`[DB] Failed to write guild row ${guildId}: ${err.message}`));
  rowInFlight.set(guildId, next);
  return next;
}

function scheduleGuildWrite(guildId: string): void {
  if (rowTimers.has(guildId)) return;
  rowTimers.set(guildId, setTimeout(() => {
    rowTimers.delete(guildId);
    writeGuildRow(guildId);
  }, WRITE_DEBOUNCE));
}

/** Writes pending debounced rows now. Called on shutdown. */
export async function flush(): Promise<void> {
  for (const [guildId, timer] of rowTimers) {
    clearTimeout(timer);
    rowTimers.delete(guildId);
    writeGuildRow(guildId);
  }
  await Promise.all(rowInFlight.values());
}

// ── Guild directory ───────────────────────────────────────

/**
 * Keeps name/icon/membership current so the admin panel can show every
 * guild the bot has data for, including ones it has since left.
 */
export async function syncGuildInfo(guild: Guild, present = true): Promise<void> {
  await db.query(
    `INSERT INTO guilds (guild_id, name, icon_url, member_count, in_guild, joined_at, left_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       name = COALESCE(VALUES(name), name), icon_url = VALUES(icon_url),
       member_count = COALESCE(VALUES(member_count), member_count),
       in_guild = VALUES(in_guild), joined_at = COALESCE(VALUES(joined_at), joined_at),
       left_at = VALUES(left_at)`,
    [
      guild.id,
      guild.name ? guild.name.slice(0, 100) : null,
      present ? guild.iconURL({ size: 64 }) : null,
      Number.isFinite(guild.memberCount) ? guild.memberCount : null,
      present ? 1 : 0,
      db.toDate(guild.joinedAt),
      present ? null : new Date()
    ]
  );
}

export async function syncAllGuildInfo(client: Client): Promise<void> {
  const ids = [...client.guilds.cache.keys()];
  for (const guild of client.guilds.cache.values()) await syncGuildInfo(guild, true);
  // Anything not in the cache any more was left while the bot was offline.
  if (ids.length) {
    await db.query('UPDATE guilds SET in_guild = 0, left_at = COALESCE(left_at, ?) WHERE in_guild = 1 AND guild_id NOT IN (?)',
      [new Date(), ids]);
  }
}

// ── History ───────────────────────────────────────────────

/** A started song, as recordHistory gets it (the stats fields are optional for older callers). */
export interface PlayStart {
  title?: string; url?: string | null; userId?: string | null; userTag?: string | null; artwork?: string | null;
  author?: string | null; length?: number | null; isStream?: boolean; sourceName?: string | null; autoplay?: boolean;
}

// One row per song: the first play ever stays, newer details win when they're known.
// A live play knows the song's length, so the backfill never needs to look it up.
const UPSERT_SONG_META = `
  INSERT INTO song_meta (song_key, first_at, title, author, url, artwork, source, length_ms, is_stream, lookup, looked_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', ?)
  ON DUPLICATE KEY UPDATE
    first_at = LEAST(first_at, VALUES(first_at)), title = VALUES(title),
    author = COALESCE(VALUES(author), author), url = COALESCE(VALUES(url), url),
    artwork = COALESCE(VALUES(artwork), artwork), source = COALESCE(VALUES(source), source),
    length_ms = COALESCE(VALUES(length_ms), length_ms), is_stream = COALESCE(VALUES(is_stream), is_stream),
    lookup = 'ok', looked_at = COALESCE(looked_at, VALUES(looked_at))`;

/**
 * Adds a started song to the history and the plays table. Resolves to the new
 * row's id (null if the write failed) so finishPlay can fill in how it ended;
 * the insert itself stays in the background, nobody waits on it.
 */
export function recordHistory(guildId: string, p: PlayStart): Promise<number | null> {
  const entry: HistoryEntry = {
    title:   p.title   || 'Unknown',
    url:     p.url     || null,
    userId:  p.userId  || null,
    userTag: p.userTag || null,
    ts: new Date().toISOString()
  };
  const mem = loadMemory(guildId);
  mem.history.unshift(entry);
  if (mem.history.length > HISTORY_MAX) mem.history.length = HISTORY_MAX;

  const title = entry.title.slice(0, 512);
  const url = entry.url?.slice(0, 1024) ?? null;
  const artwork = p.artwork?.slice(0, 1024) || null;
  const author = p.author?.slice(0, 255) || null;
  const key = songKey(title, url);
  const source = normaliseSource(p.sourceName, url);
  const isStream = p.isStream ? 1 : 0;
  const lengthMs = knownLength(p.length, !!p.isStream);
  const at = new Date(entry.ts);

  const id = db.query<{ insertId: number }>(
    `INSERT INTO plays (guild_id, title, url, user_id, user_tag, artwork, played_at, song_key, source, author, length_ms, is_stream, autoplay)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [guildId, title, url, entry.userId, entry.userTag?.slice(0, 100) ?? null, artwork, at,
     key, source, author, lengthMs, isStream, p.autoplay ? 1 : 0]
  ).then(res => Number(res.insertId) || null, (err: Error) => {
    console.error(`[DB] record play for guild ${guildId} failed: ${err.message}`);
    return null;
  });
  db.background(db.query(UPSERT_SONG_META, [key, at, title, author, url, artwork, source, lengthMs, isStream, at]),
    `song meta for guild ${guildId}`);
  return id;
}

/** How a play ended. Only the first call for a row counts (end_reason IS NULL). */
export function finishPlay(id: Promise<number | null>, listenedMs: number, reason: EndReason): void {
  void id.then(playId => {
    if (!playId) return;
    db.background(db.query('UPDATE plays SET listened_ms = ?, end_reason = ? WHERE id = ? AND end_reason IS NULL',
      [Math.max(0, Math.round(listenedMs)), reason, playId]), `finish play ${playId}`);
  });
}

/** A server joined or left, for the public stats (guild_events). */
export function recordGuildEvent(guild: Guild, kind: 'join' | 'leave'): void {
  db.background(db.query('INSERT INTO guild_events (guild_id, kind, member_count, at) VALUES (?, ?, ?, ?)',
    [guild.id, kind, Number.isFinite(guild.memberCount) ? guild.memberCount : null, new Date()]), `${kind} event for guild ${guild.id}`);
}

export function getHistoryPage(guildId: string, page: number, pageSize: number) {
  const { history } = loadMemory(guildId);
  const totalPages = Math.max(1, Math.ceil(history.length / pageSize));
  const safePage   = Math.min(Math.max(1, page), totalPages);
  const start      = (safePage - 1) * pageSize;
  return { entries: history.slice(start, start + pageSize), page: safePage, totalPages, total: history.length };
}

// ── Settings ──────────────────────────────────────────────

export function setGuildSettings(guildId: string, patch: Partial<GuildSettings>): void {
  const mem = loadMemory(guildId);
  mem.settings = { ...mem.settings, ...patch };
  scheduleGuildWrite(guildId);
}

export const getGuildMemory = loadMemory;
export const getGuildMessagesRaw = loadMessages;

// ── Reset (guild-scoped, never cross-guild) ───────────────

/**
 * What "Reset memory" keeps: the switchable features (with the AutoMod rule ids, so the rules
 * the bot made stay under its control, and the weekly reminder opt-out) and when the weekly
 * card was last posted (a reset must not make it due again).
 */
export function resetSettings(old: GuildSettings): GuildSettings {
  return { ...emptyMemory().settings, features: old.features, lastAnnouncementAt: old.lastAnnouncementAt };
}

/** Settings back to defaults (see resetSettings) + history cleared. */
export async function resetGuildMemory(guildId: string): Promise<void> {
  const old = loadMemory(guildId).settings;
  memCache.set(guildId, { settings: resetSettings(old), history: [] });
  clearHistoryFrom(guildId);
  await writeGuildRow(guildId);
}

/**
 * Clears the history people see (/history, the panel). The plays rows stay: the public
 * stats count them. The reset time is kept so the old rows don't come back on a restart.
 */
export async function resetGuildHistory(guildId: string): Promise<void> {
  loadMemory(guildId).history = [];
  clearHistoryFrom(guildId);
}

function clearHistoryFrom(guildId: string): void {
  setConfig('historyCleared', { ...getConfig('historyCleared'), [guildId]: new Date().toISOString() });
}

export async function resetGuildMessages(guildId: string): Promise<void> {
  msgCache.set(guildId, emptyMessages());
  await writeGuildRow(guildId);
}

// ── Player card (UI) message tracking ─────────────────────

export function setUiMessage(guildId: string, channelId: string | null, messageId: string | null): void {
  const msg = loadMessages(guildId);
  msg.uiMessageId = messageId;
  msg.uiChannelId = channelId;
  scheduleGuildWrite(guildId);
}

export function clearUiMessage(guildId: string): void {
  setUiMessage(guildId, null, null);
}

export function getUiMessage(guildId: string) {
  const msg = loadMessages(guildId);
  return { messageId: msg.uiMessageId, channelId: msg.uiChannelId };
}

export function getAllSavedUiMessages() {
  const out: { guildId: string; messageId: string; channelId: string }[] = [];
  for (const [guildId, m] of msgCache) {
    if (m.uiMessageId && m.uiChannelId) out.push({ guildId, messageId: m.uiMessageId, channelId: m.uiChannelId });
  }
  return out;
}

// ── Stats card message tracking ───────────────────────────

export function setStatsMessage(guildId: string, channelId: string | null, messageId: string | null): void {
  const msg = loadMessages(guildId);
  msg.statsMessageId = messageId;
  msg.statsChannelId = channelId;
  msg.statsPostedAt  = messageId ? new Date().toISOString() : null;
  scheduleGuildWrite(guildId);
}

export function clearStatsMessage(guildId: string): void {
  setStatsMessage(guildId, null, null);
}

export function getStatsMessage(guildId: string) {
  const msg = loadMessages(guildId);
  return { messageId: msg.statsMessageId, channelId: msg.statsChannelId, postedAt: msg.statsPostedAt };
}

export function getAllSavedStatsMessages() {
  const out: { guildId: string; messageId: string; channelId: string; postedAt: string | null }[] = [];
  for (const [guildId, m] of msgCache) {
    if (m.statsMessageId && m.statsChannelId) {
      out.push({ guildId, messageId: m.statsMessageId, channelId: m.statsChannelId, postedAt: m.statsPostedAt });
    }
  }
  return out;
}
