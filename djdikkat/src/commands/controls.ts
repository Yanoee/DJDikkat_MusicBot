/************************************************************
 * DJ DIKKAT - Music Bot
 * Playback commands
 * /pause /skip /stop /disconnect /queue — all need the caller
 * in the bot's voice channel.
 * Author: Yanoee
 ************************************************************/
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { castSkipVote } from '../music/vote-skip.ts';
import { togglePause, stopTrack, stopPlayback, disconnectGuild } from '../music/player.ts';
import { upsertController } from '../ui/player-card.ts';
import { buildQueueMessage } from '../ui/queue-card.ts';
import { slash, say, playbackState, userLocale } from './shared.ts';
import type { Command } from './shared.ts';

export const pause: Command = {
  data: slash('pause', 'cmd.pause'),
  async execute(interaction) {
    // NodeLink and the card redraw can outlast Discord's 3 s answer window.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!await playbackState(interaction)) return;
    const paused = await togglePause(interaction.guildId); // also refreshes the card
    return say(interaction, paused == null ? 'common.nothing_playing' : paused ? 'pause.paused' : 'pause.resumed');
  }
};

export const skip: Command = {
  data: slash('skip', 'cmd.skip').addBooleanOption(o => o
    .setName('force')
    .setDescription('Force skip immediately (admins/DJ only)')
    .setRequired(false)),
  async execute(interaction) {
    const state = await playbackState(interaction);
    if (!state) return;
    if (!state.current) return say(interaction, 'common.nothing_playing');
    const force = interaction.options.getBoolean('force') === true
      && (interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild) || interaction.memberPermissions.has(PermissionFlagsBits.Administrator));
    if (!force && interaction.guild) {
      const vote = castSkipVote(interaction.guild, state, interaction.user.id);
      if (vote.status === 'voted' || vote.status === 'already') {
        void upsertController(interaction.guildId, state);
        return say(interaction, vote.status === 'already' ? 'voteskip.already' : 'voteskip.voted', { votes: vote.votes, needed: vote.needed });
      }
      if (vote.status === 'passed') {
        await stopTrack(interaction.guildId);
        return say(interaction, 'voteskip.passed', { votes: vote.votes, needed: vote.needed });
      }
    }
    await stopTrack(interaction.guildId);
    return say(interaction, 'skip.done');
  }
};

export const stop: Command = {
  data: slash('stop', 'cmd.stop'),
  async execute(interaction) {
    if (!await playbackState(interaction)) return;
    await stopPlayback(interaction.guildId);
    return say(interaction, 'stop.done');
  }
};

export const disconnect: Command = {
  data: slash('disconnect', 'cmd.disconnect'),
  async execute(interaction) {
    if (!await playbackState(interaction)) return;
    // Leave even when Discord doesn't take the answer.
    await say(interaction, 'disconnect.done').catch(() => {});
    return disconnectGuild(interaction.guildId);
  }
};

export const queue: Command = {
  data: slash('queue', 'cmd.queue'),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // the card redraw first can take a moment
    const state = await playbackState(interaction);
    if (!state) return;
    await upsertController(interaction.guildId, state);
    return interaction.editReply(buildQueueMessage(interaction.guildId, state, 1, interaction.user.id, userLocale(interaction)));
  }
};
