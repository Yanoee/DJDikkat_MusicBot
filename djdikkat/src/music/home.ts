/************************************************************
 * DJ DIKKAT - Music Bot
 * Home server
 * The bot's own community server (COMMON_SUPPORT_GUILD_ID):
 * the bot stays in one listen-only voice channel ("🎧 DJ
 * DIKKAT Live") whatever happens, and plays only the songs
 * members request: no autoplay, no radio host, no filler.
 * Requests are links pasted in the #requests text channel,
 * where the player card lives (the Support bot passes them
 * on: POST /home/request). Members can like the song and vote
 * to skip it on the card. Which channels they are comes
 * read-only from the Support bot's support_config table
 * ("layout": channels.listen, channels.requests, roles.staff).
 * With no home server set, or no layout, nothing here does
 * anything, and no other server ever reaches it. A NodeLink
 * drop never takes the bot out of the room: it waits there
 * for NodeLink like every server (player.ts), and stays even
 * past the 5-minute give-up that lets other servers go. The hooks it
 * fills in live in player.ts (homeHooks), features.ts
 * (setLiveOverride) and player-card.ts (setHomeCard).
 * Author: Yanoee
 ************************************************************/
import { PermissionFlagsBits } from 'discord.js';
import type { Client, Guild, GuildMember, PermissionsBitField, VoiceBasedChannel } from 'discord.js';
import type { Track } from 'shoukaku';
import { config } from '../config.ts';
import * as db from '../services/db.ts';
import { getConfig, maintenanceBlocks, setConfig } from '../services/config-store.ts';
import type { ConfigMap } from '../services/config-store.ts';
import { setLiveOverride } from '../services/features.ts';
import { peekState } from './state.ts';
import type { GuildState } from './state.ts';
import { clearBreaker, disconnectGuild, homeHooks, isAdvancing, joinWithoutCommand, pickNode, playNext, stopTrack } from './player.ts';
import { search } from './search.ts';
import { syncNextTrack } from './transitions.ts';
import { removeController, setHomeCard, setHomeRoom, upsertController } from '../ui/player-card.ts';
import { UserError, errMsg, logError } from '../lib/errors.ts';
import type { QueueTrack } from '../lib/types.ts';

// ── Rules (pure, tests/home.test.ts) ────────────────────────

/** The home server's channels and team role (Discord IDs), from the Support bot's layout. */
export interface HomeLayout {
  /** The listening room (voice). */
  listen: string;
  /** The #requests text channel: the card and the pasted links. Null = the card goes in the room's own chat. */
  requests: string | null;
  /** The Support Team role: no request cooldown. */
  staffRole: string | null;
}

export const STATUS_MAX = 120;               // what the voice channel status shows at most
export const IDLE_STATUS = '🎶 Request a song in #requests';
export const BACK_MS = 2000;                 // the bot left another channel here: back in the room right away
export const LISTEN_RETRY_MS = 15_000;       // left the room (kicked, crash): wait at least this long
export const LISTEN_REJOIN_GAP_MS = 10 * 60_000; // and join it at most once per 10 minutes
export const REQUEST_MAX_MS = 5 * 60_000;    // a requested song is at most 5:00 long
export const REQUEST_QUEUE_MAX = 10;         // member requests waiting at once
export const REQUEST_COOLDOWN_MS = 10 * 60_000; // one request per member per 10 minutes (the team has none)
export const REQUEST_LOOKUP_MS = 12_000;     // the Support bot gives up at 15 s: answer before that

const ID = /^\d{17,20}$/;
const id = (v: unknown) => typeof v === 'string' && ID.test(v) ? v : null;

/** The support_config "layout" value (JSON text or already parsed); null when there's no listening room in it. */
export function parseLayout(raw: unknown): HomeLayout | null {
  let value = raw;
  if (typeof value === 'string' || Buffer.isBuffer(value)) {
    try { value = JSON.parse(String(value)); } catch { return null; }
  }
  const parsed = value as { channels?: Record<string, unknown>; roles?: Record<string, unknown> } | null;
  const channels = parsed?.channels;
  if (!channels || typeof channels !== 'object') return null;
  const listen = id(channels.listen);
  const roles = parsed.roles && typeof parsed.roles === 'object' ? parsed.roles : {};
  return listen ? { listen, requests: id(channels.requests), staffRole: id(roles.staff) } : null;
}

