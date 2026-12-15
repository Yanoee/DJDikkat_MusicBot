/************************************************************
 * DJ DIKKAT - Music Bot
 * Access rules
 * Per-guild "who may use what, where", set on the web panel.
 * One check serves slash commands, player buttons and voice
 * joins. Manage Server / Administrator always pass, so nobody
 * can lock the server's admins out.
 * Author: Yanoee
 ************************************************************/
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Guild, GuildMember } from 'discord.js';
import { getGuildMemory, setGuildSettings } from './memory.ts';
import { peekState } from '../music/state.ts';
import type { MessageKey, Vars } from '../i18n/index.ts';

/** Everything a rule can be set for. /language, /panel and /health stay Manage Server / Admin only. */
export const PERM_KEYS = ['play', 'playlist', 'pause', 'skip', 'stop', 'disconnect', 'loop', 'shuffle', 'filter', 'autoplay', 'transitions', 'radio', 'clear', 'queue', 'history', 'stats'] as const;
export type PermKey = typeof PERM_KEYS[number];

export interface CommandRule {
  enabled: boolean;
  who: 'everyone' | 'dj' | 'roles'; // 'roles' with no roles = admins only
  roles: string[];
  channels: string[];               // [] = the server's music text channels
}

/** Web panel access for people without Manage Server. Level 1 = everything but this list, level 2 = Player, Playlists, History. */
export interface PanelGrant {
  type: 'role' | 'user';
  id: string;
  level: 1 | 2;
  name?: string;    // users only: display name and avatar when the grant was saved
  avatar?: string;
  invite?: 'sent' | 'failed';   // users only: how the invite DM went
  role?: string;                // users only: the Discord role the panel gave them (taken back on removal)
}
export type PanelLevel = 'admin' | 'full' | 'dj';
export const PANEL_RANK: Record<PanelLevel, number> = { dj: 1, full: 2, admin: 3 };

export interface GuildPermissions {
  djRoles: string[];
  textChannels: string[];  // [] = any channel
  voiceChannels: string[]; // [] = any voice channel
  commands: Partial<Record<PermKey, CommandRule>>;
  panel: PanelGrant[];
}

export interface Denial { key: MessageKey; vars?: Vars }

const MAX_ROLES = 25;
const MAX_CHANNELS = 50;
const MAX_PANEL_USERS = 50;
const DEFAULT_RULE: CommandRule = { enabled: true, who: 'everyone', roles: [], channels: [] };

export const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
export const VOICE_TYPES = [ChannelType.GuildVoice, ChannelType.GuildStageVoice];

export function emptyPermissions(): GuildPermissions {
  return { djRoles: [], textChannels: [], voiceChannels: [], commands: {}, panel: [] };
}

/** Normal mode: everyone plays, pauses and skips their own song; the rest needs a DJ role. Same as the panel's "Normal" preset. */
export const NORMAL_DJ_KEYS = ['skip', 'stop', 'disconnect', 'loop', 'shuffle', 'filter', 'autoplay', 'transitions', 'radio', 'clear'] as const satisfies readonly PermKey[];

export function normalPermissions(djRoleId: string | null): GuildPermissions {
  const commands = Object.fromEntries(NORMAL_DJ_KEYS.map(k => [k, { enabled: true, who: 'dj', roles: [], channels: [] } satisfies CommandRule]));
  return { ...emptyPermissions(), djRoles: djRoleId ? [djRoleId] : [], commands };
}

/** Alone with the bot in its voice channel: nobody else to disturb, so DJ rules don't apply. */
function aloneWithBot(member: GuildMember): boolean {
  const channel = member.guild.members.me?.voice.channel;
  return !!channel && member.voice.channelId === channel.id && channel.members.filter(m => !m.user.bot).size === 1;
}

/** Skipping a song you added yourself never needs a DJ role. */
const ownSong = (member: GuildMember) => peekState(member.guild.id)?.current?.requesterId === member.id;

export function getPermissions(guildId: string): GuildPermissions {
  return { ...emptyPermissions(), ...getGuildMemory(guildId).settings.permissions };
}

/**
 * Once, when /transitions arrived: servers that had saved rules before it got
 * the transitions rule of their autoplay (same kind of control), so a server
 * that kept autoplay to DJs doesn't suddenly let everyone change transitions.
 * Returns how many servers got a copy.
 */
