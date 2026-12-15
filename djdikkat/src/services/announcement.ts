/************************************************************
 * DJ DIKKAT - Music Bot
 * Announcements
 * Weekly announcement, admin broadcasts and the owner welcome
 * DM, each in the guild's language.
 * Author: Yanoee
 ************************************************************/
import {
  AuditLogEvent, AttachmentBuilder, EmbedBuilder, PermissionsBitField, ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder,
  MediaGalleryBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder
} from 'discord.js';
import type { Client, Guild, GuildBasedChannel, SendableChannels } from 'discord.js';
import { getGuildMemory, setGuildSettings } from './memory.ts';
import type { GuildSettings } from './memory.ts';
import { guildLocale } from './locale.ts';
import { errMsg } from '../lib/errors.ts';
import { config, donateUrl } from '../config.ts';
import { t } from '../i18n/index.ts';
import { buildSetupCard } from '../ui/setup-card.ts';
import { buildDonationCard } from '../ui/donate-card.ts';
import { renderSupport } from '../ui/banner-image.ts';
import { getFeatures } from './features.ts';
import { TEXT_TYPES } from './access.ts';
import { memoPromise } from '../lib/memo.ts';
import type { Locale } from '../i18n/index.ts';

const ANNOUNCEMENT_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const ANNOUNCE_CHECK_MS = 60 * 60 * 1000;

/**
 * The hourly look for servers whose weekly card is due. The first one is an
 * hour after start, never at start: a deploy must not post into people's servers.
 */
export function scheduleAnnouncements(run: () => unknown): NodeJS.Timeout {
  return setInterval(run, ANNOUNCE_CHECK_MS);
}
const issuesUrl = () => `${config.links.github}/issues`;

const IMAGE = 'support.png';
const banners = new Map<Locale, Promise<Buffer>>();

