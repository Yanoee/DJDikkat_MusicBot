import { insertFair } from './queue-fair.ts';
import { getV8Settings } from '../services/v8-settings.ts';
/************************************************************
 * DJ DIKKAT - Music Bot
 * State manager
 * Guild state and timers
 * Author: Yanoee
 ************************************************************/
import type { Client } from 'discord.js';
import type { Player } from 'shoukaku';
import { filterSpeed } from './filters.ts';
import type { FilterName } from './filters.ts';
import type { LastPlayed, QueueTrack } from '../lib/types.ts';

/** What a NodeLink drop left behind: where the song was, so it can go on from there once NodeLink is back. */
/** Snapshot of the non-karaoke queue preserved when Karaoke Mode plays a verified song. */
export interface KaraokeSavedSession {
  current: QueueTrack | null;
  positionMs: number;
  queue: QueueTrack[];
  prevFilter: FilterName | null;
  savedAt: number;
}

export interface Parked {
  track: QueueTrack | null;  // the song playing when the node dropped
  position: number;          // ms into it (Shoukaku's last update)
  at: number;                // when the node dropped
}

export interface GuildState {
  guildId: string;
  player: Player | null;
  queue: QueueTrack[];
  current: QueueTrack | null;
  paused: boolean;
  loopCurrent: boolean;
  loopQueue: boolean;

  // UI / VC
  voiceChannelId: string | null;
  client: Client | null;
  textChannelId: string | null;

  cooldownUntil: number;

  inactivityTimer: NodeJS.Timeout | null;
  inactivityUntil: number | null;

  // lifecycle
  disconnecting: boolean;
  listenedPlayer: Player | null;          // player our end/closed/exception/stuck handlers are on
  unlistenPlayer: (() => void) | null;     // removes those handlers
  trackSeq: number; // bumped every time a track starts (failure fallback uses it)

  buttonCooldowns: Map<string, number>; // userId -> until
  idleUiTimer: NodeJS.Timeout | null;
  lastPlayed: LastPlayed | null; // for the idle card's "Play Again"
  webActor: { name: string; at: number } | null; // last web-panel action, shown on the card

  // Sound effect (one preset) for this session; filterPlayer = the player it was sent to
  filter: FilterName | null;
  filterPlayer: Player | null;
  filterAt: number;          // last change, for the cooldown
  // Autoplay: the songs started this session (never picked again), and Stop pausing it until something is queued again
  played: QueueTrack[];
  autoplayHalted: boolean;
  // Stop after (autoplay setting): autoplay songs started in a row since a person's song, and
  // whether that limit ended the music (the idle card says so until a song is added or the settings change)
  autoplayRun: number;
  autoplayStopped: boolean;
  // Autoplay seeds: songs a person queued, when they started (newest first, max 10).
  // Autoplay's own picks never go here, so a session can't drift away from what people asked for.
  requested: { track: QueueTrack; at: number }[];
  startedAt: number; // when the current song started (ms epoch); a quick skip of an autoplay song = "not like this"

  // Failed songs: how many in a row (a song whose audio starts resets it), the trackSeq last
  // counted (one count per song), and the breaker that stops advancing after too many.
  failStreak: number;
  failedSeq: number;
  breaker: boolean;
  breakerNoticeAt: number;   // the "can't play right now" message, at most once in a while
  quickLoops: number;        // loop-one-song replays in a row that ended within 2 s
  joinedAt: number;          // our own join / rejoin: a voice close 4014 right after it is part of the move
  parked: Parked | null;     // NodeLink dropped: waiting for it to come back (music/player.ts)
  // Authoritative real-time position anchor (eliminates 5-second Shoukaku freeze jumps for lyric sync)
  positionMs: number;
  positionUpdatedAt: number;
  // Protected non-karaoke session snapshot & auto vocal-remover state
  karaokeSavedSession: KaraokeSavedSession | null;
  karaokeVocalRemover: boolean;
}

const guildState = new Map<string, GuildState>();

// Command cooldown is adjustable from the admin panel
let COOLDOWN_MS = 5000;
const INACTIVITY_MS = 5 * 60 * 1000;

/** An admin-panel cooldown value clamped to 0–60s, or `current` if it isn't a valid number. */
export function clampCooldownMs(ms: unknown, current: number): number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 60000) : current;
}

export function getCommandCooldownMs(): number { return COOLDOWN_MS; }
export function setCommandCooldownMs(ms: unknown): number {
  return COOLDOWN_MS = clampCooldownMs(ms, COOLDOWN_MS);
}

/**
 * Adds songs a person chose to the queue, ahead of any autoplay songs waiting
 * there: autoplay only fills the gap, it never makes someone wait behind it.
 * The home server's seed songs (music/home.ts) count as filler here too.
 */
export function enqueueRequested(state: GuildState, tracks: QueueTrack[]): void {
  if (state.disconnecting) return; // the teardown empties the queue anyway; callers refuse before this
  const firstAuto = state.queue.findIndex(q => q.autoplay || q.seed);
  const fair = getV8Settings(state.guildId).fairQueue.enabled;
  if (fair) {
    const human = firstAuto < 0 ? state.queue : state.queue.slice(0, firstAuto);
    const tail = firstAuto < 0 ? [] : state.queue.slice(firstAuto);
    state.queue = [...insertFair(human, tracks), ...tail];
    return;
  }
  if (firstAuto < 0) state.queue.push(...tracks);
  else state.queue.splice(firstAuto, 0, ...tracks);
}

