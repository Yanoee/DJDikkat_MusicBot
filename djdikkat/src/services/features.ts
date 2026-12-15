/************************************************************
 * DJ DIKKAT - Music Bot
 * Switchable features
 * Leave messages, auto-role and two AutoMod filters (links /
 * invites, bad words), each turned on from the web panel.
 * The filters are Discord AutoMod rules the bot creates, so
 * Discord blocks the messages itself, even when the bot is
 * offline, and the bot never has to read messages.
 * Author: Yanoee
 ************************************************************/
import { AutoModerationActionType, AutoModerationRuleEventType, AutoModerationRuleTriggerType, PermissionFlagsBits } from 'discord.js';
import type { Guild, GuildMember, PartialGuildMember, Role } from 'discord.js';
import { getGuildMemory, setGuildSettings } from './memory.ts';
import { TEXT_TYPES } from './access.ts';
import { errMsg } from '../lib/errors.ts';
import { config } from '../config.ts';

export interface GuildFeatures {
  leave: { enabled: boolean; channelId: string | null; text: string };
  autorole: { enabled: boolean; roles: string[] };
  links: { enabled: boolean; mode: 'invites' | 'all'; allow: string[]; ruleId: string | null };
  words: { enabled: boolean; words: string[]; presets: number[]; ruleId: string | null; presetRuleId: string | null };
  reminder: { enabled: boolean };   // the weekly "free, donate if you like" post
  autoplay: Autoplay;               // similar songs when the queue runs out (player, /autoplay)
  transitions: Transitions;         // crossfade, soft fades and leveling (player, /transitions)
  radio: Radio;                     // the radio host voice between songs (music/radio.ts, /radio)
}

/** Autoplay: similar songs when the queue runs out, and how. */
export interface Autoplay {
  enabled: boolean;
  stopAfter: AutoplayStopAfter;     // A: stop after this many autoplay songs in a row (a person's song resets it); 0 = never
  batch: AutoplayBatch;             // B: songs added at a time
  style: AutoplayStyle;             // C: familiar = same artists, mix = today's picker, discover = new artists
  maxLengthMin: AutoplayMaxLength;  // D: skip picks longer than this many minutes (long mixes, compilations); 0 = any length
  noRepeatH: AutoplayNoRepeat;      // E: don't pick a song played in this server in the last N hours
  sameLanguage: boolean;            // F: picks in the language of the requested songs (Turkish requests → Turkish picks)
}
export type AutoplayStopAfter = 0 | 5 | 10 | 20;
export type AutoplayBatch = 1 | 3 | 5;
export type AutoplayStyle = 'familiar' | 'mix' | 'discover';
export type AutoplayMaxLength = 0 | 10 | 20;
export type AutoplayNoRepeat = 1 | 6 | 24;

export const AUTOPLAY_STOP_AFTER: readonly AutoplayStopAfter[] = [5, 10, 20, 0];
export const AUTOPLAY_BATCHES: readonly AutoplayBatch[] = [1, 3, 5];
export const AUTOPLAY_STYLES: readonly AutoplayStyle[] = ['familiar', 'mix', 'discover'];
export const AUTOPLAY_MAX_LENGTHS: readonly AutoplayMaxLength[] = [10, 20, 0];
export const AUTOPLAY_NO_REPEAT: readonly AutoplayNoRepeat[] = [1, 6, 24];

/** DJ transitions: crossfade between songs, short fades on pause/skip/stop/seek, loudness leveling. */
export interface Transitions { enabled: boolean; crossfadeS: number; leveling: boolean }

export const CROSSFADE_MAX_S = 12;   // crossfadeS is a whole number of seconds, 0..12 (0 = fades + leveling only)

/** Radio host: a short spoken line over the start of a song, trivia, greetings and jingles. Off until a server opts in. */
export interface Radio {
  enabled: boolean;
  every: RadioEvery;              // a host line every N songs; 0 = only the first song of a session
  trivia: boolean;                // a fact instead of a line about every 10 songs
  names: boolean;                 // say who requested the song
  volume: RadioVolume;
  jingles: boolean;
  jingleUrl: string | null;       // the server's own jingle (https YouTube / SoundCloud link), null = the stock ones
}
export type RadioEvery = 0 | 1 | 3 | 5;
export type RadioVolume = 'quiet' | 'normal' | 'loud';

export const RADIO_EVERY: readonly RadioEvery[] = [1, 3, 5, 0];
export const RADIO_VOLUMES: readonly RadioVolume[] = ['quiet', 'normal', 'loud'];
export const JINGLE_URL_MAX = 300;
// Only sources NodeLink plays that a server admin can link to; no http:, no other hosts (no IP grabbers, no local files).
const JINGLE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be',
  'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com'];