/** How long to wait before going back to the 24/7 channel after the bot left a channel here. */
export function rejoinDelay(leftListen: boolean, now: number, lastJoinAt: number): number {
  if (!leftListen) return BACK_MS;
  return Math.max(LISTEN_RETRY_MS, lastJoinAt + LISTEN_REJOIN_GAP_MS - now);
}

/** "🎵 <title> — <author>", at most 120 characters; nothing playing = how to request one. */
export function voiceStatus(title: string | null | undefined, author: string | null | undefined): string {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const song = [clean(title), clean(author)].filter(Boolean).join(' — ');
  if (!song) return IDLE_STATUS;
  const text = `🎵 ${song}`;
  return text.length <= STATUS_MAX ? text : `${text.slice(0, STATUS_MAX - 1).trimEnd()}…`;
}

/** One read of the support_config "layout" row: ok = the query worked (raw = the value, undefined when no row). */
export type LayoutRead = { ok: true; raw: unknown } | { ok: false };

/** The layout after a read: a failed query keeps the previous one; a working query decides, a missing row included. */
export function layoutAfterRead(previous: HomeLayout | null, read: LayoutRead): HomeLayout | null {
  return read.ok ? parseLayout(read.raw) : previous;
}

/** Why a song request is turned down (the Support bot has a text for each). */
export type RequestError =
  | 'not_home' | 'not_listening' | 'bad_link' | 'not_found' | 'playlist' | 'stream'
  | 'too_long' | 'has_request' | 'cooldown' | 'queue_full' | 'busy' | 'error';

const YT_ID = /^[\w-]{11}$/;
const SPOTIFY_ID = /^[A-Za-z0-9]{1,64}$/;
// soundcloud.com/<user>/<this> pages that are lists, not a track.
const SOUNDCLOUD_LISTS = new Set(['sets', 'likes', 'tracks', 'albums', 'reposts', 'popular-tracks', 'followers', 'following', 'comments', 'spotlight']);

/**
 * A pasted request → the single-track link to resolve, or null when it isn't
 * one: Spotify /track, a YouTube / YouTube Music video (a list= on a watch
 * link is dropped: that video only), a SoundCloud track or short link. One
 * link only, nothing else in the text; playlists, albums, artists and sets
 * are refused here already.
 */
export function requestLink(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let text = input.trim().replace(/^<(.+)>$/, '$1'); // Discord's <link> (no embed)
  if (!text || text.length > 500 || /\s/.test(text)) return null;
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (host === 'open.spotify.com') {
    if (parts[0] && /^intl-[a-z]{2}([-_][a-z]+)?$/i.test(parts[0])) parts.shift();
    return parts.length === 2 && parts[0] === 'track' && SPOTIFY_ID.test(parts[1]!) ? `https://open.spotify.com/track/${parts[1]}` : null;
  }
  if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    const base = host === 'music.youtube.com' ? 'https://music.youtube.com' : 'https://www.youtube.com';
    if (parts.length === 1 && parts[0] === 'watch') {
      const video = url.searchParams.get('v');
      return video && YT_ID.test(video) ? `${base}/watch?v=${video}` : null;
    }
    if (host !== 'music.youtube.com' && parts.length === 2 && parts[0] === 'shorts' && YT_ID.test(parts[1]!)) return `${base}/watch?v=${parts[1]}`;
    return null;
  }
  if (host === 'youtu.be') {
    return parts.length === 1 && YT_ID.test(parts[0]!) ? `https://www.youtube.com/watch?v=${parts[0]}` : null;
  }
  if (host === 'soundcloud.com' || host === 'www.soundcloud.com' || host === 'm.soundcloud.com') {
    const ok = parts.length === 2 && parts.every(p => /^[\w-]+$/.test(p)) && !SOUNDCLOUD_LISTS.has(parts[1]!.toLowerCase());
    return ok ? `https://soundcloud.com/${parts[0]}/${parts[1]}` : null;
  }
  if (host === 'on.soundcloud.com') {
    return parts.length === 1 && /^\w+$/.test(parts[0]!) ? `https://on.soundcloud.com/${parts[0]}` : null;
  }
  return null;
}

