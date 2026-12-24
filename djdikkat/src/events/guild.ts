/************************************************************
 * DJ DIKKAT - Music Bot
 * Guild + voice events
 * Directory sync on join/leave/update, join/leave events for the
 * public stats, the setup card, and leaving voice when the last
 * human leaves (after a short grace, in case they come back).
 * Author: Yanoee
 ************************************************************/
import type { Client, Guild, VoiceState } from 'discord.js';
import { peekState } from '../music/state.ts';
import { disconnectGuild, togglePause } from '../music/player.ts';
import { getV8Settings } from '../services/v8-settings.ts';
import { keepsVoice } from '../music/home.ts';
import { sendAnnouncement, sendSetupCard } from '../services/announcement.ts';
import { enableDefaultWelcome } from '../services/greeting.ts';
import { enableDjMode } from '../services/access.ts';
import * as memory from '../services/memory.ts';
import * as db from '../services/db.ts';
import { errMsg } from '../lib/errors.ts';

export async function onGuildCreate(guild: Guild): Promise<void> {
  db.background(memory.syncGuildInfo(guild, true), `sync joined guild ${guild.id}`);
  memory.recordGuildEvent(guild, 'join');
  if (enableDefaultWelcome(guild)) console.log(`[WELCOME] guild=${guild.id} greetings on by default in #${guild.systemChannel?.name}`);
  const dj = await enableDjMode(guild).catch(() => null);
  if (dj?.applied) console.log(`[DJMODE] guild=${guild.id} normal mode on join, role=${dj.roleId ?? 'none'}${dj.created ? ' (created)' : ''}`);
  await sendSetupCard(guild);
  await sendAnnouncement(guild).catch(err => console.error(`Failed to announce in guild ${guild.id}:`, err));
}

export function onGuildDelete(guild: Guild): void {
  db.background(memory.syncGuildInfo(guild, false), `sync left guild ${guild.id}`);
  // A Discord outage makes a server unavailable for a while; that isn't leaving it.
  if (guild.available !== false) memory.recordGuildEvent(guild, 'leave');
}

export function onGuildUpdate(guild: Guild): void {
  db.background(memory.syncGuildInfo(guild, true), `sync updated guild ${guild.id}`);
}

// ── Joins while the bot was offline ─────────────────────────
// Discord sends no join event for a server that added the bot while it was
// down: at login it's simply in the guild list. Those get the same welcome a
// live join gets, but only when it's certain they are new: joined after the
// bot was last seen running, within the last week, and with no join recorded.

export const MISSED_JOIN_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const MISSED_JOIN_DELAY_MS = 15_000; // after the startup work, not in the middle of it

/** Pure (tests/playback-rules.test.ts): a server that joined while the bot was offline. */
export function joinedWhileOffline(joinedAt: number | null, lastAliveAt: number | null, now: number): boolean {
  if (!joinedAt || !lastAliveAt) return false; // no reference point: never guess
  return joinedAt > lastAliveAt && joinedAt <= now && now - joinedAt <= MISSED_JOIN_MAX_AGE_MS;
}

/** At login: welcome the servers that joined while the bot was down. Never touches older servers. */
export function catchUpMissedJoins(client: Client<true>, lastAliveAt: number | null): void {
  setTimeout(() => {
    void (async () => {
      const now = Date.now();
      const candidates = [...client.guilds.cache.values()].filter(g => g.available && joinedWhileOffline(g.joinedTimestamp, lastAliveAt, now));
      if (!candidates.length) return;
      // A join row means the live event did come (or an earlier start already caught it up).
      const rows = await db.query<{ guild_id: string }[]>(
        "SELECT DISTINCT guild_id FROM guild_events WHERE kind = 'join' AND guild_id IN (?)", [candidates.map(g => g.id)]);
      const known = new Set(rows.map(r => String(r.guild_id)));
      const fresh = candidates.filter(g => !known.has(g.id));
      if (!fresh.length) return;
      console.log(`[GUILD] ${fresh.length} server(s) added the bot while it was offline, welcoming them now`);
      for (const guild of fresh) await onGuildCreate(guild).catch(err => console.error(`[GUILD] catch-up join ${guild.id} failed:`, errMsg(err)));
    })().catch(err => console.error('[GUILD] offline join check failed:', errMsg(err)));
  }, MISSED_JOIN_DELAY_MS).unref();
}