const MAX_AUTOROLES = 5;
const MAX_ALLOW = 50;
const MAX_WORDS = 500;
const PRESETS = [1, 2, 3]; // Discord's lists: profanity, sexual content, slurs
const INVITE_RE = '(discord\\.gg|discord(app)?\\.com/invite)/\\S+';
const LINK_RE = 'https?://\\S+';
const RULE_LINKS = 'DJ DIKKAT: links';
const RULE_WORDS = 'DJ DIKKAT: words';
const RULE_PRESET = 'DJ DIKKAT: word lists';

export const defaultFeatures = (): GuildFeatures => ({
  leave: { enabled: false, channelId: null, text: '' },
  autorole: { enabled: false, roles: [] },
  links: { enabled: false, mode: 'invites', allow: [], ruleId: null },
  words: { enabled: false, words: [], presets: [], ruleId: null, presetRuleId: null },
  reminder: { enabled: true },
  autoplay: { enabled: false, stopAfter: 10, batch: 3, style: 'mix', maxLengthMin: 10, noRepeatH: 6, sameLanguage: false },
  transitions: { enabled: false, crossfadeS: 4, leveling: true },
  radio: { enabled: false, every: 3, trivia: true, names: true, volume: 'normal', jingles: true, jingleUrl: null }
});

export function getFeatures(guildId: string): GuildFeatures {
  const base = defaultFeatures();
  const saved = getGuildMemory(guildId).settings.features;
  if (!saved) return base;
  return {
    leave: { ...base.leave, ...saved.leave },
    autorole: { ...base.autorole, ...saved.autorole },
    links: { ...base.links, ...saved.links },
    words: { ...base.words, ...saved.words },
    reminder: { ...base.reminder, ...saved.reminder },
    // Saves from before the autoplay settings get the defaults; cleaned so a bad save can't reach the picker.
    autoplay: cleanAutoplay(saved.autoplay, base.autoplay),
    // Servers that saved features before transitions existed get the default (off).
    transitions: cleanTransitions(saved.transitions, base.transitions),
    // Saves from before the radio host get the default (off); cleaned so a bad save can't reach the engine.
    radio: cleanRadio(saved.radio, base.radio)
  };
}

// The home server's listening room (music/home.ts) forces autoplay and the radio
// host on or off (today: both off, it plays only what members request). Only these
// two getters see it, in memory: the saved settings, the set*Feature functions and
// every other server (override null) are untouched.
type LiveOverride = (guildId: string) => { autoplay: boolean; radio: boolean } | null;
let liveOverride: LiveOverride = () => null;

/** music/home.ts sets this once at startup when a home server is configured. */
export function setLiveOverride(fn: LiveOverride): void {
  liveOverride = fn;
}

export function getAutoplay(guildId: string): Autoplay {
  const autoplay = getFeatures(guildId).autoplay;
  const override = liveOverride(guildId);
  if (!override) return autoplay;
  return override.autoplay ? { ...autoplay, enabled: true, stopAfter: 0 } : { ...autoplay, enabled: false };
}

/** Pure: known fields only, each checked against its list; anything wrong keeps `current`. */
export function cleanAutoplay(input: unknown, current: Autoplay): Autoplay {
  const raw = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const bool = (v: unknown, keep: boolean) => typeof v === 'boolean' ? v : keep;
  const pick = <T>(list: readonly T[], v: unknown, keep: T): T => list.includes(v as T) ? v as T : keep;
  return {
    enabled: bool(raw.enabled, current.enabled),
    stopAfter: pick(AUTOPLAY_STOP_AFTER, raw.stopAfter, current.stopAfter),
    batch: pick(AUTOPLAY_BATCHES, raw.batch, current.batch),
    style: pick(AUTOPLAY_STYLES, raw.style, current.style),
    maxLengthMin: pick(AUTOPLAY_MAX_LENGTHS, raw.maxLengthMin, current.maxLengthMin),
    noRepeatH: pick(AUTOPLAY_NO_REPEAT, raw.noRepeatH, current.noRepeatH),
    sameLanguage: bool(raw.sameLanguage, current.sameLanguage)
  };
}

/** Saves a server's autoplay settings (kept like the other features) and returns what was saved. */
export function setAutoplayFeature(guildId: string, next: Partial<Autoplay>): Autoplay {
  const features = getFeatures(guildId);
  const autoplay = cleanAutoplay(next, features.autoplay);
  setGuildSettings(guildId, { features: { ...features, autoplay } });
  return autoplay;
}

