import { clearSleepTimer } from '../commands/v8-controls.ts';
/************************************************************
 * DJ DIKKAT - Music Bot
 * Player plug
 * Playback engine and NodeLink control
 * Author: Yanoee
 ************************************************************/
import { Constants } from 'shoukaku';
import type { LavalinkPlayer, Node, Player, Track, TrackEndEvent, TrackExceptionEvent, TrackStartEvent, TrackStuckEvent, UpdatePlayerOptions, WebSocketClosedEvent } from 'shoukaku';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Client, Guild, GuildMember, User, VoiceBasedChannel } from 'discord.js';
import { getState, peekState, clearInactivity, armInactivity, clearState, getActiveGuildIds, isLive, syncPosition, livePositionMs } from './state.ts';
import type { GuildState } from './state.ts';
import { upsertController, removeController, repostController, deleteMessage } from '../ui/player-card.ts';
import { recordHistory, finishPlay, getStatsMessage, clearStatsMessage } from '../services/memory.ts';
import { endReasonFor, knownLength, listenedMs, setClockPaused, startClock } from '../services/song-key.ts';
import type { EndReason, ListenClock } from '../services/song-key.ts';
import { recordPlay } from '../services/stats.ts';
import { UserError, AppError, logError, errMsg } from '../lib/errors.ts';
import type { LastPlayed, QueueTrack } from '../lib/types.ts';
import { guildLocaleVia } from '../services/locale.ts';
import { voiceDenial } from '../services/access.ts';
import { tracksOf } from './search.ts';
import { originalAudioTrackId } from './audio-track.ts';
import { filterSet, isFilter } from './filters.ts';
import type { FilterName } from './filters.ts';
import {
  avoidFor, invalidateRecentCache, noteRejected, pickSeeds, pickSimilar, playedKeys, recentKeys, refreshPlan, refreshRefusal, refreshWait, restorePicks, splitAutoplay
} from './autoplay.ts';
import type { RefreshPlan } from './autoplay.ts';
import { getAutoplay, setAutoplayFeature } from '../services/features.ts';
import type { Autoplay } from '../services/features.ts';
import { applyTransitions, syncNextTrack, forgetPreload, consumePreload, upNext, songStarting, songStarted, skipWithCrossfade } from './transitions.ts';
import { onSongStart, cancelRadio, resetRadio, radioTick, radioResumed, radioSongCount } from './radio.ts';
import { recordFailure, recordSilentDrop, recordStart } from './health.ts';
import type { FailReason } from './health.ts';
import { onStageTrackEnded, setRoomLyricsOffset } from './stage-hub.ts';
import { query as dbQuery, background as dbBackground } from '../services/db.ts';
import { t } from '../i18n/index.ts';

/** What ensurePlayer needs from a slash-command or button interaction. */
interface GuildInteraction { guildId: string; guild: Guild; user: User; client: Client }

// ── Home server hooks ───────────────────────────────────────
// music/home.ts fills these in at startup when a home server is configured.
// Until then they do nothing, so every server plays exactly as before.
export interface HomeHooks {
  /** A command or the panel couldn't get a player (ensurePlayer rethrows the error). */
  playFailed(guildId: string): void;
  /** The bot just joined `channelId` (a command or a recovery rejoin). */
  joined(guildId: string, channelId: string): Promise<void>;
  /** True while the bot is in the home server's 24/7 channel. */
  onAir(guildId: string): boolean;
  /** Nothing queued and autoplay found nothing: true = it queued something. */
  refill(guildId: string, state: GuildState): Promise<boolean>;
  /** The idle timer ran out: true = handled there, don't leave. */
  idle(guildId: string): boolean;
  /** A new song started. */
  songStarted(guildId: string): void;
  /** The voice status is about to change to `text`: true = the home server writes its own. */
  voiceStatus(guildId: string, text: string): boolean;
  /** The bot left `channelId` (disconnectGuild). */
  left(guildId: string, channelId: string | null): void;
}
export const homeHooks: HomeHooks = {
  playFailed: () => {},
  joined: async () => {},
  onAir: () => false,
  refill: async () => false,
  idle: () => false,
  songStarted: () => {},
  voiceStatus: () => false,
  left: () => {}
};

/** What the idle timer does: leave voice, unless the home server's 24/7 channel keeps going. */
function idleTimeout(guildId: string): void {
  if (!homeHooks.idle(guildId)) void disconnectGuild(guildId);
}

// ── Per-guild recovery-attempt tracking ─────────────────────────
// Lives independently of guild state (which gets replaced wholesale on
// disconnect) so a burst of failures is still visible on the Servers page
// even after the guild's own state object has been torn down and recreated.
const RECOVERY_WINDOW_MS = 60 * 60 * 1000;
const recoveryAttempts = new Map<string, number[]>(); // guildId -> timestamps

function recordRecoveryAttempt(guildId: string): void {
  const cutoff = Date.now() - RECOVERY_WINDOW_MS;
  const list = (recoveryAttempts.get(guildId) ?? []).filter(t => t > cutoff);
  list.push(Date.now());
  recoveryAttempts.set(guildId, list);
}

export function getRecoveryStats(): Record<string, number> {
  const cutoff = Date.now() - RECOVERY_WINDOW_MS;
  const stats: Record<string, number> = {};
  for (const [guildId, timestamps] of recoveryAttempts) {
    const recent = timestamps.filter(t => t > cutoff);
    if (recent.length) stats[guildId] = recent.length;
    else recoveryAttempts.delete(guildId); // window passed — don't keep the key forever
  }
  return stats;
}

// ── Play records (public stats) ─────────────────────────────
// A song gets its plays row, history entry and stats count only once its
// audio really starts (NodeLink's start event, see confirmStart); a song that
// fails before that leaves no trace there. When it ends, how long it really
// played and why are written once (memory.finishPlay). Kept per state object,
// so a guild's fresh state after a disconnect never sees an old song's record.
interface PlayRecord {
  track: QueueTrack;
  id: Promise<number | null> | null; // the plays row (the insert runs in the background); null until the audio starts
  clock: ListenClock;
  lengthMs: number | null;
  heard: boolean;               // NodeLink's start event came: the audio really began
  asked: EndReason | null;      // what a skip / Stop / stuck song asked for; its end event lands later
}
const playRecords = new WeakMap<GuildState, PlayRecord>();

/** A skip / Stop / stuck song is about to end the current song: its end event then says why. */
function askEnd(state: GuildState, reason: EndReason): void {
  const rec = playRecords.get(state);
  if (rec && rec.track === state.current) rec.asked = reason;
}

const SILENT_DROP_MIN_LEN_MS = 45_000;
const SILENT_DROP_MAX_PLAYED_MS = 15_000;

/** `track` stopped playing: write its listened time and end reason, once. */
function endPlay(state: GuildState, track: QueueTrack | null, decide: (asked: EndReason | null) => EndReason): void {
  const rec = playRecords.get(state);
  if (!rec || !track || rec.track !== track) return;
  playRecords.delete(state);
  // A song whose audio never started has no row to close.
  if (!rec.id) return;
  const listened = listenedMs(rec.clock, Date.now(), rec.lengthMs);
  const reason = decide(rec.asked);
  // Normal song (>= 45 s) ended as "finished" in under 15 s without skip/stop: silent stream drop.
  if (reason === 'finished' && !track.info.isStream && rec.lengthMs != null && rec.lengthMs >= SILENT_DROP_MIN_LEN_MS && listened < SILENT_DROP_MAX_PLAYED_MS) {
    recordSilentDrop(state.player?.guildId ?? 'unknown', { title: track.info.title, uri: track.info.uri, sourceName: track.info.sourceName }, listened, rec.lengthMs);
  }
  finishPlay(rec.id, listened, reason);
  if (reason === 'finished' && state.player?.guildId) {
    onStageTrackEnded(state.player.guildId);
  }
}

async function updateVoiceChannelStatus(guildId: string, state: GuildState, text: string): Promise<void> {
  if (!state.voiceChannelId || !state.client) return;
  if (homeHooks.voiceStatus(guildId, text)) return; // the home server's 24/7 channel shows its own line (music/home.ts)
  await state.client.rest.put(`/channels/${state.voiceChannelId}/voice-status`, { body: { status: text } }).catch(() => {});
}

function buildVoiceStatusText(state: GuildState, guildId: string): string {
  const title = state.current?.info.title;
  if (!title) return '';
  return state.paused ? `⏸️ ${title}` : t(guildLocaleVia(state.client, guildId), 'voice.status_playing', { title });
}

// Shoukaku sets node.state to CONNECTED on NodeLink's "ready" op and
// drops it on every socket close, so it is the single source of truth.
export function pickNode(client: Client): Node | null {
  return [...client.shoukaku.nodes.values()].find(n => n.state === Constants.State.CONNECTED) ?? null;
}

const RESOLVE_CONCURRENCY = 5;