// ── Voice ───────────────────────────────────────────────────

/** How long the bot stays after the last human left, in case they come back (a reconnect, a channel hop). */
export const LAST_HUMAN_GRACE_MS = 30_000;
const leaveTimers = new Map<string, NodeJS.Timeout>(); // guildId -> pending leave
const idlePauseTimers = new Map<string, NodeJS.Timeout>();
const idleAutoPaused = new Set<string>();
const SMART_IDLE_PAUSE_MS = 5 * 60_000;

export async function onVoiceStateUpdate(newState: VoiceState): Promise<void> {
  const guild = newState.guild;
  const state = peekState(guild.id);
  if (!state?.player || !state.voiceChannelId) return cancelLeave(guild.id);

  const channel = guild.channels.cache.get(state.voiceChannelId);
  if (!channel?.isVoiceBased()) return;

  const humans = channel.members.filter(m => !m.user.bot).size;
  console.debug(`[VOICE] guild=${guild.id} channel=${channel.id} humans=${humans}`);
  if (keepsVoice(guild.id, channel.id)) return cancelLeave(guild.id); // the home server's 24/7 channel never leaves (music/home.ts)

  // Free 24/7 Stay-in-VC Mode with Smart Idle Saver (0 CPU/bandwidth while VC is empty)
  if (getV8Settings(guild.id).stay247.enabled) {
    cancelLeave(guild.id);
    if (humans > 0) {
      const pt = idlePauseTimers.get(guild.id);
      if (pt) { clearTimeout(pt); idlePauseTimers.delete(guild.id); }
      if (idleAutoPaused.delete(guild.id) && state.current && state.paused) {
        void togglePause(guild.id).catch(() => {});
      }
      return;
    }
    if (state.current && !state.paused && !idlePauseTimers.has(guild.id)) {
      const pt = setTimeout(() => {
        idlePauseTimers.delete(guild.id);
        const cur = peekState(guild.id);
        if (!cur?.player || !cur.current || cur.paused || !cur.voiceChannelId) return;
        const room = guild.channels.cache.get(cur.voiceChannelId);
        if (!room?.isVoiceBased() || room.members.some(m => !m.user.bot)) return;
        idleAutoPaused.add(guild.id);
        void togglePause(guild.id).catch(() => {});
      }, SMART_IDLE_PAUSE_MS);
      pt.unref?.();
      idlePauseTimers.set(guild.id, pt);
    }
    return;
  }
  if (humans > 0) return cancelLeave(guild.id);
  if (leaveTimers.has(guild.id)) return;
  console.debug(`[VOICE] guild=${guild.id} — last human left, leaving in ${LAST_HUMAN_GRACE_MS / 1000}s unless someone comes back`);
  const timer = setTimeout(() => {
    leaveTimers.delete(guild.id);
    // Still the same session, still in that channel, still nobody there.
    const now = peekState(guild.id);
    if (now !== state || !now.player || now.disconnecting || !now.voiceChannelId) return;
    const room = guild.channels.cache.get(now.voiceChannelId);
    if (!room?.isVoiceBased() || keepsVoice(guild.id, room.id)) return;
    if (room.members.some(m => !m.user.bot)) return;
    console.debug(`[VOICE] guild=${guild.id} — nobody came back, disconnecting`);
    disconnectGuild(guild.id).catch(err => console.error(`[VOICE] leave in guild ${guild.id} failed:`, errMsg(err)));
  }, LAST_HUMAN_GRACE_MS);
  timer.unref?.();
  leaveTimers.set(guild.id, timer);
}

function cancelLeave(guildId: string): void {
  const timer = leaveTimers.get(guildId);
  if (!timer) return;
  clearTimeout(timer);
  leaveTimers.delete(guildId);
}