/** Milliseconds a member still waits before their next request (0 = they may ask now). */
export function cooldownLeft(lastAt: number | undefined, now: number): number {
  return lastAt === undefined ? 0 : Math.max(0, lastAt + REQUEST_COOLDOWN_MS - now);
}

/** The request limits before anything is looked up: one song per person, ten minutes apart, ten waiting at most. */
export function requestCheck(r: { hasRequest: boolean; queued: number; cooldownMs?: number }): RequestError | null {
  if (r.hasRequest) return 'has_request';
  if ((r.cooldownMs ?? 0) > 0) return 'cooldown';
  if (r.queued >= REQUEST_QUEUE_MAX) return 'queue_full';
  return null;
}

/** What a link resolved to: exactly one song, not live, 5:00 at most. */
export function trackCheck(tracks: readonly { info: { isStream: boolean; length: number } }[]): RequestError | null {
  if (!tracks.length) return 'not_found';
  if (tracks.length > 1) return 'playlist';
  const { info } = tracks[0]!;
  if (info.isStream || !(info.length > 0)) return 'stream'; // no length = live, as far as a 5:00 limit goes
  if (info.length > REQUEST_MAX_MS) return 'too_long';
  return null;
}

/** Where a request goes: after the songs people asked for, before autoplay's and the seed's picks. */
export function requestSlot(queue: readonly { requesterId: string; autoplay?: boolean; seed?: boolean }[]): number {
  const first = queue.findIndex(track => !track.requesterId || track.autoplay || track.seed);
  return first < 0 ? queue.length : first;
}

// ── Live state ──────────────────────────────────────────────

const LAYOUT_REFRESH_MS = 5 * 60_000;  // the layout is read again (and the channel checked) this often
const STATUS_GAP_MS = 15_000;          // the voice channel status changes at most this often

let client: Client | null = null;
let layout: HomeLayout | null = null;
let started = false;
let listenJoin: Promise<void> | null = null;  // a join in progress
let lastJoinAt = 0;
let rejoinTimer: NodeJS.Timeout | null = null;
const status = { sentAt: 0, last: '', warned: false, timer: null as NodeJS.Timeout | null };
const requests = new Map<string, QueueTrack>();  // userId -> their request (queued or playing)
const lastRequestAt = new Map<string, number>(); // userId -> when their last request was added (the cooldown)
const pending = new Set<string>();               // userIds whose request is being looked up

/** This guild is the home server and its layout has the 24/7 channel. */
function isHome(guildId: string): boolean {
  return !!config.homeGuildId && guildId === config.homeGuildId && !!layout;
}

/** The bot is in the home server's 24/7 channel. */
export function onAir(guildId: string): boolean {
  return isHome(guildId) && !!layout && peekState(guildId)?.voiceChannelId === layout.listen;
}

function homeGuild(): Guild | null {
  const guild = client?.guilds.cache.get(config.homeGuildId);
  return guild?.available ? guild : null;
}

function listenChannel(): VoiceBasedChannel | null {
  const channel = layout ? homeGuild()?.channels.cache.get(layout.listen) : undefined;
  return channel?.isVoiceBased() ? channel : null;
}

function humansIn(channel: VoiceBasedChannel | null): number {
  return channel ? channel.members.filter(m => !m.user.bot).size : 0;
}

/**
 * Reads the layout. The query worked: the row decides (missing = home features
 * off). The query failed (DB hiccup, no table or grant yet): the last good
 * layout stays, so a blip never stops the 24/7 channel.
 */