/** Resolves saved links to tracks (playlists, History), a few at a time; links that no longer load are skipped. */
export async function resolveLinks(client: Client, uris: string[]): Promise<Track[]> {
  const node = pickNode(client);
  if (!node) throw new UserError('common.music_server_down');
  const out: Track[] = [];
  for (let i = 0; i < uris.length; i += RESOLVE_CONCURRENCY) {
    const batch = await Promise.all(uris.slice(i, i + RESOLVE_CONCURRENCY)
      .map(uri => node.rest.resolve(uri).then(tracksOf, () => [])));
    for (const tracks of batch) if (tracks[0]) out.push(tracks[0]);
  }
  return out;
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function rememberLast(state: GuildState, track: QueueTrack | null): void {
  if (track) state.lastPlayed = { title: track.info.title, uri: track.info.uri ?? null };
}

/** Humans in the guild's remembered voice channel (0 if it's gone). */
function humansInVoice(state: GuildState, guildId: string): number {
  const channel = state.voiceChannelId ? state.client?.guilds.cache.get(guildId)?.channels.cache.get(state.voiceChannelId) : undefined;
  return channel?.isVoiceBased() ? channel.members.filter(m => !m.user.bot).size : 0;
}

// ── Song starts, failed songs and the breaker ───────────────
// Three songs in a row that fail (NodeLink broken, YouTube refusing …) stop
// the music instead of burning through the queue: the queue stays, one short
// message says so, and the idle timer runs. The next song whose audio really
// starts, or a person playing something, ends it.

export const BREAKER_FAILS = 3;
const BREAKER_NOTICE_GAP_MS = 10 * 60_000; // the message at most this often per server
const LOOP_QUICK_END_MS = 2000;            // a looped song that ends this fast …
const LOOP_QUICK_MAX = 2;                  // … is replayed at most this many times in a row
const START_FALLBACK_MS = 2000;            // no start event: audio this far in counts as started

const confirmedSeq = new WeakMap<GuildState, number>(); // the trackSeq whose start was already counted

/** Counts a failed song, once per song (trackSeq), for the breaker and the health numbers. */
function noteFailure(guildId: string, state: GuildState, track: Track | null, reason: FailReason, detail?: string): void {
  if (!track || state.failedSeq === state.trackSeq) return;
  state.failedSeq = state.trackSeq;
  state.failStreak += 1;
  recordFailure(guildId, { title: track.info.title, uri: track.info.uri, sourceName: track.info.sourceName }, reason, detail);
}

/** The song of this trackSeq was counted as failed. */
const failedNow = (state: GuildState) => state.failedSeq === state.trackSeq;

/** A person asked for music again: the breaker no longer holds the queue. */
export function clearBreaker(state: GuildState): void {
  state.breaker = false;
  state.failStreak = 0;
}

/**
 * The audio of `track` (the current song) really started: NodeLink's start
 * event, or a player update showing it moving when that event got lost. Only
 * now does a song count: its plays row, history, stats, autoplay seed and the
 * radio host's song count. Once per trackSeq.
 */
function confirmStart(guildId: string, state: GuildState, track: QueueTrack): void {
  if (confirmedSeq.get(state) === state.trackSeq) return;
  confirmedSeq.set(state, state.trackSeq);
  state.failStreak = 0;
  state.breaker = false;
  recordStart(guildId, track.info.sourceName);
  const rec = playRecords.get(state);
  if (!rec || rec.heard || rec.track !== track) return; // a loop replay, a restored song: counted before
  rec.heard = true;
  rec.clock = startClock(Date.now(), state.paused);
  // Only songs a person asked for seed autoplay; a song coming round again (loop queue) moves to the front.
  if (track.requesterId && !track.autoplay && !track.karaokePick) {
    const same = (tr: QueueTrack) => tr.encoded === track.encoded || (!!track.info.uri && tr.info.uri === track.info.uri);
    state.requested = [{ track, at: state.startedAt }, ...state.requested.filter(r => !same(r.track))].slice(0, AUTOPLAY_REQUESTED);
  }
  const who = { userId: track.requesterId, userTag: track.requesterTag };
  // The home server's 24/7 channel plays on with nobody listening: those songs aren't plays.
  const unheard = homeHooks.onAir(guildId) && !humansInVoice(state, guildId);
  if (!unheard) {
    recordPlay(guildId, { title: track.info.title, uri: track.info.uri, ...who });
    rec.id = recordHistory(guildId, {
      title: track.info.title, url: track.info.uri, artwork: track.info.artworkUrl, author: track.info.author,
      length: track.info.length, isStream: track.info.isStream, sourceName: track.info.sourceName, autoplay: !!track.autoplay, ...who
    });
  }
  // Radio host: counts the song and plans its line (1.5 s into the audio).
  onSongStart(guildId);
  // Stage v2: count song on any active event & restore saved per-track karaoke sync offset
  dbBackground(
    dbQuery("UPDATE stage_events SET songs_played = songs_played + 1, last_activity_at = UTC_TIMESTAMP(3) WHERE guild_id = ? AND status = 'active'", [guildId]),
    'stage songs_played'
  );
  const offKey = `${(track.info.author ?? '').toLowerCase()}::${track.info.title.toLowerCase()}`.slice(0, 160);
  void dbQuery<{ offset_ms: number }[]>('SELECT offset_ms FROM karaoke_offsets WHERE song_key = ?', [offKey])
    .then(rows => {
      setRoomLyricsOffset(guildId, rows[0]?.offset_ms ?? 0);
    })
    .catch(() => {});
}

/**
 * After a failed song: too many in a row and the music stops here, the queue
 * kept as it is. True = stopped (the caller must not advance).
 */
async function breakerStops(guildId: string, state: GuildState): Promise<boolean> {
  if (state.failStreak < BREAKER_FAILS || !isLive(state)) return false;
  state.breaker = true;
  state.current = null;
  state.paused = false;
  console.warn(`[PLAYER] guild=${guildId} ${state.failStreak} songs failed in a row, stopping (${state.queue.length} kept in the queue)`);
  void syncNextTrack(guildId); // nothing plays: NodeLink must not crossfade into the next one
  await updateVoiceChannelStatus(guildId, state, '');
  armInactivity(state, () => idleTimeout(guildId));
  await upsertController(guildId, state);
  await breakerNotice(guildId, state);
  return true;
}

/** The one short "songs can't be played right now" line in the card's channel. Send errors are ignored. */
async function breakerNotice(guildId: string, state: GuildState): Promise<void> {
  const now = Date.now();
  if (now - state.breakerNoticeAt < BREAKER_NOTICE_GAP_MS || !state.client || !state.textChannelId) return;
  state.breakerNoticeAt = now;
  const channel = await state.client.channels.fetch(state.textChannelId).catch(() => null);
  if (!channel?.isSendable()) return;
  await channel.send({ content: t(guildLocaleVia(state.client, guildId), 'playback.breaker'), allowedMentions: { parse: [] } }).catch(() => {});
}

const RECONNECT_JITTER_MS = 4000;
const RECONNECT_NODE_WAIT_MS = 5000;
const TRACK_FAILURE_FALLBACK_MS = 3000;
// Base delays before each recovery attempt (jitter added on top so a node-wide
// crash doesn't send every guild's rejoin at once). NodeLink can take up to
// ~30s to respawn a crashed playback worker under repeated-crash backoff.
const RECONNECT_ATTEMPT_DELAYS_MS = [500, 4000, 12000];
const JOIN_GRACE_MS = 5000;     // a voice close 4014 this soon after our own join belongs to that join
const PLAY_RETRY_MS = 1000;     // a refused playTrack is sent once more after this

async function waitForNode(client: Client, timeoutMs = 2000, intervalMs = 200): Promise<Node | null> {
  const start = Date.now();
  let node = pickNode(client);
  while (!node && Date.now() - start < timeoutMs) {
    await delay(intervalMs);
    node = pickNode(client);
  }
  if (!node) {
    const nodes = [...client.shoukaku.nodes.values()].map(n => ({ name: n.name, state: n.state }));
    logError(new AppError('NODELINK_UNAVAILABLE', 'NodeLink node not ready after wait', { nodes }));
  } else {
    console.debug(`[NODE] picked node "${node.name}" after ${Date.now() - start}ms`);
  }
  return node;
}

/**
 * Releases a guild's voice connection WITHOUT ever touching NodeLink over
 * REST. Two separate things need to happen, and Shoukaku's leaveVoiceChannel()
 * bundles a third one we must avoid:
 *   1. Tell Discord's gateway we've actually left (Connection#disconnect()).
 *      Without this, Discord still thinks we're connected to that channel and
 *      won't send a fresh VOICE_SERVER_UPDATE on the next join — Shoukaku's
 *      Connection#connect() then just hangs until it times out ("voice
 *      connection is not established in 15 seconds").
 *   2. Clear Shoukaku's client-side `connections`/`players` Maps so the next
 *      joinVoiceChannel() doesn't throw "existing connection".
 * What we deliberately never do: player.destroy() / leaveVoiceChannel()'s
 * REST DELETE. NodeLink transparently reassigns an existing-but-unassigned
 * player to a fresh worker after a crash, but does NOT recreate one that's
 * been explicitly deleted — every PATCH after that 404s with "Player not found".
 */
function softReleaseConnection(client: Client, guildId: string): void {
  client.shoukaku.connections.get(guildId)?.disconnect();
  client.shoukaku.connections.delete(guildId);
  client.shoukaku.players.delete(guildId);
}

/** Joins voice; if Shoukaku's client-side state blocks it, soft-release and retry once. */
async function joinVoiceChannelSafely(client: Client, guildId: string, channelId: string, shardId: number): Promise<Player> {
  try {
    return await joinVoiceChannelLogged(client, guildId, channelId, shardId);
  } catch (err) {
    if (!errMsg(err).includes('existing connection')) throw err;
    softReleaseConnection(client, guildId);
    return joinVoiceChannelLogged(client, guildId, channelId, shardId);
  }
}

/**
 * On a failed join, Shoukaku drops its Connection without telling Discord we
 * left — Discord then skips VOICE_SERVER_UPDATE on the next try and that one
 * times out too. Leave properly, and log what Discord did/didn't send so a
 * VOICE_JOIN_FAILED line says why.
 */
async function joinVoiceChannelLogged(client: Client, guildId: string, channelId: string, shardId: number): Promise<Player> {
  const pending = client.shoukaku.joinVoiceChannel({ guildId, channelId, shardId, deaf: true });
  const conn = client.shoukaku.connections.get(guildId); // set synchronously by joinVoiceChannel
  try {
    return await pending;
  } catch (err) {
    if (errMsg(err).includes('existing connection')) throw err;
    conn?.disconnect();
    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId) as VoiceBasedChannel | undefined;
    const me = guild?.members.me;
    throw new AppError('VOICE_JOIN_FAILED', errMsg(err), {
      guildId, channelId,
      gotSession: Boolean(conn?.sessionId), gotServer: Boolean(conn?.serverUpdate), region: conn?.region ?? null,
      rtcRegion: channel?.rtcRegion ?? 'auto', inChannel: channel?.members.size ?? null, userLimit: channel?.userLimit ?? null,
      missing: me && channel ? channel.permissionsFor(me).missing([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]) : null,
      botVoice: me?.voice.channelId ?? null, shardPing: client.ws.ping,
      nodes: [...client.shoukaku.nodes.values()].map(n => `${n.name}:${n.state}`)
    }, err);
  }
}

/** Why the bot can't join/speak in this channel, judged from Discord permissions; null = fine. */
function joinBlocker(guild: Guild, channelId: string): 'voice.no_perms' | 'voice.channel_full' | null {
  const channel = guild.channels.cache.get(channelId) as VoiceBasedChannel | undefined;
  const me = guild.members.me;
  if (!channel || !me) return null; // not cached — let the join itself decide
  const perms = channel.permissionsFor(me);
  if (!perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])) return 'voice.no_perms';
  if (channel.type === ChannelType.GuildVoice && !perms.has(PermissionFlagsBits.Speak)) return 'voice.no_perms';
  if (channel.full && !perms.has(PermissionFlagsBits.MoveMembers)) return 'voice.channel_full';
  return null;
}

/**
 * Track-failure fallback. An exception / stuck track normally gets a follow-up
 * TrackEndEvent (loadFailed / stopped) and onPlayerEnd advances the queue —
 * the failure handlers themselves never advance, or the queue burns through
 * two tracks per failure. NodeLink doesn't always send that end event though
 * (voice-level exceptions like "Voice reconnection circuit breaker triggered"
 * or "playerStateChange timed out"), so if nothing has moved past the failed
 * track a few seconds later, advance here instead.
 */
function scheduleFailureFallback(guildId: string, state: GuildState): void {
  const failed = state.current;
  const seq = state.trackSeq;
  if (!failed) return;
  setTimeout(() => {
    // Already advanced (end event, recovery, skip, disconnect…) — nothing to do.
    if (state.current !== failed || state.trackSeq !== seq) return;
    if (state.disconnecting || state.parked || !state.player || peekState(guildId) !== state) return;
    console.warn(`[NODE] guild=${guildId} no end event after track failure — advancing queue`);
    endPlay(state, failed, () => 'error');
    state.current = null; // a failed song never becomes "last played"
    state.paused = false;
    void (async () => {
      if (await breakerStops(guildId, state)) return;
      await playNext(guildId);
    })().catch(err => logError(err, { guildId, during: 'track-failure fallback' }));
  }, TRACK_FAILURE_FALLBACK_MS);
}

function startRecovery(guildId: string): void {
  handlePlayerFailure(guildId, { reconnect: true }).catch(err =>
    logError(new AppError('RECOVERY_FAILED', 'Recovery attempt crashed unexpectedly', { guildId }, err)));
}

/** Unhooks our handlers from whichever player they're on. */
function detachPlayerListeners(state: GuildState): void {
  state.unlistenPlayer?.();
  state.unlistenPlayer = null;
  state.listenedPlayer = null;
}

/**
 * Hooks the end/closed/exception/stuck handlers onto a guild's player (once
 * per player; a different player first loses the old player's handlers).
 * closed    = Discord voice websocket dropped (node crash, session invalidated, etc.)
 * exception = track failed to load/play
 */
