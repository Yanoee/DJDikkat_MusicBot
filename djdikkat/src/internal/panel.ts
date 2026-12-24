/************************************************************
 * DJ DIKKAT - Music Bot
 * Panel API
 * Localhost routes for the website's server panel (/panel/*),
 * authenticated with WEB_BOT_PANEL_SECRET. Every action carries
 * the acting Discord user and re-checks their LIVE panel level
 * (Manage Server / Administrator, or a role / person on the
 * server's Panel access list) — the website's session is never
 * trusted on its own.
 * Author: Yanoee
 ************************************************************/
import { ChannelType, GatewayIntentBits, PermissionFlagsBits } from 'discord.js';
import type { Client, Guild, GuildBasedChannel, GuildMember } from 'discord.js';
import { LoadType } from 'shoukaku';
import type { Track } from 'shoukaku';
import { getState, peekState, getActiveVoiceCount, enqueueRequested, livePositionMs } from '../music/state.ts';
import type { GuildState } from '../music/state.ts';
import {
  pickNode, ensurePlayer, playNext, togglePause, toggleLoopMode, stopTrack, stopPlayback, clearQueue, resolveLinks, filterCooldown, setFilter, updateAutoplay,
  refreshAutoplay, seekTrack, setKaraokeVocalRemover, playKaraokeTrackSafely, restoreKaraokeSavedQueue
} from '../music/player.ts';
import { filterSpeed, isFilter } from '../music/filters.ts';
import { fold, normalizeLink, playlistLink, search, suggest, tracksOf } from '../music/search.ts';
import type { SuggestSource } from '../music/search.ts';
import { getGuildMemory, setGuildSettings } from '../services/memory.ts';
import { totalPlays } from '../services/stats.ts';
import { publicStats, startGlobalStats } from '../services/global-stats.ts';
import { setGuildLocale } from '../services/locale.ts';
import { getMaintenance, maintenanceBlocks } from '../services/config-store.ts';
import { guildLocale } from '../services/locale.ts';
import { PANEL_RANK, TEXT_TYPES, VOICE_TYPES, getPermissions, isManager, panelLevel, sanitizePanel, sanitizePermissions, savePermissions } from '../services/access.ts';
import type { PanelGrant, PanelLevel } from '../services/access.ts';
import { giveRole, sendAccessRemoved, sendPanelInvite, takeRole } from '../services/panel-invite.ts';
import { getWelcome, renderCard, sanitizeWelcome, saveWelcome, sendGreeting, welcomeProblem } from '../services/greeting.ts';
import {
  AUTOPLAY_BATCHES, AUTOPLAY_MAX_LENGTHS, AUTOPLAY_NO_REPEAT, AUTOPLAY_STOP_AFTER, AUTOPLAY_STYLES, CROSSFADE_MAX_S,
  featureNeeds, getFeatures, getRadio, getTransitions, isJingleUrl, saveFeatures
} from '../services/features.ts';
import type { Autoplay, Radio, Transitions } from '../services/features.ts';
import { setTransitions, syncNextTrack } from '../music/transitions.ts';
import { setRadio, testRadio } from '../music/radio.ts';
import { noteRejected } from '../music/autoplay.ts';
import { t } from '../i18n/index.ts';
import { buildSetupCard } from '../ui/setup-card.ts';
import { upsertController } from '../ui/player-card.ts';
import { addLikedSong, isTrackLikedCached, warmLikedCache } from '../services/playlists.ts';
import { fetchLyrics, peekOrWarmLyrics } from '../music/lyrics.ts';
import { evaluateKaraokeEligibility } from '../music/karaoke-eligibility.ts';
import { KARAOKE_CATEGORIES, isValidKaraokeCategory, pickSmartKaraokeCandidates, browseKaraokeCatalog, findKaraokeSongById, rememberKaraokePick } from '../music/karaoke-catalog.ts';
import type { KaraokeCategory } from '../music/karaoke-catalog.ts';
import {
  assignStageSpotlight, clearStageRoom, getRoomStrictKaraoke, getStageRoomSnapshot, isStageEmote,
  leaveStageMic, recordStageEmote, removeStagePlayer, requestStageMic,
  setRoomLyricsOffset, syncRoomEventConfig, upsertStagePlayer,
  orderStageDrink,
  BAR_MENU
} from '../music/stage-hub.ts';
import { createOrUpdateStageVoiceChannel, deleteStageVoiceChannel, postOrUpdateStageInviteCard } from '../ui/stage-invite-card.ts';
import { query as dbQuery, background as dbBackground } from '../services/db.ts';
import { getActiveVoters } from '../services/votes.ts';
import { isFestive } from '../ui/festive.ts';
import { stageToken, stageUrl } from '../lib/stage-token.ts';
import { config } from '../config.ts';
import { getV8Settings, saveV8Settings } from '../services/v8-settings.ts';
import { findCuratedStation, getCuratedStations, searchRadioStations, setStationHealth } from '../music/stations.ts';
import { setupRequestChannel } from '../music/request-channel.ts';
import { renderNowPlaying } from '../ui/np-image.ts';
import { UserError, logError } from '../lib/errors.ts';
import { isLocale, toLocale } from '../i18n/index.ts';
import type { MessageKey } from '../i18n/index.ts';
import type { QueueTrack } from '../lib/types.ts';

type Body = Record<string, unknown>;
type Reply = [status: number, data: unknown];

const MAX_QUEUE = 25;
const MEMBER_LIST = 1000;   // members shown in the Panel access picker; bigger servers search by name
const IMPORT_MAX = 200;      // a playlist's size limit on the website
const str = (v: unknown, max = 300) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const int = (v: unknown) => typeof v === 'number' && Number.isInteger(v) ? v : -1;
/** #rrggbb (lower case), null to reset, undefined if it's neither. */
const cardAccent = (v: unknown) => v === null ? null : typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined;

/** UserError keys → language-neutral codes the website translates. */
const ERROR_CODES: Partial<Record<MessageKey, string>> = {
  'voice.join_first': 'not_in_voice',
  'voice.join_mine': 'not_in_voice',
  'voice.busy_elsewhere': 'busy_elsewhere',
  'common.music_server_down': 'bot_offline',
  'voice.leaving': 'voice_leaving'
};


function loopMode(state: GuildState): 'off' | 'track' | 'queue' {
  return state.loopCurrent ? 'track' : state.loopQueue ? 'queue' : 'off';
}

const trackView = (track: QueueTrack) => ({
  title: track.info.title,
  author: track.info.author,
  uri: track.info.uri ?? null,
  artwork: track.info.artworkUrl ?? null,
  lengthMs: track.info.isStream ? 0 : track.info.length,
  requester: track.requesterTag,
  autoplay: !!track.autoplay,
  autoplayFrom: track.autoplay ? track.autoplayFrom ?? null : null // "Autoplay · like {title}"
});

/** Maintenance blocks every web action, like it blocks commands (owners and the test server pass).
 *  `message` is the admin's custom text only; the website has its own translated default. */
function maintenanceFor(userId: string, guildId: string) {
  return maintenanceBlocks(userId, guildId) ? { message: getMaintenance().message || null } : null;
}

// What the bot needs in a channel, as codes the website translates.
const TEXT_NEEDS = [[PermissionFlagsBits.ViewChannel, 'view'], [PermissionFlagsBits.SendMessages, 'send'], [PermissionFlagsBits.EmbedLinks, 'embed']] as const;
const VOICE_NEEDS = [[PermissionFlagsBits.ViewChannel, 'view'], [PermissionFlagsBits.Connect, 'connect'], [PermissionFlagsBits.Speak, 'speak']] as const;

