/************************************************************
 * DJ DIKKAT v8.0.0 - /station
 * Plays curated presets or live worldwide radio stations
 * from radio-browser.info directly in voice channels.
 * Author: Yanoee
 ************************************************************/
import { MessageFlags } from 'discord.js';
import type { AutocompleteInteraction } from 'discord.js';
import { getState } from '../music/state.ts';
import { ensurePlayer, pickNode, playNext, stopTrack } from '../music/player.ts';
import { findCuratedStation, getCuratedStations, searchRadioStations, setStationHealth } from '../music/stations.ts';
import { config } from '../config.ts';
import { tracksOf } from '../music/search.ts';
import { localizations, t } from '../i18n/index.ts';
import type { QueueTrack } from '../lib/types.ts';
import { edit, requester, slash } from './shared.ts';
import type { Command } from './shared.ts';

async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const typed = interaction.options.getFocused().trim();
  const list = typed.length < 2 ? getCuratedStations() : await searchRadioStations(typed, 15);
  await interaction.respond(list.slice(0, 20).map(s => ({
    name: `📻 ${s.name} [${s.genre} · ${s.country}]`.slice(0, 100),
    value: s.url.length <= 100 ? s.url : s.id
  })));
}

export const station: Command = {
  data: slash('station', 'cmd.station').addStringOption(o => o
    .setName('query')
    .setDescription(t('en', 'cmd.station.query'))
    .setDescriptionLocalizations(localizations('cmd.station.query'))
    .setRequired(true)
    .setAutocomplete(true)),

  autocomplete,

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const query = interaction.options.getString('query', true).trim();
    const state = getState(interaction.guildId);
    await ensurePlayer(interaction);
    state.textChannelId = interaction.channelId;

    const node = pickNode(interaction.client);
    if (!node) return edit(interaction, 'common.music_server_down');

    let picked = findCuratedStation(query);
    if (!picked && /^https:\/\//i.test(query)) {
      picked = { id: 'custom', name: query, genre: 'Live Radio', country: 'INT', url: query, logo: '', online: true };
    }
    if (!picked) {
      const results = await searchRadioStations(query, 3);
      picked = results[0] ?? null;
    }
    if (!picked) return edit(interaction, 'station.not_found', { query: query.slice(0, 60) });

    const res = await node.rest.resolve(picked.url).catch(() => undefined);
    const tracks = tracksOf(res);
    const track = tracks[0];
    if (!track) { setStationHealth(picked.url, false); return edit(interaction, 'station.not_found', { query: picked.name.slice(0, 60) }); }
    setStationHealth(picked.url, true);

    const named: QueueTrack = {
      ...track,
      info: { ...track.info, title: picked.name, author: `${picked.genre} · ${picked.country}`, artworkUrl: picked.logo ? (picked.logo.startsWith('http') ? picked.logo : `${config.publicUrl}${picked.logo}`) : track.info.artworkUrl, isStream: true },
      ...requester(interaction)
    };
    state.queue.unshift(named);
    if (state.current) await stopTrack(interaction.guildId);
    else await playNext(interaction.guildId);

    return edit(interaction, 'station.playing', { name: picked.name });
  }
};
