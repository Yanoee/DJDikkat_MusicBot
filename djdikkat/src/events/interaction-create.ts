import { PermissionFlagsBits } from 'discord.js';
/************************************************************
 * DJ DIKKAT - Music Bot
 * InteractionCreate
 * Routes autocomplete, slash commands and buttons; owns the
 * maintenance + cooldown gates and the [CMD] log lines.
 * Author: Yanoee
 ************************************************************/
import { MessageFlags } from 'discord.js';
import type { Interaction } from 'discord.js';
import { commandsByName } from '../commands/index.ts';
import { canControlPlayback, ephemeral, say, userLocale } from '../commands/shared.ts';
import { filterCooldown, setFilter } from '../music/player.ts';
import { isFilter } from '../music/filters.ts';
import { handleButton, handlePlaylistPick } from '../components/buttons.ts';
import { handleRequestModal, openRequestModal } from '../music/request-channel.ts';
import { homeVote, listenOnly } from '../music/home.ts';
import { checkCooldown } from '../music/state.ts';
import { setGuildSettings } from '../services/memory.ts';
import { maintenanceBlocks, maintenanceMessage } from '../services/config-store.ts';
import { sendAnnouncement } from '../services/announcement.ts';
import { PERM_KEYS, denial } from '../services/access.ts';
import { getState } from '../music/state.ts';
import { t } from '../i18n/index.ts';
import { buildSetupCard } from '../ui/setup-card.ts';
import { buildFestivePost } from '../services/festive-post.ts';
import { isLocale } from '../i18n/index.ts';
import { UserError, logError, errMsg } from '../lib/errors.ts';
import { requestId, withRequestId } from '../lib/trace.ts';

export function handleInteraction(interaction: Interaction): Promise<void> {
  return withRequestId(requestId(), () => route(interaction));
}