function attachPlayerListeners(guildId: string, state: GuildState, player: Player): void {
  if (state.listenedPlayer === player) return;
  detachPlayerListeners(state);

  const onEnd = async (endEvent: TrackEndEvent) => {
    if (state.disconnecting || state.parked) return;
    const previous = state.current;
    const reason = String(endEvent.reason ?? '').toUpperCase();
    console.debug(`[NODE] end event guild=${guildId} reason=${reason || '(none)'} track="${previous?.info.title ?? '?'}"`);
    // REPLACED = one of our own playTrack() calls swapped the track; whoever
    // made that call already owns the queue, so advancing here would skip.
    if (reason === 'REPLACED') return;
    // CLEANUP = NodeLink dropped the player on its side — same as losing it.
    if (reason === 'CLEANUP') return startRecovery(guildId);
    // Stale end event for a track we've already moved past (e.g. the
    // failure fallback advanced before NodeLink's late loadFailed arrived).
    const endedEncoded = endEvent.track?.encoded;
    if (endedEncoded && endedEncoded !== state.current?.encoded) return;
    // A load failure that came without an exception event is counted here.
    if (reason === 'LOADFAILED') noteFailure(guildId, state, previous, 'load_failed');
    const failed = !!previous && failedNow(state);
    endPlay(state, previous, asked => endReasonFor(reason, asked));
    // CROSSFADING / GAPLESS = NodeLink already switched to the song we
    // preloaded (see followAutoAdvance); if that isn't the song we expect any
    // more, it's handled below like a finished song and the right one goes on.
    const autoAdvanced = reason === 'CROSSFADING' || reason === 'GAPLESS';
    if (autoAdvanced && previous && await followAutoAdvance(guildId, state, previous)) return;
    const canLoop = !failed && (reason === '' || reason === 'FINISHED' || autoAdvanced);
    if (state.loopCurrent && previous && canLoop) {
      // A looped song that ends right away again and again (a broken stream) isn't replayed for ever.
      state.quickLoops = Date.now() - state.startedAt < LOOP_QUICK_END_MS ? state.quickLoops + 1 : 0;
      if (state.quickLoops <= LOOP_QUICK_MAX) {
        state.current = previous;
        state.paused = false;
        if (await replayCurrent(guildId)) return;
      } else {
        console.warn(`[PLAYER] guild=${guildId} looped song "${previous.info.title}" keeps ending right away, moving on`);
        state.quickLoops = 0;
      }
    }
    // loopQueue: finished or skipped tracks go back to the end of the rotation (failed ones don't)
    if (state.loopQueue && previous && !failed && (canLoop || reason === 'STOPPED')) state.queue.push(previous);
    if (!failed) rememberLast(state, previous); // a failed song never becomes "last played"
    state.current = null;
    state.paused = false;
    if (failed && await breakerStops(guildId, state)) return;
    await playNext(guildId);
    // An auto-advance we didn't follow left NodeLink playing a song we no
    // longer want (e.g. the queue was cleared under the preload). A new song
    // replaced it above; with nothing to play, stop it, or it plays on while
    // the bot shows idle. Its 'stopped' end event isn't for our (null) current
    // and is ignored above.
    if (autoAdvanced && !state.current && state.player && !state.disconnecting && peekState(guildId) === state) {
      await state.player.stopTrack().catch(() => {});
    }
  };

  const onClosed = async (closeEvent: WebSocketClosedEvent) => {
    console.warn(`[VOICE CLOSED] guild=${guildId} code=${closeEvent.code} reason=${closeEvent.reason || 'unknown'}`);
    if (state.parked) return; // NodeLink is away: its return brings the guild back (nodeBack)
    // 4014 = kicked, moved, channel deleted, or voice server changed. Discord
    // says don't blindly reconnect — look where the bot actually is now.
    if (closeEvent.code === 4014) {
      // Right after our own join / rejoin, the old voice connection closing is part of that move.
      // Look once more after the grace, in case the bot really was kicked then.
      const sinceJoin = Date.now() - state.joinedAt;
      if (sinceJoin < JOIN_GRACE_MS) {
        console.debug(`[VOICE] guild=${guildId} close 4014 right after our join, checking again in a moment`);
        const player = state.player;
        setTimeout(() => {
          if (state.disconnecting || state.parked || state.player !== player || peekState(guildId) !== state) return;
          if (state.client?.guilds.cache.get(guildId)?.members.me?.voice.channelId) return; // still in voice: it was the move
          console.log(`[VOICE] guild=${guildId} — not in voice after the join grace, leaving`);
          disconnectGuild(guildId).catch(err => logError(err, { guildId, during: '4014 re-check' }));
        }, JOIN_GRACE_MS - sinceJoin + 1500).unref?.();
        return;
      }
      await delay(1500); // let the gateway's VOICE_STATE_UPDATE land first
      if (state.disconnecting || !state.player || peekState(guildId) !== state) return;
      const botChannelId = state.client?.guilds.cache.get(guildId)?.members.me?.voice.channelId;
      if (!botChannelId) {
        console.log(`[VOICE] guild=${guildId} — bot was disconnected by a user, not rejoining`);
        await disconnectGuild(guildId);
        return;
      }
      state.voiceChannelId = botChannelId; // moved → recover into the new channel
    }
    startRecovery(guildId);
  };

  const onException = (exceptionEvent: TrackExceptionEvent) => {
    const ex = exceptionEvent.exception as { message?: string; severity?: string; cause?: string } | undefined;
    // Lavalink v4 sends the failed track with the event; Shoukaku's type leaves it out.
    const evTrack = (exceptionEvent as TrackExceptionEvent & { track?: { encoded?: string; info?: QueueTrack['info'] } }).track;
    const info = evTrack?.info ?? state.current?.info;
    logError(new AppError('TRACK_EXCEPTION', 'Track failed to load/play', {
      guildId, title: info?.title ?? null, uri: info?.uri ?? null, source: info?.sourceName ?? null,
      message: ex?.message ?? null, severity: ex?.severity ?? null, cause: ex?.cause ?? null
    }));
    if (state.disconnecting || state.parked || !state.player) return;
    // A late event for a song we already moved past (skip, fallback) changes nothing.
    if (!state.current || (evTrack?.encoded && evTrack.encoded !== state.current.encoded)) return;
    noteFailure(guildId, state, state.current, 'exception', ex?.message);
    // The follow-up end event (loadFailed) advances the queue.
    scheduleFailureFallback(guildId, state);
  };

  const onStuck = async (stuckEvent: TrackStuckEvent) => {
    logError(new AppError('TRACK_STUCK', 'Track playback stuck', {
      guildId, thresholdMs: stuckEvent.thresholdMs, track: stuckEvent.track?.info.title ?? state.current?.info.title ?? null
    }));
    if (state.disconnecting || state.parked || !state.player || !state.current) return;
    if (stuckEvent.track?.encoded && stuckEvent.track.encoded !== state.current.encoded) return; // not the song playing now
    noteFailure(guildId, state, state.current, 'stuck', `no audio for ${stuckEvent.thresholdMs} ms`);
    scheduleFailureFallback(guildId, state);
    askEnd(state, 'error');
    // The resulting 'stopped' end event advances the queue.
    await state.player.stopTrack().catch(() => {});
  };

  // Every player update (~2 s): make sure NodeLink holds the right next song.
  // Commands and the panel that change the queue call syncNextTrack too; this
  // catches any that don't. Nothing is sent when it already matches.
  const onUpdate = (update: { state?: { position?: number; connected?: boolean } }) => {
    if (!state.disconnecting && !state.parked && state.current) {
      // The start event got lost: audio moving from 0 counts as the start too.
      const rec = playRecords.get(state);
      const position = update?.state?.position;
      if (typeof position === 'number' && Number.isFinite(position)) syncPosition(state, position);
      const age = Date.now() - state.startedAt;
      if (rec && !rec.heard && rec.track === state.current && typeof position === 'number' && update.state?.connected !== false
        && position >= START_FALLBACK_MS && age >= START_FALLBACK_MS && position <= age + 1000) {
        confirmStart(guildId, state, state.current);
      }
      autoplayEarly(guildId, state);
      void syncNextTrack(guildId);
      radioTick(guildId, upNext(state)); // renders the next song's host line ahead
    }
  };
  // A song's stream is up (our playTrack, or NodeLink's own switch): the
  // earliest moment NodeLink can take a preload it will crossfade into.
  // The listened clock starts here, not when we asked (loading takes a moment).
  const onStart = (startEvent: TrackStartEvent) => {
    if (state.disconnecting) return;
    const current = state.current;
    const started = startEvent?.track?.encoded;
    if (current && !state.parked && (!started || started === current.encoded)) confirmStart(guildId, state, current);
    void songStarted(guildId);
  };

  player.on('end', onEnd);
  player.on('closed', onClosed);
  player.on('exception', onException);
  player.on('stuck', onStuck);
  player.on('update', onUpdate);
  player.on('start', onStart);
  state.listenedPlayer = player;
  state.unlistenPlayer = () => {
    player.off('end', onEnd);
    player.off('closed', onClosed);
    player.off('exception', onException);
    player.off('stuck', onStuck);
    player.off('update', onUpdate);
    player.off('start', onStart);
  };
}

/** Aborted if something else (/disconnect, a fresh /play, …) took over the guild meanwhile. */
const recoveryStale = (guildId: string, state: GuildState) =>
  !!state.player || state.disconnecting || !state.client || peekState(guildId) !== state;

/**
 * Called when a player is lost from under us (voice websocket closed, or the
 * NodeLink node itself dropped). Resets local state so the next command/UI
 * interaction works instead of hitting "Player not found", and optionally
 * attempts jittered auto-rejoins so playback resumes on its own.
 */
export async function handlePlayerFailure(guildId: string, { reconnect = false } = {}): Promise<void> {
  const state = peekState(guildId);
  // Parked = NodeLink itself is away; its return brings the guild back (nodeBack).
  if (!state || state.disconnecting || !state.player || state.parked) return;

  console.warn(`[VOICE LOST] guild=${guildId} — resetting player${reconnect ? ' and attempting recovery' : ''}`);
  recordRecoveryAttempt(guildId);
  clearInactivity(state);

  const previous = state.current;
  endPlay(state, previous, () => 'error'); // it starts again from 0:00 as a new play
  if (previous) state.queue.unshift(previous);
  if (!failedNow(state)) rememberLast(state, previous);

  detachPlayerListeners(state);
  forgetPreload(guildId);
  state.player = null;
  state.current = null;
  state.paused = false;
  cancelRadio(guildId); // the player (and its mix layers) is gone; a rejoin gets normal volume

  // Release the connection gateway-side + locally, never over NodeLink REST.
  if (state.client) softReleaseConnection(state.client, guildId);

  if (!reconnect || !state.voiceChannelId || !state.client || !state.queue.length) {
    console.debug(`[RECOVERY] guild=${guildId} — no auto-reconnect (reconnect=${reconnect}, queue=${state.queue.length})`);
    await releaseFailedGuild(guildId, state);
    return;
  }

  // The final pass (no extra delay) is the last resort: NodeLink's "unassigned,
  // will be reassigned on next request" has been observed NOT to reliably
  // reassign — PATCH kept 404ing across all gentle attempts. A full teardown +
  // fresh player is the code path every normal /play uses, so it's worth one
  // real attempt before conceding.
  const attempts = RECONNECT_ATTEMPT_DELAYS_MS.length;
  for (let attempt = 1; attempt <= attempts + 1; attempt++) {
    const lastResort = attempt > attempts;
    if (!lastResort) await delay(RECONNECT_ATTEMPT_DELAYS_MS[attempt - 1]! + Math.random() * RECONNECT_JITTER_MS);
    if (recoveryStale(guildId, state)) {
      console.debug(`[RECOVERY] guild=${guildId} — state changed underneath us, aborting recovery`);
      return;
    }
    if (!humansInVoice(state, guildId)) {
      console.debug(`[RECOVERY] guild=${guildId} — no humans left in channel, skipping rejoin`);
      await releaseFailedGuild(guildId, state);
      return;
    }
    try {
      const client = state.client!;
      const node = await waitForNode(client, RECONNECT_NODE_WAIT_MS);
      if (state.player) return;
      if (!node) continue; // NodeLink still restarting — try again after the next delay
      if (lastResort) await client.shoukaku.leaveVoiceChannel(guildId).catch(() => {});
      const player = await joinVoiceChannelSafely(client, guildId, state.voiceChannelId!, client.guilds.cache.get(guildId)?.shardId ?? 0);
      state.player = player;
      state.joinedAt = Date.now();
      attachPlayerListeners(guildId, state, player);
      await homeHooks.joined(guildId, state.voiceChannelId!); // the home server: the card stays in the 24/7 channel
      await applyTransitions(guildId); // a fresh NodeLink player starts with its global config (all off)
      const how = lastResort ? 'via full recreate (last resort)' : `on attempt ${attempt}/${attempts}`;
      console.log(`[RECOVERY] Rejoined voice for guild ${guildId} ${how}, resuming queue`);
      await playNext(guildId);
      return;
    } catch (err) {
      console.warn(`[RECOVERY] ${lastResort ? 'Last-resort full recreate' : `Attempt ${attempt}/${attempts}`} failed for guild ${guildId}: ${errMsg(err)}`);
    }
  }

  logError(new AppError(
    'RECOVERY_FAILED',
    `Gave up reconnecting after ${attempts} gentle attempts + one full recreate — likely a NodeLink-side bug in its worker-crash player reassignment (check journalctl -u nodelink around this time)`,
    { guildId }
  ));
  await releaseFailedGuild(guildId, state);
}

