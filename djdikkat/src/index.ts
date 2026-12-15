/************************************************************
 * DJ DIKKAT - Music Bot
 * Bot entrypoint
 * Client + NodeLink bootstrap, event wiring, data load, login.
 * Author: Yanoee
 ************************************************************/
// Settings come from the shared .env file via systemd (see config.ts).
// ESM evaluates imports in order, so the logger's console patch runs before
// any other module.
import { setLogLevel } from './lib/logger.ts';

import { Client, GatewayIntentBits, Events, Options, Partials } from 'discord.js';
import { Shoukaku, Connectors } from 'shoukaku';
import { config, missingSettings } from './config.ts';
import { setButtonCooldownMs } from './components/buttons.ts';
import { setCommandCooldownMs } from './music/state.ts';
import { initPlayer, nodeBack, nodeLost } from './music/player.ts';
import { RESUME_TIMEOUT_S, installSessionResume, onNodeReady, saveForRestart, saveNodeLoss, stopSaving } from './music/resume.ts';
import { startPlaybackHealth } from './music/health.ts';
import { initOwnerNotify } from './services/owner-notify.ts';
import { handleInteraction } from './events/interaction-create.ts';
import { onReady } from './events/ready.ts';
import { catchUpMissedJoins, onGuildCreate, onGuildDelete, onGuildUpdate, onVoiceStateUpdate } from './events/guild.ts';
import * as memory from './services/memory.ts';
import * as db from './services/db.ts';
import * as stats from './services/stats.ts';
import * as dmStore from './services/dm-store.ts';
import * as configStore from './services/config-store.ts';
import { onMemberJoin } from './services/greeting.ts';
import { giveAutoroles, onMemberLeave } from './services/features.ts';
import { onPanelRoleGained } from './services/panel-invite.ts';
import { startStatsBackfill } from './services/stats-backfill.ts';
import { errMsg } from './lib/errors.ts';
import type {} from './lib/types.ts'; // Client.shoukaku augmentation

if (missingSettings.length) {
  console.error(`Missing required settings in shared/.env: ${missingSettings.join(', ')}`);
  process.exit(1);
}

// ---------------- DISCORD CLIENT ----------------

// Exit code for "start me again": systemd's RestartPreventExitStatus=0 means a
// clean exit 0 is NOT restarted, so anything that wants a fresh start uses this.
const EXIT_RESTART = 75;

// Member greetings need the privileged Server Members intent. Asking for it
// while the Developer Portal switch is off makes login fail, so ask Discord
// first and only request it when it's allowed (the panel then offers greetings).
// A network failure is not an answer: guessing "off" would quietly switch
// greetings off for a whole run, so after a few tries the bot exits and
// systemd starts it again.
const MEMBERS_INTENT_FLAGS = (1 << 14) | (1 << 15); // GATEWAY_GUILD_MEMBERS (+ _LIMITED)
const INTENT_CHECK_TIMEOUT_MS = 10_000;
const INTENT_CHECK_RETRIES = 2;
async function membersIntentAllowed(): Promise<boolean> {
  for (let attempt = 0; attempt <= INTENT_CHECK_RETRIES; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 3000 * attempt));
    try {
      const res = await fetch('https://discord.com/api/v10/applications/@me', {
        headers: { Authorization: `Bot ${config.discordToken}` }, signal: AbortSignal.timeout(INTENT_CHECK_TIMEOUT_MS)
      });
      if (res.ok) return (((await res.json() as { flags?: number }).flags ?? 0) & MEMBERS_INTENT_FLAGS) !== 0;
      // 401 / 403: a real answer (the login right after says more); rate limits and 5xx are tried again.
      if (res.status !== 429 && res.status < 500) {
        console.warn(`👥 Server Members intent check answered ${res.status}, treating it as off`);
        return false;
      }
      console.warn(`👥 Server Members intent check: Discord answered ${res.status} (try ${attempt + 1})`);
    } catch (err) {
      console.warn(`👥 Server Members intent check failed (try ${attempt + 1}): ${errMsg(err)}`);
    }
  }
  console.error(`❌ Couldn't reach Discord for the Server Members intent check — exiting with ${EXIT_RESTART} so systemd retries`);
  process.exit(EXIT_RESTART);
}
const membersIntent = await membersIntentAllowed();
console.log(`👥 Server Members intent: ${membersIntent ? 'on (member greetings available)' : 'off in the Developer Portal (member greetings disabled)'}`);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, ...(membersIntent ? [GatewayIntentBits.GuildMembers] : [])],
  // Leave messages for members who joined before the last restart (not in the cache).
  partials: [Partials.GuildMember],
  // The bot sits in thousands of servers with tiny caches in mind: only what
  // playback and the cards read is kept. Members in voice (humans counted in a
  // channel come from the member cache), members still in membership screening
  // (auto-role waits for them) and the bot itself are never dropped; every
  // other member, user or message is fetched when it's needed.
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings,
    MessageManager: 25,
    ReactionManager: 0,
    PresenceManager: 0,
    GuildStickerManager: 0,
    GuildInviteManager: 0,
    GuildBanManager: 0,
    StageInstanceManager: 0,
    ThreadMemberManager: 0,
    GuildScheduledEventManager: 0,
    GuildMemberManager: { maxSize: 200, keepOverLimit: m => m.id === m.client.user.id || !!m.voice.channelId || !!m.pending },
    UserManager: { maxSize: 1000, keepOverLimit: u => u.id === u.client.user.id }
  }),
  sweepers: { ...Options.DefaultSweeperSettings, messages: { interval: 3600, lifetime: 1800 } }
});
initPlayer(client);
initOwnerNotify(client);