/** The weekly card: pink, hearts, free forever, a crypto donation if it comes from the heart. Banner drawn once per language. */
export async function buildAnnouncementCard(guildId: string, locale: Locale) {
  const png = await memoPromise(banners, locale, () =>
    renderSupport({ kicker: t(locale, 'announce.img.kicker'), tagline: t(locale, 'announce.img.tagline'), locale }));
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'announce.btn.donate')).setEmoji('💖').setURL(donateUrl(locale)),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'setup.btn.panel')).setEmoji('🎛️').setURL(`${config.publicUrl}/dashboard/${guildId}`),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'setup.btn.bug')).setEmoji('🐛').setURL(issuesUrl()),
    new ButtonBuilder().setCustomId(`announce:remove:${guildId}`).setLabel(t(locale, 'announce.remove')).setEmoji('🗑️').setStyle(ButtonStyle.Secondary)
  );
  const card = new ContainerBuilder().setAccentColor(0xe8559a)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(item => item.setURL(`attachment://${IMAGE}`)))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${t(locale, 'announce.title')}\n${t(locale, 'announce.body')}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(buttons)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${t(locale, 'announce.footer')}`));
  const file = new AttachmentBuilder(png, { name: IMAGE });
  return { components: [card], files: [file], flags: MessageFlags.IsComponentsV2 as const };
}

// Every post that goes through here carries a picture or an embed: without these it would fail.
const POST_NEEDS = [
  PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages,
  PermissionsBitField.Flags.AttachFiles, PermissionsBitField.Flags.EmbedLinks
];

/** A text or announcement channel (never a thread, voice chat or forum) the bot can post a card in. */
function sendableIn(channel: GuildBasedChannel | undefined, guild: Guild): SendableChannels | null {
  const me = guild.members.me;
  if (!channel || !me || !TEXT_TYPES.includes(channel.type) || !channel.isSendable() || channel.isThread()) return null;
  return channel.permissionsFor(me).has(POST_NEEDS) ? channel : null;
}

/** Admin-pinned channel → channel the command came from → last command channel → first sendable. */
export function findAnnouncementChannel(guild: Guild, settings: GuildSettings, preferredChannelId: string | null = null): SendableChannels | null {
  for (const id of [settings.announceChannelId, preferredChannelId, settings.defaultTextChannelId]) {
    const ch = id ? sendableIn(guild.channels.cache.get(id), guild) : null;
    if (ch) return ch;
  }
  for (const channel of guild.channels.cache.values()) {
    const ch = sendableIn(channel, guild);
    if (ch) return ch;
  }
  return null;
}

function announcementDue(settings: GuildSettings): boolean {
  const last = settings.lastAnnouncementAt ? Date.parse(settings.lastAnnouncementAt) : NaN;
  return !Number.isFinite(last) || Date.now() - last >= ANNOUNCEMENT_INTERVAL_MS;
}

// ── Owner broadcasts (background jobs) ───────────────────
// /announce (an embed in every server) and /welcome-all (the setup card DMed to every server's
// admin) run in the background, one server per second: the ops panel polls their progress.

export interface JobProgress {
  running: boolean;
  done: number;
  total: number;
  sent: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
}

const JOB_STEP_MS = 1000;
const idle = (): JobProgress => ({ running: false, done: 0, total: 0, sent: 0, failed: 0, startedAt: null, finishedAt: null });
const jobs = { announce: idle(), welcomeAll: idle() };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export const announceProgress = (): JobProgress => ({ ...jobs.announce });
export const welcomeAllProgress = (): JobProgress => ({ ...jobs.welcomeAll });

/** Runs `each` for every server the bot is in, counting results into the job. False if that job is already running. */
function startJob(name: keyof typeof jobs, client: Client, each: (guild: Guild) => Promise<boolean>): boolean {
  if (jobs[name].running) return false;
  const guilds = [...client.guilds.cache.values()];
  const job: JobProgress = { ...idle(), running: true, total: guilds.length, startedAt: new Date().toISOString() };
  jobs[name] = job;
  void (async () => {
    for (const guild of guilds) {
      const ok = await each(guild).catch(err => {
        console.warn(`[${name.toUpperCase()}] guild=${guild.id} ${errMsg(err)}`);
        return false;
      });
      if (ok) job.sent++; else job.failed++;
      job.done++;
      if (job.done < guilds.length) await sleep(JOB_STEP_MS);
    }
  })().finally(() => {
    job.running = false;
    job.finishedAt = new Date().toISOString();
    console.log(`[${name.toUpperCase()}] finished: ${job.sent} sent, ${job.failed} failed of ${job.total}`);
  });
  return true;
}

/** The owner's embed in every server's announcement channel. */
export function startCustomToAll(client: Client, payload: { title?: string; message: string; color?: number; footer?: string }): boolean {
  return startJob('announce', client, async guild => {
    const channel = findAnnouncementChannel(guild, getGuildMemory(guild.id).settings);
    if (!channel) return false;
    const embed = new EmbedBuilder()
      .setTitle(payload.title?.trim() || t(guildLocale(guild.id, guild), 'announce.custom_title'))
      .setColor(typeof payload.color === 'number' ? payload.color : 0x2b6cb0)
      .setDescription(payload.message.trim())
      .setTimestamp();
    if (payload.footer?.trim()) embed.setFooter({ text: payload.footer.trim() });
    await channel.send({ embeds: [embed] });
    return true;
  });
}

/** The setup card DMed to every server's admin (whoever added the bot, else the owner). */
export function startWelcomeAll(client: Client): boolean {
  return startJob('welcomeAll', client, sendSetupCard);
}

// One weekly card at a time per server (a command and the hourly sweep can both ask), and
// a server where the post failed waits a week before the next automatic try.
const announcing = new Set<string>();
const backoffUntil = new Map<string, number>();

/**
 * Posts the weekly announcement if one is due. Returns true if posted.
 * `force` (the owner's "send it now") skips the failure back-off.
 */
export async function sendAnnouncement(guild: Guild | null, preferredChannelId: string | null = null, { force = false } = {}): Promise<boolean> {
  // The official DJ DIKKAT server (COMMON_SUPPORT_GUILD_ID) never gets the weekly card.
  if (!guild || guild.id === config.homeGuildId || announcing.has(guild.id)) return false;
  if (!force && (backoffUntil.get(guild.id) ?? 0) > Date.now()) return false;
  const { settings } = getGuildMemory(guild.id);
  if (!getFeatures(guild.id).reminder.enabled || !announcementDue(settings)) return false;
  const channel = findAnnouncementChannel(guild, settings, preferredChannelId);
  if (!channel) return false;

  announcing.add(guild.id);
  // Stamped before the send, so nothing that runs meanwhile sees the card as still due.
  const previous = settings.lastAnnouncementAt;
  setGuildSettings(guild.id, { lastAnnouncementAt: new Date().toISOString() });
  let sent = false;
  try {
    const card = await buildDonationCard(guild.id, guildLocale(guild.id, guild));
    sent = await channel.send(card).then(() => true, err => {
      console.warn(`[ANNOUNCE] guild=${guild.id} post failed, next try in a week: ${errMsg(err)}`);
      backoffUntil.set(guild.id, Date.now() + ANNOUNCEMENT_INTERVAL_MS);
      return false;
    });
  } finally {
    announcing.delete(guild.id);
    // Nothing went out: the week isn't used up (the back-off above keeps the sweep from looping).
    if (!sent) setGuildSettings(guild.id, { lastAnnouncementAt: previous });
  }
  if (sent) {
    backoffUntil.delete(guild.id);
    setGuildSettings(guild.id, { defaultTextChannelId: channel.id });
  }
  return sent;
}

/** Who added the bot, from the audit log (needs View Audit Log), else null. */
export async function findInviter(guild: Guild): Promise<string | null> {
  const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 10 }).catch(() => null);
  return logs?.entries.find(e => e.targetId === guild.client.user.id)?.executorId ?? null;
}

/** The person to talk to about a server: whoever added the bot, else the owner. */
export async function guildAdminId(guild: Guild): Promise<string> {
  const known = getGuildMemory(guild.id).settings.inviterId;
  if (known) return known;
  const inviterId = await findInviter(guild);
  if (inviterId) setGuildSettings(guild.id, { inviterId });
  return inviterId ?? guild.ownerId;
}

/** DMs the setup card to whoever added the bot (the owner when that can't be found). True when it was delivered. */
export async function sendSetupCard(guild: Guild): Promise<boolean> {
  try {
    const user = await guild.client.users.fetch(await guildAdminId(guild));
    await user.send(buildSetupCard(guild, guildLocale(guild.id, guild), user.id));
    return true;
  } catch (err) {
    console.warn(`Could not DM the setup card for guild ${guild.id}: ${errMsg(err)}`);
    return false;
  }
}