/**
 * Recovery ended without resuming playback. Fully disconnect the guild so it
 * isn't left soft-released with a queue, no inactivity timer and a stale
 * card — unless someone else has taken over this guild in the meantime.
 */
async function releaseFailedGuild(guildId: string, state: GuildState): Promise<void> {
  if (peekState(guildId) !== state || state.player || state.disconnecting) return;
  await disconnectGuild(guildId);
}

/** Ensure the guild has a connected player in the caller's voice channel. */
export async function ensurePlayer(interaction: GuildInteraction): Promise<Player> {
  const { guildId, guild } = interaction;
  const state = getState(guildId);
  // Leaving right now: whatever is queued would be thrown away with the session.
  if (state.disconnecting) throw new UserError('voice.leaving');
  // NodeLink is away; the guild waits in voice for it (nodeBack).
  if (state.parked) throw new UserError('common.music_server_down');
  const member = await guild.members.fetch(interaction.user.id);
  const memberChannelId = member.voice.channelId;
  let player: Player;
  try {
    player = await connectMember(interaction, state, member, memberChannelId);
  } catch (err) {
    homeHooks.playFailed(guildId); // the home server: a failed join doesn't leave the 24/7 channel silent
    throw err;
  }
  // Someone plays something: a breaker stop from failed songs ends here.
  clearBreaker(state);
  return player;
}

/** ensurePlayer's part: the player in the member's channel. */
async function connectMember(interaction: GuildInteraction, state: GuildState, member: GuildMember, memberChannelId: string | null): Promise<Player> {
  const { guildId, guild, client } = interaction;
  if (state.player) {
    attachPlayerListeners(guildId, state, state.player);
    if (!memberChannelId) throw new UserError('voice.join_mine');
    if (state.voiceChannelId && state.voiceChannelId !== memberChannelId) {
      throw new UserError('voice.busy_elsewhere');
    }
    return state.player;
  }

  if (!memberChannelId) throw new UserError('voice.join_first');
  const denied = voiceDenial(member, memberChannelId);
  if (denied) throw new UserError(denied.key, denied.vars);
  const blocked = joinBlocker(guild, memberChannelId);
  if (blocked) throw new UserError(blocked, { channel: memberChannelId });
  state.voiceChannelId = memberChannelId;
  state.client = client;

  let player: Player;
  try {
    if (!await waitForNode(client)) throw new UserError('common.music_server_down');
    player = await joinVoiceChannelSafely(client, guildId, memberChannelId, guild.shardId);
  } catch (err) {
    // Not in that channel after all: a channel left set here would make the next try think the bot is there.
    if (!state.player && state.voiceChannelId === memberChannelId) state.voiceChannelId = null;
    throw err;
  }
  state.player = player;
  state.joinedAt = Date.now();
  console.debug(`[VOICE] guild=${guildId} joined channel=${memberChannelId}`);
  attachPlayerListeners(guildId, state, player);
  await homeHooks.joined(guildId, memberChannelId);
  // Before the first song: NodeLink only builds a crossfade-capable stream
  // for songs started while crossfade is on.
  await applyTransitions(guildId);
  // If the command fails after this (no results, queue full, Spotify error),
  // don't sit in voice forever — playNext() clears this once a track starts.
  armInactivity(state, () => idleTimeout(guildId));
  return player;
}

/**
 * Joins a voice channel with no command behind it (music/home.ts: the home
 * server's 24/7 channel). Null when the guild already has a player, NodeLink isn't
 * ready or Discord permissions block it; a failed join throws, like ensurePlayer.
 */
export async function joinWithoutCommand(client: Client, guild: Guild, channelId: string): Promise<GuildState | null> {
  const state = getState(guild.id);
  // voiceChannelId set without a player = a command is joining right now: it wins.
  if (state.player || state.voiceChannelId || state.disconnecting) return null;
  const blocked = joinBlocker(guild, channelId);
  if (blocked) {
    console.warn(`[VOICE] guild=${guild.id} can't join channel=${channelId}: ${blocked}`);
    return null;
  }
  if (!await waitForNode(client)) return null;
  if (state.player || state.voiceChannelId || state.disconnecting || peekState(guild.id) !== state) return null; // a command got there first
  state.voiceChannelId = channelId;
  state.client = client;
  let player: Player;
  try {
    player = await joinVoiceChannelSafely(client, guild.id, channelId, guild.shardId);
  } catch (err) {
    if (!state.player && state.voiceChannelId === channelId) state.voiceChannelId = null;
    throw err;
  }
  state.player = player;
  state.joinedAt = Date.now();
  console.debug(`[VOICE] guild=${guild.id} joined channel=${channelId} (no command)`);
  attachPlayerListeners(guild.id, state, player);
  await applyTransitions(guild.id);
  return state;
}

/** Play the next queued track, or go idle. */
export async function playNext(guildId: string): Promise<void> {
  const state = peekState(guildId);
  if (!state?.player || state.disconnecting || state.parked) return;

  clearInactivity(state);
  if (!state.queue.length) {
    const seq = state.trackSeq;
    // Marked while it looks, so a refresh (or a home request) doesn't start a second playNext meanwhile.
    advancing.set(guildId, (advancing.get(guildId) ?? 0) + 1);
    let filled = false;
    try {
      filled = await autoplayFill(guildId, state);
      // The home server's 24/7 channel starts again from its seed instead of going quiet.
      if (!filled && !state.breaker && homeHooks.onAir(guildId)) filled = await homeHooks.refill(guildId, state);
    } finally {
      const n = (advancing.get(guildId) ?? 1) - 1;
      if (n > 0) advancing.set(guildId, n);
      else advancing.delete(guildId);
    }
    // While it looked: a song started (a command's playNext owns the queue now),
    // the guild left voice or got a fresh session. Starting another one here would skip it.
    if (peekState(guildId) !== state || state.disconnecting || !state.player || state.parked || state.trackSeq !== seq) return;
    if (filled) return playNext(guildId);
  }
  const next = state.queue.shift();
  if (!next) {
    state.current = null;
    // Autoplay would have gone on but its "stop after" was reached: the idle card says so.
    if (autoplayOn(guildId) && !state.autoplayHalted && autoplayRoom(guildId, state) <= 0) state.autoplayStopped = true;
    void syncNextTrack(guildId); // nothing playing: nothing preloaded either
    await updateVoiceChannelStatus(guildId, state, '');
    armInactivity(state, () => idleTimeout(guildId));
    await upsertController(guildId, state);
    return;
  }

  markStarted(guildId, state, next);
  if (!await playOrReset(guildId, state, next)) return;
  await updateVoiceChannelStatus(guildId, state, buildVoiceStatusText(state, guildId));
  await repostController(guildId, state);
}

/**
 * A queued song is now the current one: our state and trackSeq. Stats,
 * history, the autoplay seed and the radio count wait for its audio to start
 * (confirmStart), so a song that fails to load leaves no trace there.
 */
function markStarted(guildId: string, state: GuildState, next: QueueTrack): void {
  // Every way out of a song ends its record first; one still open here was replaced.
  const open = playRecords.get(state);
  if (open) endPlay(state, open.track, asked => asked ?? 'skipped');
  state.current = next;
  state.paused = false;
  state.trackSeq += 1;
  state.startedAt = Date.now();
  syncPosition(state, 0, state.startedAt);
  state.autoplayHalted = false;
  // Stop after: a person's song starts the count again; autoplay songs coming
  // round in a looped queue were kept on purpose and don't count.
  if (!next.autoplay) {
    state.autoplayRun = 0;
    state.autoplayStopped = false;
  } else if (!state.loopQueue) state.autoplayRun += 1;
  // Autoplay doesn't pick it again, whether it plays or fails.
  state.played = [next, ...state.played].slice(0, AUTOPLAY_PLAYED);
  invalidateRecentCache(guildId);
  playRecords.set(state, {
    track: next, id: null, clock: startClock(state.startedAt), lengthMs: knownLength(next.info.length, next.info.isStream), heard: false, asked: null
  });
  cancelRadio(guildId); // a line from the last song never runs into this one
  homeHooks.songStarted(guildId);
}

/**
 * Moves our state on from `previous` to the song upNext() names, by the same
 * rules as onEnd + playNext (loop track replays it, loop queue sends it to the
 * back) — without telling NodeLink anything. Only call when upNext(state) is set.
 */
function stepToNext(guildId: string, state: GuildState, previous: QueueTrack): void {
  clearInactivity(state);
  if (state.loopCurrent) {
    state.current = previous;
    state.paused = false;
    state.trackSeq += 1;
    return;
  }
  if (state.loopQueue) state.queue.push(previous);
  rememberLast(state, previous);
  markStarted(guildId, state, state.queue.shift()!);
}

/**
 * NodeLink switched to the song we preloaded by itself: its end event for
 * the old song says 'crossfading' (or 'gapless', when that song's stream
 * couldn't crossfade) and a TrackStartEvent for the new one follows. A
 * playTrack now would start that song over from 0 (NodeLink replaces even
 * the same track), so only our own state follows along. The sound effect is
 * NodeLink's player setting and carries over by itself. False = NodeLink
 * played something we no longer expect (the queue changed under the
 * preload); the caller then puts the right song on the normal way.
 */
async function followAutoAdvance(guildId: string, state: GuildState, previous: QueueTrack): Promise<boolean> {
  const preloaded = consumePreload(guildId, state.player);
  if (!preloaded || upNext(state)?.encoded !== preloaded) return false;
  stepToNext(guildId, state, previous);
  // NodeLink plays it already: it counts now (its start event, if it comes, finds this trackSeq counted).
  if (state.current) confirmStart(guildId, state, state.current);
  console.debug(`[NODE] guild=${guildId} NodeLink moved on to "${state.current?.info.title ?? '?'}" by itself`);
  // Shoukaku still holds the old song's last position until NodeLink's next
  // update (2 s); the card and panel drawn now would start from that. Ask.
  const player = state.player;
  const live = await player?.node.rest.getPlayer(guildId).catch(() => null) as RemotePlayer | null | undefined;
  if (player && state.player === player) {
    player.position = typeof live?.state?.position === 'number' ? live.state.position : 0;
    syncPosition(state, player.position);
  }
  void syncNextTrack(guildId); // and the one after that
  await updateVoiceChannelStatus(guildId, state, buildVoiceStatusText(state, guildId));
  // Same card handling as a normal start: a replay redraws, a new song reposts.
  if (state.loopCurrent) await upsertController(guildId, state);
  else await repostController(guildId, state);
  return true;
}

type PlayTrack = NonNullable<Parameters<Player['playTrack']>[0]['track']>;