export function migrateTransitionsRule(guildIds: Iterable<string>): number {
  return copyAutoplayRule(guildIds, 'transitions');
}

/** Once, when /radio arrived: the same copy for the radio host rule (its own config flag, see events/ready.ts). */
export function migrateRadioRule(guildIds: Iterable<string>): number {
  return copyAutoplayRule(guildIds, 'radio');
}

/** Gives `key` the server's saved autoplay rule where it has one and `key` has none yet. */
function copyAutoplayRule(guildIds: Iterable<string>, key: PermKey): number {
  let copied = 0;
  for (const guildId of guildIds) {
    const saved = getGuildMemory(guildId).settings.permissions;
    const autoplay = saved?.commands?.autoplay;
    if (!saved || !autoplay || saved.commands[key]) continue;
    setGuildSettings(guildId, { permissions: { ...saved, commands: { ...saved.commands, [key]: { ...autoplay } } } });
    copied++;
  }
  return copied;
}

export function isManager(member: GuildMember): boolean {
  return member.permissions.has(PermissionFlagsBits.ManageGuild) || member.permissions.has(PermissionFlagsBits.Administrator);
}

/** What this member may do on the web panel: admin (Manage Server), full (level 1), dj (level 2) or nothing. */
export function panelLevel(member: GuildMember): PanelLevel | null {
  if (isManager(member)) return 'admin';
  let level: PanelLevel | null = null;
  for (const g of getPermissions(member.guild.id).panel) {
    if (g.type === 'user' ? g.id !== member.id : !member.roles.cache.has(g.id)) continue;
    if (g.level === 1) return 'full';
    level = 'dj';
  }
  return level;
}

const roleList = (ids: string[]) => ids.map(id => `<@&${id}>`).join(' ');
const channelList = (ids: string[]) => ids.map(id => `<#${id}>`).join(' ');

/**
 * Why this member may not use `key` here, or null when they may.
 * channelId is the text channel of a slash command; buttons pass null
 * (they live on the player card, wherever it is).
 */
export function denial(member: GuildMember, key: PermKey, channelId: string | null): Denial | null {
  if (isManager(member)) return null;
  const perms = getPermissions(member.guild.id);
  const rule = { ...DEFAULT_RULE, ...perms.commands[key] };
  if (!rule.enabled) return { key: 'perm.disabled' };

  const channels = rule.channels.length ? rule.channels : perms.textChannels;
  if (channelId && channels.length) {
    const channel = member.guild.channels.cache.get(channelId);
    const where = channel?.isThread() ? channel.parentId : channelId;
    if (!where || !channels.includes(where)) return { key: 'perm.channel', vars: { channels: channelList(channels) } };
  }

  const roles = rule.who === 'dj' ? perms.djRoles : rule.who === 'roles' ? rule.roles : null;
  if (rule.who === 'roles' && !roles?.length) return { key: 'perm.admins' };
  if (rule.who === 'dj' && (aloneWithBot(member) || (key === 'skip' && ownSong(member)))) return null;
  if (roles?.length && !roles.some(id => member.roles.cache.has(id))) return { key: 'perm.role', vars: { roles: roleList(roles) } };
  return null;
}

/**
 * Normal mode for a server that never saved its own rules: a "DJ" role (an existing one
 * with that name, else a new one when the bot may manage roles) and the Normal preset.
 * Without a role the DJ rules let everyone through until an admin picks one.
 */
export async function enableDjMode(guild: Guild): Promise<{ applied: boolean; roleId: string | null; created: boolean }> {
  if (getGuildMemory(guild.id).settings.permissions) return { applied: false, roleId: null, created: false };
  let role = guild.roles.cache.find(r => !r.managed && r.id !== guild.id && r.name.toLowerCase() === 'dj') ?? null;
  let created = false;
  if (!role && guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    role = await guild.roles.create({ name: 'DJ', color: 0x3b82c4, permissions: [], reason: 'DJ DIKKAT: DJ role for music controls' }).catch(() => null);
    created = !!role;
  }
  savePermissions(guild.id, normalPermissions(role?.id ?? null));
  return { applied: true, roleId: role?.id ?? null, created };
}

/** Why the bot may not be called into this voice channel by this member, or null. */
export function voiceDenial(member: GuildMember, voiceChannelId: string): Denial | null {
  if (isManager(member)) return null;
  const { voiceChannels } = getPermissions(member.guild.id);
  return voiceChannels.length && !voiceChannels.includes(voiceChannelId)
    ? { key: 'perm.voice', vars: { channels: channelList(voiceChannels) } }
    : null;
}

