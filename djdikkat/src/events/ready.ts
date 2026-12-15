/************************************************************
 * DJ DIKKAT - Music Bot
 * ClientReady
 * Command deploy, presence, internal API, card icons, stale card cleanup
 * and the hourly announcement sweep.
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

  // Internal API + heartbeat first: the directory sync below walks
  // every guild one by one and can take a while.
  await step('internal server', () => startInternalServer(client, config.internal.port));
  await step('heartbeat', () => startHeartbeat(client, getActiveVoiceCount));

  await step('card icons', () => loadCardIcons(client));
  await step('stale card cleanup', () => cleanupStaleCards(client));
  // After the card cleanup (servers that come back get a fresh card) and
  // before the slow directory sync: NodeLink keeps our players only 60 s.
  await step('playback restore', () => restoreAfterRestart(client));
  // After the resume: the home server's 24/7 channel starts (its card was kept by the cleanup).
  await step('home channel', () => startHome(client));
  await step('guild directory sync', () => memory.syncAllGuildInfo(client));
  await step('stale stats cleanup', () => cleanupStaleStats(client));
  await step('announcement schedule', () => { scheduleAnnouncements(() => announceAll(client)); });
}

async function cleanupStaleCards(client: Client): Promise<void> {
  // The home server's card stays: music/home.ts edits it in its 24/7 channel (or removes it with no layout).
  const saved = memory.getAllSavedUiMessages().filter(m => m.guildId !== config.homeGuildId);
  for (const { guildId, channelId, messageId } of saved) {
    await deleteMessage(client, channelId, messageId);
    memory.clearUiMessage(guildId);
  }
  if (saved.length) console.log(`🧹 Cleaned up ${saved.length} stale card(s) from previous session`);
}

function cleanupStaleStats(client: Client): void {
  const saved = memory.getAllSavedStatsMessages();
  let scheduled = 0;
  for (const { guildId, channelId, messageId, postedAt } of saved) {
    const elapsed = postedAt ? Date.now() - Date.parse(postedAt) : Infinity;
    const remaining = Math.max(0, STATS_AUTO_DELETE_MS - elapsed);
    if (remaining) scheduled++;
    setTimeout(async () => {
      await deleteMessage(client, channelId, messageId);
      memory.clearStatsMessage(guildId);
    }, remaining);
  }
  const instant = saved.length - scheduled;
  if (instant)   console.log(`📊 Deleting ${instant} expired stats card(s) on startup`);
  if (scheduled) console.log(`📊 Scheduled cleanup for ${scheduled} stats card(s) (within 3 min window)`);
}

// Runs hourly, never at startup; sendAnnouncement skips guilds that already got
// one in the last 7 days.
async function announceAll(client: Client): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    await sendAnnouncement(guild).catch(err => console.error(`Failed to announce in guild ${guild.id}:`, err));
  }
}
