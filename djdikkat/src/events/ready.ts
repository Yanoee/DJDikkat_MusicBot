/************************************************************
 * DJ DIKKAT - Music Bot
 * ClientReady
 * Command deploy, presence, internal API, card icons, stale card cleanup,
 * stage event monitor, and the hourly announcement sweep.
 * Author: Yanoee
 ************************************************************/
import type { Client } from 'discord.js';
import pkg from '../../package.json' with { type: 'json' };
import { config } from '../config.ts';
import { deployCommands } from '../commands/index.ts';
import { STATS_AUTO_DELETE_MS } from '../commands/shared.ts';
import { getActiveVoiceCount } from '../music/state.ts';
import { deleteMessage, loadCardIcons } from '../ui/player-card.ts';
import { scheduleAnnouncements, sendAnnouncement } from '../services/announcement.ts';
import { startInternalServer, startPresence } from '../internal/server.ts';
import * as memory from '../services/memory.ts';
import { restoreAfterRestart } from '../music/resume.ts';
import { startHome } from '../music/home.ts';
import { getV8Settings, listStay247Guilds } from '../services/v8-settings.ts';
import { syncAllRequestChannelCards } from '../music/request-channel.ts';
import { startStageEventMonitor } from '../ui/stage-invite-card.ts';
import { getState, peekState } from '../music/state.ts';
import { pickNode } from '../music/player.ts';
import { migrateRadioRule, migrateTransitionsRule } from '../services/access.ts';
import { getConfig, setConfig } from '../services/config-store.ts';
import { startHeartbeat } from '../lib/logger.ts';
import { errMsg } from '../lib/errors.ts';

/** One startup step: a failure is logged and the rest of startup still runs. */
async function step(name: string, run: () => unknown): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`❌ Startup step "${name}" failed: ${errMsg(err)}`);
  }
}

export async function onReady(client: Client<true>): Promise<void> {
  console.log(`🚀 Starting DJ DIKKAT  v${pkg.version}`);
  console.log(`✅ Logged in as ${client.user.tag}`);
  console.log(`🏠 Guilds: ${client.guilds.cache.size}`);
  if (config.deployCommands) {
    await step('command deploy', () => deployCommands(client));
  } else {
    console.log('ℹ️  Command deploy skipped');
  }
  await step('presence', () => startPresence(client));
  await step('transitions rule migration', () => {
    if (getConfig('transitionsRuleMigrated')) return;
    const copied = migrateTransitionsRule(client.guilds.cache.keys());
    setConfig('transitionsRuleMigrated', true);
    console.log(`🎚️  Transitions rule copied from autoplay for ${copied} server(s)`);
  });
  await step('radio rule migration', () => {
    if (getConfig('radioRuleMigrated')) return;
    const copied = migrateRadioRule(client.guilds.cache.keys());
    setConfig('radioRuleMigrated', true);
    console.log(`📻 Radio rule copied from autoplay for ${copied} server(s)`);
  });

  await step('internal server', () => startInternalServer(client, config.internal.port));
  await step('heartbeat', () => startHeartbeat(client, getActiveVoiceCount));

  await step('card icons', () => loadCardIcons(client));
  await step('playback restore', () => restoreAfterRestart(client));
  await step('stale card cleanup', () => cleanupStaleCards(client));
  await step('request channel sync', () => syncAllRequestChannelCards(client));
  await step('home channel', () => startHome(client));
  await step('24/7 voice restore', async () => {
    const node = pickNode(client);
    if (!node) return;
    const list = listStay247Guilds(client.guilds.cache.keys());
    let joined = 0;
    for (const { guildId, channelId } of list) {
      if (peekState(guildId)?.player) continue;
      const guild = client.guilds.cache.get(guildId);
      const ch = guild?.channels.cache.get(channelId);
      if (!guild || !ch?.isVoiceBased()) continue;
      const state = getState(guildId);
      state.client = client;
      state.voiceChannelId = channelId;
      const player = await client.shoukaku.joinVoiceChannel({
        guildId, channelId, shardId: guild.shardId, deaf: true
      }).catch(() => null);
      if (player) {
        state.player = player;
        joined++;
      }
    }
    if (joined > 0) console.log(`🔄 Restored 24/7 voice connection in ${joined} server(s)`);
  });
  await step('guild directory sync', () => memory.syncAllGuildInfo(client));
  await step('stale stats cleanup', () => cleanupStaleStats(client));
  await step('stage event monitor', () => startStageEventMonitor(client));
  await step('announcement schedule', () => { scheduleAnnouncements(() => announceAll(client)); });
}

async function cleanupStaleCards(client: Client): Promise<void> {
  const saved = memory.getAllSavedUiMessages().filter(m => {
    if (m.guildId === config.homeGuildId) return false;
    const live = peekState(m.guildId);
    if (live?.player || live?.current) return false;
    const rc = getV8Settings(m.guildId).requestChannel;
    if (rc.messageId && rc.messageId === m.messageId) return false;
    return true;
  });
  let deleted = 0;
  for (const { guildId, channelId, messageId } of saved) {
    const removed = await deleteMessage(client, channelId, messageId, { guildId });
    if (removed) deleted++;
    memory.clearUiMessage(guildId);
  }
  if (saved.length) console.log(`🧹 Checked ${saved.length} stale card(s) from previous session (${deleted} cleaned)`);
}

function cleanupStaleStats(client: Client): void {
  const saved = memory.getAllSavedStatsMessages();
  let scheduled = 0;
  for (const { guildId, channelId, messageId, postedAt } of saved) {
    const elapsed = postedAt ? Date.now() - Date.parse(postedAt) : Infinity;
    const remaining = Math.max(0, STATS_AUTO_DELETE_MS - elapsed);
    if (remaining) scheduled++;
    setTimeout(async () => {
      if (peekState(guildId)?.current) return;
      await deleteMessage(client, channelId, messageId, { guildId });
      memory.clearStatsMessage(guildId);
    }, remaining);
  }
  const instant = saved.length - scheduled;
  if (instant)   console.log(`📊 Deleting ${instant} expired stats card(s) on startup`);
  if (scheduled) console.log(`📊 Scheduled cleanup for ${scheduled} stats card(s) (within 3 min window)`);
}

async function announceAll(client: Client): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    await sendAnnouncement(guild).catch(err => console.error(`Failed to announce in guild ${guild.id}:`, err));
  }
}
