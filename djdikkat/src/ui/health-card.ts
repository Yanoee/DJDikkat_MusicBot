/************************************************************
 * DJ DIKKAT - Music Bot
 * Health card
 * DM health embed (/health), in the admin's language: this
 * server's playback only.
 * Author: Yanoee
 ************************************************************/
import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import type { Client } from 'discord.js';
import type { Node } from 'shoukaku';
import { getInactivityRemaining } from '../music/state.ts';
import type { GuildState } from '../music/state.ts';
import { formatMs } from './player-card.ts';
import { formatUptime } from '../lib/logger.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';

const TITLE_MAX = 200;

/**
 * Playback for this server only. Server admins open it, so nothing about the host (RAM, CPU, load),
 * NodeLink's memory, other servers (counts) or the bot's updates is shown.
 */
function buildHealthEmbed(client: Client, state: GuildState, node: Node | null, locale: Locale): EmbedBuilder {
  const ns = node?.stats ?? null;
  const rem = getInactivityRemaining(state);
  // `node` comes from pickNode(), which only returns a CONNECTED node; one
  // Shoukaku still knows about but isn't connected to is mid-reconnect.
  const nodeState = node ? 'health.nodelink.connected' : (client.shoukaku.nodes.size ? 'health.nodelink.reconnecting' : 'health.nodelink.unavailable');
  const status = state.current ? (state.paused ? 'health.status.paused' : 'health.status.playing') : 'health.status.idle';
  const title = state.current?.info.title;

  return new EmbedBuilder()
    .setTitle(t(locale, 'health.title'))
    .setColor(0x2b6cb0)
    .setTimestamp()
    .addFields(
      { name: t(locale, 'health.status'),   value: t(locale, status), inline: true },
      { name: t(locale, 'health.ping'),     value: `${Math.round(client.ws.ping)}ms`, inline: true },
      { name: t(locale, 'health.uptime'),   value: formatUptime(process.uptime()), inline: true },
      { name: t(locale, 'health.nodelink'), value: t(locale, nodeState), inline: true },
      // NodeLink adds `ping` to the Lavalink stats payload; Shoukaku's type doesn't know it
      { name: t(locale, 'health.nl_ping'),  value: ns && 'ping' in ns ? `${ns.ping}ms` : '-', inline: true },
      { name: t(locale, 'health.queue'),    value: t(locale, 'card.tracks', { count: state.queue.length }), inline: true },
      { name: t(locale, 'health.inactivity'), value: rem ? formatMs(rem) : '-', inline: true },
      { name: t(locale, 'health.now_playing'), value: title ? title.slice(0, TITLE_MAX) : '-', inline: false }
    );
}

export function buildHealthMessage(client: Client, state: GuildState, node: Node | null, userId: string, guildId: string, locale: Locale) {
  const button = (id: string, label: string, emoji: string, style: ButtonStyle) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);
  return {
    embeds: [buildHealthEmbed(client, state, node, locale)],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        button(`dmremove:health:${userId}`, t(locale, 'common.remove'), '🗑️', ButtonStyle.Secondary),
        button(`memreset:all:${guildId}:${userId}`, t(locale, 'health.reset_memory'), '🧹', ButtonStyle.Danger),
        button(`memreset:history:${guildId}:${userId}`, t(locale, 'health.reset_history'), '🧹', ButtonStyle.Danger),
        button(`memreset:messages:${guildId}:${userId}`, t(locale, 'health.reset_messages'), '🗑️', ButtonStyle.Danger)
      )
    ]
  };
}