async function loadLayout(): Promise<void> {
  let read: LayoutRead;
  try {
    const rows = await db.query<{ v: unknown }[]>("SELECT v FROM support_config WHERE k = 'layout'");
    read = { ok: true, raw: rows[0]?.v };
  } catch (err) {
    read = { ok: false };
    console.warn(`[HOME] layout not readable${layout ? ', keeping the last one' : ''}: ${errMsg(err)}`);
  }
  const next = layoutAfterRead(layout, read);
  const changed = JSON.stringify(next) !== JSON.stringify(layout);
  if (changed || !started) {
    console.log(next ? `[HOME] layout: listen=${next.listen} requests=${next.requests ?? 'none'}` : '[HOME] no layout, home features off');
  }
  layout = next;
  // #requests appeared or moved while the bot sits in the room: the card follows now, not at the next song.
  const guild = homeGuild();
  const state = guild ? peekState(guild.id) : undefined;
  if (changed && started && guild && state && onAir(guild.id)) {
    state.textChannelId = cardChannel(guild.id);
    void upsertController(guild.id, state);
  }
}

// ── The 24/7 channel ────────────────────────────────────────

/** Joins the 24/7 channel when the bot is in no voice channel in the home server. One join at a time; callers share it. */
function goToListen(why: string): Promise<void> {
  listenJoin ??= joinListen(why).finally(() => { listenJoin = null; });
  return listenJoin;
}

async function joinListen(why: string): Promise<void> {
  if (!client || !layout) return;
  const guild = homeGuild();
  if (!guild || peekState(guild.id)?.player) return;
  const channel = listenChannel();
  if (!channel) {
    console.warn(`[HOME] the 24/7 channel (${layout.listen}) isn't a voice channel the bot can see`);
    return;
  }
  lastJoinAt = Date.now();
  try {
    const state = await joinWithoutCommand(client, guild, channel.id);
    if (!state) return;
    console.log(`[HOME] joined the listening room (${why})`);
    await joined(guild.id, channel.id);
    // Nothing starts by itself: the room waits for a request. The card shows how to send one.
    void upsertController(guild.id, state);
  } catch (err) {
    console.warn(`[HOME] couldn't join the 24/7 channel: ${errMsg(err)}`);
  }
}

function scheduleListen(ms: number, why: string): void {
  if (rejoinTimer) clearTimeout(rejoinTimer);
  rejoinTimer = setTimeout(() => {
    rejoinTimer = null;
    goToListen(why).catch(err => console.warn(`[HOME] 24/7 join failed: ${errMsg(err)}`));
  }, ms);
  rejoinTimer.unref?.();
}

/** The bot joined a channel (goToListen, a command or a recovery rejoin): in the room, the card goes in #requests. */
async function joined(guildId: string, channelId: string): Promise<void> {
  if (!client || !isHome(guildId) || channelId !== layout?.listen) return;
  const state = peekState(guildId);
  if (state) state.textChannelId = layout.requests ?? layout.listen;
  status.last = '';
  scheduleStatus(guildId);
}

function scheduleStatus(guildId: string): void {
  if (status.timer) return; // one is already waiting; it reads the newest song when it runs
  status.timer = setTimeout(() => {
    status.timer = null;
    sendStatus(guildId).catch(err => console.warn(`[HOME] voice status failed: ${errMsg(err)}`));
  }, Math.max(0, status.sentAt + STATUS_GAP_MS - Date.now()));
  status.timer.unref?.();
}

/** Sets the 24/7 channel's voice status to the song playing now. */
async function sendStatus(guildId: string): Promise<void> {
  if (!client || !layout || !onAir(guildId)) return;
  const current = peekState(guildId)?.current;
  const text = voiceStatus(current?.info.title, current?.info.author);
  if (text === status.last) return;
  status.sentAt = Date.now();
  try {
    await client.rest.put(`/channels/${layout.listen}/voice-status`, { body: { status: text } });
    status.last = text;
    status.warned = false;
  } catch (err) {
    // Every song would log it again: once until it works.
    if (!status.warned) console.warn(`[HOME] couldn't set the voice channel status (needs Set Voice Channel Status there): ${errMsg(err)}`);
    status.warned = true;
  }
}

/**
 * player.ts wants to change the voice status: in the room this module writes
 * its own line, the song or, when it's cleared (nothing playing), how to request one.
 */
function statusHook(guildId: string, _text: string): boolean {
  if (!onAir(guildId)) return false;
  scheduleStatus(guildId);
  return true;
}

/** The idle timer ran out in the room: the bot stays, quiet, until the next request. */
function idle(guildId: string): boolean {
  return onAir(guildId); // another channel leaves as usual; left() then brings the bot back
}

