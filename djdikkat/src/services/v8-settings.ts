/************************************************************
 * DJ DIKKAT v8.0.0 - Modular Guild Settings
 * Stores voteSkip, fairQueue, stay247, queue guards, and
 * button-based requestChannel inside the existing guilds.features
 * JSON column with zero breaking schema migrations.
 * Author: Yanoee
 ************************************************************/
import { getGuildMemory, setGuildSettings } from './memory.ts';

export interface VoteSkipSettings {
  enabled: boolean;
  ratio: number; // 0.3..1.0, default 0.5
}

export interface FairQueueSettings {
  enabled: boolean;
}

export interface Stay247Settings {
  enabled: boolean;
  channelId: string | null;
}

export interface QueueGuardSettings {
  noDuplicates: boolean;
  maxDurationMin: number; // 0 = unlimited, max 240
  maxPerUser: number;     // 0 = unlimited, max 50
}

export interface RequestChannelSettings {
  channelId: string | null;
  messageId: string | null;
}

export interface GuildV8Settings {
  voteSkip: VoteSkipSettings;
  fairQueue: FairQueueSettings;
  stay247: Stay247Settings;
  guards: QueueGuardSettings;
  requestChannel: RequestChannelSettings;
}

export const DEFAULT_V8: GuildV8Settings = {
  voteSkip: { enabled: false, ratio: 0.5 },
  fairQueue: { enabled: false },
  stay247: { enabled: false, channelId: null },
  guards: { noDuplicates: false, maxDurationMin: 0, maxPerUser: 0 },
  requestChannel: { channelId: null, messageId: null }
};

const SNOWFLAKE = /^\d{17,20}$/;

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function cleanSnowflake(v: unknown): string | null {
  return typeof v === 'string' && SNOWFLAKE.test(v) ? v : null;
}

export function cleanV8Settings(raw: unknown, current: GuildV8Settings = DEFAULT_V8): GuildV8Settings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const vs = (o.voteSkip && typeof o.voteSkip === 'object' ? o.voteSkip : {}) as Record<string, unknown>;
  const fq = (o.fairQueue && typeof o.fairQueue === 'object' ? o.fairQueue : {}) as Record<string, unknown>;
  const s247 = (o.stay247 && typeof o.stay247 === 'object' ? o.stay247 : {}) as Record<string, unknown>;
  const gd = (o.guards && typeof o.guards === 'object' ? o.guards : {}) as Record<string, unknown>;
  const rc = (o.requestChannel && typeof o.requestChannel === 'object' ? o.requestChannel : {}) as Record<string, unknown>;

  return {
    voteSkip: {
      enabled: typeof vs.enabled === 'boolean' ? vs.enabled : current.voteSkip.enabled,
      ratio: Math.round(clampNum(vs.ratio, 0.3, 1, current.voteSkip.ratio) * 100) / 100
    },
    fairQueue: {
      enabled: typeof fq.enabled === 'boolean' ? fq.enabled : current.fairQueue.enabled
    },
    stay247: {
      enabled: typeof s247.enabled === 'boolean' ? s247.enabled : current.stay247.enabled,
      channelId: 'channelId' in s247 ? cleanSnowflake(s247.channelId) : current.stay247.channelId
    },
    guards: {
      noDuplicates: typeof gd.noDuplicates === 'boolean' ? gd.noDuplicates : current.guards.noDuplicates,
      maxDurationMin: Math.round(clampNum(gd.maxDurationMin, 0, 240, current.guards.maxDurationMin)),
      maxPerUser: Math.round(clampNum(gd.maxPerUser, 0, 50, current.guards.maxPerUser))
    },
    requestChannel: {
      channelId: 'channelId' in rc ? cleanSnowflake(rc.channelId) : current.requestChannel.channelId,
      messageId: 'messageId' in rc ? cleanSnowflake(rc.messageId) : current.requestChannel.messageId
    }
  };
}

export function getV8Settings(guildId: string): GuildV8Settings {
  const features = (getGuildMemory(guildId).settings.features ?? {}) as Record<string, unknown>;
  return cleanV8Settings(features.v8, DEFAULT_V8);
}

export function saveV8Settings(guildId: string, patch: Partial<GuildV8Settings>): GuildV8Settings {
  const existing = (getGuildMemory(guildId).settings.features ?? {}) as Record<string, unknown>;
  const cur = cleanV8Settings(existing.v8, DEFAULT_V8);
  const next = cleanV8Settings({
    voteSkip: patch.voteSkip ? { ...cur.voteSkip, ...patch.voteSkip } : cur.voteSkip,
    fairQueue: patch.fairQueue ? { ...cur.fairQueue, ...patch.fairQueue } : cur.fairQueue,
    stay247: patch.stay247 ? { ...cur.stay247, ...patch.stay247 } : cur.stay247,
    guards: patch.guards ? { ...cur.guards, ...patch.guards } : cur.guards,
    requestChannel: patch.requestChannel ? { ...cur.requestChannel, ...patch.requestChannel } : cur.requestChannel
  }, cur);
  setGuildSettings(guildId, { features: { ...existing, v8: next } as never });
  return next;
}

/** Return all guilds that currently have 24/7 Stay-in-VC enabled with a channelId. */
export function listStay247Guilds(guildIds: Iterable<string>): { guildId: string; channelId: string }[] {
  const out: { guildId: string; channelId: string }[] = [];
  for (const guildId of guildIds) {
    const s = getV8Settings(guildId).stay247;
    if (s.enabled && s.channelId) out.push({ guildId, channelId: s.channelId });
  }
  return out;
}
