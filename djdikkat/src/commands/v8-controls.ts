/************************************************************
 * DJ DIKKAT v8.0.0 - /seek and /sleep commands
 * Jump to a timestamp in the playing track, or schedule an
 * automatic sleep timer that stops playback and leaves VC.
 * Author: Yanoee
 ************************************************************/
import { disconnectGuild, seekTrack } from '../music/player.ts';
import { peekState } from '../music/state.ts';
import { parseSeekTime } from '../music/queue-fair.ts';
import { formatMs, upsertController } from '../ui/player-card.ts';
import { localizations, t } from '../i18n/index.ts';
import { playbackState, say, slash, userLocale } from './shared.ts';
import type { Command } from './shared.ts';

const sleepTimers = new Map<string, NodeJS.Timeout>();

export function clearSleepTimer(guildId: string): void {
  const timer = sleepTimers.get(guildId);
  if (timer) {
    clearTimeout(timer);
    sleepTimers.delete(guildId);
  }
}

export const seek: Command = {
  data: slash('seek', 'cmd.seek').addStringOption(o => o
    .setName('time')
    .setDescription(t('en', 'cmd.seek.time'))
    .setDescriptionLocalizations(localizations('cmd.seek.time'))
    .setRequired(true)),

  async execute(interaction) {
    const state = await playbackState(interaction);
    if (!state) return;
    if (!state.current || !state.player) return say(interaction, 'common.nothing_playing');
    if (state.current.info.isStream || !state.current.info.isSeekable) return say(interaction, 'seek.live');

    const ms = parseSeekTime(interaction.options.getString('time', true));
    if (ms === null || ms < 0 || ms > state.current.info.length) return say(interaction, 'seek.invalid');

    await seekTrack(interaction.guildId, ms);
    void upsertController(interaction.guildId, state);
    return say(interaction, 'seek.done', { time: formatMs(ms) });
  }
};

export const sleep: Command = {
  data: slash('sleep', 'cmd.sleep').addIntegerOption(o => o
    .setName('minutes')
    .setDescription(t('en', 'cmd.sleep.minutes'))
    .setDescriptionLocalizations(localizations('cmd.sleep.minutes'))
    .setMinValue(0)
    .setMaxValue(360)
    .setRequired(true)),

  async execute(interaction) {
    const state = await playbackState(interaction);
    if (!state) return;
    const minutes = interaction.options.getInteger('minutes', true);
    const guildId = interaction.guildId;
    clearSleepTimer(guildId);

    if (minutes === 0) return say(interaction, 'sleep.cleared');

    const locale = userLocale(interaction);
    const channelId = interaction.channelId;
    const timer = setTimeout(async () => {
      sleepTimers.delete(guildId);
      const cur = peekState(guildId);
      if (!cur) return;
      const ch = await interaction.client.channels.fetch(channelId).catch(() => null);
      if (ch?.isSendable()) {
        const notice = await ch.send(t(locale, 'sleep.ended')).catch(() => null);
        if (notice) setTimeout(() => { if (!notice.pinned) void notice.delete().catch(() => {}); }, 30_000).unref?.();
      }
      await disconnectGuild(guildId).catch(() => {});
    }, minutes * 60_000);
    sleepTimers.set(guildId, timer);

    return say(interaction, 'sleep.set', { minutes });
  }
};
