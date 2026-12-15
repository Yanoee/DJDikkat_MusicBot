/************************************************************
 * DJ DIKKAT - Internal HTTP server
 * Localhost-only API. X-Internal-Secret decides what a caller reaches:
 * the ops daemon's secret → admin routes, the website's → /panel/* only,
 * the Support bot's → /home/* only (song requests, music/home.ts).
 * Author: Yanoee
 ************************************************************/
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import { ActivityType, PermissionFlagsBits } from 'discord.js';
import type { Client, PresenceData, PresenceStatusData } from 'discord.js';
import {
  announceProgress, sendAnnouncement, sendSetupCard, startCustomToAll, startWelcomeAll, welcomeAllProgress
} from '../services/announcement.ts';
import { launchPlan, launchStatus, sendLaunchPreview, startLaunch, stopLaunch } from '../services/launch.ts';
import { djModePlan, djModeStatus, sendDjPreview, startDjMode } from '../services/dj-mode.ts';
import { sendUpdatePreview, startUpdatePost, stopUpdatePost, updatePostPlan, updatePostStatus } from '../services/update-post.ts';
import { cleanDms, scanAndCleanDms } from '../services/dm-store.ts';
import { getGuildMemory, getGuildMessagesRaw, resetGuildMemory, resetGuildHistory, resetGuildMessages, setGuildSettings } from '../services/memory.ts';
import { getGuildStatsRaw } from '../services/stats.ts';
import { peekState, getActiveGuildIds, getActiveVoiceCount, getCommandCooldownMs, getPlayingCount, setCommandCooldownMs } from '../music/state.ts';
import { clearLogFile, getLogLevel, setLogLevel } from '../lib/logger.ts';
import { deployCommands } from '../commands/index.ts';
import { getButtonCooldownMs, setButtonCooldownMs } from '../components/buttons.ts';
import { disconnectGuild, getRecoveryStats, isNodeConnected } from '../music/player.ts';
import { playbackHealth, playbackSince } from '../music/health.ts';
import { saveForRestart } from '../music/resume.ts';
import { notifyOwner } from '../services/owner-notify.ts';
import { getConfig, setConfig, getMaintenance, setMaintenance, maintenanceMessage } from '../services/config-store.ts';
import type { PresenceConfig } from '../services/config-store.ts';
import { errMsg } from '../lib/errors.ts';
import { config } from '../config.ts';
import { requestId, withRequestId } from '../lib/trace.ts';
import { BodyError, readBody } from '../lib/http-body.ts';
import { buildPanelRoutes } from './panel.ts';
import { homeRequest, homeRoom } from '../music/home.ts';
import { buildSetupCard } from '../ui/setup-card.ts';
import { guildLocale } from '../services/locale.ts';
import { buildDonationCard } from '../ui/donate-card.ts';
import { isLocale } from '../i18n/index.ts';

type Body = Record<string, unknown>;
type Reply = [status: number, data: unknown];

const ACTIVITY_TYPES: Record<string, ActivityType> = {
  Playing:   ActivityType.Playing,
  Listening: ActivityType.Listening,
  Watching:  ActivityType.Watching,
  Competing: ActivityType.Competing
};
const ACTIVITY_NAMES: Partial<Record<ActivityType, string>> = Object.fromEntries(
  Object.entries(ACTIVITY_TYPES).map(([name, type]) => [type, name]));

const MAINTENANCE_PRESENCE: PresenceData = {
  status: 'idle', // Discord's yellow/away status
  activities: [{ name: '🔨 Under Maintenance', type: ActivityType.Playing }]
};
const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;

const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';

/** The stored switch: the admin's own message, or null when the translated default is used. */
function maintenanceView(): { enabled: boolean; message: string | null } {
  const m = getMaintenance();
  return { enabled: m.enabled, message: m.message || null };
}