// A failed playTrack means the player is dead (e.g. NodeLink "Player not found").
// Reset and release the guild so the next /play builds a fresh one, instead of
// the guild sitting on a phantom "now playing" track forever.
async function playOrReset(guildId: string, state: GuildState, track: Track, start: { position?: number; paused?: boolean } = {}): Promise<boolean> {
  const player = state.player;
  if (!player) return false;
  // When YouTube's default audio is an AI auto-dub, ask NodeLink for the
  // original. audioTrackId isn't in shoukaku's types, but shoukaku sends the
  // track object as-is; NodeLink falls back to the default if the ID is gone.
  const audioTrackId = originalAudioTrackId(track.pluginInfo);
  const play: PlayTrack & { audioTrackId?: string } = audioTrackId ? { encoded: track.encoded, audioTrackId } : { encoded: track.encoded };
  // paused: false — NodeLink keeps the pause flag across tracks, so skipping
  // while paused would otherwise start the next track silent.
  // position: a restart picks the song up where it was (see restorePlayback).
  const body = { track: play, paused: start.paused ?? false, ...(start.position ? { position: start.position } : {}) };
  const ours = () => state.player === player && !state.disconnecting && !state.parked;
  try {
    try {
      await player.playTrack(body);
    } catch (err) {
      // One refused PATCH (NodeLink busy for a moment) shouldn't cost the guild its player: once more.
      if (!ours() || !state.client || !pickNode(state.client)) throw err;
      console.warn(`[NODE] guild=${guildId} playTrack refused (${errMsg(err)}), trying once more`);
      await delay(PLAY_RETRY_MS);
      if (!ours()) throw err;
      await player.playTrack(body);
    }
    // The player may have been replaced or dropped while NodeLink answered.
    if (state.player !== player) return false;
    // A new player (rejoin, recovery) doesn't have the session's sound effect yet.
    if (state.filter && state.filterPlayer !== player) {
      await player.setFilters(filterSet(state.filter)).catch(err => console.warn(`[FILTER] guild=${guildId} not re-applied: ${errMsg(err)}`));
      if (state.player === player) state.filterPlayer = player;
    }
    // A replace drops a crossfade preload but can keep a gapless one, so the
    // old answer is unknown now; the next song is sent again once this one's
    // stream is up (its TrackStartEvent, see onStart).
    songStarting(guildId);
    return true;
  } catch (err) {
    // NodeLink went away meanwhile: the guild waits in voice and its return replays the song.
    if (state.player === player && !state.disconnecting && (state.parked || (state.client && !pickNode(state.client)))) {
      parkGuild(guildId, state);
      return false;
    }
    if (!ours()) return false;
    noteFailure(guildId, state, track, 'play_error', errMsg(err));
    logError(new AppError('TRACK_EXCEPTION', 'playTrack failed — resetting player', { guildId, title: track.info.title, uri: track.info.uri ?? null }, err));
    await handlePlayerFailure(guildId);
    return false;
  }
}

async function replayCurrent(guildId: string): Promise<boolean> {
  const state = getState(guildId);
  if (!state.player || !state.current || state.disconnecting) return false;

  clearInactivity(state);
  state.paused = false;
  state.trackSeq += 1;
  state.startedAt = Date.now(); // the quick-end check of loop one song counts from here
  syncPosition(state, 0, state.startedAt); // replay

  // true either way: on failure the reset already took care of the guild.
  if (!await playOrReset(guildId, state, state.current)) return true;
  await updateVoiceChannelStatus(guildId, state, buildVoiceStatusText(state, guildId));
  await upsertController(guildId, state);
  return true;
}

/** Toggle pause / resume. Returns the new paused flag, or null if nothing is playing. */
export async function togglePause(guildId: string): Promise<boolean | null> {
  const state = getState(guildId);
  if (!state.player || !state.current) return null;
  const paused = !state.paused;
  if (paused) cancelRadio(guildId); // a line never waits out a pause
  const frozenPos = livePositionMs(state);
  await state.player.setPaused(paused);
  state.paused = paused; // only once NodeLink accepted it
  syncPosition(state, frozenPos);
  const rec = playRecords.get(state);
  if (rec && rec.track === state.current) setClockPaused(rec.clock, paused, Date.now());
  await updateVoiceChannelStatus(guildId, state, buildVoiceStatusText(state, guildId));
  await upsertController(guildId, state);
  return paused;
}

/** Cycles: Off → Track → Queue → Off */
export async function toggleLoopMode(guildId: string): Promise<'track' | 'queue' | 'off'> {
  const state = getState(guildId);
  if (state.loopCurrent) {
    state.loopCurrent = false;
    state.loopQueue = true;
  } else if (state.loopQueue) {
    state.loopQueue = false;
  } else {
    state.loopCurrent = true;
  }
  void syncNextTrack(guildId); // the loop decides what comes next
  if (state.client) await upsertController(guildId, state);
  return state.loopCurrent ? 'track' : state.loopQueue ? 'queue' : 'off';
}

/** Skip: stopping fires the end event, which advances the queue. */
export async function stopTrack(guildId: string, { jump = false } = {}): Promise<void> {
  const state = getState(guildId);
  if (!state.player || !state.current) return;
  // Every skip (button, /skip, panel skip and jump) comes through here, the
  // crossfade skip included (its backstop stops directly), so this counts once.
  // A jump to a queued song is "play that now", not "not like this one".
  if (!jump) noteQuickSkip(guildId, state, state.current);
  askEnd(state, 'skipped'); // a jump too: the song didn't play out
  cancelRadio(guildId); // the host stops talking the moment someone skips
  // With transitions on, a skip blends into the next song like a song's own end.
  const plain = async () => { if (state.player && state.current) await state.player.stopTrack(); };
  if (await skipWithCrossfade(guildId, state, plain)) return;
  await plain();
}

/** Stop playback and clear the queue (stay connected). */
export async function stopPlayback(guildId: string): Promise<void> {
  const state = getState(guildId);
  state.queue = [];
  state.requested = [];          // Stop ends the session: old songs must not seed the next one
  state.autoplayRun = 0;
  state.loopCurrent = false;
  state.loopQueue = false;
  state.autoplayHalted = true;   // Stop means stop, not "find something similar"
  state.autoplayStopped = false; // a person stopped it, not the stop-after limit
  cancelRadio(guildId);
  askEnd(state, 'stopped');
  // The end event -> playNext switches the card to idle.
  if (state.player && state.current) await state.player.stopTrack().catch(() => {});
}

/** Clear queued tracks (keep current). */
export async function clearQueue(guildId: string): Promise<void> {
  const state = getState(guildId);
  state.queue = [];
  // Drop older autoplay seeds so clearing the queue starts a fresh direction around the current song.
  state.requested = state.current && state.current.requesterId && !state.current.autoplay
    ? [{ track: state.current, at: state.startedAt || Date.now() }]
    : [];
  void syncNextTrack(guildId);
  if (state.client) await upsertController(guildId, state);
}

/** Leave voice and drop the guild's state. */
export async function disconnectGuild(guildId: string): Promise<void> {
  const state = getState(guildId);
  // The bot leaving fires VoiceStateUpdate → auto-leave → here again mid-teardown.
  if (state.disconnecting) return;

  clearInactivity(state);
  state.disconnecting = true;
  endPlay(state, state.current, asked => asked ?? 'stopped'); // /disconnect, last human left, kicked, recovery gave up
  const savedClient = state.client;
  const leftChannelId = state.voiceChannelId;
  clearSleepTimer(guildId);
  resetRadio(guildId); // cut the host, and the next session starts counting (and greeting) again

  // finally: a throw mid-teardown must never leave disconnecting=true, which
  // would silently brick playback for this guild until the next restart.
  try {
    const { messageId, channelId } = getStatsMessage(guildId);
    if (messageId && channelId) await deleteMessage(state.client, channelId, messageId, { guildId });
    if (messageId || channelId) clearStatsMessage(guildId);

    if (state.player) {
      await updateVoiceChannelStatus(guildId, state, '');
      detachPlayerListeners(state);
      await state.player.stopTrack().catch(() => {});
    }
    // leaveVoiceChannel() leaves voice on Discord's side and destroys the NodeLink player.
    await state.client?.shoukaku.leaveVoiceChannel(guildId).catch(() => {});
  } catch (err) {
    logError(err, { guildId, during: 'disconnect' });
  } finally {
    detachPlayerListeners(state);
    forgetPreload(guildId);
    state.player = null;
    state.queue = [];
    state.current = null;
    state.paused = false;
    state.loopCurrent = false;
    state.loopQueue = false;
    state.voiceChannelId = null;
    state.client = null;
    state.textChannelId = null;
    state.disconnecting = false;
    earlyTried.delete(guildId);
    recoveryAttempts.delete(guildId);
    // Drop the entry right here (no await in between) so a /play arriving
    // during the card cleanup below builds a fresh state instead of
    // attaching to this one just before it's deleted.
    clearState(guildId);
  }

  await removeController(guildId, savedClient);
  homeHooks.left(guildId, leftChannelId);
}

// ── Sound effects ───────────────────────────────────────────

export const FILTER_COOLDOWN_MS = 3000;

