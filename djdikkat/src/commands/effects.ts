/************************************************************
 * DJ DIKKAT - Music Bot
 * Sound commands
 * /filter: one sound effect for the session (or off).
 * /autoplay: similar songs when the queue runs out (saved per
 * server). No options switches it on / off; any other option
 * changes how it picks and answers with all the settings.
 * refresh: swaps the queued autoplay songs for new picks.
 * Both need the caller in the bot's voice channel.
 * Author: Yanoee
 ************************************************************/
import { MessageFlags } from 'discord.js';
import { FILTERS, isFilter } from '../music/filters.ts';
import { filterCooldown, refreshAutoplay, setAutoplay, setFilter, updateAutoplay } from '../music/player.ts';
import type { RefreshResult } from '../music/player.ts';
import { AUTOPLAY_BATCHES, AUTOPLAY_MAX_LENGTHS, AUTOPLAY_NO_REPEAT, AUTOPLAY_STOP_AFTER, AUTOPLAY_STYLES, getAutoplay, getFeatures } from '../services/features.ts';
import type { Autoplay, AutoplayBatch, AutoplayMaxLength, AutoplayNoRepeat, AutoplayStopAfter, AutoplayStyle } from '../services/features.ts';
import { localizations, t } from '../i18n/index.ts';
import type { Locale, MessageKey } from '../i18n/index.ts';
import { playbackState, say, slash, userLocale } from './shared.ts';
import type { Command } from './shared.ts';

export const filter: Command = {
  data: slash('filter', 'cmd.filter').addStringOption(option => option
    .setName('effect')
    .setDescription(t('en', 'cmd.filter.effect'))
    .setDescriptionLocalizations(localizations('cmd.filter.effect'))
    .setRequired(true)
    .addChoices(...(['off', ...FILTERS] as const).map(f => ({ name: t('en', `fx.${f}`), name_localizations: localizations(`fx.${f}`), value: f })))),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // NodeLink + the card redraw can outlast 3 s
    const state = await playbackState(interaction);
    if (!state) return;
    if (!state.player || !state.current) return say(interaction, 'common.nothing_playing');
    const wait = filterCooldown(interaction.guildId);
    if (wait) return say(interaction, 'common.slow_down', { seconds: wait });
    const value = interaction.options.getString('effect', true);
    await setFilter(interaction.guildId, isFilter(value) ? value : null);
    return isFilter(value)
      ? say(interaction, 'fx.set', { name: t(userLocale(interaction), `fx.${value}`) })
      : say(interaction, 'fx.cleared');
  }
};

/** The saved settings in one line, in the reader's language (choice names double as the values). */
function autoplaySummary(locale: Locale, s: Autoplay, key: 'autoplay.updated' | 'autoplay.current' = 'autoplay.updated'): string {
  const onOff = (on: boolean) => t(locale, on ? 'autoplay.state.on' : 'autoplay.state.off');
  return t(locale, key, {
    state: onOff(s.enabled),
    stopAfter: t(locale, `cmd.autoplay.stop_after.${s.stopAfter}`),
    batch: t(locale, `cmd.autoplay.batch.${s.batch}`),
    style: t(locale, `cmd.autoplay.style.${s.style}`),
    maxLength: t(locale, `cmd.autoplay.max_length.${s.maxLengthMin}`),
    noRepeat: t(locale, `cmd.autoplay.no_repeat.${s.noRepeatH}`),
    sameLanguage: onOff(s.sameLanguage)
  });
}

/** The answer to refresh: true, in the reader's language. */
function refreshLine(locale: Locale, r: RefreshResult): string {
  if (r.ok) return t(locale, r.added ? 'autoplay.refresh.done' : 'autoplay.refresh.trimmed', { count: r.added || r.removed });
  const keys: Record<Extract<RefreshResult, { ok: false }>['reason'], MessageKey> = {
    off: 'autoplay.refresh.off', busy: 'autoplay.refresh.busy', cooldown: 'common.slow_down',
    nothing: 'autoplay.refresh.nothing', failed: 'autoplay.refresh.failed'
  };
  return t(locale, keys[r.reason], { seconds: r.retryAfter ?? 1 });
}

