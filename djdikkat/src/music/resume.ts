/************************************************************
 * DJ DIKKAT - Music Bot
 * Restart resume
 * Keeps the music going through deploys and restarts. Every
 * 30 s and on shutdown, each playing server's song, position
 * and queue are saved (bot_config "playback"). NodeLink keeps
 * our players for 60 s after we drop, and the next start
 * hands it the same session id, so songs keep playing while
 * the bot is away; restorePlayback() then takes each server
 * back over, or starts its song again where it was.
 * A save never replaces a good one with an emptier picture:
 * nothing is written before the startup restore is done, nor
 * while NodeLink is away (servers then wait in voice and the
 * save from the moment it dropped is the one that counts).
 * Author: Yanoee
 ************************************************************/
import { Node } from 'shoukaku';
import type { Client } from 'discord.js';
import { getConfig, saveConfigNow, setConfig } from '../services/config-store.ts';
import type { PlaybackSnapshot } from '../services/config-store.ts';
import { peekState } from './state.ts';
import { disconnectGuild, isNodeDown, pickNode, restorePlayback, savePlayback } from './player.ts';
import type { RemotePlayer } from './player.ts';
import { errMsg } from '../lib/errors.ts';

export const RESUME_TIMEOUT_S = 60;        // NodeLink keeps our players this long after we drop
const SAVE_EVERY_MS = 30_000;              // crash cover; a normal shutdown saves fresh
const MAX_AGE_MS = 10 * 60 * 1000;         // an older save isn't played back (the bot was down a while)
const NODE_WAIT_MS = 20_000;
const POSITIONS_TIMEOUT_MS = 1500;

let pendingSession: string | null = null;
let sessionResumed = false;
let saveTimer: NodeJS.Timeout | null = null;
let lastSavedEmpty = false;
let restoreDone = false; // restoreAfterRestart finished: until then the saved playback is still the one to bring back

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Call after the DB is loaded and before login. Shoukaku resumes a NodeLink
 * session only within one process (a new Node starts without an id), so the
 * saved id is slipped into the first connect.
 */
export function installSessionResume(): void {
  pendingSession = getConfig('playback')?.nodeSessionId ?? null;
  const connect = Node.prototype.connect;
  Node.prototype.connect = function (this: Node) {
    if (pendingSession && !this.sessionId) this.sessionId = pendingSession;
    pendingSession = null;
    return connect.call(this);
  };
}

/** Shoukaku 'ready': did NodeLink take our old session back? */
export function onNodeReady(resumed: boolean): void {
  if (resumed) sessionResumed = true;
}

function snapshot(client: Client, reason: PlaybackSnapshot['reason'], positions = new Map<string, number>()): PlaybackSnapshot {
  const node = pickNode(client) ?? [...client.shoukaku.nodes.values()][0];
  return { savedAt: Date.now(), reason, nodeSessionId: node?.sessionId ?? null, guilds: savePlayback(positions) };
}

/** NodeLink's own position for every player (more exact than Shoukaku's last update). */
async function livePositions(client: Client): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const node = pickNode(client);
  if (!node) return out;
  const players = await Promise.race([node.rest.getPlayers().catch(() => []), delay(POSITIONS_TIMEOUT_MS).then(() => [])]) as RemotePlayer[];
  // An empty player reports 0; keep Shoukaku's last known position for those.
  for (const p of players) if (p.track && typeof p.state?.position === 'number') out.set(p.guildId, p.state.position);
  return out;
}

/** False while a write would replace the save that matters with a worse one (see the header). */
export function mayOverwrite(restored: boolean, nodeDown: boolean): boolean {
  return restored && !nodeDown;
}

function saveNow(client: Client): void {
  if (!mayOverwrite(restoreDone, isNodeDown() || !pickNode(client))) return;
  const snap = snapshot(client, 'periodic');
  if (!snap.guilds.length && lastSavedEmpty) return; // nothing playing, already saved that
  lastSavedEmpty = !snap.guilds.length;
  setConfig('playback', snap);
}

function startSaving(client: Client): void {
  if (saveTimer) clearInterval(saveTimer);
  saveNow(client);
  saveTimer = setInterval(() => saveNow(client), SAVE_EVERY_MS);
}

/** Shutdown only: no periodic save after the final one. */
export function stopSaving(): void {
  if (saveTimer) clearInterval(saveTimer);
  saveTimer = null;
}

