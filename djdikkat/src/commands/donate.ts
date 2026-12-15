/************************************************************
 * DJ DIKKAT - Music Bot
 * /donate
 * The crypto donation addresses, in the user's language, with
 * a button to the website's donate page. Ephemeral.
 * Author: Yanoee
 ************************************************************/
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder
} from 'discord.js';
import { config, donateUrl } from '../config.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { slash, userLocale } from './shared.ts';
import type { Command } from './shared.ts';

export const DONATE_ACCENT = 0xe8559a;

/** Network labels are the same in every language, so they never send coins on the wrong chain. */
const NETWORKS: { key: keyof typeof config.donate; label: string }[] = [
  { key: 'btc', label: 'Bitcoin (BTC)' },
  { key: 'usdtTrc20', label: 'USDT · Tron (TRC20)' },
  { key: 'usdtBep20', label: 'USDT · BNB Smart Chain (BEP20)' }
];

/** The reply card; networks without an address are left out. */
export function buildDonateReply(locale: Locale, addresses: typeof config.donate = config.donate) {
  const text = (content: string) => new TextDisplayBuilder().setContent(content);
  const line = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const rows = NETWORKS.filter(n => addresses[n.key].trim()).map(n => text(`**${n.label}**\n\`\`\`\n${addresses[n.key].trim()}\n\`\`\``));

  const card = new ContainerBuilder().setAccentColor(DONATE_ACCENT)
    .addTextDisplayComponents(text(`## ${t(locale, 'donate.title')}\n${t(locale, 'donate.body')}`))
    .addSeparatorComponents(line());
  if (rows.length) card.addTextDisplayComponents(...rows, text(t(locale, 'donate.warning')));
  else card.addTextDisplayComponents(text(t(locale, 'donate.none')));
  card.addSeparatorComponents(line()).addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'donate.open')).setEmoji('💖').setURL(donateUrl(locale))
  ));

  return { components: [card], flags: (MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral) as number };
}

export const donate: Command = {
  data: slash('donate', 'cmd.donate'),

  execute(interaction) {
    return interaction.reply(buildDonateReply(userLocale(interaction)));
  }
};