/** The bot left a channel in the home server: back to the 24/7 channel (soon from elsewhere, slowly after a kick). */
function left(guildId: string, channelId: string | null): void {
  if (!isHome(guildId) || !layout || !channelId) return;
  if (status.timer) clearTimeout(status.timer);
  status.timer = null;
  const fromListen = channelId === layout.listen;
  const wait = rejoinDelay(fromListen, Date.now(), lastJoinAt);
  console.log(`[HOME] left the ${fromListen ? '24/7 channel' : 'voice channel'}, back in ${Math.round(wait / 1000)}s`);
  scheduleListen(wait, fromListen ? 'after leaving it' : 'after another channel');
}

/**
 * ensurePlayer failed (the member can't be joined, NodeLink down, the join
 * timed out). If that left the bot in no channel, clear what the failed join
 * set, so the 24/7 join isn't blocked, and go back soon unless a rejoin is planned.
 */
function playFailed(guildId: string): void {
  if (!isHome(guildId)) return;
  const state = peekState(guildId);
  if (!state || state.player || state.disconnecting) return;
  // No player but a channel set = what the failed join left behind (Shoukaku holds no connection for it).
  if (state.voiceChannelId && !client?.shoukaku.connections.has(guildId)) state.voiceChannelId = null;
  if (!rejoinTimer) scheduleListen(BACK_MS, 'after a join that failed');
}

/**
 * The bot sits in another voice channel of the home server with nobody in it
 * (the layout's 24/7 channel changed, or a session there ended without a voice
 * update): leave it, so left() brings the bot back. True = it's leaving.
 */
function leaveStray(): boolean {
  const guild = homeGuild();
  const state = guild ? peekState(guild.id) : undefined;
  if (!guild || !layout || !state?.player || state.disconnecting || !state.voiceChannelId || state.voiceChannelId === layout.listen) return false;
  const channel = guild.channels.cache.get(state.voiceChannelId);
  if (channel?.isVoiceBased() && humansIn(channel) > 0) return false;
  console.log(`[HOME] in ${state.voiceChannelId} with nobody there, going back to the 24/7 channel`);
  disconnectGuild(guild.id).catch(err => console.warn(`[HOME] leaving ${state.voiceChannelId} failed: ${errMsg(err)}`));
  return true;
}

// ── Commands, cards and voice events ────────────────────────

/**
 * events/guild.ts: a voice update in the bot's channel. True = the home
 * server keeps the bot there (the 24/7 channel never leaves), so the usual
 * "last human left, disconnect" is skipped.
 */
export function keepsVoice(guildId: string, channelId: string): boolean {
  return isHome(guildId) && channelId === layout?.listen;
}

/**
 * events/interaction-create.ts: a button or menu in the home server from a
 * member who isn't a bot owner and lacks Manage Server. The player there is
 * listen-only for them; songs come from links pasted in the channel's chat.
 */
export function listenOnly(guildId: string | null, userId: string, perms: Readonly<PermissionsBitField> | null): boolean {
  if (!guildId || !isHome(guildId) || config.ownerIds.includes(userId)) return false;
  return !perms?.has(PermissionFlagsBits.ManageGuild);
}

/** The home server's card: always in #requests (player-card.ts edits it in place there). */
function cardChannel(guildId: string): string | null {
  return isHome(guildId) ? layout!.requests ?? layout!.listen : null;
}