function toPresenceData(p: PresenceConfig): PresenceData {
  const type = p.type ? ACTIVITY_TYPES[p.type] : undefined;
  return {
    status: (p.status || 'online') as PresenceStatusData,
    activities: p.text && type !== undefined ? [{ name: p.text, type }] : []
  };
}

/** What's live right now, in the stored config shape. */
function currentPresence(client: Client<true>): PresenceConfig {
  const { status, activities: [activity] } = client.user.presence;
  return {
    status: status !== 'offline' ? status : 'online',
    type: activity ? ACTIVITY_NAMES[activity.type] ?? null : null,
    text: activity?.state ?? activity?.name ?? null // custom status keeps its text in state
  };
}

// Guarded so a bad presence payload can't abort whatever the caller does next.
function applyPresence(client: Client<true>, data: PresenceData): void {
  try { client.user.setPresence(data); } catch (err) { console.warn(`[PRESENCE] Could not set presence: ${errMsg(err)}`); }
}

// ── Rotating status ───────────────────────────────────────
// Shown while no admin presence is pinned and maintenance is off. The lines
// and the pace are edited in /admin → Controls → Presence (bot_config
// "rotation"); without a saved list the defaults below rotate.
// Placeholders: {servers}, {playing} (a line with it is skipped while nothing
// plays), {site}. Discord allows ~5 presence updates a minute, so ≥ 15 s.
export const ROTATION_DEFAULT: readonly string[] = [
  '🎧 Spinning in {playing} servers right now',
  '🎉 v7 is live: crossfades, smart autoplay, radio host',
  '🎚️ Smooth DJ crossfades · /transitions',
  '🏠 Trusted by {servers} servers',
  '📻 New: a radio host between songs · /radio',
  '🎵 /play anything: YouTube, Spotify, SoundCloud',
  '♾️ Smart autoplay keeps the party going',
  '🔁 The music never stops, not even for updates',
  '🎛️ Your free web panel · /panel',
  '🆓 Every feature free. No premium, no ads',
  '🇹🇷 Türkçe & English 🇬🇧',
  '💿 Dakka Records INC.',
  '🌐 {site}',
  '💬 Join us: {site}/discord'
];
export const ROTATION_LIMITS = { minSeconds: 15, maxSeconds: 600, maxLines: 30, maxLength: 128 } as const;
const ROTATION_SECONDS = 20;
let rotateIndex = 0;
let rotateTimer: NodeJS.Timeout | null = null;

function rotation(): { lines: string[]; seconds: number; custom: boolean } {
  const saved = getConfig('rotation');
  const lines = saved?.lines?.length ? saved.lines : [...ROTATION_DEFAULT];
  return { lines, seconds: saved?.seconds ?? ROTATION_SECONDS, custom: !!saved?.lines?.length };
}

/** A saved line with its placeholders filled; null = skip it this round. */
function fillLine(line: string, client: Client<true>): string | null {
  const live = getActiveVoiceCount();
  if (line.includes('{playing}') && !live) return null;
  return line
    .replaceAll('{playing}', String(live))
    .replaceAll('{servers}', String(client.guilds.cache.size))
    .replaceAll('{site}', new URL(config.publicUrl).host.replace(/^www\./, ''));
}

function rotatePresence(client: Client<true>): void {
  if (getMaintenance().enabled || getConfig('presence')) return;
  const lines = rotation().lines.map(l => fillLine(l, client)).filter((l): l is string => !!l);
  if (!lines.length) return;
  const state = lines[rotateIndex++ % lines.length]!;
  applyPresence(client, { status: 'online', activities: [{ name: 'custom', state, type: ActivityType.Custom }] });
}

function scheduleRotation(client: Client<true>): void {
  if (rotateTimer) clearInterval(rotateTimer);
  rotateTimer = setInterval(() => rotatePresence(client), rotation().seconds * 1000);
}