export const autoplay: Command = {
  data: slash('autoplay', 'cmd.autoplay')
    .addBooleanOption(option => option
      .setName('on')
      .setNameLocalizations(localizations('cmd.autoplay.on.name'))
      .setDescription(t('en', 'cmd.autoplay.on'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.on')))
    .addIntegerOption(option => option
      .setName('stop-after')
      .setNameLocalizations(localizations('cmd.autoplay.stop_after.name'))
      .setDescription(t('en', 'cmd.autoplay.stop_after'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.stop_after'))
      .addChoices(...AUTOPLAY_STOP_AFTER.map(n => ({ name: t('en', `cmd.autoplay.stop_after.${n}`), name_localizations: localizations(`cmd.autoplay.stop_after.${n}`), value: n }))))
    .addIntegerOption(option => option
      .setName('batch')
      .setNameLocalizations(localizations('cmd.autoplay.batch.name'))
      .setDescription(t('en', 'cmd.autoplay.batch'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.batch'))
      .addChoices(...AUTOPLAY_BATCHES.map(n => ({ name: t('en', `cmd.autoplay.batch.${n}`), name_localizations: localizations(`cmd.autoplay.batch.${n}`), value: n }))))
    .addStringOption(option => option
      .setName('style')
      .setNameLocalizations(localizations('cmd.autoplay.style.name'))
      .setDescription(t('en', 'cmd.autoplay.style'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.style'))
      .addChoices(...AUTOPLAY_STYLES.map(s => ({ name: t('en', `cmd.autoplay.style.${s}`), name_localizations: localizations(`cmd.autoplay.style.${s}`), value: s }))))
    .addIntegerOption(option => option
      .setName('max-length')
      .setNameLocalizations(localizations('cmd.autoplay.max_length.name'))
      .setDescription(t('en', 'cmd.autoplay.max_length'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.max_length'))
      .addChoices(...AUTOPLAY_MAX_LENGTHS.map(n => ({ name: t('en', `cmd.autoplay.max_length.${n}`), name_localizations: localizations(`cmd.autoplay.max_length.${n}`), value: n }))))
    .addIntegerOption(option => option
      .setName('no-repeat')
      .setNameLocalizations(localizations('cmd.autoplay.no_repeat.name'))
      .setDescription(t('en', 'cmd.autoplay.no_repeat'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.no_repeat'))
      .addChoices(...AUTOPLAY_NO_REPEAT.map(n => ({ name: t('en', `cmd.autoplay.no_repeat.${n}`), name_localizations: localizations(`cmd.autoplay.no_repeat.${n}`), value: n }))))
    .addBooleanOption(option => option
      .setName('same-language')
      .setNameLocalizations(localizations('cmd.autoplay.same_language.name'))
      .setDescription(t('en', 'cmd.autoplay.same_language'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.same_language')))
    .addBooleanOption(option => option
      .setName('refresh')
      .setNameLocalizations(localizations('cmd.autoplay.refresh.name'))
      .setDescription(t('en', 'cmd.autoplay.refresh'))
      .setDescriptionLocalizations(localizations('cmd.autoplay.refresh'))),
  async execute(interaction) {
    // A refresh (NodeLink lookups) or a start can take a few seconds: past Discord's 3 s answer window.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!await playbackState(interaction)) return;
    const on = interaction.options.getBoolean('on');
    const stopAfter = interaction.options.getInteger('stop-after');
    const batch = interaction.options.getInteger('batch');
    const style = interaction.options.getString('style');
    const maxLength = interaction.options.getInteger('max-length');
    const noRepeat = interaction.options.getInteger('no-repeat');
    const sameLanguage = interaction.options.getBoolean('same-language');
    const refreshOption = interaction.options.getBoolean('refresh');
    const refresh = refreshOption === true;
    const next: Partial<Autoplay> = {};
    if (stopAfter !== null && AUTOPLAY_STOP_AFTER.includes(stopAfter as AutoplayStopAfter)) next.stopAfter = stopAfter as AutoplayStopAfter;
    if (batch !== null && AUTOPLAY_BATCHES.includes(batch as AutoplayBatch)) next.batch = batch as AutoplayBatch;
    if (style !== null && AUTOPLAY_STYLES.includes(style as AutoplayStyle)) next.style = style as AutoplayStyle;
    if (maxLength !== null && AUTOPLAY_MAX_LENGTHS.includes(maxLength as AutoplayMaxLength)) next.maxLengthMin = maxLength as AutoplayMaxLength;
    if (noRepeat !== null && AUTOPLAY_NO_REPEAT.includes(noRepeat as AutoplayNoRepeat)) next.noRepeatH = noRepeat as AutoplayNoRepeat;
    if (sameLanguage !== null) next.sameLanguage = sameLanguage;

    const locale = userLocale(interaction);
    const lines: string[] = [];
    // Only on/off (or nothing): the short answer, same as before the settings existed.
    // Any refresh value alone doesn't switch: true only swaps the picks, false just shows the settings.
    if (!Object.keys(next).length) {
      if (on !== null || refreshOption === null) {
        const enabled = on ?? !getFeatures(interaction.guildId).autoplay.enabled; // the saved setting, never the home 24/7 channel's override
        await setAutoplay(interaction.guildId, enabled);
        lines.push(t(locale, enabled ? 'autoplay.on' : 'autoplay.off'));
      } else if (!refresh) lines.push(autoplaySummary(locale, getAutoplay(interaction.guildId), 'autoplay.current'));
    } else {
      if (on !== null) next.enabled = on;
      lines.push(autoplaySummary(locale, await updateAutoplay(interaction.guildId, next)));
    }
    // After the other options, so the new picks follow the settings just saved.
    if (refresh) lines.push(refreshLine(locale, await refreshAutoplay(interaction.guildId)));
    return interaction.editReply({ content: lines.join('\n') });
  }
};