/** Bot owners, Manage Server and the Support Team: no request cooldown. */
function isTeam(member: GuildMember): boolean {
  if (config.ownerIds.includes(member.id) || member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
  return !!layout?.staffRole && member.roles.cache.has(layout.staffRole);
}

// ── Song requests (POST /home/request from the Support bot) ──

/** retryAfter: seconds until the member may ask again (only with `cooldown`). */
export type RequestReply = { ok: true; title: string; author: string; position: number; uri?: string } | { ok: false; error: RequestError; retryAfter?: number };

/** The request is still waiting or playing in this session. */
const live = (state: GuildState, track: QueueTrack) => state.current === track || state.queue.includes(track);

/** Member requests still waiting (the one playing doesn't count); finished ones are forgotten. */
function waitingRequests(state: GuildState): number {
  let waiting = 0;
  for (const [userId, track] of requests) {
    if (!live(state, track)) requests.delete(userId);
    else if (state.queue.includes(track)) waiting++;
  }
  return waiting;
}

/** `work`'s result, or null once `ms` have passed (the work runs on; its result is ignored). */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>(done => { timer = setTimeout(done, ms, null); });
  work.catch(() => {}); // a failure after the deadline has nobody to tell
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The searches and lookups that can fail for reasons of their own: what to tell the member. */
function lookupError(err: unknown): RequestError {
  if (err instanceof UserError) {
    if (err.key === 'common.music_server_down') return 'busy';
    if (err.key === 'search.spotify_error') return 'error';
    return 'not_found'; // unsupported, empty, unavailable or failed link
  }
  logError(err, { guildId: config.homeGuildId, during: 'home request' });
  return 'error';
}

/**
 * One song link from a member in the listening room. The Support bot only
 * checked the link's shape; every rule is decided here. It goes to the end of
 * the line (after the songs people asked for); nothing playing = it starts.
 */
export async function homeRequest(userId: unknown, url: unknown): Promise<RequestReply> {
  const fail = (error: RequestError): RequestReply => ({ ok: false, error });
  if (typeof userId !== 'string' || !ID.test(userId)) return fail('error');
  const guild = homeGuild();
  const state = guild ? peekState(guild.id) : undefined;
  if (!client || !guild || !layout || !state?.player || state.disconnecting || !onAir(guild.id)) return fail('not_home');
  if (state.parked) return fail('busy'); // NodeLink is away; the room waits for it
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member || member.voice.channelId !== layout.listen) return fail('not_listening');
  const link = requestLink(url);
  if (!link) return fail('bad_link');
  if (maintenanceBlocks(userId, guild.id)) return fail('busy');
  // A second paste while the first is still being looked up counts as having one.
  if (pending.has(userId)) return fail('has_request');
  const team = isTeam(member);
  const limits = () => requestCheck({
    hasRequest: requests.has(userId) && live(state, requests.get(userId)!),
    queued: waitingRequests(state),
    cooldownMs: team ? 0 : cooldownLeft(lastRequestAt.get(userId), Date.now())
  });
  const refuse = (error: RequestError): RequestReply => error === 'cooldown'
    ? { ok: false, error, retryAfter: Math.ceil(cooldownLeft(lastRequestAt.get(userId), Date.now()) / 1000) }
    : fail(error);
  const early = limits();
  if (early) return refuse(early);

  pending.add(userId);
  try {
    const node = pickNode(client);
    if (!node) return fail('busy');
    let tracks: Track[] | null;
    try {
      // The /play path: a Spotify track becomes its YouTube match, other links load as they are.
      tracks = await withDeadline(search(q => node.rest.resolve(q), link, 1, guild.id).then(r => r.tracks), REQUEST_LOOKUP_MS);
    } catch (err) {
      return fail(lookupError(err));
    }
    // Too slow: the answer goes out now and the late result is dropped, never queued.
    if (!tracks) return fail('busy');
    const bad = trackCheck(tracks);
    if (bad) return fail(bad);
    // The lookup took a while: the bot may have left, the member too, or the line filled up.
    if (peekState(guild.id) !== state || !state.player || state.disconnecting || !onAir(guild.id)) return fail('not_home');
    if (state.parked) return fail('busy'); // NodeLink dropped during the lookup: nothing could start it
    if (guild.voiceStates.cache.get(userId)?.channelId !== layout?.listen) return fail('not_listening');
    const late = limits();
    if (late) return refuse(late);

    const track: QueueTrack = { ...tracks[0]!, requesterId: userId, requesterTag: member.user.username };
    const slot = requestSlot(state.queue);
    state.queue.splice(slot, 0, track);
    requests.set(userId, track);
    lastRequestAt.set(userId, Date.now());
    // Forget cooldowns that ran out, so the map stays small.
    for (const [user, at] of lastRequestAt) if (!cooldownLeft(at, Date.now())) lastRequestAt.delete(user);
    console.log(`[HOME] request from ${userId}: "${track.info.title}" (#${slot + 1} in line)`);
    clearBreaker(state); // a member asked for a song: a stop after failed songs ends here
    if (state.current) {
      void syncNextTrack(guild.id); // it may be the next song now: re-send NodeLink's preload
      void upsertController(guild.id, state); // not awaited: the member's answer doesn't wait on Discord
    } else if (!isAdvancing(guild.id)) {
      // Queued already: a failed start is logged, the member still hears "added".
      playNext(guild.id).catch(err => console.warn(`[HOME] request start failed: ${errMsg(err)}`));
    } // else a playNext is still starting: it finds the queue filled and plays this
    return { ok: true, title: track.info.title, author: track.info.author, position: slot + 1, uri: track.info.uri };
  } finally {
    pending.delete(userId);
  }
}