export function getTransitions(guildId: string): Transitions {
  return getFeatures(guildId).transitions;
}

/** Pure: known fields only, booleans as booleans, crossfade a whole number 0..CROSSFADE_MAX_S; anything else keeps `current`. */
export function cleanTransitions(input: unknown, current: Transitions): Transitions {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const bool = (v: unknown, keep: boolean) => typeof v === 'boolean' ? v : keep;
  const secs = typeof raw.crossfadeS === 'number' && Number.isFinite(raw.crossfadeS)
    ? Math.min(CROSSFADE_MAX_S, Math.max(0, Math.round(raw.crossfadeS)))
    : current.crossfadeS;
  return { enabled: bool(raw.enabled, current.enabled), crossfadeS: secs, leveling: bool(raw.leveling, current.leveling) };
}

/** Saves a server's transitions (kept like the other features) and returns what was saved. */
export function setTransitionsFeature(guildId: string, next: Partial<Transitions>): Transitions {
  const features = getFeatures(guildId);
  const transitions = cleanTransitions(next, features.transitions);
  setGuildSettings(guildId, { features: { ...features, transitions } });
  return transitions;
}

export function getRadio(guildId: string): Radio {
  const radio = getFeatures(guildId).radio;
  const override = liveOverride(guildId);
  if (!override) return radio;
  return { ...radio, enabled: override.radio };
}

/** An https YouTube / SoundCloud link (with a path) of at most JINGLE_URL_MAX characters; same check as jingles.ts isJingleLink. */
export function isJingleUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > JINGLE_URL_MAX || /[\s\p{Cc}]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && JINGLE_HOSTS.includes(url.hostname.toLowerCase()) && url.pathname.length > 1;
  } catch {
    return false;
  }
}

/**
 * Pure: known fields only, each checked; anything wrong keeps `current`.
 * jingleUrl: null or '' goes back to the stock jingles, a valid link is kept (trimmed), any other value is ignored.
 */
export function cleanRadio(input: unknown, current: Radio): Radio {
  const raw = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const bool = (v: unknown, keep: boolean) => typeof v === 'boolean' ? v : keep;
  const link = typeof raw.jingleUrl === 'string' ? raw.jingleUrl.trim() : raw.jingleUrl;
  return {
    enabled: bool(raw.enabled, current.enabled),
    every: RADIO_EVERY.includes(raw.every as RadioEvery) ? raw.every as RadioEvery : current.every,
    trivia: bool(raw.trivia, current.trivia),
    names: bool(raw.names, current.names),
    volume: RADIO_VOLUMES.includes(raw.volume as RadioVolume) ? raw.volume as RadioVolume : current.volume,
    jingles: bool(raw.jingles, current.jingles),
    jingleUrl: link === null || link === '' ? null : isJingleUrl(link) ? link : current.jingleUrl
  };
}

/** Saves a server's radio host settings (kept like the other features) and returns what was saved. */
export function setRadioFeature(guildId: string, next: Partial<Radio>): Radio {
  const features = getFeatures(guildId);
  const radio = cleanRadio(next, features.radio);
  setGuildSettings(guildId, { features: { ...features, radio } });
  return radio;
}

/** What each feature needs from the bot's own permissions (missing ones are listed in the panel). */
export function featureNeeds(guild: Guild): Record<keyof GuildFeatures, string[]> {
  const me = guild.members.me;
  const has = (flag: bigint) => !!me?.permissions.has(flag);
  return {
    leave: [],
    autorole: has(PermissionFlagsBits.ManageRoles) ? [] : ['manage_roles'],
    links: has(PermissionFlagsBits.ManageGuild) ? [] : ['manage_guild'],
    words: has(PermissionFlagsBits.ManageGuild) ? [] : ['manage_guild'],
    reminder: [],
    autoplay: [],
    transitions: [],
    radio: []
  };
}

// A role with any of these would hand every new member moderator powers: never given automatically.
const DANGEROUS_ROLE_PERMS = [
  PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.BanMembers, PermissionFlagsBits.KickMembers
];

export function isDangerousRole(role: Pick<Role, 'permissions'>): boolean {
  return role.permissions.any(DANGEROUS_ROLE_PERMS);
}

/** Could this person give the role in Discord themselves? The server owner, or Manage Roles and the role below their highest. */
export function mayGiveRole(actor: GuildMember, role: Role): boolean {
  return actor.id === actor.guild.ownerId
    || (actor.permissions.has(PermissionFlagsBits.ManageRoles) && actor.roles.highest.comparePositionTo(role) > 0);
}