/** Roles, channels and saved settings for the panel's Permissions / Welcome / Stats pages. */
function metaView(client: Client, guild: Guild, viewerId: string) {
  const me = guild.members.me;
  const channels = (types: readonly number[], needs: typeof TEXT_NEEDS | typeof VOICE_NEEDS) =>
    [...guild.channels.cache.values()]
      .filter((c): c is Exclude<GuildBasedChannel, { isThread(): true }> & { rawPosition: number } => types.includes(c.type) && !c.isThread())
      .sort((a, b) => ((a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1)) || a.rawPosition - b.rawPosition)
      .map(c => ({
        id: c.id, name: c.name, category: c.parent?.name ?? null,
        missing: me ? needs.filter(([flag]) => !c.permissionsFor(me).has(flag)).map(([, code]) => code) : []
      }));
  return {
    name: guild.name,
    icon: guild.iconURL({ size: 128 }),
    memberCount: guild.memberCount,
    roles: guild.roles.cache.filter(r => r.id !== guild.id && !r.managed).sort((a, b) => b.position - a.position)
      .map(r => ({ id: r.id, name: r.name, color: r.color ? r.hexColor : null, assignable: r.editable })),
    systemChannelId: guild.systemChannelId,
    // Server-wide bot permissions the panel can ask the admin to grant ("Fix permissions").
    botPerms: {
      viewAuditLog: !!me?.permissions.has(PermissionFlagsBits.ViewAuditLog),
      attachFiles: !!me?.permissions.has(PermissionFlagsBits.AttachFiles),
      manageRoles: !!me?.permissions.has(PermissionFlagsBits.ManageRoles),
      manageGuild: !!me?.permissions.has(PermissionFlagsBits.ManageGuild),
      manageChannels: !!me?.permissions.has(PermissionFlagsBits.ManageChannels),
      moveMembers: !!me?.permissions.has(PermissionFlagsBits.MoveMembers),
      administrator: !!me?.permissions.has(PermissionFlagsBits.Administrator)
    },
    features: getFeatures(guild.id),
    featureNeeds: featureNeeds(guild),
    text: channels(TEXT_TYPES, TEXT_NEEDS),
    voice: channels(VOICE_TYPES, VOICE_NEEDS),
    categories: [...guild.channels.cache.values()]
      .filter((c): c is Exclude<GuildBasedChannel, { isThread(): true }> & { rawPosition: number } => c.type === ChannelType.GuildCategory && !c.isThread())
      .sort((a, b) => a.rawPosition - b.rawPosition)
      .map(c => ({
        id: c.id,
        name: c.name,
        canCreate: !me ? false : c.permissionsFor(me).has(PermissionFlagsBits.ManageChannels),
        hasVoice: [...guild.channels.cache.values()].some(ch => ch.parentId === c.id && VOICE_TYPES.includes(ch.type))
      })),
    maxBitrateKbps: Math.floor((guild.maximumBitrate || 64000) / 1000),
    membersIntent: client.options.intents.has(GatewayIntentBits.GuildMembers),
    locale: guildLocale(guild.id, guild),
    // The panel's language tiles: the /language choice (null = Auto) and what Auto gives here.
    localeChoice: getGuildMemory(guild.id).settings.locale ?? null,
    discordLocale: toLocale(guild.preferredLocale),
    permissions: getPermissions(guild.id),
    welcome: getWelcome(guild.id),
    cardAccent: getGuildMemory(guild.id).settings.cardAccent,
    maintenance: maintenanceFor(viewerId, guild.id)
  };
}

/**
 * The server's own jingle plays to everyone in voice long after it is set, so it is a DJ's call:
 * Manage Server, or one of the server's DJ roles (none set = Manage Server only). Mirrors
 * jingleDenial in commands/radio.ts.
 */
function mayChangeJingle(member: GuildMember): boolean {
  if (isManager(member)) return true;
  const { djRoles } = getPermissions(member.guild.id);
  return djRoles.some(id => member.roles.cache.has(id));
}

/** DJ transitions as the panel shows them (same shape as /transitions sets). */
const transitionsView = (tr: Transitions) => ({ enabled: tr.enabled, crossfadeS: tr.crossfadeS, leveling: tr.leveling });

function stateView(guild: Guild, viewerId = '') {
  const state = peekState(guild.id);
  const channel = state?.voiceChannelId ? guild.channels.cache.get(state.voiceChannelId) : undefined;
  return {
    inGuild: true,
    maintenance: maintenanceFor(viewerId, guild.id),
    // Maintenance is on but this viewer passes (owner or test server): the panel says so.
    maintenanceBypass: getMaintenance().enabled && !maintenanceBlocks(viewerId, guild.id),
    locale: getGuildMemory(guild.id).settings.locale,
    voiceChannel: channel?.isVoiceBased()
      ? { id: channel.id, name: channel.name, listeners: channel.members.filter(m => !m.user.bot).size }
      : null,
    current: state?.current ? { ...trackView(state.current), positionMs: livePositionMs(state) } : null,
    paused: state?.paused ?? false,
    loop: state ? loopMode(state) : 'off',
    filter: state?.filter ?? null,
    speed: filterSpeed(state?.filter ?? null),   // songs run faster / slower with some effects
    autoplay: getFeatures(guild.id).autoplay.enabled,
    autoplaySettings: getFeatures(guild.id).autoplay,  // same shape /autoplay sets; saved values (not the home 24/7 channel's live ones)
    autoplayStopped: state?.autoplayStopped ?? false,  // "stop after N" ended it; a person's song restarts it
    transitions: transitionsView(getTransitions(guild.id)),
    radio: getFeatures(guild.id).radio,   // the radio host, same shape /radio sets; saved values
    queue: (state?.queue ?? []).map(trackView),
    lastPlayed: state?.lastPlayed ?? null
  };
}