/** Get or create guild state */
export function getState(guildId: string): GuildState {
  let state = guildState.get(guildId);
  if (!state) {
    state = {
      guildId,
      player: null,
      queue: [],
      current: null,
      paused: false,
      loopCurrent: false,
      loopQueue: false,
      voiceChannelId: null,
      client: null,
      textChannelId: null,
      cooldownUntil: 0,
      inactivityTimer: null,
      inactivityUntil: null,
      disconnecting: false,
      listenedPlayer: null,
      unlistenPlayer: null,
      trackSeq: 0,
      buttonCooldowns: new Map(),
      idleUiTimer: null,
      lastPlayed: null,
      webActor: null,
      filter: null,
      filterPlayer: null,
      filterAt: 0,
      played: [],
      autoplayHalted: false,
      autoplayRun: 0,
      autoplayStopped: false,
      requested: [],
      startedAt: 0,
      failStreak: 0,
      failedSeq: -1,
      breaker: false,
      breakerNoticeAt: 0,
      quickLoops: 0,
      joinedAt: 0,
      parked: null,
      positionMs: 0,
      positionUpdatedAt: 0,
      karaokeSavedSession: null,
      karaokeVocalRemover: false
    };
    guildState.set(guildId, state);
  }
  return state;
}

/**
 * Existing guild state or undefined — for read-only callers that must not
 * create an entry (voice updates, admin polling, timers).
 */
export function peekState(guildId: string): GuildState | undefined {
  return guildState.get(guildId);
}

/** Per-guild command cooldown. Returns seconds left, or 0 (and starts a new window). */
export function checkCooldown(guildId: string): number {
  const state = getState(guildId);
  const now = Date.now();
  if (state.cooldownUntil > now) return Math.ceil((state.cooldownUntil - now) / 1000);
  state.cooldownUntil = now + COOLDOWN_MS;
  return 0;
}

export function clearInactivity(state: GuildState): void {
  if (state.inactivityTimer) clearTimeout(state.inactivityTimer);
  state.inactivityTimer = null;
  state.inactivityUntil = null;
}

/** False once the guild's state was dropped or replaced, or while it is being torn down. */
export function isLive(state: GuildState): boolean {
  return !state.disconnecting && guildState.get(state.guildId) === state;
}

/** Arm the idle auto-disconnect. A state that is gone or going never gets one (it would fire on a later session). */
export function armInactivity(state: GuildState, onTimeout: () => void): void {
  clearInactivity(state);
  if (!isLive(state)) return;
  if (getV8Settings(state.guildId).stay247.enabled) return;
  state.inactivityUntil = Date.now() + INACTIVITY_MS;
  state.inactivityTimer = setTimeout(() => {
    state.inactivityTimer = null;
    state.inactivityUntil = null;
    if (guildState.get(state.guildId) === state) onTimeout();
  }, INACTIVITY_MS);
}

/** Remaining idle time in ms (for the idle card), or null. */
export function getInactivityRemaining(state: GuildState): number | null {
  if (!state.inactivityUntil) return null;
  const ms = state.inactivityUntil - Date.now();
  return ms > 0 ? ms : null;
}

/** Guild IDs with a live player in a voice channel. */
export function getActiveGuildIds(): string[] {
  const ids: string[] = [];
  for (const [guildId, state] of guildState) {
    if (state.player && state.voiceChannelId) ids.push(guildId);
  }
  return ids;
}

export function getActiveVoiceCount(): number {
  return getActiveGuildIds().length;
}

/** Servers where a song is playing right now (not paused, not waiting for NodeLink). */
export function getPlayingCount(): number {
  let n = 0;
  for (const state of guildState.values()) if (state.player && state.current && !state.paused && !state.parked) n++;
  return n;
}

export function clearIdleUiTimer(state: GuildState): void {
  if (state.idleUiTimer) clearInterval(state.idleUiTimer);
  state.idleUiTimer = null;
}

/** Clear timers and drop the guild's state. */
export function clearState(guildId: string): void {
  const state = guildState.get(guildId);
  if (!state) return;
  clearInactivity(state);
  clearIdleUiTimer(state);
  guildState.delete(guildId);
}


/** Anchor the player's real-time position clock (called on start, update, seek, pause, resume). */
export function syncPosition(state: GuildState, ms: number, at = Date.now()): void {
  state.positionMs = Math.max(0, Math.round(ms));
  state.positionUpdatedAt = at;
}

/**
 * Authoritative live playback position in milliseconds.
 * Smoothly extrapolates between NodeLink's ~5s playerUpdate packets (accounting
 * for pause state and timescale filter speed) so synced lyrics never jump backwards.
 */
export function livePositionMs(state: GuildState | undefined | null, now = Date.now()): number {
  if (!state?.current) return 0;
  const base = state.positionUpdatedAt > 0
    ? state.positionMs
    : Math.max(0, state.player?.position ?? 0);
  if (state.paused) return base;
  const elapsed = state.positionUpdatedAt > 0 ? Math.max(0, now - state.positionUpdatedAt) : 0;
  const speed = filterSpeed(state.filter);
  const est = Math.round(base + elapsed * speed);
  const len = !state.current.info.isStream && state.current.info.length > 0 ? state.current.info.length : 0;
  return len > 0 ? Math.min(len, est) : est;
}