/**
 * Auto-roles from the panel: roles the bot can hand out, never a dangerous one. A role that wasn't
 * saved before is only taken when the person saving could give it themselves (a level 1 panel user
 * without Manage Roles can't use auto-role to hand out roles above them); saved ones stay.
 */
export function cleanAutoroles(guild: Guild, input: unknown, saved: readonly string[], actor: GuildMember | null): string[] {
  if (!Array.isArray(input)) return [];
  const before = new Set(saved);
  return [...new Set(input.filter((id): id is string => typeof id === 'string'))].filter(id => {
    const role = guild.roles.cache.get(id);
    if (!role || id === guild.id || !role.editable || isDangerousRole(role)) return false;
    return before.has(id) || (!!actor && mayGiveRole(actor, role));
  }).slice(0, MAX_AUTOROLES);
}

const list = (v: unknown, max: number, len: number) => Array.isArray(v)
  ? [...new Set(v.filter((s): s is string => typeof s === 'string').map(s => s.trim().toLowerCase().slice(0, len)).filter(Boolean))].slice(0, max)
  : [];

/** Keeps known fields; roles the bot (or `actor`, for new ones) can't hand out and channels that aren't text channels are dropped. */
export function sanitizeFeatures(guild: Guild, input: unknown, current: GuildFeatures, actor: GuildMember | null = null): GuildFeatures {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, Record<string, unknown> | undefined>;
  const on = (k: keyof GuildFeatures) => raw[k]?.enabled === true;
  const leaveChannel = typeof raw.leave?.channelId === 'string' && TEXT_TYPES.includes(guild.channels.cache.get(raw.leave.channelId)?.type as never)
    ? raw.leave.channelId : null;
  const roles = cleanAutoroles(guild, raw.autorole?.roles, current.autorole.roles, actor);
  return {
    leave: { enabled: on('leave'), channelId: leaveChannel, text: typeof raw.leave?.text === 'string' ? raw.leave.text.slice(0, 1000) : '' },
    autorole: { enabled: on('autorole'), roles },
    links: {
      enabled: on('links'), mode: raw.links?.mode === 'all' ? 'all' : 'invites',
      allow: list(raw.links?.allow, MAX_ALLOW, 60).map(d => d.replace(/^https?:\/\//, '').replace(/\/.*$/, '')), ruleId: current.links.ruleId
    },
    words: {
      enabled: on('words'), words: list(raw.words?.words, MAX_WORDS, 60),
      presets: Array.isArray(raw.words?.presets) ? PRESETS.filter(p => (raw.words!.presets as unknown[]).includes(p)) : [],
      ruleId: current.words.ruleId, presetRuleId: current.words.presetRuleId
    },
    reminder: { enabled: raw.reminder ? on('reminder') : current.reminder.enabled },
    autoplay: raw.autoplay ? cleanAutoplay(raw.autoplay, current.autoplay) : current.autoplay,
    transitions: raw.transitions ? cleanTransitions(raw.transitions, current.transitions) : current.transitions,
    radio: raw.radio ? cleanRadio(raw.radio, current.radio) : current.radio
  };
}

// ── AutoMod ───────────────────────────────────────────────

/** Creates, updates or removes one of our rules. Returns the rule ID to keep (null = none). */
async function syncRule(guild: Guild, ruleId: string | null, want: boolean, build: () => Parameters<Guild['autoModerationRules']['create']>[0]): Promise<string | null> {
  const rules = guild.autoModerationRules;
  const existing = ruleId ? await rules.fetch(ruleId).catch(() => null) : null;
  if (!want) {
    if (existing) await rules.delete(existing.id, 'Turned off in the DJ DIKKAT panel');
    return null;
  }
  const data = build();
  if (existing) return (await rules.edit(existing.id, data)).id;
  return (await rules.create(data)).id;
}

/**
 * Brings this server's AutoMod rules in line with the settings. Returns an error code for the
 * panel ('manage_guild', 'automod_full', 'automod_preset_taken') or null when everything is in place.
 */
async function syncAutomod(guild: Guild, f: GuildFeatures, blockedText: string): Promise<string | null> {
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild)) {
    return f.links.enabled || f.words.enabled ? 'manage_guild' : null;
  }
  const block = [{ type: AutoModerationActionType.BlockMessage, metadata: { customMessage: blockedText.slice(0, 150) } }];
  const base = { eventType: AutoModerationRuleEventType.MessageSend, actions: block, enabled: true, reason: 'DJ DIKKAT panel' };
  try {
    f.links.ruleId = await syncRule(guild, f.links.ruleId, f.links.enabled, () => ({
      ...base, name: RULE_LINKS, triggerType: AutoModerationRuleTriggerType.Keyword,
      triggerMetadata: { regexPatterns: [f.links.mode === 'all' ? LINK_RE : INVITE_RE], allowList: f.links.allow.map(d => `*${d}*`) }
    }));
    f.words.ruleId = await syncRule(guild, f.words.ruleId, f.words.enabled && f.words.words.length > 0, () => ({
      ...base, name: RULE_WORDS, triggerType: AutoModerationRuleTriggerType.Keyword,
      triggerMetadata: { keywordFilter: f.words.words }
    }));
    f.words.presetRuleId = await syncRule(guild, f.words.presetRuleId, f.words.enabled && f.words.presets.length > 0, () => ({
      ...base, name: RULE_PRESET, triggerType: AutoModerationRuleTriggerType.KeywordPreset,
      triggerMetadata: { presets: f.words.presets }
    }));
    return null;
  } catch (err) {
    const msg = errMsg(err);
    console.warn(`[AUTOMOD] guild=${guild.id} sync failed: ${msg}`);
    if (/preset/i.test(msg)) return 'automod_preset_taken';
    if (/maximum|limit/i.test(msg)) return 'automod_full';
    return 'server';
  }
}