// ── Like and vote-skip (the card's home buttons) ─────────────

export const LIKES_KEEP_MS = 7 * 24 * 60 * 60_000;
const LIKES_MAX = 1000;
export const VOTE_COOLDOWN_MS = 3000;   // a member's presses on either button
const VOTE_REDRAW_MS = 3000;            // the card redraws at most this often for votes
const LIKES_SAVE_MS = 15_000;           // the likes are written at most this often
const SKIP_SETTLE_MS = 20_000;          // a skip that took this long didn't work: voting opens again

/** More than half of the room. */
export const votesNeeded = (listeners: number) => Math.floor(listeners / 2) + 1;

interface SongVotes { seq: number; likes: Set<string>; skips: Set<string>; skippedAt: number }
// By trackSeq: the next song, or a looped one coming round again, starts clean.
let songVotes: SongVotes | null = null;
const lastPress = new Map<string, number>();
let redraw: NodeJS.Timeout | null = null;
let likes: ConfigMap['homeLikes'] | null = null;
let likesTimer: NodeJS.Timeout | null = null;

function votesOf(seq: number): SongVotes {
  if (songVotes?.seq !== seq) songVotes = { seq, likes: new Set(), skips: new Set(), skippedAt: 0 };
  return songVotes;
}

/** False while the member's last press is under 3 s old. */
export function mayPress(last: number | undefined, now: number): boolean {
  return last === undefined || now - last >= VOTE_COOLDOWN_MS;
}

/** Votes redraw the card once per 3 s, however many there are: the picture is expensive. */
function redrawSoon(guildId: string): void {
  if (redraw) return;
  redraw = setTimeout(() => {
    redraw = null;
    const state = peekState(guildId);
    if (state && onAir(guildId)) void upsertController(guildId, state);
  }, VOTE_REDRAW_MS);
  redraw.unref?.();
}

const likesNow = () => (likes ??= getConfig('homeLikes') ?? []);

function saveLikesSoon(): void {
  if (likesTimer) return;
  likesTimer = setTimeout(() => {
    likesTimer = null;
    setConfig('homeLikes', likesNow());
  }, LIKES_SAVE_MS);
  likesTimer.unref?.();
}

function listenerIds(): Set<string> {
  return new Set(listenChannel()?.members.filter(m => !m.user.bot).map(m => m.id) ?? []);
}

/** What the card's two buttons show; null = not the room, or nothing playing. */
function roomButtons(guildId: string): { seq: number; likes: number; skips: number; needed: number } | null {
  const state = onAir(guildId) ? peekState(guildId) : undefined;
  if (!state?.current) return null;
  const listeners = listenerIds();
  const votes = votesOf(state.trackSeq);
  return { seq: state.trackSeq, likes: votes.likes.size, skips: [...votes.skips].filter(id => listeners.has(id)).length, needed: votesNeeded(listeners.size) };
}

export type VoteResult =
  | { result: 'not_listening' | 'nothing' | 'liked' | 'unliked' | 'skipped' | 'maintenance' | 'over' | 'slow' }
  | { result: 'voted' | 'unvoted'; skips: number; needed: number };

