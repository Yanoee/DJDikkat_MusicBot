/************************************************************
 * DJ DIKKAT - Music Bot
 * /play
 * Search or link → queue, with live suggestions while typing.
 * Author: Yanoee
 ************************************************************/
import { MessageFlags } from 'discord.js';
import type { AutocompleteInteraction } from 'discord.js';
import { getState, peekState, enqueueRequested } from '../music/state.ts';
import { pickNode, ensurePlayer, playNext } from '../music/player.ts';
import { search, suggest, fold, normalizeLink } from '../music/search.ts';
import { upsertController, formatMs } from '../ui/player-card.ts';
import { localizations, t } from '../i18n/index.ts';
import type { QueueTrack } from '../lib/types.ts';
import { MAX_QUEUE, slash, edit, requester, userLocale } from './shared.ts';
import type { Command } from './shared.ts';
import { syncNextTrack } from '../music/transitions.ts';
import { applyQueueGuards } from '../music/queue-fair.ts';
import { getV8Settings } from '../services/v8-settings.ts';
import { getRoomStrictKaraoke } from '../music/stage-hub.ts';
import { fetchLyrics } from '../music/lyrics.ts';
import { evaluateKaraokeEligibility } from '../music/karaoke-eligibility.ts';

// As the user types, Discord shows the top matches; picking one sends that
// track's link to /play, so exactly that track plays.
const SUGGEST_MIN_CHARS = 3;

async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const typed = interaction.options.getFocused().trim();
  if (fold(typed).length < SUGGEST_MIN_CHARS || normalizeLink(typed)) return interaction.respond([]);

  const node = pickNode(interaction.client);
  if (!node) return interaction.respond([]);
  const tracks = await suggest(id => node.rest.resolve(id), typed);
  await interaction.respond(tracks
    .filter(track => track.info.uri && track.info.uri.length <= 100)
    .map(track => ({
      name: `${track.info.title} · ${track.info.author} (${track.info.isStream ? 'live' : formatMs(track.info.length)})`.slice(0, 100),
      value: track.info.uri!
    })));
}

export const play: Command = {
  data: slash('play', 'cmd.play').addStringOption(option => option
    .setName('query')
    .setDescription(t('en', 'cmd.play.query'))
    .setDescriptionLocalizations(localizations('cmd.play.query'))
    .setRequired(true)
    .setAutocomplete(true)),

  autocomplete,

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guildId, channelId } = interaction;
    const locale = userLocale(interaction);
    const query = interaction.options.getString('query', true);
    const state = getState(guildId);

    await ensurePlayer(interaction);
    state.textChannelId = channelId;
    if (state.queue.length >= MAX_QUEUE) return edit(interaction, 'common.queue_full', { max: MAX_QUEUE });

    const node = pickNode(interaction.client);
    if (!node) return edit(interaction, 'common.music_server_down');

    const { tracks, liveWarning } = await search(id => node.rest.resolve(id), query, MAX_QUEUE - state.queue.length, guildId);
    if (!tracks.length) return edit(interaction, 'play.no_results');

    // Re-check: the bot may be leaving, or the queue filled up, while we were searching.
    if (peekState(guildId) !== state || state.disconnecting) return edit(interaction, 'voice.leaving');
    const available = MAX_QUEUE - state.queue.length;
    if (available <= 0) return edit(interaction, 'common.queue_full', { max: MAX_QUEUE });
    const reqMeta = requester(interaction);
    const rawCandidates = tracks.slice(0, available).map((track): QueueTrack => ({ ...track, ...reqMeta }));
    const guarded = applyQueueGuards(state.current, state.queue, rawCandidates, interaction.user.id, getV8Settings(guildId).guards);
    if (!guarded.allowed.length && guarded.blockedReason) {
      return edit(interaction, `guard.${guarded.blockedReason}`, { max: guarded.blockedLimit ?? 0 });
    }
    let added = guarded.allowed;

    // Strict Karaoke Queue guard (only active when Host enabled it for a live Karaoke Event)
    if (getRoomStrictKaraoke(guildId) && added.length > 0) {
      const first = added[0]!;
      const lyr = first.info.isStream ? null : await fetchLyrics(first.info.title, first.info.author ?? '', first.info.length);
      const verdict = evaluateKaraokeEligibility(
        { title: first.info.title, author: first.info.author ?? '', length: first.info.length, isStream: first.info.isStream, sourceName: first.info.sourceName },
        lyr
      );
      if (!verdict.eligible) {
        const msg = locale === 'tr'
          ? '❌ **Bu sarki Karaoke icin uygun degil.** Aktif etkinlikte Siki Karaoke Sirasi acik. Senkron sozlu bir sarki sec veya `/karaoke random` kullan.'
          : '❌ **This song is not for Karaoke.** Strict Karaoke Queue is enabled for the active event. Pick a song with synced lyrics or use `/karaoke random`.';
        await interaction.editReply(msg).catch(() => {});
        return;
      }
      added = [first];
    }
    enqueueRequested(state, added);

    // Idle: playNext() below posts the card for the new track.
    if (state.current) {
      void syncNextTrack(guildId); // the queue may have a new next song: crossfade into it
      await upsertController(guildId, state);
    }

    const skipped = tracks.length - added.length;
    let reply = t(locale, 'play.added', { count: added.length });
    if (skipped > 0) reply += t(locale, 'play.skipped_full', { skipped, max: MAX_QUEUE });
    if (liveWarning) reply += `\n${t(locale, 'play.live_warning')}`;
    // The song starts even when Discord doesn't take the answer.
    await interaction.editReply(reply).catch(() => {});

    if (!state.current) await playNext(guildId);
  }
};