/** Cleans an admin-edited list; null = invalid. */
function cleanRotation(input: unknown): { lines: string[]; seconds: number } | null {
  const raw = (input && typeof input === 'object' ? input : {}) as { lines?: unknown; seconds?: unknown };
  if (!Array.isArray(raw.lines)) return null;
  const lines = raw.lines.filter((l): l is string => typeof l === 'string').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!lines.length || lines.length > ROTATION_LIMITS.maxLines || lines.some(l => l.length > ROTATION_LIMITS.maxLength)) return null;
  const seconds = typeof raw.seconds === 'number' && Number.isFinite(raw.seconds) ? Math.round(raw.seconds) : ROTATION_SECONDS;
  if (seconds < ROTATION_LIMITS.minSeconds || seconds > ROTATION_LIMITS.maxSeconds) return null;
  return { lines, seconds };
}

/** Startup presence: maintenance card, else the admin's pinned one, else the rotation. */
export function startPresence(client: Client<true>): void {
  if (getMaintenance().enabled) applyPresence(client, MAINTENANCE_PRESENCE);
  else {
    const p = getConfig('presence');
    if (p) applyPresence(client, toPresenceData(p));
  }
  rotatePresence(client);
  scheduleRotation(client);
}

const MB = (bytes: number) => Math.round(bytes / 1024 / 1024);
const NOTIFY_KEY = /^[\w.:-]{1,64}$/;
const NOTIFY_TEXT_MAX = 1800;
const NOTIFY_COOLDOWN_MAX_MIN = 7 * 24 * 60;