/** A press on like or vote-skip from anyone in the room. */
export async function homeVote(guildId: string, userId: string, kind: 'like' | 'skip', seq: number): Promise<VoteResult> {
  const state = isHome(guildId) ? peekState(guildId) : undefined;
  const track = state?.current;
  if (!state || !track || !onAir(guildId)) return { result: 'nothing' };
  const pressedAt = Date.now();
  if (!mayPress(lastPress.get(userId), pressedAt)) return { result: 'slow' };
  if (lastPress.size > 500) for (const [id, at] of lastPress) if (mayPress(at, pressedAt)) lastPress.delete(id);
  lastPress.set(userId, pressedAt);
  if (maintenanceBlocks(userId, guildId)) return { result: 'maintenance' };
  if (seq !== state.trackSeq) return { result: 'over' }; // a press on the last song's card
  const listeners = listenerIds();
  if (!listeners.has(userId)) return { result: 'not_listening' };
  const votes = votesOf(seq);

  if (kind === 'like') {
    const { title, uri } = track.info;
    const liked = !votes.likes.has(userId);
    if (liked) votes.likes.add(userId); else votes.likes.delete(userId);
    if (uri) {
      const now = Date.now();
      const saved = likesNow().filter(l => now - l.at < LIKES_KEEP_MS && !(l.uri === uri && l.userId === userId));
      if (liked) saved.push({ uri, title: title.slice(0, 200), userId, at: now });
      likes = saved.slice(-LIKES_MAX);
      saveLikesSoon();
    }
    redrawSoon(guildId);
    return { result: liked ? 'liked' : 'unliked' };
  }

  if (pressedAt - votes.skippedAt < SKIP_SETTLE_MS) return { result: 'skipped' }; // a click while the skip is under way
  const voted = !votes.skips.has(userId);
  if (voted) votes.skips.add(userId); else votes.skips.delete(userId);
  // Only votes of people still in the room count.
  const skips = [...votes.skips].filter(id => listeners.has(id)).length;
  const needed = votesNeeded(listeners.size);
  if (skips >= needed) {
    votes.skippedAt = pressedAt;
    try {
      await stopTrack(guildId); // the 'stopped' end event advances and redraws the card
    } catch (err) {
      votes.skippedAt = 0;
      throw err;
    }
    console.log(`[HOME] skipped by vote (${skips}/${needed})`);
    return { result: 'skipped' };
  }
  redrawSoon(guildId);
  return { result: voted ? 'voted' : 'unvoted', skips, needed };
}

/** GET /home/room for the Support bot: is music playing, and the week's likes. */
export function homeRoom() {
  const guild = homeGuild();
  const state = guild ? peekState(guild.id) : undefined;
  const now = Date.now();
  return {
    playing: !!guild && !!state?.current && !state.paused && onAir(guild.id),
    likes: likesNow().filter(l => now - l.at < LIKES_KEEP_MS)
  };
}

// ── Start ───────────────────────────────────────────────────

/**
 * After the restart resume (events/ready.ts): reads the layout, fills in the
 * hooks and joins the 24/7 channel when the bot isn't in voice there. Then
 * every 5 minutes: read the layout again and check. Does nothing without a home server.
 */
export async function startHome(c: Client): Promise<void> {
  if (!config.homeGuildId || started) return;
  client = c;
  await loadLayout();
  started = true;
  // events/ready.ts kept the home server's card for the 24/7 channel; with no layout it's an old one.
  if (!layout) await removeController(config.homeGuildId, c);
  // Only requested songs: autoplay and the radio host stay off in the room, whatever the server's saved settings say.
  setLiveOverride(guildId => onAir(guildId) ? { autoplay: false, radio: false } : null);
  setHomeCard(cardChannel);
  setHomeRoom(roomButtons);
  Object.assign(homeHooks, {
    playFailed,
    joined,
    onAir,
    idle,
    songStarted: (guildId: string) => { if (onAir(guildId)) scheduleStatus(guildId); },
    voiceStatus: statusHook,
    left
  });
  const check = (why: string) => {
    if (leaveStray()) return; // left() then brings the bot to the 24/7 channel
    if (!rejoinTimer) goToListen(why).catch(err => console.warn(`[HOME] 24/7 join failed: ${errMsg(err)}`));
  };
  setInterval(() => {
    loadLayout().then(() => check('check')).catch(err => console.warn(`[HOME] check failed: ${errMsg(err)}`));
  }, LAYOUT_REFRESH_MS).unref();
  check('startup');
}