export function buildPanelRoutes(client: Client<true>) {
  // The public /stats snapshot: built in the background from here on (once per process).
  startGlobalStats(client);

  // Short 15 s TTL cache so rapid web-panel clicks do not force a live Discord REST round-trip every time.
  const ACTOR_TTL_MS = 15_000;
  const ACTOR_CACHE_MAX = 500;
  const actorCache = new Map<string, { at: number; member: GuildMember }>();
  const stageMemberCache = new Map<string, { at: number; member: GuildMember | null }>();
  const stageMemberInflight = new Map<string, Promise<GuildMember | null>>();
  async function fetchStageMember(guild: Guild, userId: string): Promise<GuildMember | null> {
    const key = `${guild.id}:${userId}`;
    const now = Date.now();
    const hit = stageMemberCache.get(key);
    if (hit && now - hit.at < 60_000) return hit.member;
    const cached = guild.members.cache.get(userId);
    if (cached) {
      stageMemberCache.set(key, { at: now, member: cached });
      return cached;
    }
    const existing = stageMemberInflight.get(key);
    if (existing) return existing;
    const p = guild.members.fetch({ user: userId, force: true })
      .catch(() => null)
      .then(m => {
        if (stageMemberCache.size > 4000) stageMemberCache.clear();
        stageMemberCache.set(key, { at: Date.now(), member: m });
        stageMemberInflight.delete(key);
        return m;
      });
    stageMemberInflight.set(key, p);
    return p;
  }
  function invalidateActorGuild(guildId: string): void {
    const prefix = `${guildId}:`;
    for (const k of actorCache.keys()) if (k.startsWith(prefix)) actorCache.delete(k);
  }

  /** The acting member and their panel level, if it's at least `need` right now. */
  async function actor(guild: Guild, body: Body, need: PanelLevel): Promise<{ member: GuildMember; level: PanelLevel } | null> {
    const userId = str(body.userId, 20);
    if (!/^\d{17,20}$/.test(userId)) return null;
    const key = `${guild.id}:${userId}`;
    const now = Date.now();
    const hit = actorCache.get(key);
    let member: GuildMember | null;
    if (hit && now - hit.at < ACTOR_TTL_MS) {
      member = hit.member;
    } else {
      member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
      if (member) {
        actorCache.delete(key);
        actorCache.set(key, { at: now, member });
        if (actorCache.size > ACTOR_CACHE_MAX) actorCache.delete(actorCache.keys().next().value!);
      } else {
        actorCache.delete(key);
      }
    }
    const level = member ? panelLevel(member) : null;
    return member && level && PANEL_RANK[level] >= PANEL_RANK[need] ? { member, level } : null;
  }

  /** Player for a web action that needs one: the existing one, else join the actor's voice channel. */
  async function playerFor(guild: Guild, member: GuildMember, state: GuildState): Promise<void> {
    if (state.player) return;
    await ensurePlayer({ guildId: guild.id, guild, user: member.user, client });
    state.textChannelId ??= getGuildMemory(guild.id).settings.defaultTextChannelId;
  }

  async function enqueue(guild: Guild, member: GuildMember, state: GuildState, tracks: Track[]): Promise<number> {
    // The search took a moment: the bot may have left (or be leaving) voice since, and a new state replaced this one.
    if (peekState(guild.id) !== state || state.disconnecting) throw new UserError('voice.leaving');
    const room = MAX_QUEUE - state.queue.length;
    const added = tracks.slice(0, Math.max(0, room));
    enqueueRequested(state, added.map((t): QueueTrack => ({ ...t, requesterId: member.id, requesterTag: member.user.tag })));
    if (state.current) {
      void syncNextTrack(guild.id); // it goes in ahead of queued autoplay songs: the preloaded next song may have changed
      await upsertController(guild.id, state);
    } else if (added.length) await playNext(guild.id);
    return added.length;
  }

  async function act(guild: Guild, member: GuildMember, level: PanelLevel, body: Body): Promise<Reply> {
    const action = str(body.action, 20);
    const state = getState(guild.id);
    state.webActor = { name: member.displayName, at: Date.now() };
    const done = (extra: object = {}): Reply => [200, { ok: true, ...extra, state: stateView(guild, member.id) }];

    switch (action) {
      case 'pause':
      case 'resume': {
        if (!state.current) return [409, { error: 'nothing_playing' }];
        if (state.paused !== (action === 'pause')) await togglePause(guild.id);
        return done();
      }
      case 'skip':
        if (!state.current) return [409, { error: 'nothing_playing' }];
        await stopTrack(guild.id);
        return done();
      case 'station': {
        const rawUrl = str(body.url, 400);
        const name = str(body.name, 80) || 'Live Radio';
        const picked = findCuratedStation(rawUrl) ?? (/^https:\/\//i.test(rawUrl) ? { id: 'custom', name, genre: 'Live Radio', country: 'INT', url: rawUrl, logo: '', online: true } : null);
        if (!picked) return [400, { error: 'invalid' }];
        await playerFor(guild, member, state);
        const node = pickNode(client);
        if (!node) return [503, { error: 'bot_offline' }];
        const res = await node.rest.resolve(picked.url).catch(() => undefined);
        const tr = tracksOf(res)[0];
        if (!tr) {
          setStationHealth(picked.url, false);
          return [422, { error: 'station_unavailable' }];
        }
        setStationHealth(picked.url, true);
        const art = picked.logo ? (picked.logo.startsWith('http') ? picked.logo : `${config.publicUrl}${picked.logo}`) : tr.info.artworkUrl;
        const named: QueueTrack = {
          ...tr,
          info: { ...tr.info, title: picked.name, author: `${picked.genre} · ${picked.country}`, artworkUrl: art, isStream: true },
          requesterId: member.id,
          requesterTag: member.user.tag
        };
        // Live radio tunes in immediately at the front of the queue
        if (peekState(guild.id) !== state || state.disconnecting) throw new UserError('voice.leaving');
        state.queue.unshift(named);
        if (state.current) await stopTrack(guild.id);
        else await playNext(guild.id);
        return done({ station: picked.name });
      }
      case 'like': {
        if (!state.current) return [409, { error: 'nothing_playing' }];
        const { result, playlistId } = await addLikedSong(guild.id, member.id, state.current);
        if (result === 'added') void upsertController(guild.id, state);
        return done({ result, playlistId, liked: result === 'added' || result === 'duplicate' });
      }
      case 'stop':
        await stopPlayback(guild.id);
        return done();
      case 'clear':
        await clearQueue(guild.id);
        return done();
      case 'autoplay_refresh': { // "New picks": the queued autoplay songs swapped for new ones (one at a time, 20 s apart)
        const result = await refreshAutoplay(guild.id);
        if (result.ok) return done({ removed: result.removed, added: result.added });
        switch (result.reason) {
          case 'off': return [409, { error: 'autoplay_off' }];
          case 'busy': return [429, { error: 'rate_limited', retryAfter: 2 }];
          case 'cooldown': return [429, { error: 'rate_limited', retryAfter: result.retryAfter ?? 1 }];
          case 'nothing': return [409, { error: 'nothing_to_refresh' }];
          default: return [502, { error: 'autoplay_failed' }];
        }
      }
      case 'loop':
        if (!state.current) return [409, { error: 'nothing_playing' }];
        await toggleLoopMode(guild.id);
        return done();
      case 'seek': {
        const cur = state.current;
        if (!cur || !state.player) return [409, { error: 'nothing_playing' }];
        if (cur.info.isStream || !cur.info.isSeekable) return [400, { error: 'invalid' }];
        const ms = int(body.position);
        if (ms < 0 || ms > cur.info.length) return [400, { error: 'invalid' }];
        await seekTrack(guild.id, ms);
        return done();
      }
      case 'filter': {
        if (!state.player || !state.current) return [409, { error: 'nothing_playing' }];
        const name = body.filter === null || body.filter === 'off' ? null : isFilter(body.filter) ? body.filter : undefined;
        if (name === undefined) return [400, { error: 'invalid' }];
        const wait = filterCooldown(guild.id);
        if (wait) return [429, { error: 'rate_limited', retryAfter: wait }];
        await setFilter(guild.id, name);
        return done();
      }
      case 'autoplay': { // {on} (older panels) and/or any of the Autoplay fields; works while idle too
        const next: Partial<Autoplay> = {};
        for (const key of ['on', 'enabled'] as const) {
          const v = body[key];
          if (v === undefined) continue;
          // Both sent but disagreeing: refuse rather than guess which one wins.
          if (typeof v !== 'boolean' || (next.enabled !== undefined && next.enabled !== v)) return [400, { error: 'invalid' }];
          next.enabled = v;
        }
        if (body.sameLanguage !== undefined) {
          if (typeof body.sameLanguage !== 'boolean') return [400, { error: 'invalid' }];
          next.sameLanguage = body.sameLanguage;
        }
        // Each choice must be one of the lists in features.ts (numbers must be real JSON numbers).
        const choice = <T,>(list: readonly T[], v: unknown): T | undefined => list.find(x => x === v);
        if (body.stopAfter !== undefined) {
          const n = choice(AUTOPLAY_STOP_AFTER, body.stopAfter);
          if (n === undefined) return [400, { error: 'invalid' }];
          next.stopAfter = n;
        }
        if (body.batch !== undefined) {
          const n = choice(AUTOPLAY_BATCHES, body.batch);
          if (n === undefined) return [400, { error: 'invalid' }];
          next.batch = n;
        }
        if (body.style !== undefined) {
          const v = choice(AUTOPLAY_STYLES, body.style);
          if (v === undefined) return [400, { error: 'invalid' }];
          next.style = v;
        }
        if (body.maxLengthMin !== undefined) {
          const n = choice(AUTOPLAY_MAX_LENGTHS, body.maxLengthMin);
          if (n === undefined) return [400, { error: 'invalid' }];
          next.maxLengthMin = n;
        }
        if (body.noRepeatH !== undefined) {
          const n = choice(AUTOPLAY_NO_REPEAT, body.noRepeatH);
          if (n === undefined) return [400, { error: 'invalid' }];
          next.noRepeatH = n;
        }
        if (!Object.keys(next).length) return [400, { error: 'invalid' }];
        await updateAutoplay(guild.id, next);
        return done();
      }
      case 'transitions': { // any of {enabled, crossfadeS, leveling}; works while idle too
        const next: Partial<Transitions> = {};
        if (body.enabled !== undefined) {
          if (typeof body.enabled !== 'boolean') return [400, { error: 'invalid' }];
          next.enabled = body.enabled;
        }
        if (body.crossfadeS !== undefined) {
          const s = int(body.crossfadeS);
          if (s < 0 || s > CROSSFADE_MAX_S) return [400, { error: 'invalid' }];
          next.crossfadeS = s;
        }
        if (body.leveling !== undefined) {
          if (typeof body.leveling !== 'boolean') return [400, { error: 'invalid' }];
          next.leveling = body.leveling;
        }
        if (!Object.keys(next).length) return [400, { error: 'invalid' }];
        // Locked while transitions are off, like the panel and /transitions (unless this turns them on).
        if ((next.crossfadeS !== undefined || next.leveling !== undefined) && !(next.enabled ?? getTransitions(guild.id).enabled)) {
          return [409, { error: 'transitions_off' }];
        }
        await setTransitions(guild.id, next);
        return done();
      }
      case 'radio': { // any subset of the Radio fields; works while idle too
        const next: Partial<Radio> = {};
        for (const key of ['enabled', 'trivia', 'names', 'jingles'] as const) {
          const v = body[key];
          if (v === undefined) continue;
          if (typeof v !== 'boolean') return [400, { error: 'invalid' }];
          next[key] = v;
        }
        if (body.every !== undefined) {
          const n = int(body.every);
          if (n !== 0 && n !== 1 && n !== 3 && n !== 5) return [400, { error: 'invalid' }];
          next.every = n;
        }
        if (body.volume !== undefined) {
          const v = body.volume;
          if (v !== 'quiet' && v !== 'normal' && v !== 'loud') return [400, { error: 'invalid' }];
          next.volume = v;
        }
        if (body.jingleUrl !== undefined) {
          const url = body.jingleUrl;
          // null = back to the stock jingles; a link must pass the same host / length check as /radio jingle.
          if (url !== null && !isJingleUrl(url)) return [400, { error: 'invalid' }];
          // Same rule as /radio jingle (decision 7): below panel level 1 it needs Manage Server or one of the DJ roles.
          if (PANEL_RANK[level] < PANEL_RANK.full && !mayChangeJingle(member)) return [403, { error: 'forbidden' }];
          next.jingleUrl = url;
        }
        if (!Object.keys(next).length) return [400, { error: 'invalid' }];
        // Locked while the radio is off, like the panel and /radio (unless this turns it on).
        if (Object.keys(next).some(k => k !== 'enabled') && !(next.enabled ?? getRadio(guild.id).enabled)) {
          return [409, { error: 'radio_off' }];
        }
        await setRadio(guild.id, next);
        return done();
      }
      case 'radio_test': { // say a sample line over the current song now
        if (!getRadio(guild.id).enabled) return [409, { error: 'radio_off' }];
        const result = await testRadio(guild.id);
        if (result === 'not_playing') return [409, { error: 'nothing_playing' }];
        if (result === 'failed') return [502, { error: 'radio_failed' }];
        return done();
      }
      case 'shuffle': {
        const q = state.queue;
        for (let i = q.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [q[i], q[j]] = [q[j]!, q[i]!];
        }
        void syncNextTrack(guild.id); // the next song may have changed: re-send NodeLink's preload now
        await upsertController(guild.id, state);
        return done();
      }
      case 'remove': {
        const pos = int(body.position);
        if (pos < 0 || pos >= state.queue.length) return [400, { error: 'invalid' }];
        const [removed] = state.queue.splice(pos, 1);
        if (removed?.autoplay) noteRejected(guild.id, removed); // taking an autoplay pick out = "not like this"
        void syncNextTrack(guild.id); // the next song may have changed: re-send NodeLink's preload now
        await upsertController(guild.id, state);
        return done();
      }
      case 'move': {
        const from = int(body.from);
        const to = int(body.to);
        if (from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length) return [400, { error: 'invalid' }];
        const [track] = state.queue.splice(from, 1);
        state.queue.splice(to, 0, track!);
        void syncNextTrack(guild.id); // the next song may have changed: re-send NodeLink's preload now
        await upsertController(guild.id, state);
        return done();
      }
      case 'bulk': { // ticked rows from the panel, one card update: removed, or moved to the top in queue order
        const picked = new Set(Array.isArray(body.positions) ? body.positions.map(int) : []);
        if ((body.op !== 'remove' && body.op !== 'top') || !picked.size || [...picked].some(p => p < 0 || p >= state.queue.length)) return [400, { error: 'invalid' }];
        const chosen = state.queue.filter((_, i) => picked.has(i));
        const rest = state.queue.filter((_, i) => !picked.has(i));
        if (body.op === 'remove') for (const tr of chosen) if (tr.autoplay) noteRejected(guild.id, tr); // like a single remove
        state.queue.splice(0, state.queue.length, ...(body.op === 'top' ? [...chosen, ...rest] : rest));
        void syncNextTrack(guild.id); // the next song may have changed: re-send NodeLink's preload now
        await upsertController(guild.id, state);
        return done({ count: picked.size });
      }
      case 'jump': { // play this queued track now: to the front, then skip like the Skip button
        const pos = int(body.position);
        if (pos < 0 || pos >= state.queue.length) return [400, { error: 'invalid' }];
        const [track] = state.queue.splice(pos, 1);
        state.queue.unshift(track!);
        if (state.current) await stopTrack(guild.id, { jump: true });
        else await playNext(guild.id);
        return done();
      }
      case 'add': {
        const query = str(body.query, 300);
        if (query.length < 2) return [400, { error: 'invalid' }];
        if (state.queue.length >= MAX_QUEUE) return [409, { error: 'queue_full' }];
        await playerFor(guild, member, state);
        const node = pickNode(client);
        if (!node) return [503, { error: 'bot_offline' }];
        const { tracks } = await search(id => node.rest.resolve(id), query, MAX_QUEUE - state.queue.length, guild.id);
        if (!tracks.length) return [404, { error: 'no_results' }];
        if (getRoomStrictKaraoke(guild.id)) {
          const first = tracks[0]!;
          const lyr = first.info.isStream ? null : await fetchLyrics(first.info.title, first.info.author ?? '', first.info.length);
          const verdict = evaluateKaraokeEligibility(
            { title: first.info.title, author: first.info.author ?? '', length: first.info.length, isStream: first.info.isStream, sourceName: first.info.sourceName },
            lyr
          );
          if (!verdict.eligible) {
            return [422, { error: 'not_for_karaoke', reason: verdict.reason, title: first.info.title }];
          }
          return done({ added: await enqueue(guild, member, state, [first]) });
        }
        return done({ added: await enqueue(guild, member, state, tracks) });
      }
      case 'playlist':
      case 'requeue': {
        const items = Array.isArray(body.uris) ? body.uris.map(u => str(u, 1024)).filter(u => /^https?:\/\//.test(u)) : [];
        if (!items.length) return [400, { error: 'invalid' }];
        if (state.queue.length >= MAX_QUEUE) return [409, { error: 'queue_full' }];
        await playerFor(guild, member, state);
        const tracks = await resolveLinks(client, items.slice(0, MAX_QUEUE - state.queue.length));
        if (!tracks.length) return [404, { error: 'no_results' }];
        return done({ added: await enqueue(guild, member, state, tracks) });
      }
      case 'locale': {
        const locale = str(body.locale, 5);
        setGuildLocale(guild.id, isLocale(locale) ? locale : null);
        if (state.current || state.player) await upsertController(guild.id, state);
        return done();
      }
    }
    return [400, { error: 'invalid' }];
  }

  /** Settings from the Permissions and Welcome pages (panel level 1 or admin; not blocked by maintenance). */
  async function configure(guild: Guild, member: GuildMember, level: PanelLevel, body: Body): Promise<Reply> {
    switch (str(body.op, 20)) {
      case 'permissions': {
        const perms = sanitizePermissions(guild, body.data);
        const invites: { id: string; name: string; ok: boolean | null; role: boolean | null }[] = [];
        let removed: PanelGrant[] = [];
        // The Panel access list is Manage Server only, so level 1 can't hand out access.
        if (level === 'admin') {
          const before = new Map(perms.panel.filter(g => g.type === 'user').map(g => [g.id, g]));
          const rawPanel = (body.data as Body | undefined)?.panel;
          perms.panel = await sanitizePanel(guild, rawPanel);
          // New people: the optional Discord role, then the invite DM (admins already have access).
          // People already listed keep their invite status and the role the panel gave them.
          // ponytail: roles and invites go out one by one inside the save request; fine for a few at a time.
          for (const g of perms.panel) {
            if (g.type !== 'user') continue;
            const prev = before.get(g.id);
            if (prev) { Object.assign(g, { invite: prev.invite, role: prev.role }); continue; }
            const asked = (Array.isArray(rawPanel) ? rawPanel as (Body | null)[] : []).find(r => r?.type === 'user' && r.id === g.id)?.giveRole;
            const roleOk = typeof asked === 'string' ? await giveRole(guild, member, g.id, asked) : null;
            if (roleOk) g.role = asked as string;
            const target = await guild.members.fetch(g.id).catch(() => null);   // the member cache is capped: ask, don't peek
            const ok = target && panelLevel(target) === 'admin' ? null : await sendPanelInvite(guild, g.id, g.level, member.displayName);
            if (ok !== null) g.invite = ok ? 'sent' : 'failed';
            invites.push({ id: g.id, name: g.name ?? g.id, ok, role: roleOk });
          }
          const kept = new Set(perms.panel.map(g => g.id));
          removed = [...before.values()].filter(g => !kept.has(g.id));
        }
        savePermissions(guild.id, perms);
        invalidateActorGuild(guild.id);
        for (const g of removed) {
          if (g.role) await takeRole(guild, g.id, g.role);
          await sendAccessRemoved(guild, g.id);
        }
        return [200, { ok: true, permissions: getPermissions(guild.id), invites }];
      }
      case 'invite': { // "Send again" for one person on the Panel access list
        if (level !== 'admin') return [403, { error: 'forbidden' }];
        const perms = getPermissions(guild.id);
        const grant = perms.panel.find(g => g.type === 'user' && g.id === str(body.target, 20));
        if (!grant) return [404, { error: 'not_found' }];
        const ok = await sendPanelInvite(guild, grant.id, grant.level, member.displayName);
        grant.invite = ok ? 'sent' : 'failed';
        savePermissions(guild.id, perms);
        return [200, { ok, permissions: getPermissions(guild.id) }];
      }
      case 'welcome': {
        const welcome = sanitizeWelcome(guild, body.data);
        const problem = welcome.enabled ? welcomeProblem(welcome, guild) : null;
        if (problem) return [400, { error: problem }];
        saveWelcome(guild.id, welcome);
        return [200, { ok: true, welcome: getWelcome(guild.id) }];
      }
      case 'card': { // the player card's colour; null = back to the site blue
        const accent = cardAccent(body.accent);
        if (accent === undefined) return [400, { error: 'invalid' }];
        setGuildSettings(guild.id, { cardAccent: accent });
        const state = peekState(guild.id);
        if (state?.player) await upsertController(guild.id, state);
        return [200, { ok: true, cardAccent: accent }];
      }
      case 'card-preview': { // the card in that colour: the song playing now, else a sample
        const accent = cardAccent(body.accent);
        if (accent === undefined) return [400, { error: 'invalid' }];
        const locale = guildLocale(guild.id, guild);
        const info = peekState(guild.id)?.current?.info;
        const png = await renderNowPlaying({
          title: info?.title ?? 'Straight Outta Şanlıurfa', artist: info ? info.author : 'DJ Dikkat',
          artworkUrl: info ? info.artworkUrl ?? null : guild.client.user.displayAvatarURL({ extension: 'png', size: 256 }),
          positionMs: info ? peekState(guild.id)?.player?.position ?? 0 : 99000, lengthMs: info ? (info.isStream ? 0 : info.length) : 245000,
          paused: false, label: t(locale, 'card.img.playing'), liveLabel: t(locale, 'card.live'), source: info?.sourceName ?? 'Spotify',
          accent, locale
        });
        return [200, { image: `data:image/png;base64,${png.toString('base64')}` }];
      }
      case 'welcome-preview': { // the image card as the admin would see it, drawn for the admin
        const png = await renderCard(sanitizeWelcome(guild, body.data), member);
        return [200, { image: `data:image/png;base64,${png.toString('base64')}` }];
      }
      case 'features': {
        const { features, error } = await saveFeatures(guild, body.data, t(guildLocale(guild.id, guild), 'automod.blocked'), member);
        return [200, { ok: !error, error, features, featureNeeds: featureNeeds(guild) }];
      }
      case 'welcome-test': { // the editor's current (unsaved) message, as if the admin just joined
        const failed = await sendGreeting(sanitizeWelcome(guild, body.data), member);
        return failed ? [409, { error: failed }] : [200, { ok: true }];
      }
      case 'setup-post': {
        const channel = guild.channels.cache.get(str(body.channelId, 20));
        if (!channel || !TEXT_TYPES.includes(channel.type) || !channel.isSendable()) return [400, { error: 'welcome_channel' }];
        const sent = await channel.send(buildSetupCard(guild, guildLocale(guild.id, guild))).catch(() => null);
        return sent ? [200, { ok: true }] : [409, { error: 'cannot_send' }];
      }
    }
    return [400, { error: 'invalid' }];
  }

  return async (method: string, url: string, body: Body): Promise<Reply | null> => {
    const [path = '', query = ''] = url.split('?');
    if (method === 'GET' && path === '/panel/status') {
      return [200, { guilds: client.guilds.cache.size, active: getActiveVoiceCount(), played: totalPlays() }];
    }
    // The website's public Stats page: no user / server names or IDs in it. 503 until the first build.
    if (method === 'GET' && path === '/panel/public-stats') {
      const stats = publicStats(client);
      return stats ? [200, stats] : [503, { error: 'warming' }];
    }
    // Which of these guilds the bot is in (a user's manageable servers), plus the other
    // servers of the user where the Panel access list lets them in (login), with their level.
    if (method === 'POST' && path === '/panel/guilds') {
      const list = (v: unknown) => Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string').slice(0, 200) : [];
      const view = (g: Guild, level: PanelLevel) => {
        const state = peekState(g.id);
        return { id: g.id, name: g.name, icon: g.iconURL({ size: 64 }), playing: !!state?.current, track: state?.current?.info.title ?? null, level,
          // The bot language badge on the server cards; localeAuto = following the Discord server setting.
          locale: guildLocale(g.id, g), localeAuto: !isLocale(getGuildMemory(g.id).settings.locale) };
      };
      const guilds = list(body.ids).map(id => client.guilds.cache.get(id)).filter((g): g is Guild => !!g).map(g => view(g, 'admin'));
      const userId = str(body.userId, 20);
      if (/^\d{17,20}$/.test(userId)) {
        const grantedGuilds = list(body.granted)
          .map(id => client.guilds.cache.get(id))
          .filter((g): g is Guild => !!g && getPermissions(g.id).panel.length > 0);
        const found = await Promise.all(grantedGuilds.map(async g => {
          const member = await g.members.fetch(userId).catch(() => null);
          const level = member ? panelLevel(member) : null;
          return level ? view(g, level) : null;
        }));
        for (const item of found) if (item) guilds.push(item);
      }
      return [200, { guilds }];
    }

    const m = path.match(/^\/panel\/guild\/(\d{17,20})\/(state|action|member|meta|config|avatars|members|search|resolve|leave|stage|stage-emote|stage-profile|stage-drink|stage-leave|stage-authorize|stage-event-sync|stage-mic|stage-sync-offset|stage-random-karaoke|stage-catalog|stage-vocal-mode|stage-queue-restore|stage-kick|stage-request|lyrics|v8|stations)$/);
    if (!m) return null;
    const guild = client.guilds.cache.get(m[1]!);
    if (!guild) return [404, { error: 'not_in_guild' }];

    const viewer = new URLSearchParams(query).get('user') ?? '';
    if (method === 'GET' && m[2] === 'state') return [200, stateView(guild, viewer)];
    if (method === 'GET' && m[2] === 'meta') return [200, metaView(client, guild, viewer)];
    // Profile photos for the Stats page's top listeners (server avatar, else account avatar, else Discord's default).
    if (method === 'GET' && m[2] === 'avatars') {
      const ids = (new URLSearchParams(query).get('ids') ?? '').split(',').filter(id => /^\d{17,20}$/.test(id)).slice(0, 10);
      const avatars = await Promise.all(ids.map(async id => {
        const who = guild.members.cache.get(id) ?? client.users.cache.get(id) ?? await client.users.fetch(id).catch(() => null);
        return [id, who?.displayAvatarURL({ size: 64 }) ?? null];
      }));
      return [200, { avatars: Object.fromEntries(avatars) }];
    }
    // Members for the Panel access list (the website only lets admins call it): the server's
    // members straight from Discord (first 1000), or a name search for bigger servers.
    if (method === 'GET' && m[2] === 'members') {
      const q = (new URLSearchParams(query).get('q') ?? '').trim().slice(0, 32);
      const found = q.length >= 2
        ? await guild.members.search({ query: q, limit: 25 }).catch(() => null)
        : await guild.members.list({ limit: MEMBER_LIST }).catch(() => null);
      const members = [...(found?.values() ?? [])].filter(mb => !mb.user.bot)
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .map(mb => ({
          id: mb.id, name: mb.displayName, username: mb.user.username, avatar: mb.displayAvatarURL({ size: 64 }),
          roles: mb.roles.cache.filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position).map(r => r.id).slice(0, 4),
          admin: panelLevel(mb) === 'admin'
        }));
      return [200, { members, more: !q && (found?.size ?? 0) >= MEMBER_LIST }];
    }

    // Search box under the queue: YouTube Music, plus Spotify and/or SoundCloud (src=sp,sc)
    // side by side. Picking a result queues its link, so exactly that track plays.
    if (method === 'GET' && m[2] === 'search') {
      const params = new URLSearchParams(query);
      const q = (params.get('q') ?? '').trim().slice(0, 100);
      if (fold(q).length < 3 || normalizeLink(q)) return [200, { groups: [] }];
      const node = pickNode(client);
      if (!node) return [503, { error: 'bot_offline' }];
      const extra = (params.get('src') ?? '').split(',');
      const sources: SuggestSource[] = ['ytm', ...(['sp', 'sc'] as const).filter(s => extra.includes(s))];
      const groups = await Promise.all(sources.map(async source => ({
        source,
        tracks: (await suggest(id => node.rest.resolve(id), q, source, sources.length > 1 ? 3 : 5))
          .filter(track => track.info.uri)
          .map(track => ({
            title: track.info.title,
            author: track.info.author,
            uri: track.info.uri,
            artwork: track.info.artworkUrl ?? null,
            lengthMs: track.info.isStream ? 0 : track.info.length
          }))
      })));
      return [200, { groups }];
    }

    // DJ DIKKAT v8.0.0 settings (voteSkip, fairQueue, stay247, guards, requestChannel) + stageUrl
    if (method === 'GET' && m[2] === 'v8') {
      const voiceChannels = [...guild.channels.cache.values()]
        .filter(c => c.isVoiceBased())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(c => ({ id: c.id, name: c.name }));
      const textChannels = [...guild.channels.cache.values()]
        .filter(c => c.isSendable() && !c.isVoiceBased() && !c.isThread())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(c => ({ id: c.id, name: c.name }));
      return [200, {
        settings: getV8Settings(guild.id),
        stageUrl: stageUrl(guild.id),
        stageToken: stageToken(guild.id),
        stations: getCuratedStations(),
        voiceChannels,
        textChannels
      }];
    }
    if (method === 'PATCH' && m[2] === 'v8') {
      const patch = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      const prev = getV8Settings(guild.id);
      const next = saveV8Settings(guild.id, patch as never);
      let reqSetup: { ok: boolean; channelId: string | null; messageId: string | null; error?: string } | null = null;
      if (patch.setupRequestChannel === true) {
        const targetId = typeof patch.requestChannelId === 'string' ? patch.requestChannelId : next.requestChannel.channelId;
        reqSetup = await setupRequestChannel(guild, targetId || null);
      } else if (patch.requestChannel && typeof patch.requestChannel === 'object' && 'channelId' in (patch.requestChannel as object)) {
        const cid = (patch.requestChannel as { channelId?: string | null }).channelId ?? null;
        if (cid !== prev.requestChannel.channelId) {
          reqSetup = await setupRequestChannel(guild, cid);
        }
      }
      return [200, { ok: true, settings: getV8Settings(guild.id), reqSetup }];
    }

    // Worldwide live radio stations search
    if (method === 'GET' && m[2] === 'stations') {
      const q = (new URLSearchParams(query).get('q') ?? '').trim().slice(0, 80);
      return [200, { stations: await searchRadioStations(q, 15) }];
    }

    // Synced lyrics lookup for Web Panel / Stage
    if (method === 'GET' && m[2] === 'lyrics') {
      const state = peekState(guild.id);
      const q = (new URLSearchParams(query).get('q') ?? '').trim();
      if (q) {
        return [200, await fetchLyrics(q, '', 0)];
      }
      if (!state?.current) return [200, { found: false, synced: false, instrumental: false, trackName: '', artistName: '', lines: [], plain: '', source: null }];
      const info = state.current.info;
      return [200, await fetchLyrics(info.title, info.author ?? '', info.isStream ? 0 : info.length, { encodedTrack: state.current.encoded, node: pickNode(client) })];
    }

    // Full live snapshot for Karaoke Stage
    if (method === 'GET' && m[2] === 'stage') {
      const params = new URLSearchParams(query);
      const since = Math.max(0, Number(params.get('since') ?? 0) || 0);
      const state = peekState(guild.id);
      const cur = state?.current ?? null;
      await warmLikedCache(guild.id);
      const voters = await getActiveVoters();

      // Gather real non-bot listeners currently in the bot's voice channel
      let listeners: { id: string; name: string; colorSeed: number; isVoter: boolean }[] = [];
      const vcId = state?.voiceChannelId ?? guild.members.me?.voice.channelId ?? null;
      if (vcId) {
        const ch = guild.channels.cache.get(vcId);
        if (ch?.isVoiceBased()) {
          listeners = [...ch.members.values()]
            .filter(mb => !mb.user.bot)
            .slice(0, 36)
            .map(mb => {
              let h = 0;
              for (const chCode of mb.id) h = ((h * 31) + chCode.charCodeAt(0)) >>> 0;
              return {
                id: mb.id,
                name: mb.displayName.slice(0, 18),
                colorSeed: h,
                isVoter: voters.has(mb.id)
              };
            });
        }
      }

      const lyr = cur && !cur.info.isStream
        ? peekOrWarmLyrics(cur.info.title, cur.info.author ?? '', cur.info.length, { encodedTrack: cur.encoded, node: pickNode(client) })
        : null;
      const karaoke = evaluateKaraokeEligibility(
        cur ? {
          title: cur.info.title,
          author: cur.info.author ?? '',
          length: cur.info.length,
          isStream: !!cur.info.isStream,
          sourceName: cur.info.sourceName ?? 'youtube'
        } : null,
        lyr
      );
      const room = getStageRoomSnapshot(guild.id, since);

      return [200, {
        serverTimeMs: Date.now(),
        guild: {
          id: guild.id,
          name: guild.name,
          icon: guild.iconURL({ size: 64 }) ?? null,
          stageToken: stageToken(guild.id)
        },
        festive: isFestive(),
        playing: !!cur && !state?.paused,
        paused: !!state?.paused,
        positionMs: cur ? livePositionMs(state) : 0,
        filter: state?.filter ?? null,
        vocalRemover: !!state?.karaokeVocalRemover || state?.filter === 'karaoke',
        savedQueueCount: state?.karaokeSavedSession ? (state.karaokeSavedSession.queue.length + (state.karaokeSavedSession.current ? 1 : 0)) : 0,
        track: cur ? {
          title: cur.info.title,
          artist: cur.info.author ?? '',
          uri: cur.info.uri ?? '',
          artwork: cur.info.artworkUrl ?? null,
          lengthMs: cur.info.isStream ? 0 : cur.info.length,
          isStream: !!cur.info.isStream,
          source: cur.info.sourceName ?? 'youtube',
          liked: isTrackLikedCached(guild.id, cur.info.uri)
        } : null,
        queueNext: (state?.queue ?? []).slice(0, 3).map(tr => ({
          title: tr.info.title,
          artist: tr.info.author ?? ''
        })),
        listeners,
        lyrics: (karaoke.eligible || room.mode === 'party') ? lyr : (lyr ? { ...lyr, synced: false, lines: [] } : null),
        karaoke,
        categories: KARAOKE_CATEGORIES,
        room
      }];
    }

    // Verify ANY Discord server member for Stage-only OAuth join (no Web Panel permissions required!)
    if (method === 'POST' && m[2] === 'stage-authorize') {
      const userId = str(body.userId, 24);
      if (!/^\d{17,20}$/.test(userId)) return [400, { allowed: false, reason: 'invalid_user' }];
      const policy = str(body.accessPolicy, 16) || 'member';
      const roleId = str(body.accessRoleId, 24);

      const member = await fetchStageMember(guild, userId);
      if (!member) {
        return [200, {
          allowed: false,
          reason: 'not_in_guild',
          guildName: guild.name,
          guildIcon: guild.iconURL({ size: 128 }) ?? null
        }];
      }

      const state = peekState(guild.id);
      const botVcId = state?.voiceChannelId ?? guild.members.me?.voice.channelId ?? null;
      const inVoice = !!member.voice.channelId && (!botVcId || member.voice.channelId === botVcId);
      const vcName = botVcId ? (guild.channels.cache.get(botVcId)?.name ?? null) : null;
      const lvl = panelLevel(member);
      const isHostOrAdmin = lvl === 'admin' || lvl === 'full' || isManager(member);
      const isDj = isHostOrAdmin || lvl === 'dj' || mayChangeJingle(member) || member.roles.cache.some(r => /^dj$/i.test(r.name.trim()));

      if (policy === 'vc' && !isDj && !inVoice) {
        return [200, {
          allowed: false,
          reason: 'vc_required',
          guildName: guild.name,
          guildIcon: guild.iconURL({ size: 128 }) ?? null,
          voiceChannelName: vcName
        }];
      }
      if (policy === 'role' && roleId && !isDj && !member.roles.cache.has(roleId)) {
        const roleName = guild.roles.cache.get(roleId)?.name ?? 'Required Role';
        return [200, {
          allowed: false,
          reason: 'role_required',
          guildName: guild.name,
          guildIcon: guild.iconURL({ size: 128 }) ?? null,
          roleName
        }];
      }

      return [200, {
        allowed: true,
        guildName: guild.name,
        guildIcon: guild.iconURL({ size: 128 }) ?? null,
        displayName: member.displayName.slice(0, 24),
        avatarUrl: member.displayAvatarURL({ size: 64 }),
        isHostOrAdmin,
        isDj,
        inVoice,
        voiceChannelName: vcName
      }];
    }

    // Sync Karaoke/Party Event config + optional auto-created voice room + animated Discord Invite Card
    if (method === 'POST' && m[2] === 'stage-event-sync') {
      const ended = body.ended === true;
      const existingVcId = str(body.voiceChannelId, 24) || null;
      let voiceChannelResult: { ok: boolean; id: string | null; name: string | null; error?: string } | null = null;

      if (ended) {
        clearStageRoom(guild.id);
        if (existingVcId && body.voiceChannelAuto !== false) {
          await deleteStageVoiceChannel(guild, existingVcId);
        }
        await restoreKaraokeSavedQueue(guild.id).catch(() => {});
      } else {
        syncRoomEventConfig(guild.id, {
          mode: body.mode === 'party' ? 'party' : (body.mode === 'karaoke' ? 'karaoke' : undefined),
          theme: typeof body.theme === 'string' ? body.theme : undefined,
          strictKaraoke: typeof body.strictKaraoke === 'boolean' ? body.strictKaraoke : undefined,
          roomLocked: typeof body.roomLocked === 'boolean' ? body.roomLocked : undefined,
          lyricsOffsetMs: typeof body.lyricsOffsetMs === 'number' ? body.lyricsOffsetMs : undefined
        });

        if (typeof body.vocalRemover === 'boolean') {
          await setKaraokeVocalRemover(guild.id, body.vocalRemover).catch(() => {});
        }
        if (body.createVoiceChannel === true || (existingVcId && body.voiceChannelAuto === true)) {
          voiceChannelResult = await createOrUpdateStageVoiceChannel({
            guild,
            title: str(body.title, 80) || 'Karaoke Night',
            mode: body.mode === 'party' ? 'party' : 'karaoke',
            accessPolicy: body.accessPolicy === 'vc' ? 'vc' : (body.accessPolicy === 'role' ? 'role' : 'member'),
            accessRoleId: str(body.accessRoleId, 24) || null,
            hostUserId: str(body.hostUserId, 24) || null,
            inviteChannelId: str(body.inviteChannelId, 24) || null,
            existingVoiceChannelId: existingVcId,
            roomName: str(body.voiceRoomName, 96) || null,
            categoryId: body.voiceCategoryId === 'none' ? 'none' : (str(body.voiceCategoryId, 24) || null),
            userLimit: typeof body.voiceUserLimit === 'number' ? body.voiceUserLimit : null,
            bitrateKbps: typeof body.voiceBitrateKbps === 'number' ? body.voiceBitrateKbps : null
          });
        }
      }

      const publish = body.publishCard === true || ended;
      const channelId = str(body.inviteChannelId, 24);
      let cardResult: { ok: boolean; channelId: string; messageId: string | null; error?: string } | null = null;
      if (publish && /^\d{17,20}$/.test(channelId)) {
        cardResult = await postOrUpdateStageInviteCard({
          guild,
          channelId,
          messageId: str(body.inviteMessageId, 24) || null,
          slug: str(body.slug, 20),
          title: str(body.title, 80) || 'Karaoke Night',
          hostName: str(body.hostName, 64) || 'DJ',
          mode: body.mode === 'party' ? 'party' : 'karaoke',
          theme: str(body.theme, 16) || 'disco',
          accessPolicy: body.accessPolicy === 'vc' ? 'vc' : (body.accessPolicy === 'role' ? 'role' : 'member'),
          accessRoleId: str(body.accessRoleId, 24) || null,
          inviteNote: str(body.inviteNote, 200),
          pingRoleId: str(body.pingRoleId, 24) || null,
          ended,
          peakPlayers: int(body.peakPlayers),
          songsPlayed: int(body.songsPlayed),
          locale: guildLocale(guild.id, guild)
        });
      }
      return [200, {
        ok: true,
        guildName: guild.name,
        guildIcon: guild.iconURL({ size: 128 }) ?? null,
        card: cardResult,
        voiceChannel: voiceChannelResult
      }];
    }

    // Singer Spotlight & Take-the-Mic Queue
    if (method === 'POST' && m[2] === 'stage-mic') {
      const action = str(body.action, 16);
      const userId = str(body.userId, 24);
      const name = str(body.name, 24) || 'Singer';
      if (action === 'request' && userId) return [200, { ok: true, ...requestStageMic(guild.id, userId, name) }];
      if (action === 'cancel' && userId) return [200, { ok: true, ...leaveStageMic(guild.id, userId) }];
      if (action === 'assign') return [200, { ok: true, ...assignStageSpotlight(guild.id, userId || null) }];
      if (action === 'clear') return [200, { ok: true, ...assignStageSpotlight(guild.id, null) }];
      return [400, { error: 'invalid_mic_action' }];
    }

    // Live Lyrics Sync Nudge (-5000..+5000 ms) + persist per-track offset
    if (method === 'POST' && m[2] === 'stage-sync-offset') {
      const offsetMs = setRoomLyricsOffset(guild.id, int(body.offsetMs));
      const state = peekState(guild.id);
      if (body.save === true && state?.current) {
        const offKey = `${(state.current.info.author ?? '').toLowerCase()}::${state.current.info.title.toLowerCase()}`.slice(0, 160);
        const byUser = str(body.userId, 24);
        dbBackground(
          dbQuery(
            'INSERT INTO karaoke_offsets (song_key, offset_ms, updated_by, updated_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE offset_ms = VALUES(offset_ms), updated_by = VALUES(updated_by), updated_at = UTC_TIMESTAMP(3)',
            [offKey, offsetMs, byUser]
          ),
          'karaoke_offsets save'
        );
      }
      return [200, { ok: true, offsetMs }];
    }

    // Play / Queue a verified Random Karaoke Song from Stage or Event Setup
    if (method === 'POST' && m[2] === 'stage-random-karaoke') {
      const userId = str(body.userId, 24);
      const member = userId ? await fetchStageMember(guild, userId) : null;
      if (!member) return [403, { error: 'not_in_guild' }];
      const node = pickNode(client);
      if (!node) return [503, { error: 'bot_offline' }];
      const state = getState(guild.id);
      try {
        await playerFor(guild, member, state);
      } catch (err) {
        if (err instanceof UserError) return [409, { error: ERROR_CODES[err.key] ?? 'join_voice' }];
        return [409, { error: 'join_voice' }];
      }

      const rawCat = str(body.category, 20);
      const cat: KaraokeCategory = isValidKaraokeCategory(rawCat) ? rawCat : 'all';
      const playNow = body.playNow === true;
      const vocalRemover = body.vocalRemover !== false;
      const songId = str(body.songId, 20);
      const pickedExact = songId ? findKaraokeSongById(songId) : null;
      const candidates = pickedExact
        ? [pickedExact]
        : pickSmartKaraokeCandidates(guild.id, { category: cat, locale: guildLocale(guild.id, guild), count: 8 });

      for (const pick of candidates) {
        const { tracks } = await search(id => node.rest.resolve(id), pick.query, 3, guild.id).catch(() => ({ tracks: [] }));
        const tr = tracks[0];
        if (!tr || !tr.info.uri) continue;
        const lyr = await fetchLyrics(tr.info.title, tr.info.author ?? '', tr.info.length, { encodedTrack: tr.encoded, node });
        const verdict = evaluateKaraokeEligibility(
          { title: tr.info.title, author: tr.info.author ?? '', length: tr.info.length, isStream: tr.info.isStream, sourceName: tr.info.sourceName },
          lyr
        );
        if (!verdict.eligible) continue;

        rememberKaraokePick(guild.id, pick.id);
        const qt: QueueTrack = { ...tr, requesterId: member.id, requesterTag: member.user.tag, karaokePick: true };
        if (peekState(guild.id) !== state || state.disconnecting) return [409, { error: 'voice_leaving' }];
        const { savedQueue } = await playKaraokeTrackSafely(guild.id, qt, { playNow, vocalRemover });
        return [200, {
          ok: true,
          savedQueue,
          vocalRemover: !!state.karaokeVocalRemover || state.filter === 'karaoke',
          track: { id: pick.id, title: tr.info.title, artist: pick.artist, category: pick.category, lines: lyr.lines.length }
        }];
      }
      return [422, { error: 'no_karaoke_found' }];
    }

    // Browse verified Top 135+ Karaoke Catalog
    if (method === 'GET' && m[2] === 'stage-catalog') {
      const params = new URLSearchParams(query);
      const songs = browseKaraokeCatalog({
        category: params.get('category') ?? 'all',
        q: params.get('q') ?? '',
        lang: params.get('lang') ?? 'all',
        limit: 160
      });
      return [200, { ok: true, categories: KARAOKE_CATEGORIES, total: songs.length, songs }];
    }

    // Live Toggle: Vocal Remover DSP vs Guide Vocals
    if (method === 'POST' && m[2] === 'stage-vocal-mode') {
      const enabled = body.enabled === true;
      const vocalRemover = await setKaraokeVocalRemover(guild.id, enabled);
      return [200, { ok: true, vocalRemover }];
    }

    // Restore protected non-karaoke queue saved before Karaoke Night took over
    if (method === 'POST' && m[2] === 'stage-queue-restore') {
      const res = await restoreKaraokeSavedQueue(guild.id);
      return [200, { ok: true, ...res }];
    }

    // Immediate Kick removal from live stage-hub
    if (method === 'POST' && m[2] === 'stage-kick') {
      const targetId = str(body.targetUserId, 24);
      if (targetId) removeStagePlayer(guild.id, targetId);
      return [200, { ok: true }];
    }

    // Request a specific song from Stage (checks Karaoke eligibility when mode=karaoke!)
    if (method === 'POST' && m[2] === 'stage-request') {
      const userId = str(body.userId, 24);
      const q = str(body.query, 240);
      if (!q || q.length < 2) return [400, { error: 'invalid' }];
      const member = userId ? await fetchStageMember(guild, userId) : null;
      if (!member) return [403, { error: 'not_in_guild' }];
      const node = pickNode(client);
      if (!node) return [503, { error: 'bot_offline' }];
      const state = getState(guild.id);
      if (state.queue.length >= MAX_QUEUE) return [409, { error: 'queue_full' }];
      try {
        await playerFor(guild, member, state);
      } catch (err) {
        if (err instanceof UserError) return [409, { error: ERROR_CODES[err.key] ?? 'join_voice' }];
        return [409, { error: 'join_voice' }];
      }
      const { tracks } = await search(id => node.rest.resolve(id), q, 3, guild.id).catch(() => ({ tracks: [] }));
      const first = tracks[0];
      if (!first || !first.info.uri) return [404, { error: 'no_results' }];
      const requireKaraoke = body.requireKaraoke === true || getRoomStrictKaraoke(guild.id);
      if (requireKaraoke) {
        const lyr = first.info.isStream ? null : await fetchLyrics(first.info.title, first.info.author ?? '', first.info.length);
        const verdict = evaluateKaraokeEligibility(
          { title: first.info.title, author: first.info.author ?? '', length: first.info.length, isStream: first.info.isStream, sourceName: first.info.sourceName },
          lyr
        );
        if (!verdict.eligible) {
          return [422, { error: 'not_for_karaoke', reason: verdict.reason, title: first.info.title }];
        }
      }
      const added = await enqueue(guild, member, state, [first]);
      return [200, { ok: true, added, track: { title: first.info.title, artist: first.info.author ?? '' } }];
    }

    // Multiplayer Stage Emote (Per-player moves, Chat, Admin/DJ Theme & Mode) + Hype Meter
    if (method === 'POST' && m[2] === 'stage-emote') {
      const type = body.type;
      if (!isStageEmote(type)) return [400, { error: 'invalid_emote' }];
      const actorName = typeof body.actorName === 'string' ? body.actorName.trim().slice(0, 24) : 'Guest';
      const actorId = typeof body.actorId === 'string' && /^[a-zA-Z0-9_-]{3,36}$/.test(body.actorId) ? body.actorId : null;
      const theme = typeof body.theme === 'string' ? body.theme.trim().slice(0, 16) : undefined;
      const mode = typeof body.mode === 'string' ? body.mode.trim().slice(0, 16) : undefined;
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, 64) : undefined;
      const color = typeof body.color === 'string' ? body.color.trim().slice(0, 10) : undefined;
      const x = typeof body.x === 'number' ? body.x : undefined;
      const y = typeof body.y === 'number' ? body.y : undefined;
      return [200, recordStageEmote(guild.id, type, actorName, actorId, theme, text, color, mode, x, y)];
    }

    // Multiplayer Stage Profile & Wardrobe Sync
    if (method === 'POST' && m[2] === 'stage-profile') {
      const id = typeof body.id === 'string' && /^[a-zA-Z0-9_-]{3,36}$/.test(body.id) ? body.id : '';
      if (!id) return [400, { error: 'invalid_id' }];
      const player = upsertStagePlayer(guild.id, {
        id,
        name: typeof body.name === 'string' ? body.name : undefined,
        motto: typeof body.motto === 'string' ? body.motto : undefined,
        appearance: body.appearance,
        aura: typeof body.aura === 'string' ? body.aura : undefined,
        bubbleColor: typeof body.bubbleColor === 'string' ? body.bubbleColor : undefined,
        isVoter: !!body.isVoter,
        voteCount: typeof body.voteCount === 'number' ? body.voteCount : 0,
        isVip: !!body.isVip,
        isDonor: !!body.isDonor,
        donorTier: typeof body.donorTier === 'string' ? body.donorTier : null,
        isPromoter: !!body.isPromoter,
        hasAdWall: !!body.hasAdWall,
        x: typeof body.x === 'number' ? body.x : undefined,
        y: typeof body.y === 'number' ? body.y : undefined,
        seatId: body.seatId === null ? null : (typeof body.seatId === 'string' ? body.seatId : undefined),
        flip: typeof body.flip === 'boolean' ? body.flip : undefined
      });
      return [200, { ok: true, player }];
    }

    if (method === 'POST' && m[2] === 'stage-drink') {
      const id = str(body.id, 32);
      if (!id) return [400, { error: 'invalid_player' }];
      const drinkId = str(body.drinkId, 32) || 'martini';
      const actorName = str(body.name, 24) || 'Guest';
      const result = orderStageDrink(guild.id, id, actorName, drinkId);
      if (!result.ok) {
        return [result.error === 'not_enough_coins' ? 402 : 400, result];
      }
      return [200, { ...result, menu: BAR_MENU }];
    }

    if (method === 'POST' && m[2] === 'stage-leave') {
      const id = typeof body.id === 'string' && /^[a-zA-Z0-9_-]{3,36}$/.test(body.id) ? body.id : '';
      if (id) removeStagePlayer(guild.id, id);
      return [200, { ok: true }];
    }

    // Playlist import (website): a YouTube / YouTube Music / Spotify / SoundCloud playlist or album link → its
    // songs, not queued (the website previews them, or saves them to a playlist). NodeLink reads every source
    // itself. 422 with a code when the link doesn't load.
    if (method === 'GET' && m[2] === 'resolve') {
      const link = await playlistLink(new URLSearchParams(query).get('url') ?? '');
      if ('error' in link) return [422, { error: link.error }];
      const node = pickNode(client);
      if (!node) return [503, { error: 'bot_offline' }];
      const res = await node.rest.resolve(link.url).catch(() => undefined);
      const list = res?.loadType === LoadType.PLAYLIST;
      const tracks = (list ? res.data.tracks : tracksOf(res)).filter(tr => tr.info.uri);
      if (!tracks.length) return [422, { error: res?.loadType === LoadType.ERROR ? 'import_failed' : 'import_empty' }];
      return [200, {
        name: list ? res.data.info.name : null,
        source: tracks[0]!.info.sourceName,
        playlist: list,
        mix: link.mix,
        total: tracks.length,
        tracks: tracks.slice(0, IMPORT_MAX).map(tr => ({
          title: tr.info.title, author: tr.info.author, uri: tr.info.uri, artwork: tr.info.artworkUrl ?? null,
          lengthMs: tr.info.isStream ? 0 : tr.info.length
        }))
      }];
    }

    if (method === 'POST' && m[2] === 'config') {
      const who = await actor(guild, body, 'full');
      if (!who) return [403, { error: 'forbidden' }];
      try {
        return await configure(guild, who.member, who.level, body);
      } catch (err) {
        const appErr = logError(err, { guildId: guild.id, during: `panel config ${str(body.op, 20)}` });
        return [500, { error: 'server', ref: appErr.ref }];
      }
    }

    // "Leave panel access": the person's own entry goes, with the role the panel gave them. Access
    // through a role on the list stays: dropping that role entry would cut off everyone who has it.
    if (method === 'POST' && m[2] === 'leave') {
      const who = await actor(guild, body, 'dj');
      if (!who) return [403, { error: 'forbidden' }];
      if (who.level === 'admin') return [409, { error: 'leave_admin' }];
      const perms = getPermissions(guild.id);
      const mine = perms.panel.find(g => g.type === 'user' && g.id === who.member.id);
      if (mine) {
        perms.panel = perms.panel.filter(g => g !== mine);
        savePermissions(guild.id, perms);
        if (mine.role) await takeRole(guild, mine.id, mine.role);
      }
      const viaRoles = perms.panel.filter(g => g.type === 'role' && g.id !== mine?.role && who.member.roles.cache.has(g.id));
      if (viaRoles.length) return [409, { error: 'leave_role', roles: viaRoles.map(g => guild.roles.cache.get(g.id)?.name ?? g.id) }];
      invalidateActorGuild(guild.id);
      console.log(`[PANEL] guild=${guild.id} user=${who.member.id} left panel access`);
      return [200, { ok: true }];
    }

    if (method === 'POST' && m[2] === 'member') {
      const who = await actor(guild, body, 'dj');
      return [200, { canManage: !!who, level: who?.level ?? null }];
    }

    if (method === 'POST' && m[2] === 'action') {
      const who = await actor(guild, body, 'dj');
      // The server language lives on the Settings tab: level 1 and up. Compared the way act() reads it (trimmed).
      if (!who || (str(body.action, 20) === 'locale' && who.level === 'dj')) return [403, { error: 'forbidden' }];
      const { member } = who;
      const blocked = maintenanceFor(member.id, guild.id);
      if (blocked) return [423, { error: 'maintenance', ...blocked, state: stateView(guild, member.id) }];
      try {
        return await act(guild, member, who.level, body);
      } catch (err) {
        if (err instanceof UserError) return [409, { error: ERROR_CODES[err.key] ?? 'no_results' }];
        const appErr = logError(err, { guildId: guild.id, during: `panel ${str(body.action, 20)}` });
        return [500, { error: 'server', ref: appErr.ref }];
      }
    }
    return [405, { error: 'invalid' }];
  };
}