/**
 * Saves what's playing, for the next start; players and voice stay up. Used on
 * SIGTERM / SIGINT and by the updater (POST /prepare-restart) right before it
 * stops the bot, so the periodic save keeps running. Returns how many servers
 * were saved; 0 without a write while the restore is still running or
 * NodeLink is away (the save that's there is the better one then).
 */
export async function saveForRestart(client: Client): Promise<number> {
  if (!mayOverwrite(restoreDone, isNodeDown() || !pickNode(client))) {
    console.warn(`[RESUME] not saved: ${restoreDone ? 'NodeLink is away' : 'the startup restore is still running'}, the last save stays`);
    return 0;
  }
  const snap = snapshot(client, 'shutdown', await livePositions(client));
  await saveConfigNow('playback', snap);
  lastSavedEmpty = !snap.guilds.length;
  return snap.guilds.length;
}

/**
 * NodeLink just dropped (servers wait in voice, see player.ts nodeLost): save
 * where every song was, before the periodic save pauses for the outage. Also
 * runs once more before the 5-minute give-up lets those servers go.
 */
export async function saveNodeLoss(client: Client): Promise<number> {
  if (!restoreDone) return 0;
  const snap = snapshot(client, 'periodic');
  if (!snap.guilds.length) return 0; // nothing waiting: the last save stays
  await saveConfigNow('playback', snap);
  lastSavedEmpty = false;
  return snap.guilds.length;
}

/** Leaves voice in a server we didn't bring back (NodeLink's player and Discord's voice state). */
async function dropLeftover(client: Client, guildId: string, remote: boolean): Promise<void> {
  if (remote) await pickNode(client)?.rest.destroyPlayer(guildId).catch(() => {});
  const guild = client.guilds.cache.get(guildId);
  if (guild?.members.me?.voice.channelId) {
    guild.shard.send({ op: 4, d: { guild_id: guildId, channel_id: null, self_mute: false, self_deaf: false } });
  }
}

/** After login: bring back what was playing before the restart, then start the periodic save (also when the restore failed). */
export async function restoreAfterRestart(client: Client<true>): Promise<void> {
  try {
    await restore(client);
  } finally {
    restoreDone = true;
    startSaving(client);
  }
}

async function restore(client: Client<true>): Promise<void> {
  const snap = getConfig('playback');
  const saved = snap && Date.now() - snap.savedAt < MAX_AGE_MS ? snap.guilds : [];
  const start = Date.now();
  let node = pickNode(client);
  while (!node && Date.now() - start < NODE_WAIT_MS) {
    await delay(250);
    node = pickNode(client);
  }

  const remote = new Map<string, RemotePlayer>();
  if (node && sessionResumed) {
    for (const p of await node.rest.getPlayers().catch(() => []) as RemotePlayer[]) remote.set(p.guildId, p);
  }

  const counts = { kept: 0, restarted: 0, skipped: 0 };
  if (node) {
    for (const entry of saved) {
      try {
        counts[await restorePlayback(client, entry, snap!.savedAt, remote.get(entry.guildId) ?? null, sessionResumed)]++;
      } catch (err) {
        counts.skipped++;
        console.warn(`[RESUME] guild=${entry.guildId} not brought back: ${errMsg(err)}`);
        await disconnectGuild(entry.guildId).catch(() => {});
      }
    }
  } else if (saved.length) {
    console.warn(`[RESUME] NodeLink not ready after ${NODE_WAIT_MS / 1000}s, ${saved.length} server(s) not brought back`);
  }

  // Anything still in voice or on NodeLink without a player of ours is left over from before.
  const leftovers = new Set([...remote.keys()]);
  for (const guild of client.guilds.cache.values()) if (guild.members.me?.voice.channelId) leftovers.add(guild.id);
  let dropped = 0;
  for (const guildId of leftovers) {
    if (peekState(guildId)?.player) continue;
    await dropLeftover(client, guildId, remote.has(guildId));
    dropped++;
  }

  if (saved.length || remote.size || dropped) {
    const age = snap ? Math.round((Date.now() - snap.savedAt) / 1000) : 0;
    console.log(`🔁 Restart resume: session ${sessionResumed ? 'resumed' : 'new'}, ${saved.length} saved (${snap?.reason ?? 'none'}, ${age}s old) → ${counts.kept} kept playing, ${counts.restarted} restarted, ${counts.skipped} skipped, ${dropped} left over`);
  }
}
