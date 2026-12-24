/************************************************************
 * DJ DIKKAT v8.0.0 - Fair Queue, Queue Guards & Helpers
 * Pure, unit-tested round-robin interleaving, queue guards
 * (duplicate, max duration, max per user), seek parser, and
 * vote-skip threshold math.
 * Author: Yanoee
 ************************************************************/
import type { QueueTrack } from '../lib/types.ts';
import type { QueueGuardSettings } from '../services/v8-settings.ts';

/**
 * Interleaves incoming tracks into an existing human queue by requester round index
 * so User B's 1st track slots ahead of User A's 2nd-10th tracks while keeping strict
 * FIFO order within each round.
 */
export function insertFair<T extends { requesterId?: string }>(existing: readonly T[], incoming: readonly T[]): T[] {
  const all = [...existing, ...incoming];
  const counts = new Map<string, number>();
  const tagged = all.map((track, idx) => {
    const who = track.requesterId || '__anon__';
    const round = counts.get(who) ?? 0;
    counts.set(who, round + 1);
    return { track, round, idx };
  });
  tagged.sort((a, b) => a.round - b.round || a.idx - b.idx);
  return tagged.map(t => t.track);
}

export interface GuardResult {
  allowed: QueueTrack[];
  blockedReason: 'duplicate' | 'too_long' | 'user_limit' | null;
  blockedLimit?: number;
}

/** Filters incoming tracks against per-guild Queue Smart Guards. */
export function applyQueueGuards(
  current: QueueTrack | null,
  queue: readonly QueueTrack[],
  incoming: readonly QueueTrack[],
  requesterId: string,
  guards: QueueGuardSettings
): GuardResult {
  const seenUris = new Set<string>();
  if (guards.noDuplicates) {
    if (current?.info.uri) seenUris.add(current.info.uri);
    for (const q of queue) if (q.info.uri) seenUris.add(q.info.uri);
  }

  let userQueued = guards.maxPerUser > 0
    ? queue.filter(q => !q.autoplay && !q.seed && q.requesterId === requesterId).length
    : 0;

  const allowed: QueueTrack[] = [];
  let blockedReason: GuardResult['blockedReason'] = null;
  let blockedLimit: number | undefined;

  for (const tr of incoming) {
    if (guards.noDuplicates && tr.info.uri && seenUris.has(tr.info.uri)) {
      blockedReason ??= 'duplicate';
      continue;
    }
    if (guards.maxDurationMin > 0 && !tr.info.isStream && tr.info.length > guards.maxDurationMin * 60_000) {
      blockedReason ??= 'too_long';
      blockedLimit ??= guards.maxDurationMin;
      continue;
    }
    if (guards.maxPerUser > 0 && userQueued >= guards.maxPerUser) {
      blockedReason ??= 'user_limit';
      blockedLimit ??= guards.maxPerUser;
      continue;
    }
    if (tr.info.uri) seenUris.add(tr.info.uri);
    userQueued++;
    allowed.push(tr);
  }

  return { allowed, blockedReason, blockedLimit };
}

/** Parses "1:30", "01:02:03", "90", or "90s" into milliseconds; returns null on invalid input. */
export function parseSeekTime(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/s$/, '');
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const parts = s.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some(p => !/^\d{1,2}$/.test(p))) return null;
  const nums = parts.map(Number);
  if (parts.length === 2) {
    const [m, sec] = nums;
    if (sec! >= 60) return null;
    return (m! * 60 + sec!) * 1000;
  }
  const [h, m, sec] = nums;
  if (m! >= 60 || sec! >= 60) return null;
  return (h! * 3600 + m! * 60 + sec!) * 1000;
}

/** Required votes to skip given active human listener count and configured ratio. */
export function skipVotesNeeded(listeners: number, ratio = 0.5): number {
  if (listeners <= 2) return 1;
  return Math.max(2, Math.ceil(listeners * Math.min(1, Math.max(0.3, ratio))));
}
