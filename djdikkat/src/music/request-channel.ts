/************************************************************
 * DJ DIKKAT v8.0.0 - Button-Based Song Request Channel
 * Pins a permanent Rust player card in a chosen text channel
 * with a "Request a Song" modal button (zero Message Content
 * Intent required!).
 * Author: Yanoee
 ************************************************************/
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags,
  ModalBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle
} from 'discord.js';
import type { ButtonInteraction, Client, Guild, ModalSubmitInteraction } from 'discord.js';
import { getState, peekState, enqueueRequested } from './state.ts';
import { ensurePlayer, pickNode, playNext } from './player.ts';
import { search } from './search.ts';
import { applyQueueGuards } from './queue-fair.ts';
import { getV8Settings, saveV8Settings } from '../services/v8-settings.ts';
import { guildLocale } from '../services/locale.ts';
import { stageUrl } from '../lib/stage-token.ts';
import { config } from '../config.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import type { QueueTrack } from '../lib/types.ts';
import { deleteMessage, upsertController } from '../ui/player-card.ts';
import { MAX_QUEUE, ephemeral, userLocale } from '../commands/shared.ts';
import { maintenanceBlocks, maintenanceMessage } from '../services/config-store.ts';

function buildRequestCard(guildId: string, locale: Locale): { flags: MessageFlags.IsComponentsV2; components: ContainerBuilder[] } {
  const state = peekState(guildId);
  const cur = state?.current;
  const nowLine = cur
    ? `### 🎵 ${cur.info.title.slice(0, 80)}\n${cur.info.author || ''}`
    : `### 🎧 ${t(locale, 'card.idle.title')}\n${locale === 'tr' ? 'Şarkı eklemek için aşağıdaki **Şarkı İste** butonuna tıkla!' : 'Click **Request a Song** below to queue any song or link!'}`;

  const card = new ContainerBuilder()
    .setAccentColor(cur ? 0xcd412b : 0x3b82c4)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# DJ DIKKAT · ${locale === 'tr' ? 'ŞARKI İSTEK KANALI' : 'SONG REQUEST CHANNEL'}`),
      new TextDisplayBuilder().setContent(nowLine)
    )
    .addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`reqch:open:${guildId}`).setStyle(ButtonStyle.Primary).setEmoji('➕').setLabel(t(locale, 'req.btn.request')),
      new ButtonBuilder().setCustomId(`music:toggle:${guildId}`).setStyle(ButtonStyle.Secondary).setEmoji('⏯️'),
      new ButtonBuilder().setCustomId(`music:skip:${guildId}`).setStyle(ButtonStyle.Secondary).setEmoji('⏭️'),
      new ButtonBuilder().setCustomId(`music:like:${guildId}`).setStyle(ButtonStyle.Secondary).setEmoji('❤️'),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🎤').setLabel(t(locale, 'card.btn.stage')).setURL(stageUrl(guildId))
    ));

  return { flags: MessageFlags.IsComponentsV2, components: [card] };
}

/** Creates and pins the permanent Request Channel player card, saving its IDs in guilds.features.v8. */
export async function setupRequestChannel(guild: Guild, channelId: string | null): Promise<{ ok: boolean; channelId: string | null; messageId: string | null; error?: string }> {
  const prev = getV8Settings(guild.id).requestChannel;
  if (!channelId) {
    if (prev.channelId && prev.messageId) {
      await deleteMessage(guild.client, prev.channelId, prev.messageId, { guildId: guild.id, force: true });
    }
    saveV8Settings(guild.id, { requestChannel: { channelId: null, messageId: null } });
    return { ok: true, channelId: null, messageId: null };
  }
  const ch = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
  if (!ch?.isSendable()) return { ok: false, channelId, messageId: null, error: 'channel_not_sendable' };

  const locale = guildLocale(guild.id, guild);
  const msg = await ch.send(buildRequestCard(guild.id, locale)).catch(() => null);
  if (!msg) return { ok: false, channelId, messageId: null, error: 'send_failed' };
  await msg.pin().catch(() => {});

  // Remove previous Request Channel card only after the replacement is posted & pinned
  if (prev.channelId && prev.messageId && prev.messageId !== msg.id) {
    await deleteMessage(guild.client, prev.channelId, prev.messageId, { guildId: guild.id, force: true });
  }

  saveV8Settings(guild.id, { requestChannel: { channelId: ch.id, messageId: msg.id } });
  return { ok: true, channelId: ch.id, messageId: msg.id };
}