// ---------------- NODELINK ----------------

const NODE = { name: 'main', url: `${config.nodelink.host}:${config.nodelink.port}`, auth: config.nodelink.password, secure: config.nodelink.secure };
const shoukaku = new Shoukaku(
  new Connectors.DiscordJS(client),
  [NODE],
  // Shoukaku's defaults (3 tries × 5s) can run out before NodeLink finishes a
  // cold boot if both restart together; the node then never retries.
  // resume: NodeLink keeps our players playing for a while when we drop, so a
  // restart doesn't stop the music (music/resume.ts carries the session over).
  { reconnectTries: 10, reconnectInterval: 5, resume: true, resumeTimeout: RESUME_TIMEOUT_S }
);
client.shoukaku = shoukaku;

shoukaku.on('error', (nodeName, error) => console.error(`[NODELINK ERROR] Node ${nodeName}`, error));
shoukaku.on('ready', (nodeName, resumed) => {
  console.log(`✅ NodeLink node ready: ${nodeName}${resumed ? ' (session resumed, players kept)' : ''}`);
  readdTries = 0;
  onNodeReady(resumed);
  // Servers that waited in voice through a drop go on where they were.
  nodeBack(resumed).catch(err => console.error('[NODE] resume after the drop failed:', errMsg(err)));
});

// 'close' fires on every dropped NodeLink socket; Shoukaku then retries on its
// own and emits 'ready' again. Nobody leaves voice and no queue is lost: every
// server waits for NodeLink with its song and position kept (music/player.ts),
// and the playback save from this moment stays until it's back.
const saveDropped = () => saveNodeLoss(client);
shoukaku.on('close', (nodeName, code, reason) => {
  console.warn(`⚠️ NodeLink node connection closed: ${nodeName} (${code}) ${reason || ''}`);
  const parked = nodeLost(saveDropped);
  if (!parked) return;
  console.warn(`⚠️ ${parked} server(s) wait in voice for NodeLink to come back`);
  saveDropped().catch(err => console.error('[RESUME] save after the drop failed:', errMsg(err)));
});

// 'disconnect' fires once every reconnect try is used up and Shoukaku has let
// the node go. Save, then add the node again with a growing pause; if that
// isn't possible, exit with EXIT_RESTART so systemd starts the bot fresh (and
// the restore brings the music back).
const READD_MAX_MS = 60_000;
let readdTries = 0;
let readdTimer: NodeJS.Timeout | null = null;
let readding = false;
shoukaku.on('disconnect', nodeName => {
  if (readding) return; // our own removeNode below
  console.error(`❌ NodeLink node ${nodeName} gave up reconnecting — saving and adding it again`);
  nodeLost(saveDropped);
  saveDropped().catch(err => console.error('[RESUME] save after the drop failed:', errMsg(err))).finally(scheduleNodeReadd);
});

function scheduleNodeReadd(): void {
  if (readdTimer) return;
  const wait = Math.min(READD_MAX_MS, 10_000 * 2 ** readdTries++);
  readdTimer = setTimeout(() => {
    readdTimer = null;
    readding = true;
    try {
      if (shoukaku.nodes.has(NODE.name)) shoukaku.removeNode(NODE.name, 'adding the node again');
      shoukaku.addNode(NODE);
      console.log(`🔌 NodeLink node ${NODE.name} added again (try ${readdTries})`);
    } catch (err) {
      console.error(`❌ Could not add the NodeLink node again (${errMsg(err)}) — exiting with ${EXIT_RESTART} so systemd restarts the bot`);
      process.exit(EXIT_RESTART);
    } finally {
      readding = false;
    }
  }, wait);
  readdTimer.unref?.();
}

// discord.js can lose its gateway shard for good (Sep 16: every voice join
// failed with "Shard 0 not found" for 23h). A brief blip during a gateway
// reconnect is normal, so only give up if it's still happening 2 min later.
// An episode is forgotten 30 min after it began, so two blips far apart never add up.
// ponytail: heuristic trigger, replace if discord.js ever exposes shard health.
const SHARD_LOST_GRACE_MS = 2 * 60 * 1000;
const SHARD_LOST_EPISODE_MS = 30 * 60 * 1000;
let shardLostSince = 0;
let shardLostReset: NodeJS.Timeout | null = null;