// ── Saving from the web panel ─────────────────────────────

const ids = (value: unknown, valid: (id: string) => boolean, max: number): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && valid(v)))].slice(0, max) : [];

/** Keeps only known keys and IDs that exist in this guild right now. */
export function sanitizePermissions(guild: Guild, input: unknown): GuildPermissions {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const isRole = (id: string) => id !== guild.id && guild.roles.cache.has(id);
  const isText = (id: string) => TEXT_TYPES.includes(guild.channels.cache.get(id)?.type as ChannelType);
  const isVoice = (id: string) => VOICE_TYPES.includes(guild.channels.cache.get(id)?.type as ChannelType);

  const commands: GuildPermissions['commands'] = {};
  const rawCommands = (raw.commands && typeof raw.commands === 'object' ? raw.commands : {}) as Record<string, unknown>;
  for (const key of PERM_KEYS) {
    const r = rawCommands[key];
    if (!r || typeof r !== 'object') continue;
    const rule = r as Record<string, unknown>;
    const who = rule.who === 'dj' || rule.who === 'roles' ? rule.who : 'everyone';
    const clean: CommandRule = {
      enabled: rule.enabled !== false,
      who,
      roles: who === 'roles' ? ids(rule.roles, isRole, MAX_ROLES) : [],
      channels: ids(rule.channels, isText, MAX_CHANNELS)
    };
    // Rules equal to the default aren't stored.
    if (!clean.enabled || clean.who !== 'everyone' || clean.channels.length) commands[key] = clean;
  }
  return {
    djRoles: ids(raw.djRoles, isRole, MAX_ROLES),
    textChannels: ids(raw.textChannels, isText, MAX_CHANNELS),
    voiceChannels: ids(raw.voiceChannels, isVoice, MAX_CHANNELS),
    commands,
    panel: getPermissions(guild.id).panel   // only admins change it, through sanitizePanel
  };
}

// Discord's "this member / user doesn't exist (here)": the only answers that drop a saved person.
const GONE_CODES = new Set([10007, 10013]);

/**
 * Panel access list from the panel: roles that exist, members that are really here (name and avatar read from Discord).
 * A person already on the list stays when Discord can't be asked right now (timeout, rate limit, outage), with
 * the name and avatar saved before; only Unknown Member / Unknown User take them off.
 */
export async function sanitizePanel(guild: Guild, input: unknown): Promise<PanelGrant[]> {
  const out: PanelGrant[] = [];
  const seen = new Set<string>();
  const saved = new Map(getPermissions(guild.id).panel.filter(g => g.type === 'user').map(g => [g.id, g]));
  let roles = 0, users = 0;
  for (const raw of Array.isArray(input) ? input : []) {
    if (!raw || typeof raw !== 'object') continue;
    const { type, id, level } = raw as Record<string, unknown>;
    if ((level !== 1 && level !== 2) || typeof id !== 'string' || seen.has(`${type}:${id}`)) continue;
    if (type === 'role' && roles < MAX_ROLES && id !== guild.id && guild.roles.cache.has(id) && !guild.roles.cache.get(id)!.managed) {
      roles++;
      out.push({ type, id, level });
    } else if (type === 'user' && users < MAX_PANEL_USERS && /^\d{17,20}$/.test(id)) {
      let gone = false;
      const member = await guild.members.fetch(id).catch((err: { code?: unknown }) => {
        gone = GONE_CODES.has(Number(err?.code));
        return null;
      });
      const before = saved.get(id);
      if (member) {
        if (member.user.bot) continue;
        out.push({ type, id, level, name: member.displayName.slice(0, 100), avatar: member.displayAvatarURL({ size: 64 }) });
      } else if (!gone && before) {
        out.push({ type, id, level, ...(before.name ? { name: before.name } : {}), ...(before.avatar ? { avatar: before.avatar } : {}) });
      } else continue;
      users++;
    } else continue;
    seen.add(`${type}:${id}`);
  }
  return out;
}

export function savePermissions(guildId: string, perms: GuildPermissions): void {
  const empty = !perms.djRoles.length && !perms.textChannels.length && !perms.voiceChannels.length && !Object.keys(perms.commands).length && !perms.panel.length;
  setGuildSettings(guildId, { permissions: empty ? null : perms });
}