/** Saves the panel's settings and syncs AutoMod. The error code (if any) is for the panel; what worked is kept. */
export async function saveFeatures(guild: Guild, input: unknown, blockedText: string, actor: GuildMember | null): Promise<{ features: GuildFeatures; error: string | null }> {
  const next = sanitizeFeatures(guild, input, getFeatures(guild.id), actor);
  const error = await syncAutomod(guild, next, blockedText);
  setGuildSettings(guild.id, { features: next });
  return { features: next, error };
}

// ── Member events ─────────────────────────────────────────

const UNKNOWN_MEMBER = 10007;

/**
 * Adds roles one id per call. Never pass an array to roles.add: discord.js then
 * rewrites the whole list from its cache and erases a role another bot or an
 * admin gave a moment ago. One failed role doesn't stop the others.
 */
export async function addRolesSingly(member: Pick<GuildMember, 'guild' | 'roles'>, roles: readonly string[], reason: string): Promise<void> {
  for (const id of roles) {
    try {
      await member.roles.add(id, reason);
    } catch (err) {
      console.warn(`[AUTOROLE] guild=${member.guild.id} role=${id} ${errMsg(err)}`);
      if ((err as { code?: unknown }).code === UNKNOWN_MEMBER) return; // they left: the rest would fail too
    }
  }
}

/**
 * Auto-role for a member who has passed Discord's membership screening. Never in the bot's own
 * community server (the Support bot gives its roles there), never a role that became dangerous since.
 */
export async function giveAutoroles(member: GuildMember): Promise<void> {
  if (config.homeGuildId && member.guild.id === config.homeGuildId) return;
  const { autorole } = getFeatures(member.guild.id);
  if (!autorole.enabled || member.pending || member.user.bot) return;
  const roles = autorole.roles.filter(id => {
    const role = member.guild.roles.cache.get(id);
    return !!role?.editable && !isDangerousRole(role) && !member.roles.cache.has(id);
  });
  await addRolesSingly(member, roles, 'DJ DIKKAT auto-role');
}

/** {user} {user.name} {user.tag} {server} {memberCount} {date} in a leave message, values inserted literally; at most 2000 characters. */
export function fillLeave(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(user\.name|user\.tag|user|server|memberCount|date)\}/g, (_m, key: string) => vars[key] ?? '').slice(0, 2000);
}

/** "X left the server". Names only, never pings. */
export async function onMemberLeave(member: GuildMember | PartialGuildMember): Promise<void> {
  const { leave } = getFeatures(member.guild.id);
  if (!leave.enabled || !leave.channelId || !leave.text.trim() || member.user?.bot) return;
  const channel = member.guild.channels.cache.get(leave.channelId);
  if (!channel?.isSendable()) return;
  const name = member.displayName ?? member.user?.username ?? 'Someone';
  // Function replacements: a name like "$&" or "$'" must come out as typed, not as a replace pattern.
  const vars: Record<string, string> = {
    'user': name, 'user.name': name, 'user.tag': member.user?.username ?? name,
    'server': member.guild.name, 'memberCount': String(member.guild.memberCount),
    'date': `<t:${Math.floor(Date.now() / 1000)}:D>`
  };
  const text = fillLeave(leave.text, vars);
  await channel.send({ content: text, allowedMentions: { parse: [] } }).catch(err => console.warn(`[LEAVE] guild=${member.guild.id} ${errMsg(err)}`));
}