/** Syncs every configured permanent Request Channel card on startup (never deletes them). */
export async function syncAllRequestChannelCards(client: Client): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    const rc = getV8Settings(guild.id).requestChannel;
    if (rc.channelId && rc.messageId) {
      await syncRequestChannelCard(guild).catch(() => {});
    }
  }
}

/** Refreshes the pinned Request Channel card in place whenever playback state changes. */
export async function syncRequestChannelCard(guild: Guild): Promise<void> {
  const rc = getV8Settings(guild.id).requestChannel;
  if (!rc.channelId || !rc.messageId) return;
  const ch = guild.channels.cache.get(rc.channelId);
  if (!ch?.isTextBased()) return;
  const msg = await ch.messages.fetch(rc.messageId).catch(() => null);
  if (!msg) return;
  await msg.edit(buildRequestCard(guild.id, guildLocale(guild.id, guild))).catch(() => {});
}

/** Opens the clean Discord Modal when any member clicks "Request a Song". */
export async function openRequestModal(interaction: ButtonInteraction<'cached'>): Promise<void> {
  const locale = userLocale(interaction);
  if (maintenanceBlocks(interaction.user.id, interaction.guildId)) {
    await interaction.reply(ephemeral(maintenanceMessage(locale))).catch(() => {});
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(`reqch:modal:${interaction.guildId}`)
    .setTitle(t(locale, 'req.modal.title'))
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('query')
        .setLabel(t(locale, 'req.modal.label').slice(0, 45))
        .setPlaceholder(t(locale, 'req.modal.placeholder').slice(0, 100))
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(250)
    ));
  await interaction.showModal(modal);
}

/** Processes the submitted Request Song modal. */
export async function handleRequestModal(interaction: ModalSubmitInteraction<'cached'>): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const locale = userLocale(interaction);
  if (maintenanceBlocks(interaction.user.id, interaction.guildId)) {
    await interaction.editReply(maintenanceMessage(locale));
    return;
  }
  const query = interaction.fields.getTextInputValue('query').trim();
  if (!query) {
    await interaction.editReply(t(locale, 'play.no_results'));
    return;
  }
  const guildId = interaction.guildId;
  const state = getState(guildId);
  try {
    await ensurePlayer({ guildId, guild: interaction.guild, user: interaction.user, client: interaction.client });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    await interaction.editReply(msg ? msg : t(locale, 'voice.join_first'));
    return;
  }
  state.textChannelId ??= interaction.channelId;

  const node = pickNode(interaction.client);
  if (!node) {
    await interaction.editReply(t(locale, 'common.music_server_down'));
    return;
  }

  const available = MAX_QUEUE - state.queue.length;
  if (available <= 0) {
    await interaction.editReply(t(locale, 'common.queue_full', { max: MAX_QUEUE }));
    return;
  }

  const { tracks } = await search(id => node.rest.resolve(id), query, available, guildId);
  if (!tracks.length) {
    await interaction.editReply(t(locale, 'play.no_results'));
    return;
  }

  const reqTracks = tracks.slice(0, available).map((track): QueueTrack => ({
    ...track,
    requesterId: interaction.user.id,
    requesterTag: interaction.user.tag
  }));
  const guarded = applyQueueGuards(state.current, state.queue, reqTracks, interaction.user.id, getV8Settings(guildId).guards);
  if (!guarded.allowed.length && guarded.blockedReason) {
    await interaction.editReply(t(locale, `guard.${guarded.blockedReason}`, { max: guarded.blockedLimit ?? 0 }));
    return;
  }

  enqueueRequested(state, guarded.allowed);
  if (state.current) await upsertController(guildId, state);
  else await playNext(guildId);
  void syncRequestChannelCard(interaction.guild);

  const openPanel = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🎤').setLabel(t(locale, 'card.btn.stage')).setURL(stageUrl(guildId)),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🖥️').setLabel(t(locale, 'card.btn.panel')).setURL(`${config.publicUrl}/dashboard/${guildId}`)
  );
  await interaction.editReply({
    content: t(locale, 'play.added', { count: guarded.allowed.length }),
    components: [openPanel]
  });
}
