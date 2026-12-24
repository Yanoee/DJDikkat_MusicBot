/************************************************************
 * DJ DIKKAT - Music Bot
 * Top.gg Voter Cosmetics
 * Tracks active Top.gg voters (last 24h) for free 16-bit
 * Stage cosmetics (Golden Crown, VR Visor, Flame Aura).
 * Author: Yanoee
 ************************************************************/
import * as db from './db.ts';
import { config } from '../config.ts';

interface VoterCacheEntry { at: number; active: Set<string> }
let cache: VoterCacheEntry | null = null;
const TTL_MS = 60_000;

export async function getActiveVoters(): Promise<Set<string>> {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.active;
  const rows = await db.query<{ user_id: string }[]>(
    'SELECT user_id FROM user_votes WHERE voted_at > UTC_TIMESTAMP() - INTERVAL 24 HOUR'
  ).catch(() => []);
  const active = new Set<string>([...config.ownerIds, ...rows.map(r => r.user_id)]);
  cache = { at: now, active };
  return active;
}