/** Seconds until this server may change the effect again, or 0. */
export function filterCooldown(guildId: string): number {
  const left = getState(guildId).filterAt + FILTER_COOLDOWN_MS - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

/** Puts one preset on (or clears it with null) for the rest of the session. */
export async function setFilter(guildId: string, name: FilterName | null): Promise<void> {
  const state = getState(guildId);
  const player = state.player;
  if (!player) throw new UserError('common.nothing_playing');
  await player.setFilters(filterSet(name));
  state.filter = name;
  if (state.player !== player) return; // dropped meanwhile: the next player gets it from playOrReset
  state.filterPlayer = player;
  state.filterAt = Date.now();
  if (state.client) await upsertController(guildId, state);
}

/** Seek to a timestamp and immediately anchor the live lyric clock. */
export async function seekTrack(guildId: string, ms: number): Promise<void> {
  const state = getState(guildId);
  if (!state.player || !state.current) throw new UserError('common.nothing_playing');
  await state.player.seekTo(ms);
  syncPosition(state, ms);
}

/**
 * Enable or disable Karaoke DSP Vocal Removal without triggering user filter cooldown.
 * Preserves the server's pre-karaoke filter in karaokeSavedSession when possible.
 */
export async function setKaraokeVocalRemover(guildId: string, enabled: boolean): Promise<boolean> {
  const state = getState(guildId);
  state.karaokeVocalRemover = enabled;
  const player = state.player;
  const target: FilterName | null = enabled
    ? 'karaoke'
    : (state.filter === 'karaoke' ? (state.karaokeSavedSession?.prevFilter ?? null) : state.filter);
  if (player && state.current) {
    const pos = livePositionMs(state);
    await player.setFilters(filterSet(target)).catch(() => {});
    if (state.player === player) {
      state.filter = target;
      state.filterPlayer = player;
      syncPosition(state, pos);
    }
  } else {
    state.filter = target;
  }
  return state.karaokeVocalRemover;
}

/** Snapshot the existing non-karaoke track & queue so Karaoke Mode never destroys it. */
export function snapshotQueueForKaraoke(guildId: string): boolean {
  const state = peekState(guildId);
  if (!state || state.karaokeSavedSession) return false;
  const hasNonKaraokeCurrent = !!state.current && !state.current.karaokePick;
  const nonKaraokeQueue = state.queue.filter(q => !q.karaokePick);
  if (!hasNonKaraokeCurrent && !nonKaraokeQueue.length) return false;
  state.karaokeSavedSession = {
    current: hasNonKaraokeCurrent ? state.current : null,
    positionMs: hasNonKaraokeCurrent ? livePositionMs(state) : 0,
    queue: nonKaraokeQueue.slice(),
    prevFilter: state.filter === 'karaoke' ? null : state.filter,
    savedAt: Date.now()
  };
  return true;
}

/**
 * Queue or immediately play a verified Karaoke song WITHOUT destroying the existing queue
 * or polluting normal Autoplay seeds.
 */
export async function playKaraokeTrackSafely(
  guildId: string,
  track: QueueTrack,
  opts: { playNow?: boolean; vocalRemover?: boolean } = {}
): Promise<{ savedQueue: boolean }> {
  const state = getState(guildId);
  const tagged: QueueTrack = { ...track, karaokePick: true };
  let savedQueue = false;
  if (opts.playNow) {
    savedQueue = snapshotQueueForKaraoke(guildId);
    if (opts.vocalRemover) state.karaokeVocalRemover = true;
    if (state.karaokeVocalRemover && state.filter !== 'karaoke') {
      state.filter = 'karaoke';
      state.filterPlayer = null;
    }
    state.queue.unshift(tagged);
    if (state.current) await stopTrack(guildId, { jump: true });
    else await playNext(guildId);
  } else {
    // Place ahead of autoplay filler without touching queued user songs
    const firstAuto = state.queue.findIndex(q => q.autoplay || q.seed);
    if (firstAuto < 0) state.queue.push(tagged);
    else state.queue.splice(firstAuto, 0, tagged);
    if (state.current) {
      void syncNextTrack(guildId);
      await upsertController(guildId, state);
    } else {
      if (opts.vocalRemover) {
        state.karaokeVocalRemover = true;
        state.filter = 'karaoke';
        state.filterPlayer = null;
      }
      await playNext(guildId);
    }
  }
  return { savedQueue };
}

/** Restore the protected non-karaoke queue & clear the Karaoke vocal-remover filter. */
export async function restoreKaraokeSavedQueue(guildId: string): Promise<{ restored: boolean; count: number }> {
  const state = peekState(guildId);
  if (!state) return { restored: false, count: 0 };
  const snap = state.karaokeSavedSession;
  state.karaokeSavedSession = null;
  state.karaokeVocalRemover = false;

  // Release vocal-remover filter cleanly
  const targetFilter = snap?.prevFilter ?? (state.filter === 'karaoke' ? null : state.filter);
  if (state.player && state.filter !== targetFilter) {
    await state.player.setFilters(filterSet(targetFilter)).catch(() => {});
    state.filter = targetFilter;
    state.filterPlayer = state.player;
  } else {
    state.filter = targetFilter;
  }

  if (!snap) return { restored: false, count: 0 };

  // Deduplicate and prepend saved queue ahead of any remaining filler
  const seen = new Set<string>();
  const merged: QueueTrack[] = [];
  for (const tr of [...snap.queue, ...state.queue.filter(q => !q.karaokePick)]) {
    const k = tr.encoded || tr.info.uri || tr.info.title;
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(tr);
  }
  state.queue = merged;

  if (snap.current && state.player && !state.disconnecting) {
    state.queue.unshift(snap.current);
    if (state.current) await stopTrack(guildId, { jump: true });
    else await playNext(guildId);
    if (snap.positionMs > 4000 && !snap.current.info.isStream) {
      setTimeout(() => {
        const cur = peekState(guildId);
        if (cur?.player && cur.current?.encoded === snap.current?.encoded) {
          void seekTrack(guildId, snap.positionMs).catch(() => {});
        }
      }, 900).unref?.();
    }
  } else if (state.current) {
    void syncNextTrack(guildId);
    await upsertController(guildId, state);
  }
  return { restored: true, count: snap.queue.length + (snap.current ? 1 : 0) };
}

// ── Autoplay ────────────────────────────────────────────────

const AUTOPLAY_PLAYED = 25;      // songs started this session, kept so autoplay doesn't pick them again
const AUTOPLAY_REQUESTED = 10;   // people-requested songs kept as seed candidates (pickSeeds takes the newest few)
const AUTOPLAY_QUICK_SKIP_MS = 30_000; // an autoplay song skipped sooner than this was a bad pick
// Autoplay keeps the queue topped up: once the last queued song has played a
// little, it already picks the next few, so the queue never looks empty while
// music goes on (and a crossfade has a song to fade into). Songs people add
// still go in front of these (enqueueRequested).
const AUTOPLAY_EARLY_MIN_PLAYED_MS = 10_000; // Shoukaku's position can still be the old song's right after a start
const earlyTried = new Map<string, number>(); // guildId -> trackSeq the early fill already ran for (once per song)
const advancing = new Map<string, number>();  // guildId -> playNext calls waiting on autoplayFill / the home refill (it shifts the queue after)

/** A playNext is still picking (autoplay or the home seed): it plays the queue's first song once done. */
export const isAdvancing = (guildId: string) => advancing.has(guildId);

export const autoplayOn = (guildId: string) => getAutoplay(guildId).enabled;

/**
 * How many more autoplay songs "stop after" allows in this run: the limit, less
 * the autoplay songs started since a person's song and those already queued.
 * Infinity when it's set to never.
 */
function autoplayRoom(guildId: string, state: GuildState, settings: Autoplay = getAutoplay(guildId)): number {
  if (!settings.stopAfter) return Infinity;
  return settings.stopAfter - state.autoplayRun - state.queue.filter(q => q.autoplay).length;
}

/** A skip of an autoplay song right after it started tells autoplay to avoid songs like it. */
function noteQuickSkip(guildId: string, state: GuildState, track: QueueTrack): void {
  if (track.autoplay && state.startedAt && Date.now() - state.startedAt < AUTOPLAY_QUICK_SKIP_MS) noteRejected(guildId, track);
}

/**
 * Adds a few songs like what people requested lately, if autoplay is on,
 * someone is listening and Stop wasn't pressed. Runs when the queue is empty
 * after a song (current = null), or early near the end of the last queued song
 * (autoplayEarly, current set). Returns true when it added songs.
 * `exclude`: songs not to pick in this fill only (a refresh's old picks).
 * `queue`: a refresh's queue; replaced meanwhile (Stop, Clear queue) = add nothing.
 */
async function autoplayFill(
  guildId: string, state: GuildState, exclude: readonly QueueTrack[] = [], queue?: QueueTrack[]
): Promise<boolean> {
  const settings = getAutoplay(guildId);
  // The home server's 24/7 channel keeps going with nobody there.
  const listening = humansInVoice(state, guildId) > 0 || homeHooks.onAir(guildId);
  // After a breaker stop (songs failing) autoplay adds nothing until a song plays again.
  if (!settings.enabled || state.autoplayHalted || state.breaker || !state.client || !listening) return false;
  // Stop after: at the limit nothing more is added; playNext then goes idle and says why.
  const room = autoplayRoom(guildId, state, settings);
  if (room <= 0) return false;
  const count = Math.min(settings.batch, room);
  // Seeds only ever come from songs people queued (pickSeeds keeps to this listening session).
  const seeds = pickSeeds(state.requested, Date.now());
  if (!seeds.length) return false;
  const node = pickNode(state.client);
  if (!node) return false;
  const played = new Set<string>();
  // playedKeys also catches the same song from another source ("Artist - Song (Official Video)" vs "Song").
  for (const tr of [...state.played, ...exclude]) for (const k of playedKeys(tr.info.title, tr.info.author, tr.info.uri)) played.add(k);
  const current = state.current;
  const seq = state.trackSeq;
  try {
    // No repeats: what this server played in the last few hours (the setting) is skipped too.
    const recent = await recentKeys(guildId, settings.noRepeatH);
    const picks = (await pickSimilar(id => node.rest.resolve(id), seeds, played, {
      count, avoid: avoidFor(guildId), guildId, style: settings.style,
      maxLengthMs: settings.maxLengthMin ? settings.maxLengthMin * 60_000 : null,
      sameLanguage: settings.sameLanguage, recent
    })).slice(0, count);
    // Whatever happened while it looked wins: songs queued, Stop, autoplay
    // switched off, the song moved on, a disconnect or a fresh session.
    if (!picks.length || state.queue.length || state.current !== current || state.trackSeq !== seq) return false;
    if (state.autoplayHalted || state.breaker || state.disconnecting || !state.player || peekState(guildId) !== state || !autoplayOn(guildId)) return false;
    if (queue && state.queue !== queue) return false;
    // Stop after may have been lowered meanwhile.
    picks.splice(Math.max(0, autoplayRoom(guildId, state)));
    if (!picks.length) return false;
    state.queue.push(...picks.map((p): QueueTrack => ({
      ...p.track, requesterId: '', requesterTag: 'Autoplay', autoplay: true, autoplayFrom: p.seed.info.title.slice(0, 100)
    })));
    console.debug(`[AUTOPLAY] guild=${guildId} added ${picks.length}${current ? ' early' : ''}`);
    return true;
  } catch (err) {
    console.warn(`[AUTOPLAY] guild=${guildId} failed: ${errMsg(err)}`);
    return false;
  }
}

/**
 * Player update (~2 s): when the last queued song has played 10 s, fill
 * autoplay now instead of after it ends, so the queue shows what comes next
 * and a crossfade can fade into it. Once per song (a failed look isn't
 * repeated every 2 s; the normal fill at the end still tries). Loops never run
 * out, so they never need it.
 */
function autoplayEarly(guildId: string, state: GuildState): void {
  const { current, player } = state;
  if (!current || !player || current.info.isStream || state.queue.length || state.paused) return;
  if (state.loopCurrent || state.loopQueue || state.autoplayHalted || state.breaker || earlyTried.get(guildId) === state.trackSeq) return;
  if (!autoplayOn(guildId) || Date.now() - state.startedAt < AUTOPLAY_EARLY_MIN_PLAYED_MS) return;
  earlyTried.set(guildId, state.trackSeq);
  void autoplayFill(guildId, state).then(async added => {
    if (!added) return;
    await syncNextTrack(guildId); // preload the first pick now, the fade is close
    await upsertController(guildId, state);
  }).catch(err => logError(err, { guildId, during: 'autoplay early fill' }));
}

/**
 * Saves a server's autoplay settings (any of them) and returns what was saved.
 * Switched on, or changed after "stop after" ended the music, while idle in
 * voice: it starts right away. Either one also starts the count again.
 */
export async function updateAutoplay(guildId: string, next: Partial<Autoplay>): Promise<Autoplay> {
  const wasOn = autoplayOn(guildId);
  const saved = setAutoplayFeature(guildId, next);
  const state = peekState(guildId);
  if (!state) return saved;
  // Switched on (even when it already was, like the old toggle) while idle: start.
  // Only a real switch-on or a change after the limit stopped it starts the count again.
  const starts = saved.enabled && (next.enabled === true || !wasOn || state.autoplayStopped);
  if (saved.enabled && (!wasOn || state.autoplayStopped)) state.autoplayRun = 0;
  if (next.enabled === true) state.autoplayHalted = false;
  state.autoplayStopped = false;
  // A lower stop after: queued autoplay songs past the new limit go (from the back; people's songs stay).
  if (next.stopAfter !== undefined && saved.stopAfter > 0) {
    let keep = Math.max(0, saved.stopAfter - state.autoplayRun);
    const before = state.queue.length;
    state.queue = state.queue.filter(q => !q.autoplay || keep-- > 0);
    if (state.queue.length !== before) void syncNextTrack(guildId);
  }
  if (starts && state.player && !state.current && !state.queue.length) await playNext(guildId);
  else if (state.client) await upsertController(guildId, state);
  return saved;
}

/** Turns autoplay on or off for a server; switched on while idle in voice, it starts right away. */
export async function setAutoplay(guildId: string, on: boolean): Promise<void> {
  await updateAutoplay(guildId, { enabled: on });
}

// ── New picks (autoplay refresh) ────────────────────────────
// Settings changes don't touch songs already queued; "New picks" (panel,
// /autoplay refresh) swaps the queued autoplay songs for fresh ones. Each
// refresh asks NodeLink for several lists, so it is one at a time per server
// and at most every 20 s (panel and Discord share the limit).

export const AUTOPLAY_REFRESH_COOLDOWN_MS = 20_000;
export type RefreshResult =
  | { ok: true; removed: number; added: number }
  | { ok: false; reason: 'off' | 'busy' | 'cooldown' | 'nothing' | 'failed'; retryAfter?: number };

const refreshing = new Set<string>();         // guilds with a refresh running (single flight)
const lastRefresh = new Map<string, number>(); // guildId -> when the last refresh started

/** Swaps the queued autoplay songs for new picks with the current settings; people's songs stay. */
export async function refreshAutoplay(guildId: string): Promise<RefreshResult> {
  const state = peekState(guildId);
  if (!state) return { ok: false, reason: 'off' };
  const settings = getAutoplay(guildId);
  const now = Date.now();
  for (const [id, at] of lastRefresh) if (now - at >= AUTOPLAY_REFRESH_COOLDOWN_MS) lastRefresh.delete(id);
  const wait = refreshWait(lastRefresh.get(guildId), now, AUTOPLAY_REFRESH_COOLDOWN_MS);
  const plan = refreshPlan(state.queue);
  const refusal = refreshRefusal({
    // Stop pressed, a loop or out of voice: autoplay wouldn't pick anything now either.
    active: !!state.player && !!state.voiceChannelId && !state.disconnecting && settings.enabled
      && !state.autoplayHalted && !state.loopCurrent && !state.loopQueue,
    stopAfter: settings.stopAfter, run: state.autoplayRun,
    // Idle and playNext still picking: it plays what it finds, a refresh now would only race it.
    busy: refreshing.has(guildId) || (!state.current && advancing.has(guildId)),
    wait, plan
  });
  if (refusal === 'cooldown') return { ok: false, reason: 'cooldown', retryAfter: wait };
  if (refusal || plan === 'nothing') return { ok: false, reason: refusal ?? 'nothing' };
  refreshing.add(guildId);
  lastRefresh.set(guildId, now);
  try {
    const result = await runRefresh(guildId, state, plan);
    console.debug(`[AUTOPLAY] guild=${guildId} refresh ${result.ok ? `removed=${result.removed} added=${result.added}` : result.reason}`);
    return result;
  } finally {
    refreshing.delete(guildId);
  }
}

async function runRefresh(guildId: string, state: GuildState, plan: Exclude<RefreshPlan, 'nothing'>): Promise<RefreshResult> {
  const { kept, removed } = splitAutoplay(state.queue);
  state.queue = kept;
  // Not "not like this": the old picks aren't noted as rejected, the played history stays.
  if (removed.length) void syncNextTrack(guildId); // the preloaded next song may be one of the old picks
  if (plan === 'trim') {
    // People's songs come first; autoplay fills again after them, with the settings of that moment.
    await upsertController(guildId, state);
    return { ok: true, removed: removed.length, added: 0 };
  }
  const seq = state.trackSeq;
  // This fill is the one for this song: the early fill must not run on the emptied queue meanwhile.
  if (state.current) earlyTried.set(guildId, seq);
  const filled = await autoplayFill(guildId, state, removed, kept);
  if (peekState(guildId) !== state || state.disconnecting || !state.player) return { ok: false, reason: 'failed' };
  const picks = state.queue.filter(q => q.autoplay).length;
  if (filled) {
    await startOrShow(guildId, state); // idle in voice: start the first pick
    return { ok: true, removed: removed.length, added: picks };
  }
  // Stop, Clear queue (both replace the queue), a loop or autoplay switched off
  // meanwhile: that wins, the old picks stay gone ("off": not "kept the old ones").
  if (state.queue !== kept || state.autoplayHalted || !autoplayOn(guildId) || state.loopCurrent || state.loopQueue) {
    return { ok: false, reason: 'off' };
  }
  // The song moved on meanwhile and the normal fill picked (it plays the first one now): those stand.
  const pickedElsewhere = state.trackSeq !== seq && !!state.current?.autoplay;
  if (picks || pickedElsewhere) return { ok: true, removed: removed.length, added: picks + (pickedElsewhere ? 1 : 0) };
  // Nothing new: the old picks go back, exactly as they were.
  state.queue = restorePicks(state.queue, removed);
  if (removed.length) await startOrShow(guildId, state); // the song may have ended meanwhile and found the queue empty
  return { ok: false, reason: 'failed' };
}

/**
 * After a refresh changed the queue: idle, play its first song, unless a
 * playNext is still picking (it shifts the queue itself once its look ends);
 * playing, re-send the preload and redraw the card.
 */
async function startOrShow(guildId: string, state: GuildState): Promise<void> {
  if (!state.current) {
    if (!advancing.has(guildId)) await playNext(guildId);
    return;
  }
  void syncNextTrack(guildId);
  await upsertController(guildId, state);
}

// ── Restarts ────────────────────────────────────────────────
// A deploy or crash used to end the music everywhere. music/resume.ts saves
// this for every playing server and hands it back here after the restart.

/** What one server's playback needs to come back after a restart. */
export interface SavedPlayback {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string | null;
  current: QueueTrack | null;
  position: number;            // ms into `current`
  paused: boolean;
  loopCurrent: boolean;
  loopQueue: boolean;
  filter: FilterName | null;
  queue: QueueTrack[];
  played: QueueTrack[];        // autoplay: not picked again
  requested?: GuildState['requested']; // autoplay seeds; missing in saves from before smart autoplay
  autoplayHalted: boolean;
  autoplayRun?: number;        // stop after: autoplay songs in a row; missing in saves from before it
  lastPlayed: LastPlayed | null;
  radioSongs?: number;         // songs started this session (the radio host's count); missing in older saves
}

/** Every server with a player right now. `positions` = NodeLink's own clock where it answered. */
export function savePlayback(positions: Map<string, number>): SavedPlayback[] {
  const out: SavedPlayback[] = [];
  for (const guildId of getActiveGuildIds()) {
    const state = peekState(guildId);
    if (!state?.player || !state.voiceChannelId || state.disconnecting) continue;
    if (!state.current && !state.queue.length) continue; // idle in voice: nothing to bring back
    if (homeHooks.onAir(guildId)) continue;              // the home 24/7 channel starts fresh after a restart (music/home.ts)
    out.push({
      guildId,
      voiceChannelId: state.voiceChannelId,
      textChannelId: state.textChannelId,
      current: state.current,
      // NodeLink away: where the song was when it dropped (Shoukaku's position stopped there anyway).
      position: state.parked ? (state.parked.track === state.current ? state.parked.position : 0) : positions.get(guildId) ?? state.player.position ?? 0,
      paused: state.paused,
      loopCurrent: state.loopCurrent,
      loopQueue: state.loopQueue,
      filter: state.filter,
      queue: state.queue,
      played: state.played,
      requested: state.requested,
      autoplayHalted: state.autoplayHalted,
      autoplayRun: state.autoplayRun,
      lastPlayed: state.lastPlayed,
      radioSongs: radioSongCount(guildId)
    });
  }
  return out;
}

/** NodeLink's player as GET /players returns it (shoukaku's type leaves out `state`). */
export type RemotePlayer = LavalinkPlayer & { state?: { position?: number } };

/**
 * Brings one server's saved playback back after a restart. `remote` is the
 * player NodeLink kept alive when our session was resumed (null otherwise):
 * on the same song it's taken over as is, so the music never stopped;
 * otherwise the song starts again where it was. 'skipped' = nobody to play
 * for, or the channel is gone.
 */
export async function restorePlayback(client: Client, saved: SavedPlayback, savedAt: number, remote: RemotePlayer | null, resumed: boolean): Promise<'kept' | 'restarted' | 'skipped'> {
  const guild = client.guilds.cache.get(saved.guildId);
  const channel = guild?.channels.cache.get(saved.voiceChannelId);
  if (!guild || !channel?.isVoiceBased() || !channel.members.some(m => !m.user.bot)) return 'skipped';
  if (!saved.current && !saved.queue.length) return 'skipped';
  if (peekState(guild.id)?.player) return 'skipped'; // someone already started something

  const state = getState(guild.id);
  state.client = client;
  state.voiceChannelId = channel.id;
  state.textChannelId = saved.textChannelId;
  state.queue = [...saved.queue];
  state.loopCurrent = saved.loopCurrent;
  state.loopQueue = saved.loopQueue;
  state.filter = isFilter(saved.filter) ? saved.filter : null; // a save can hold an effect that no longer exists
  state.played = saved.played;
  // A save from before `requested` existed: its people-requested `played` songs are the best seeds there are;
  // a server deep in autoplay then has none, and its old seeds beat autoplay going quiet after the restart.
  const people = saved.played.filter(tr => tr.requesterId && !tr.autoplay);
  state.requested = Array.isArray(saved.requested) ? saved.requested
    : (people.length ? people : saved.played).map(track => ({ track, at: savedAt }));
  state.autoplayHalted = saved.autoplayHalted;
  state.autoplayRun = typeof saved.autoplayRun === 'number' ? saved.autoplayRun : 0;
  state.lastPlayed = saved.lastPlayed;

  const player = await joinVoiceChannelSafely(client, guild.id, channel.id, guild.shardId);
  state.player = player;
  state.joinedAt = Date.now();
  attachPlayerListeners(guild.id, state, player);
  clearInactivity(state);
  // The session goes on: no radio greeting. Before applyTransitions, which
  // also brings a kept player's volume back if a cut host line left it down.
  radioResumed(guild.id, saved.radioSongs ?? saved.played.length);
  // Before any song starts (a kept player gets them again too; a restored one starts without).
  await applyTransitions(guild.id);

  const current = saved.current;
  // Where the song would be now if it kept playing while we were away.
  const awayMs = saved.paused ? 0 : Date.now() - savedAt;
  // Our session came back but NodeLink's player has no song, and by the clock
  // it would have finished: it ended while we were away. (An empty player
  // mid-song means NodeLink dropped it; that one is started again below.)
  const endedMeanwhile = resumed && !!remote && !remote.track && !!current && !current.info.isStream
    && saved.position + awayMs >= current.info.length - 15_000;
  // While we were away NodeLink may have crossfaded into the song we had
  // preloaded (its events then went nowhere): that's the saved next song.
  state.current = current;
  const movedOn = !!current && !!remote?.track && remote.track.encoded !== current.encoded
    && upNext(state)?.encoded === remote.track.encoded;
  state.current = null;
  if (current && remote && (remote.track?.encoded === current.encoded || movedOn)) {
    // NodeLink kept playing through the restart (sound effect included).
    state.current = current;
    if (movedOn) {
      stepToNext(guild.id, state, current);
      if (state.current) confirmStart(guild.id, state, state.current); // NodeLink plays it already
    } else {
      state.trackSeq += 1;
      state.startedAt = Date.now() - (remote.state?.position ?? saved.position); // for the quick-skip check
    }
    state.paused = remote.paused;
    state.filterPlayer = player;
    void syncNextTrack(guild.id);
    await updateVoiceChannelStatus(guild.id, state, buildVoiceStatusText(state, guild.id));
    await repostController(guild.id, state);
    verifyTakeover(guild.id, state, player, state.current!, remote.state?.position ?? (movedOn ? 0 : saved.position));
    return 'kept';
  }
  if (!current || endedMeanwhile) {
    if (current && state.loopCurrent) state.queue.unshift(current);
    else if (current && state.loopQueue) state.queue.push(current);
    // The looped autoplay song was counted before the restart; playNext counts it again.
    if (current?.autoplay && state.loopCurrent) state.autoplayRun = Math.max(0, state.autoplayRun - 1);
    rememberLast(state, current);
    await playNext(guild.id);
    return 'restarted';
  }
  state.current = current;
  state.paused = saved.paused;
  state.trackSeq += 1;
  const position = current.info.isStream ? 0 : Math.min(saved.position + (resumed && remote ? awayMs : 0), Math.max(0, current.info.length - 5000));
  state.startedAt = Date.now() - position;
  if (!await playOrReset(guild.id, state, current, { position, paused: saved.paused })) return 'skipped';
  await updateVoiceChannelStatus(guild.id, state, buildVoiceStatusText(state, guild.id));
  await repostController(guild.id, state);
  return 'restarted';
}

const TAKEOVER_CHECK_MS = 3000;

/**
 * Taking a player over sends NodeLink fresh voice details, and NodeLink can
 * drop the song while it reconnects (seen after a crash: "UDP secretKey
 * missing"). Its end event comes before our listeners are on, so nothing would
 * notice. Look again a moment later; no song there = start it where it was.
 */
function verifyTakeover(guildId: string, state: GuildState, player: Player, track: QueueTrack, position: number): void {
  const seq = state.trackSeq;
  const at = Date.now();
  setTimeout(() => {
    void (async () => {
      if (peekState(guildId) !== state || state.player !== player || state.trackSeq !== seq || state.current !== track || state.disconnecting) return;
      const now = await player.node.rest.getPlayer(guildId).catch(() => null) as RemotePlayer | null;
      // Our end handler may have moved on while we asked (a crossfade event landing now).
      if (state.player !== player || state.trackSeq !== seq || state.current !== track || state.disconnecting) return;
      if (now?.track?.encoded === track.encoded) return;
      // NodeLink crossfaded into the next song before our listeners were on
      // (or while restorePlayback was still sending the transitions): its
      // events went nowhere. Follow it instead of replaying the old song's tail.
      if (now?.track && now.track.encoded === upNext(state)?.encoded) {
        forgetPreload(guildId); // its nextTrack is empty after its own switch
        stepToNext(guildId, state, track);
        if (state.current) confirmStart(guildId, state, state.current); // NodeLink plays it already
        state.paused = now.paused;
        console.warn(`[RESUME] guild=${guildId} NodeLink moved on to "${state.current?.info.title ?? '?'}" during the takeover, following it`);
        void syncNextTrack(guildId);
        await updateVoiceChannelStatus(guildId, state, buildVoiceStatusText(state, guildId));
        await repostController(guildId, state);
        return;
      }
      const elapsed = state.paused ? 0 : Date.now() - at;
      const from = track.info.isStream ? 0 : Math.min(position + elapsed, Math.max(0, track.info.length - 5000));
      console.warn(`[RESUME] guild=${guildId} NodeLink lost the song after the takeover, starting it again at ${Math.round(from / 1000)}s`);
      state.trackSeq += 1;
      if (await playOrReset(guildId, state, track, { position: from, paused: state.paused })) await upsertController(guildId, state);
    })().catch(err => logError(err, { guildId, during: 'resume takeover check' }));
  }, TAKEOVER_CHECK_MS);
}

// ── NodeLink drops ──────────────────────────────────────────
// A dropped NodeLink socket used to end the music everywhere. Now every
// server stays in voice with its queue; its song and position are kept
// (state.parked), and once NodeLink is back each song goes on where it was,
// without counting as a new play. If NodeLink stays away 5 minutes, the
// servers are let go after a save (the home 24/7 channel stays and waits).

const NODE_GIVE_UP_MS = 5 * 60_000;
let nodeClient: Client | null = null;
let nodeDownSince = 0;
let giveUpTimer: NodeJS.Timeout | null = null;
let beforeGiveUp: (() => Promise<unknown>) | null = null;

/** index.ts, before login: the client whose NodeLink node isNodeConnected() looks at. */
export function initPlayer(client: Client): void {
  nodeClient = client;
}

/** NodeLink's node is connected and ready (internal /health, the restart save). */
export function isNodeConnected(): boolean {
  return !!nodeClient && !!pickNode(nodeClient);
}

/** NodeLink dropped and hasn't been back since (servers may be waiting in voice). */
export const isNodeDown = () => nodeDownSince > 0;

/** One guild waits for NodeLink: remember where its song was, stop its clocks and timers. */
function parkGuild(guildId: string, state: GuildState): void {
  if (state.parked || !state.player || state.disconnecting) return;
  const rec = playRecords.get(state);
  // A song whose audio never started (it was just sent) starts from the top later.
  const fresh = !!rec && rec.track === state.current && !rec.heard;
  state.parked = { track: state.current, position: fresh ? 0 : Math.max(0, state.player.position ?? 0), at: Date.now() };
  if (rec?.heard && rec.track === state.current) setClockPaused(rec.clock, true, Date.now()); // the gap isn't listening time
  clearInactivity(state);
  forgetPreload(guildId);
  cancelRadio(guildId);
  nodeDownSince ||= Date.now();
  armGiveUp();
}

/**
 * index.ts, Shoukaku 'close' / 'disconnect': every server with a player waits
 * in voice. `save` runs once more before the 5-minute give-up. Returns how many
 * servers were parked just now (repeated closes park nobody twice).
 */
export function nodeLost(save: () => Promise<unknown>): number {
  beforeGiveUp = save;
  nodeDownSince ||= Date.now();
  let parked = 0;
  for (const guildId of getActiveGuildIds()) {
    const state = peekState(guildId);
    if (!state || state.parked || state.disconnecting) continue;
    parkGuild(guildId, state);
    parked++;
  }
  armGiveUp();
  return parked;
}

function armGiveUp(): void {
  if (giveUpTimer) return;
  giveUpTimer = setTimeout(() => {
    giveUpTimer = null;
    giveUp().catch(err => logError(err, { during: 'NodeLink give-up' }));
  }, NODE_GIVE_UP_MS);
  giveUpTimer.unref?.();
}

async function giveUp(): Promise<void> {
  if (isNodeConnected()) return; // back meanwhile: nodeBack takes the waiting servers
  const waiting = getActiveGuildIds().filter(id => peekState(id)?.parked && !homeHooks.onAir(id));
  if (!waiting.length) return;
  console.warn(`[NODE] NodeLink still away after ${NODE_GIVE_UP_MS / 60_000} min, leaving voice in ${waiting.length} server(s)`);
  await beforeGiveUp?.().catch(err => console.warn(`[NODE] save before leaving failed: ${errMsg(err)}`));
  // NodeLink may hang rather than refuse: drop each player locally first (leave voice on
  // Discord's side, forget Shoukaku's player), so the teardown sends NodeLink nothing.
  // All servers at once, none waiting on another.
  await Promise.allSettled(waiting.map(async guildId => {
    const state = peekState(guildId);
    if (!state?.parked || state.disconnecting) return;
    detachPlayerListeners(state);
    if (state.client) softReleaseConnection(state.client, guildId);
    state.player = null;
    await disconnectGuild(guildId).catch(err => logError(err, { guildId, during: 'NodeLink give-up' }));
  }));
}

/**
 * index.ts, Shoukaku 'ready': NodeLink is back. With the session resumed it
 * may have played on through the drop; otherwise it lost our players and each
 * song is sent again where it was.
 */
export async function nodeBack(resumed: boolean): Promise<void> {
  if (!nodeDownSince) return; // the first connect, or nothing was lost
  nodeDownSince = 0;
  if (giveUpTimer) clearTimeout(giveUpTimer);
  giveUpTimer = null;
  const client = nodeClient;
  const node = client ? pickNode(client) : null;
  if (!client || !node) return;
  const remote = new Map<string, RemotePlayer>();
  if (resumed) for (const p of await node.rest.getPlayers().catch(() => []) as RemotePlayer[]) remote.set(p.guildId, p);
  const waiting = getActiveGuildIds().filter(id => peekState(id)?.parked);
  if (waiting.length) console.log(`[NODE] NodeLink is back (${resumed ? 'session resumed' : 'new session'}), resuming ${waiting.length} server(s)`);
  for (const guildId of waiting) {
    const state = peekState(guildId);
    if (state) await resumeParked(guildId, state, remote.get(guildId) ?? null).catch(err => logError(err, { guildId, during: 'resume after NodeLink drop' }));
  }
}

/** Gives a fresh NodeLink session our existing voice connection (it knows nothing of the player). */
async function sendVoice(client: Client, guildId: string, player: Player): Promise<boolean> {
  const conn = client.shoukaku.connections.get(guildId);
  const node = pickNode(client);
  if (!node || player.node !== node || client.shoukaku.players.get(guildId) !== player) return false;
  if (!conn?.sessionId || !conn.serverUpdate?.endpoint || !conn.serverUpdate.token) return false;
  const voice = { token: conn.serverUpdate.token, endpoint: conn.serverUpdate.endpoint, sessionId: conn.sessionId };
  try {
    await node.rest.updatePlayer({ guildId, playerOptions: { voice } as unknown as UpdatePlayerOptions });
    return true;
  } catch (err) {
    console.warn(`[NODE] guild=${guildId} voice not sent to NodeLink again: ${errMsg(err)}`);
    return false;
  }
}

/** Shoukaku let go of the connection (it gave up on the node): join the same channel again. */
async function rejoinParked(guildId: string, state: GuildState): Promise<boolean> {
  const client = state.client;
  const channelId = state.voiceChannelId;
  if (!client || !channelId) return false;
  detachPlayerListeners(state);
  softReleaseConnection(client, guildId);
  state.player = null;
  try {
    const player = await joinVoiceChannelSafely(client, guildId, channelId, client.guilds.cache.get(guildId)?.shardId ?? 0);
    if (!isLive(state) || state.player) {
      // Left or taken over meanwhile: this join belongs to nobody, unless a new session owns the guild now.
      if (!peekState(guildId)?.player) await client.shoukaku.leaveVoiceChannel(guildId).catch(() => {});
      return false;
    }
    state.player = player;
    state.joinedAt = Date.now();
    attachPlayerListeners(guildId, state, player);
    await homeHooks.joined(guildId, channelId);
    return true;
  } catch (err) {
    console.warn(`[NODE] guild=${guildId} couldn't rejoin voice after the NodeLink drop: ${errMsg(err)}`);
    await releaseFailedGuild(guildId, state);
    return false;
  }
}

async function resumeParked(guildId: string, state: GuildState, remote: RemotePlayer | null): Promise<void> {
  const parked = state.parked;
  if (!parked || !state.player || !state.client || !isLive(state)) return;
  state.parked = null;
  const current = state.current;
  const rec = playRecords.get(state);
  const clockOn = () => { if (rec?.heard && rec.track === state.current) setClockPaused(rec.clock, state.paused, Date.now()); };

  // The session came back and NodeLink played on through the drop.
  if (current && remote?.track?.encoded === current.encoded) {
    clockOn();
    void syncNextTrack(guildId);
    console.log(`[NODE] guild=${guildId} NodeLink kept playing "${current.info.title}" through the drop`);
    return;
  }
  // It crossfaded into the song we had preloaded meanwhile: follow it.
  if (current && remote?.track && remote.track.encoded === upNext(state)?.encoded) {
    stepToNext(guildId, state, current);
    if (state.current) confirmStart(guildId, state, state.current); // its start event went nowhere
    state.paused = remote.paused;
    void syncNextTrack(guildId);
    await updateVoiceChannelStatus(guildId, state, buildVoiceStatusText(state, guildId));
    await repostController(guildId, state);
    return;
  }
  // The session came back but NodeLink's player has no song (it ended or was dropped while
  // we were away): move on to the next one instead of replaying the old song's tail.
  if (current && remote && !remote.track && !(rec && rec.track === current && !rec.heard)) {
    endPlay(state, current, asked => asked ?? 'finished');
    if (state.loopQueue) state.queue.push(current);
    else if (state.loopCurrent) state.queue.unshift(current);
    rememberLast(state, current);
    state.current = null;
    state.paused = false;
    await applyTransitions(guildId);
    state.filterPlayer = null;
    await playNext(guildId);
    return;
  }
  // A new session knows nothing of our player: hand it the voice connection, or join again.
  if (!remote && !await sendVoice(state.client, guildId, state.player) && !await rejoinParked(guildId, state)) return;
  if (!isLive(state) || !state.player) return;
  await applyTransitions(guildId); // a new NodeLink player starts with transitions off and full volume
  state.filterPlayer = null;       // and without the session's sound effect (playOrReset sends it)
  if (!current) {
    // Idle in voice (nothing queued, or a breaker stop): the leave timer runs again.
    armInactivity(state, () => idleTimeout(guildId));
    await upsertController(guildId, state);
    return;
  }
  const at = parked.track === current ? parked.position : 0;
  const position = current.info.isStream ? 0 : Math.min(at, Math.max(0, current.info.length - 5000));
  confirmedSeq.delete(state); // its start event counts as a start again (health), not as a new play
  if (!await playOrReset(guildId, state, current, { position, paused: state.paused })) return;
  clockOn();
  console.log(`[NODE] guild=${guildId} "${current.info.title}" goes on at ${Math.round(position / 1000)}s after the NodeLink drop`);
  await updateVoiceChannelStatus(guildId, state, buildVoiceStatusText(state, guildId));
  await upsertController(guildId, state);
}
