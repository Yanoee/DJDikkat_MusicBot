/************************************************************
 * DJ DIKKAT v8.0.0 - Guild Vote-to-Skip State
 * Tracks per-track skip votes for guilds with Vote-to-Skip on.
 * Automatically resets on track change and ignores users who
 * left the voice channel.
 * Author: Yanoee
 ************************************************************/
import type { Guild } from 'discord.js';
import type { GuildState } from './state.ts';
import { getV8Settings } from '../services/v8-settings.ts';
import { skipVotesNeeded } from './queue-fair.ts';

interface VoteBucket {
  seq: number;
  voters: Set<string>;
}

const buckets = new Map<string, VoteBucket>();

function activeListenerIds(guild: Guild, state: GuildState): Set<string> {
  const vcId = state.voiceChannelId ?? guild.members.me?.voice.channelId ?? null;
  if (!vcId) return new Set();
  const ch = guild.channels.cache.get(vcId);
  if (!ch?.isVoiceBased()) return new Set();
  return new Set([...ch.members.values()].filter(m => !m.user.bot).map(m => m.id));
}

export function clearSkipVotes(guildId: string): void {
  buckets.delete(guildId);
}

export function getSkipVoteSummary(guild: Guild | undefined, state: GuildState): { votes: number; needed: number } | null {
  if (!guild || !state.current) return null;
  const vs = getV8Settings(guild.id).voteSkip;
  if (!vs.enabled) return null;
  const listeners = activeListenerIds(guild, state);
  if (listeners.size <= 2) return null;
  const b = buckets.get(guild.id);
  const votes = b && b.seq === state.trackSeq ? [...b.voters].filter(id => listeners.has(id)).length : 0;
  return { votes, needed: skipVotesNeeded(listeners.size, vs.ratio) };
}

export function castSkipVote(guild: Guild, state: GuildState, userId: string):
  | { status: 'direct' }
  | { status: 'passed' | 'voted' | 'already'; votes: number; needed: number } {
  const vs = getV8Settings(guild.id).voteSkip;
  if (!vs.enabled) return { status: 'direct' };

  const listeners = activeListenerIds(guild, state);
  if (listeners.size <= 2) return { status: 'direct' };

  let b = buckets.get(guild.id);
  if (!b || b.seq !== state.trackSeq) {
    b = { seq: state.trackSeq, voters: new Set() };
    buckets.set(guild.id, b);
  }
  const already = b.voters.has(userId);
  b.voters.add(userId);

  const votes = [...b.voters].filter(id => listeners.has(id)).length;
  const needed = skipVotesNeeded(listeners.size, vs.ratio);
  if (votes >= needed) {
    buckets.delete(guild.id);
    return { status: 'passed', votes, needed };
  }
  return { status: already ? 'already' : 'voted', votes, needed };
}
