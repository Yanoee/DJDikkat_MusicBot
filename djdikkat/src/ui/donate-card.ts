/************************************************************
 * DJ DIKKAT - Music Bot
 * Donation card
 * The new weekly donation card: banner, a short "free forever"
 * note, what donations pay for, and buttons to the donate page
 * and the addresses. Preview only for now (see the internal
 * route POST /preview/donate-card); the weekly post still uses
 * buildAnnouncementCard.
 * Author: Yanoee
 ************************************************************/
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MediaGalleryBuilder, MessageFlags,
  SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder
} from 'discord.js';
import { config, donateUrl } from '../config.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { DONATE_ACCENT } from '../commands/donate.ts';
import { renderDonateBanner } from './donate-banner.ts';

const IMAGE = 'donate.png';
const banners = new Map<Locale, Promise<Buffer>>();

/** Banner drawn once per language; a failed draw is forgotten so the next card tries again. */
function banner(locale: Locale): Promise<Buffer> {
  let png = banners.get(locale);
  if (!png) {
    png = renderDonateBanner({
      kicker: t(locale, 'donatecard.img.kicker'), line1: t(locale, 'donatecard.img.line1'), line2: t(locale, 'donatecard.img.line2'),
      tagline: t(locale, 'donatecard.img.tagline'), locale
    });
    png.catch(() => banners.delete(locale));
    banners.set(locale, png);
  }
  return png;
}

/** The card for a server (with the panel and remove buttons) or for a DM (guildId null). */
export async function buildDonationCard(guildId: string | null, locale: Locale) {
  const text = (content: string) => new TextDisplayBuilder().setContent(content);
  const keeps = [`🎧 ${t(locale, 'donatecard.keeps.audio')}`, `🌐 ${t(locale, 'donatecard.keeps.panel')}`, `🛠️ ${t(locale, 'donatecard.keeps.features')}`];

  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'donatecard.btn.donate')).setEmoji('💖').setURL(donateUrl(locale)),
    new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel(t(locale, 'donatecard.btn.addresses')).setEmoji('📋').setCustomId('donate:show')
  );
  if (guildId) {
    buttons.addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'setup.btn.panel')).setEmoji('🎛️').setURL(`${config.publicUrl}/dashboard/${guildId}`),
      new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel(t(locale, 'announce.remove')).setEmoji('🗑️').setCustomId(`announce:remove:${guildId}`)
    );
  }

  const card = new ContainerBuilder().setAccentColor(DONATE_ACCENT)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(item => item.setURL(`attachment://${IMAGE}`)))
    .addTextDisplayComponents(text(`## ${t(locale, 'donatecard.title')}\n${t(locale, 'donatecard.body')}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(text(`**${t(locale, 'donatecard.keeps.title')}**\n${keeps.join('  ·  ')}\n-# 🪙 ${t(locale, 'donatecard.coins')}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(buttons)
    .addTextDisplayComponents(text(`-# ${t(locale, guildId ? 'donatecard.footer' : 'donatecard.footer_dm')}`));

  const file = new AttachmentBuilder(await banner(locale), { name: IMAGE });
  return { components: [card], files: [file], flags: MessageFlags.IsComponentsV2 as const };
}