process.on('unhandledRejection', reason => {
  console.error('Unhandled rejection', reason);
  if (!/Shard \d+ not found/.test(errMsg(reason))) return;
  const now = Date.now();
  if (!shardLostSince || now - shardLostSince > SHARD_LOST_EPISODE_MS) {
    shardLostSince = now;
    if (shardLostReset) clearTimeout(shardLostReset);
    shardLostReset = setTimeout(() => { shardLostSince = 0; shardLostReset = null; }, SHARD_LOST_EPISODE_MS);
    shardLostReset.unref();
  } else if (now - shardLostSince > SHARD_LOST_GRACE_MS) {
    console.error('❌ Discord shard still missing after 2 min — exiting so systemd restarts the bot');
    process.exit(1);
  }
});
process.on('uncaughtException', err => {
  console.error('Uncaught exception - shutting down cleanly so systemd restarts', err);
  setTimeout(() => process.exit(1), 5000).unref();
  void shutdown('uncaughtException');
});
client.on(Events.Error, err => console.error('Discord client error', err));
client.on(Events.Warn, info => console.warn('Discord client warn', { info }));

// ---------------- EVENTS ----------------

client.once(Events.ClientReady, onReady);
// Servers that added the bot while it was offline get the welcome a live join gets.
client.once(Events.ClientReady, c => catchUpMissedJoins(c, lastAliveAt));
// Old plays into the public stats; waits a minute, then works slowly in the background.
client.once(Events.ClientReady, startStatsBackfill);
client.on(Events.InteractionCreate, handleInteraction);
client.on(Events.GuildCreate, onGuildCreate);
client.on(Events.GuildDelete, onGuildDelete);
client.on(Events.GuildUpdate, (_old, guild) => onGuildUpdate(guild));
client.on(Events.VoiceStateUpdate, (_old, newState) => onVoiceStateUpdate(newState));
client.on(Events.GuildMemberAdd, member => {
  onMemberJoin(member).catch(err => console.error(`[WELCOME] guild ${member.guild.id} failed:`, err));
  giveAutoroles(member).catch(err => console.error(`[AUTOROLE] guild ${member.guild.id} failed:`, err));
});
// Auto-role waits for Discord's membership screening ("pending") to be passed.
// A new role on the Panel access list sends that person the panel invite.
client.on(Events.GuildMemberUpdate, (old, member) => {
  if (old.pending && !member.pending) giveAutoroles(member).catch(err => console.error(`[AUTOROLE] guild ${member.guild.id} failed:`, err));
  onPanelRoleGained(old, member).catch(err => console.error(`[INVITE] guild ${member.guild.id} failed:`, err));
});
client.on(Events.GuildMemberRemove, member => {
  onMemberLeave(member).catch(err => console.error(`[LEAVE] guild ${member.guild.id} failed:`, err));
});

// ---------------- DATA + LOGIN ----------------

// Everything is preloaded from MariaDB before login so all reads stay
// synchronous. If the DB isn't reachable, exit and let systemd retry.
// When the bot was last known running (its last playback save, every 30 s and
// at shutdown); read before login, since the next save overwrites it.
let lastAliveAt: number | null = null;

async function loadData(): Promise<void> {
  await db.ensureSchema();
  const [mem, st, dms, confs] = await Promise.all([memory.loadAll(), stats.loadAll(), dmStore.loadAll(), configStore.loadAll()]);

  const cooldowns = configStore.getConfig('cooldowns');
  if (cooldowns) {
    setCommandCooldownMs(cooldowns.commandCooldownMs);
    setButtonCooldownMs(cooldowns.buttonCooldownMs);
  }
  const logLevel = configStore.getConfig('logLevel');
  if (logLevel) setLogLevel(logLevel);
  lastAliveAt = configStore.getConfig('playback')?.savedAt ?? null;

  console.log(`🗄️  MariaDB loaded: ${mem.guilds} guilds, ${mem.plays} history rows, ${st.counters} stat counters, ${dms} tracked DMs, ${confs} config keys`);
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`🛑 ${signal} received — saving playback and flushing pending DB writes`);
  // Voice and NodeLink players stay up on purpose: the next start takes them back.
  stopSaving();
  const saved = await Promise.race([saveForRestart(client), new Promise<null>(r => setTimeout(r, 4000, null))]).catch(err => {
    console.error('[RESUME] playback not saved:', errMsg(err));
    return null;
  });
  if (saved !== null) console.log(`💾 Saved playback for ${saved} server(s)`);
  await Promise.race([memory.flush(), new Promise(r => setTimeout(r, 5000))]).catch(() => {});
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

try {
  await loadData();
} catch (err) {
  console.error('❌ Could not load data from MariaDB — exiting so systemd retries:', errMsg(err));
  process.exit(1);
}
startPlaybackHealth();
installSessionResume(); // before login: NodeLink connects on ready
await client.login(config.discordToken).catch(err => {
  console.error('❌ Discord login failed:', errMsg(err));
  process.exit(1);
});