/** Deletes the bot's messages among the last 100 of every readable text channel. */
async function nukeMessages(client: Client<true>, guildId: string) {
  await resetGuildMessages(guildId);
  const guild = client.guilds.cache.get(guildId);
  const me = guild?.members.me;
  let deleted = 0, failed = 0;
  if (!guild || !me) return { ok: true, deleted, failed };

  const now = Date.now();
  for (const channel of guild.channels.cache.values()) {
    if (!channel.isTextBased() || channel.isThread()) continue;
    try {
      if (!channel.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
      const msgs = await channel.messages.fetch({ limit: 100 }).catch(() => null);
      const mine = [...(msgs?.values() ?? [])].filter(m => m.author.id === client.user.id);
      const recent = mine.filter(m => now - m.createdTimestamp < TWO_WEEKS_MS);
      // bulkDelete only takes 2+ messages younger than two weeks
      const single = recent.length > 1 ? mine.filter(m => !recent.includes(m)) : mine;
      if (recent.length > 1) deleted += (await channel.bulkDelete(recent, true).catch(() => null))?.size ?? 0;
      for (const msg of single) {
        if (await msg.delete().then(() => true, () => false)) deleted++; else failed++;
      }
    } catch { failed++; }
  }
  return { ok: true, deleted, failed };
}

function buildRoutes(client: Client<true>) {
  const cooldowns = () => ({ commandCooldownMs: getCommandCooldownMs(), buttonCooldownMs: getButtonCooldownMs() });
  const cachedGuild = (id: string) => client.guilds.cache.get(id);

  const routes: Record<string, (body: Body, query: URLSearchParams) => Promise<Reply> | Reply> = {
    'GET /guilds': () => {
      const recovery = getRecoveryStats();
      // A server in an outage (unavailable) has only its id: every other field may be missing.
      const guilds = [...client.guilds.cache.values()].map(g => {
        const state = peekState(g.id);
        return {
          id: g.id, name: g.name ?? null, available: g.available,
          memberCount: Number.isFinite(g.memberCount) ? g.memberCount : null,
          icon: g.available ? g.iconURL({ size: 64 }) : null,
          joinedAt: Number.isFinite(g.joinedTimestamp) && g.joinedTimestamp > 0 ? new Date(g.joinedTimestamp).toISOString() : null,
          playing: !!state?.current,
          paused: state?.paused ?? false,
          currentTrack: state?.current?.info.title ?? null,
          voiceChannelId: state?.voiceChannelId ?? null,
          recoveryAttempts1h: recovery[g.id] ?? 0
        };
      }).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
      return [200, { guilds, total: guilds.length }];
    },

    'GET /stats': () => [200, { activeVoice: getActiveVoiceCount(), totalGuilds: client.guilds.cache.size }],

    // ── Updater / monitor (ops daemon) ──────────────────────
    // Is the bot up, connected to NodeLink and actually playing songs? (music/health.ts counts starts and failures.)
    'GET /health': () => [200, {
      ok: true,
      node: { connected: isNodeConnected() },
      playing: getPlayingCount(),
      inVoice: getActiveVoiceCount(),
      playback: playbackHealth(),
      memory: Object.fromEntries(Object.entries(process.memoryUsage()).map(([k, v]) => [k, MB(v)])),
      uptimeS: Math.round(process.uptime()),
      maintenance: getMaintenance().enabled
    }],
    // Starts and failures since a moment (the updater's watch window after a NodeLink switch).
    'GET /health/playback': (_body, query) => {
      const since = Number(query.get('since'));
      if (!query.get('since') || !Number.isFinite(since) || since < 0) return [400, { error: 'since (epoch ms) required' }];
      return [200, playbackSince(since)];
    },
    // Anything running that a restart would cut off. The updater won't switch NodeLink while busy (unless forced).
    'GET /busy': () => {
      const jobs = {
        launch: launchStatus().running, djMode: djModeStatus().running, updatePost: updatePostStatus().running,
        announce: announceProgress().running, welcomeAll: welcomeAllProgress().running
      };
      return [200, { busy: Object.values(jobs).some(Boolean), playing: getPlayingCount(), jobs }];
    },
    // A DM to the owner ids only (updater results, memory alarms). Same key within the cooldown → sent 0.
    'POST /owner-notify': async ({ key, text, cooldownMinutes }) => {
      if (typeof key !== 'string' || !NOTIFY_KEY.test(key)) return [400, { error: 'key: 1–64 of a-z 0-9 _ . : -' }];
      if (typeof text !== 'string' || !text.trim() || text.length > NOTIFY_TEXT_MAX) return [400, { error: `text: 1–${NOTIFY_TEXT_MAX} characters` }];
      if (cooldownMinutes === undefined) return [200, { sent: await notifyOwner(key, text) }];
      if (typeof cooldownMinutes !== 'number' || !Number.isFinite(cooldownMinutes) || cooldownMinutes < 0 || cooldownMinutes > NOTIFY_COOLDOWN_MAX_MIN) {
        return [400, { error: `cooldownMinutes: 0–${NOTIFY_COOLDOWN_MAX_MIN}` }];
      }
      return [200, { sent: await notifyOwner(key, text, Math.round(cooldownMinutes * 60_000)) }];
    },
    // Right before the updater stops the bot: save what's playing now (the periodic save keeps running).
    'POST /prepare-restart': async () => [200, { saved: await saveForRestart(client) }],

    'GET /presence': () => {
      const p = currentPresence(client);
      return [200, { status: client.user.presence.status, activityType: p.type, activityName: p.text }];
    },
    'POST /presence': ({ type, text, status }) => {
      const t = str(text);
      const hasActivity = !!t && typeof type === 'string' && type in ACTIVITY_TYPES;
      if (!hasActivity) {
        // No activity → unpin and go back to the rotating status.
        setConfig('presence', null);
        rotatePresence(client);
        return [200, { ok: true }];
      }
      const config: PresenceConfig = { status: str(status) || 'online', type: type as string, text: t };
      client.user.setPresence(toPresenceData(config));
      setConfig('presence', config);
      return [200, { ok: true }];
    },

    // The rotating status lines (Controls → Presence). paused = a pinned status or maintenance hides them.
    'GET /presence-rotation': () => {
      const r = rotation();
      return [200, { ...r, defaults: ROTATION_DEFAULT, limits: ROTATION_LIMITS, paused: getMaintenance().enabled ? 'maintenance' : getConfig('presence') ? 'pinned' : null }];
    },
    'POST /presence-rotation': ({ lines, seconds, reset }) => {
      if (reset === true) {
        setConfig('rotation', null);
      } else {
        const clean = cleanRotation({ lines, seconds });
        if (!clean) return [400, { error: `1–${ROTATION_LIMITS.maxLines} lines of up to ${ROTATION_LIMITS.maxLength} characters, every ${ROTATION_LIMITS.minSeconds}–${ROTATION_LIMITS.maxSeconds} s` }];
        setConfig('rotation', clean);
      }
      rotateIndex = 0;
      scheduleRotation(client);
      rotatePresence(client);
      return [200, { ok: true, ...rotation() }];
    },

    // While maintenance is on, the presence that was live right before it is
    // kept in 'savedPresence', so switching it off restores the exact old
    // card — even across a restart mid-maintenance.
    // `message` is the admin's own text (null = the translated default, shown as `defaultMessage`),
    // so saving the form unchanged never stores the English default as a custom message.
    'GET /maintenance': () => [200, { ...maintenanceView(), defaultMessage: maintenanceMessage('en') }],
    'POST /maintenance': ({ enabled, message }) => {
      const was = getMaintenance().enabled;
      if (enabled && !was) {
        // Only a pinned presence needs saving; the rotation restarts by itself.
        setConfig('savedPresence', getConfig('presence') ? currentPresence(client) : null);
        applyPresence(client, MAINTENANCE_PRESENCE);
        // Stop the music everywhere but the test server, so nothing keeps playing through the update.
        for (const id of getActiveGuildIds()) {
          if (id !== config.testGuildId) void disconnectGuild(id).catch(() => {});
        }
      } else if (!enabled && was) {
        const saved = getConfig('savedPresence');
        if (saved) applyPresence(client, toPresenceData(saved));
        setConfig('savedPresence', null);
      }
      setMaintenance(enabled, message);
      if (!getMaintenance().enabled && was) rotatePresence(client);
      return [200, { ...maintenanceView(), defaultMessage: maintenanceMessage('en') }];
    },

    'POST /deploy-commands': async () => {
      try {
        await deployCommands(client);
        return [200, { ok: true }];
      } catch (err) {
        return [500, { ok: false, error: errMsg(err) }];
      }
    },

    'GET /cooldowns': () => [200, cooldowns()],
    'POST /cooldowns': ({ commandCooldownMs, buttonCooldownMs }) => {
      if (commandCooldownMs !== undefined) setCommandCooldownMs(commandCooldownMs);
      if (buttonCooldownMs !== undefined) setButtonCooldownMs(buttonCooldownMs);
      const now = cooldowns();
      setConfig('cooldowns', now);
      return [200, now];
    },

    'GET /log-level': () => [200, { level: getLogLevel() }],
    'POST /log-level': ({ level }) => {
      const now = setLogLevel(level);
      setConfig('logLevel', now);
      return [200, { level: now }];
    },

    'POST /logs/bot/clear': () => {
      const ok = clearLogFile();
      return [ok ? 200 : 500, { ok }];
    },
    'POST /clean-dms': async () => [200, await cleanDms(client)],
    'POST /scan-clean-dms': async () => [200, await scanAndCleanDms(client)],

    // v6 launch. Nothing is sent without confirm "LAUNCH"; dryRun only reports what would happen.
    'GET /launch': async () => [200, { status: launchStatus(), plan: await launchPlan(client) }],
    'POST /launch': async ({ confirm, dryRun }) => {
      if (dryRun === true) return [200, { dryRun: true, plan: await launchPlan(client) }];
      if (confirm !== 'LAUNCH') return [400, { error: 'Send {"confirm":"LAUNCH"} to start (or {"dryRun":true}).' }];
      return startLaunch(client) ? [202, { started: true, plan: await launchPlan(client) }] : [409, { error: 'Already running', status: launchStatus() }];
    },
    'POST /launch/stop': () => { stopLaunch(); return [200, { stopping: true, status: launchStatus() }]; },
    // The setup card for one server, DMed to one user (the owner checking it).
    'POST /preview/setup': async ({ guildId, userId }) => {
      const guild = typeof guildId === 'string' ? client.guilds.cache.get(guildId) : undefined;
      if (!guild || typeof userId !== 'string') return [400, { error: 'guildId and userId required' }];
      const user = await client.users.fetch(userId);
      await user.send(buildSetupCard(guild, guildLocale(guild.id, guild), user.id));
      return [200, { dm: 'sent' }];
    },
    // The new weekly donation card (not live yet), DMed to one user only. guildId adds the panel + remove buttons.
    'POST /preview/donate-card': async ({ userId, locale, guildId }) => {
      if (typeof userId !== 'string' || !/^\d{17,20}$/.test(userId)) return [400, { error: 'userId required' }];
      if (locale !== undefined && !isLocale(locale)) return [400, { error: "locale must be 'en' or 'tr'" }];
      const guild = typeof guildId === 'string' ? cachedGuild(guildId) : undefined;
      if (guildId !== undefined && guildId !== null && !guild) return [400, { error: 'guildId: guild not in cache' }];
      const lang = isLocale(locale) ? locale : guild ? guildLocale(guild.id, guild) : 'en';
      const user = await client.users.fetch(userId);
      await user.send(await buildDonationCard(guild?.id ?? null, lang));
      return [200, { dm: 'sent', locale: lang, guildId: guild?.id ?? null }];
    },
    // One server's launch messages to one channel / one user, for checking before the real run.
    'POST /launch/preview': async ({ guildId, channelId, userId, activate, postToUser }) => {
      if (typeof guildId !== 'string') return [400, { error: 'guildId required' }];
      return [200, await sendLaunchPreview(client, {
        guildId, activate: activate !== false, postToUser: postToUser === true,
        channelId: typeof channelId === 'string' ? channelId : undefined, userId: typeof userId === 'string' ? userId : undefined
      })];
    },
    // DJ mode for servers without their own rules: GET = the plan, POST dryRun / confirm "DJ", preview = the admin DM to one user.
    'GET /dj-mode': async () => [200, { status: djModeStatus(), plan: djModePlan(client) }],
    'POST /dj-mode': async ({ confirm, dryRun }) => {
      if (dryRun === true) return [200, { dryRun: true, plan: djModePlan(client) }];
      if (confirm !== 'DJ') return [400, { error: 'Send {"confirm":"DJ"} to start (or {"dryRun":true}).' }];
      return startDjMode(client) ? [202, { started: true }] : [409, { error: 'Already running', status: djModeStatus() }];
    },
    'POST /dj-mode/preview': async ({ guildId, userId }) => {
      if (typeof guildId !== 'string' || typeof userId !== 'string') return [400, { error: 'guildId and userId required' }];
      return [200, { dm: await sendDjPreview(client, guildId, userId) }];
    },
    // "What's new" post in every server's channel: GET = the plan, POST dryRun / confirm "UPDATE", preview = DM to one user.
    'GET /update-post': async () => [200, { status: updatePostStatus(), plan: updatePostPlan(client) }],
    'POST /update-post': async ({ confirm, dryRun }) => {
      if (dryRun === true) return [200, { dryRun: true, plan: updatePostPlan(client) }];
      if (confirm !== 'UPDATE') return [400, { error: 'Send {"confirm":"UPDATE"} to start (or {"dryRun":true}).' }];
      return startUpdatePost(client) ? [202, { started: true }] : [409, { error: 'Already running', status: updatePostStatus() }];
    },
    'POST /update-post/stop': () => { stopUpdatePost(); return [200, { stopping: updatePostStatus().running, status: updatePostStatus() }]; },
    'POST /update-post/preview': async ({ guildId, userId }) => {
      if (typeof guildId !== 'string' || typeof userId !== 'string') return [400, { error: 'guildId and userId required' }];
      return [200, { dm: await sendUpdatePreview(client, guildId, userId) }];
    },
    // The setup card DMed to every server's admin, in the background (one per second); GET = progress.
    'POST /welcome-all': () => startWelcomeAll(client) ? [202, { started: true }] : [409, { error: 'already_running' }],
    'GET /welcome-all': () => [200, welcomeAllProgress()],

    // The owner's embed in every server, in the background (one per second); GET = progress.
    'POST /announce': ({ title, message, color, footer }) => {
      const msg = str(message);
      if (msg.length < 2) return [400, { error: 'Message required' }];
      if (msg.length > 4000) return [400, { error: 'Message too long' }];
      const started = startCustomToAll(client, {
        message: msg, title: str(title), footer: str(footer), color: typeof color === 'number' ? color : undefined
      });
      return started ? [202, { started: true }] : [409, { error: 'already_running' }];
    },
    'GET /announce': () => [200, announceProgress()]
  };

  const guildRoutes: Record<string, (guildId: string, body: Body) => Promise<Reply> | Reply> = {
    // Pinned announcement channel (null = automatic: last command channel).
    'POST /settings': (guildId, { announceChannelId }) => {
      if (announceChannelId !== undefined) {
        if (announceChannelId && !/^\d{17,20}$/.test(String(announceChannelId))) return [400, { error: 'Invalid channel ID' }];
        setGuildSettings(guildId, { announceChannelId: announceChannelId ? String(announceChannelId) : null });
      }
      return [200, { settings: getGuildMemory(guildId).settings }];
    },

    // Text channels the bot can post in — for the admin panel's channel picker.
    'GET /channels': guildId => {
      const guild = cachedGuild(guildId);
      if (!guild) return [404, { error: 'Bot is not in this server' }];
      const me = guild.members.me;
      const channels = [...guild.channels.cache.values()]
        .filter(c => c.isTextBased() && !c.isThread() && !c.isVoiceBased())
        .map(c => ({
          id: c.id,
          name: c.name,
          position: 'rawPosition' in c ? c.rawPosition : 0,
          canSend: !!me && c.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
        }))
        .sort((a, b) => a.position - b.position);
      return [200, { channels }];
    },

    'GET /data': guildId => [200, {
      memory: getGuildMemory(guildId),
      stats: getGuildStatsRaw(guildId),
      messages: getGuildMessagesRaw(guildId)
    }],

    'POST /reset-memory': async guildId => { await resetGuildMemory(guildId); return [200, { ok: true }]; },
    'POST /reset-history': async guildId => { await resetGuildHistory(guildId); return [200, { ok: true }]; },
    'POST /nuke-messages': async guildId => [200, await nukeMessages(client, guildId)],
    'POST /disconnect': async guildId => { await disconnectGuild(guildId); return [200, { ok: true }]; },

    'POST /announce': async guildId => {
      const guild = cachedGuild(guildId);
      if (!guild) return [404, { error: 'Guild not in cache' }];
      setGuildSettings(guildId, { lastAnnouncementAt: null });
      return [200, { ok: await sendAnnouncement(guild, null, { force: true }) }];
    },
    'POST /welcome': async guildId => {
      const guild = cachedGuild(guildId);
      if (!guild) return [404, { error: 'Guild not in cache' }];
      await sendSetupCard(guild);
      return [200, { ok: true }];
    }
  };

  return async (req: IncomingMessage): Promise<Reply> => {
    const method = req.method ?? 'GET';
    const [path = '/', query = ''] = (req.url ?? '/').split('?');
    const body = method === 'POST' ? await readBody(req) : {};
    const route = routes[`${method} ${path}`];
    if (route) return route(body, new URLSearchParams(query));
    const m = path.match(/^\/guild\/(\d+)(\/[a-z-]+)$/);
    const guildRoute = m && guildRoutes[`${method} ${m[2]}`];
    if (guildRoute) return guildRoute(m[1]!, body);
    return [404, { error: 'Not found' }];
  };
}

const sha = (s: string) => createHash('sha256').update(s).digest();
const ADMIN_SECRET = sha(config.internal.adminSecret);
const PANEL_SECRET = panelSecret();
const SUPPORT_SECRET = supportSecret();

/** The website's secret, or null (panel off). One equal to the admin secret would make the website an admin: refused. */
function panelSecret(): Buffer | null {
  const own = config.internal.panelSecret;
  if (!own) return null;
  if (own === config.internal.adminSecret) {
    console.error('❌ WEB_BOT_PANEL_SECRET is the same as OPS_BOT_ADMIN_SECRET: the web panel routes are off until it gets its own value');
    return null;
  }
  return sha(own);
}

/** The Support bot's secret, or null (requests off). One shared with the admin or panel secret would open their routes' twin: refused. */
function supportSecret(): Buffer | null {
  const own = config.internal.supportSecret;
  if (!own) return null;
  if (own === config.internal.adminSecret || own === config.internal.panelSecret) {
    console.error('❌ SUPPORT_BOT_SECRET is the same as the admin or panel secret: song requests are off until it gets its own value');
    return null;
  }
  return sha(own);
}

function callerRole(req: IncomingMessage): 'admin' | 'panel' | 'support' | null {
  const given = req.headers['x-internal-secret'];
  if (typeof given !== 'string') return null;
  const hash = sha(given);
  if (timingSafeEqual(hash, ADMIN_SECRET)) return 'admin';
  if (PANEL_SECRET && timingSafeEqual(hash, PANEL_SECRET)) return 'panel';
  if (SUPPORT_SECRET && timingSafeEqual(hash, SUPPORT_SECRET)) return 'support';
  return null;
}

/** The Support bot's routes. No SUPPORT_BOT_SECRET set = requests are off (403). */
async function handleHome(req: IncomingMessage, role: ReturnType<typeof callerRole>): Promise<Reply> {
  if (!SUPPORT_SECRET) return [403, { error: 'Requests are off' }];
  if (role !== 'support') return [401, { error: 'Unauthorized' }];
  if (req.method === 'GET' && req.url === '/home/room') return [200, homeRoom()];
  if (req.method === 'POST' && req.url === '/home/request') {
    const body = await readBody(req);
    // Rule errors are replies too (HTTP 200); anything unexpected is "error" for the member, logged here.
    return [200, await homeRequest(body.userId, body.url).catch(err => {
      console.warn(`[HOME] request failed: ${errMsg(err)}`);
      return { ok: false, error: 'error' } as const;
    })];
  }
  return [404, { error: 'not_found' }];
}

export function startInternalServer(client: Client<true>, port: number): Server {
  const handle = buildRoutes(client);
  const handlePanel = buildPanelRoutes(client);
  const route = async (req: IncomingMessage): Promise<Reply> => {
    const role = callerRole(req);
    const url = req.url ?? '/';
    if (url.startsWith('/panel/')) {
      if (role !== 'panel') return [401, { error: 'Unauthorized' }];
      const body = req.method === 'POST' ? await readBody(req) : {};
      return await handlePanel(req.method ?? 'GET', url, body) ?? [404, { error: 'not_found' }];
    }
    if (url.startsWith('/home/')) return handleHome(req, role);
    return role === 'admin' ? handle(req) : [401, { error: 'Unauthorized' }];
  };
  const server = http.createServer((req, res) => {
    withRequestId(requestId(req.headers['x-request-id']), () => route(req))
      .catch((err): Reply => err instanceof BodyError ? [err.status, { error: err.message }] : [500, { error: errMsg(err) || 'Internal error' }])
      .then(([status, data]) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      });
  });
  server.listen(port, '127.0.0.1', () => console.log(`✅ Internal server listening on 127.0.0.1:${port}`));
  server.on('error', err => console.error('[INTERNAL SERVER]', err.message));
  return server;
}