async function route(interaction: Interaction): Promise<void> {
  if (interaction.isModalSubmit() && interaction.customId.startsWith('reqch:modal:') && interaction.inCachedGuild()) {
    await handleRequestModal(interaction).catch(err => logError(err, { guildId: interaction.guildId, during: 'request modal' }));
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith('reqch:open:') && interaction.inCachedGuild()) {
    await openRequestModal(interaction).catch(err => logError(err, { guildId: interaction.guildId, during: 'open request modal' }));
    return;
  }
  if (interaction.isAutocomplete()) {
    const command = commandsByName.get(interaction.commandName);
    await command?.autocomplete?.(interaction).catch(err => console.debug(`[SUGGEST] failed: ${errMsg(err)}`));
    return;
  }
  // The room's own buttons are for every listener, so they come before the listen-only check.
  const press = interaction.isButton() ? /^home:(like|skip):(\d{1,12})$/.exec(interaction.customId) : null;
  if (press && interaction.isButton() && interaction.inCachedGuild()) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const vote = await homeVote(interaction.guildId, interaction.user.id, press[1] as 'like' | 'skip', Number(press[2]));
      const locale = userLocale(interaction);
      await interaction.editReply(vote.result === 'maintenance'
        ? maintenanceMessage(locale)
        : t(locale, `home.vote.${vote.result}`, 'skips' in vote ? { count: vote.skips, needed: vote.needed } : undefined));
    } catch (err) {
      logError(err, { guildId: interaction.guildId, during: 'home vote' });
    }
    return;
  }
  // The home server's player is listen-only for members: they request songs by pasting a link in its chat.
  if (interaction.isMessageComponent() && listenOnly(interaction.guildId, interaction.user.id, interaction.memberPermissions)) {
    await say(interaction, 'home.listen_only').catch(() => {});
    return;
  }
  if (interaction.isStringSelectMenu() && /^(djmode|launch|update):lang:/.test(interaction.customId)) {
    await interaction.deferUpdate().catch(() => {});
    return;
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('festive:lang:')) {
    const guildId = interaction.customId.slice('festive:lang:'.length);
    const locale = interaction.values[0];
    if (isLocale(locale)) await interaction.update(await buildFestivePost(guildId, locale)).catch(err => console.debug(`[CARD] redraw failed: ${errMsg(err)}`));
    else await interaction.deferUpdate().catch(() => {});
    return;
  }
  if (interaction.isButton() && interaction.customId === 'festive:delete') {
    const canDelete = !interaction.guild || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) || interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages);
    if (!canDelete) {
      const isTr = interaction.locale.startsWith('tr');
      await interaction.reply({ content: isTr ? 'Bu mesajı yalnızca sunucu yöneticileri kaldırabilir.' : 'Only server admins can remove this message.', flags: MessageFlags.Ephemeral }).catch(() => {});
      return;
    }
    await interaction.deferUpdate().catch(() => {});
    await interaction.message.delete().catch(() => {});
    return;
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('setup:lang:')) {
    // Setup card language picker: redraw the card in place (works in DMs too).
    const guildId = interaction.customId.slice('setup:lang:'.length);
    const guild = interaction.client.guilds.cache.get(guildId);
    const locale = interaction.values[0];
    if (guild && isLocale(locale)) {
      const removeFor = interaction.inGuild() ? undefined : interaction.user.id;
      await interaction.update(buildSetupCard(guild, locale, removeFor)).catch(err => console.debug(`[CARD] redraw failed: ${errMsg(err)}`));
    } else {
      await interaction.deferUpdate().catch(() => {});
    }
    return;
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('pladd:') && interaction.inCachedGuild()) {
    // Queue view's "Add to playlist" picker: the song it was opened for, same DJ rule as /playlist add.
    return void await handlePlaylistPick(interaction);
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('fx:') && interaction.inCachedGuild()) {
    // Player card's effect picker: same rules as /filter.
    const locale = userLocale(interaction);
    if (maintenanceBlocks(interaction.user.id, interaction.guildId)) return void await interaction.reply(ephemeral(maintenanceMessage(locale))).catch(() => {});
    const denied = denial(interaction.member, 'filter', null);
    if (denied) return void await say(interaction, denied.key, denied.vars).catch(() => {});
    const state = getState(interaction.guildId);
    if (!await canControlPlayback(interaction, state)) return;
    if (!state.player || !state.current) return void await say(interaction, 'common.nothing_playing').catch(() => {});
    const wait = filterCooldown(interaction.guildId);
    if (wait) return void await say(interaction, 'common.slow_down', { seconds: wait }).catch(() => {});
    const value = interaction.values[0];
    state.textChannelId = interaction.channelId;
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await setFilter(interaction.guildId, isFilter(value) ? value : null);   // also redraws the card
      await say(interaction, isFilter(value) ? 'fx.set' : 'fx.cleared', isFilter(value) ? { name: t(locale, `fx.${value}`) } : undefined);
    } catch (err) {
      logError(err, { guildId: interaction.guildId, during: 'card effect picker' });
    }
    return;
  }
  if (!interaction.isChatInputCommand() && !interaction.isButton()) return;
  const t0 = Date.now();
  const label = interaction.isChatInputCommand() ? interaction.commandName : interaction.customId;
  let outcome = 'ok';
  let announce = false;
  try {
    if (interaction.isButton()) {
      console.debug(`[CMD] → button ${label} guild=${interaction.guildId} user=${interaction.user.tag}`);
      await handleButton(interaction);
      return;
    }

    console.log(`[CMD] → /${label} guild=${interaction.guildId} user=${interaction.user.tag}`);
    if (!interaction.inCachedGuild()) {
      await say(interaction, 'common.guild_only');
      return;
    }
    if (maintenanceBlocks(interaction.user.id, interaction.guildId)) {
      outcome = 'maintenance';
      await interaction.reply(ephemeral(maintenanceMessage(userLocale(interaction))));
      return;
    }
    const permKey = PERM_KEYS.find(k => k === interaction.commandName);
    const denied = permKey && denial(interaction.member, permKey, interaction.channelId);
    if (denied) {
      outcome = 'denied';
      await say(interaction, denied.key, denied.vars);
      return;
    }
    const cd = checkCooldown(interaction.guildId);
    if (cd > 0) {
      await say(interaction, 'common.slow_down', { seconds: cd });
      return;
    }
    setGuildSettings(interaction.guildId, { defaultTextChannelId: interaction.channelId, lastCommandTime: new Date().toISOString() });
    // The weekly announcement goes out after the command is handled (see
    // finally) so it never eats into Discord's 3s acknowledgement window.
    // Not after /donate: that user is already looking at the addresses.
    announce = interaction.commandName !== 'donate';
    await commandsByName.get(interaction.commandName)?.execute(interaction);
  } catch (err) {
    if (err instanceof UserError) {
      outcome = 'user-error';
      await say(interaction, err.key, err.vars).catch(() => {});
      return;
    }
    outcome = 'error';
    const appErr = logError(err, { guildId: interaction.guildId, command: label });
    await say(interaction, 'common.error_ref', { ref: appErr.ref }).catch(() => {});
  } finally {
    // Normal level on purpose: ops/scripts/watch-snapshot.sh reads outcomes + latency from it.
    console.log(`[CMD] ← ${label} ${outcome} (${Date.now() - t0}ms)`);
    if (announce) {
      sendAnnouncement(interaction.guild, interaction.channelId).catch(err =>
        console.error(`Announcement failed in guild ${interaction.guildId}:`, err));
    }
  }
}
