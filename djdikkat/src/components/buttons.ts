/************************************************************
 * DJ DIKKAT - Music Bot
 * Buttons
 * Player-card controls, pagers and DM housekeeping buttons.
 * Author: Yanoee
 ************************************************************/
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits, StringSelectMenuBuilder } from 'discord.js';
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from 'discord.js';
import { getState, peekState, clampCooldownMs } from '../music/state.ts';
import type { GuildState } from '../music/state.ts';
import type { QueueTrack } from '../lib/types.ts';
import {
  pickNode, ensurePlayer, playNext, togglePause, toggleLoopMode, stopTrack, stopPlayback, clearQueue, disconnectGuild, setAutoplay
} from '../music/player.ts';
import { tracksOf, cleanQuery } from '../music/search.ts';
import { resetGuildMemory, resetGuildHistory, resetGuildMessages, clearStatsMessage } from '../services/memory.ts';
import { maintenanceMessage, maintenanceBlocks } from '../services/config-store.ts';
import { getFeatures } from '../services/features.ts';
import { upsertController } from '../ui/player-card.ts';
import { buildQueueMessage } from '../ui/queue-card.ts';
import { buildHistoryMessage } from '../ui/history-card.ts';
import { UserError } from '../lib/errors.ts';
import { t } from '../i18n/index.ts';
import type { MessageKey, Vars } from '../i18n/index.ts';
import { MAX_QUEUE, canControlPlayback, ephemeral, playlistAddDenial, requester, say, userLocale } from '../commands/shared.ts';
import { denial } from '../services/access.ts';
import { addLikedSong, addToPlaylist, listPlaylists, TRACKS_PER_PLAYLIST } from '../services/playlists.ts';
import { castSkipVote } from '../music/vote-skip.ts';
import { config } from '../config.ts';
import type { PermKey } from '../services/access.ts';
import { syncNextTrack } from '../music/transitions.ts';
import { buildDonateReply } from '../commands/donate.ts';

/** Player-card button → the rule that governs it. */
const BUTTON_PERM: Record<string, PermKey> = {
  toggle: 'pause', skip: 'skip', stop: 'stop', disconnect: 'disconnect', clearqueue: 'clear',
  queue: 'queue', loop: 'loop', shuffle: 'shuffle', replay: 'play', pladd: 'playlist', autoplay: 'autoplay'
};

/** Buttons that act on the song the card shows: a press from an older card is told so (customId carries trackSeq). */
const SONG_ACTIONS = new Set(['toggle', 'skip', 'loop', 'pladd', 'like']);

/** Pure (tests/playback-rules.test.ts): a song button pressed on a card drawn for another song. Old cards without a seq still work. */
export function stalePress(action: string, seqText: string | undefined, trackSeq: number): boolean {
  if (!SONG_ACTIONS.has(action) || seqText === undefined || !/^\d+$/.test(seqText)) return false;
  return Number(seqText) !== trackSeq;
}

const PICK_ID_MAX = 100; // Discord's customId limit

/**
 * The "Add to playlist" picker's customId: pladd:<guildId>:<song link> when it
 * fits, else pladd:<guildId>:#<trackSeq>. Either way the pick adds the song
 * that was playing when the picker opened, not whatever plays by then.
 */
export function playlistPickId(guildId: string, uri: string | null | undefined, trackSeq: number): string {
  const byLink = uri ? `pladd:${guildId}:${uri}` : '';
  return byLink && byLink.length <= PICK_ID_MAX ? byLink : `pladd:${guildId}:#${trackSeq}`;
}

/** Pure: the picker's customId back into its guild and song reference ('' = an old picker: the song playing now). */
export function parsePlaylistPickId(customId: string): { guildId: string; ref: string } {
  const rest = customId.slice('pladd:'.length);
  const cut = rest.indexOf(':');
  return cut < 0 ? { guildId: rest, ref: '' } : { guildId: rest.slice(0, cut), ref: rest.slice(cut + 1) };
}

/** The song a picker refers to: the current one when it still matches, else one started earlier this session. */
function pickedTrack(state: GuildState | undefined, ref: string): QueueTrack | null {
  const current = state?.current ?? null;
  if (!state) return null;
  if (!ref) return current;
  if (ref.startsWith('#')) return Number(ref.slice(1)) === state.trackSeq ? current : null;
  if (current?.info.uri === ref) return current;
  return state.played.find(tr => tr.info.uri === ref) ?? null;
}

/**
 * The picker's choice (events/interaction-create.ts routes `pladd:` menus
 * here): the song goes into the chosen playlist, with the same rules as
 * /playlist add.
 */
export async function handlePlaylistPick(interaction: StringSelectMenuInteraction<'cached'>): Promise<void> {
  const locale = userLocale(interaction);
  const { guildId, ref } = parsePlaylistPickId(interaction.customId);
  const name = interaction.component.options.find(o => o.value === interaction.values[0])?.label ?? '';
  let text: string;
  const denied = playlistAddDenial(interaction.member, null);
  const state = peekState(interaction.guildId);
  const track = guildId === interaction.guildId ? pickedTrack(state, ref) : null;
  if (guildId !== interaction.guildId) text = t(locale, 'common.not_your_message');
  else if (denied) text = t(locale, denied.key, denied.vars);
  else if (!track) text = t(locale, state?.current ? 'card.stale' : 'common.nothing_playing');
  else {
    const result = await addToPlaylist(interaction.guildId, Number(interaction.values[0]), interaction.user.id, track).catch(() => 'missing' as const);
    text = t(locale, `playlist.${result}`, { name, max: 200 });
  }
  await interaction.update({ content: text, components: [] }).catch(err => console.debug(`[PLAYLIST] picker update failed: ${err instanceof Error ? err.message : err}`));
}

let BUTTON_COOLDOWN_MS = 5000;
const BUTTON_COOLDOWN_PRUNE_LIMIT = 500;

export function getButtonCooldownMs(): number { return BUTTON_COOLDOWN_MS; }
export function setButtonCooldownMs(ms: unknown): number {
  return BUTTON_COOLDOWN_MS = clampCooldownMs(ms, BUTTON_COOLDOWN_MS);
}

/** Seconds left on this user's button cooldown, or 0 (and starts a new window). */
function getButtonCooldownRemaining(state: GuildState, userId: string): number {
  const now = Date.now();
  if (state.buttonCooldowns.size >= BUTTON_COOLDOWN_PRUNE_LIMIT) {
    for (const [id, until] of state.buttonCooldowns) if (until <= now) state.buttonCooldowns.delete(id);
  }
  const until = state.buttonCooldowns.get(userId) ?? 0;
  if (until > now) return Math.ceil((until - now) / 1000);
  state.buttonCooldowns.set(userId, now + BUTTON_COOLDOWN_MS);
  return 0;
}

const RESET_SCOPES = new Set(['all', 'history', 'messages']);

/**
 * Administrator in that server right now. The reset buttons live in a DM, so
 * the interaction carries no permissions and the message can be months old:
 * Discord is asked each time. Not a member, no such server or no answer = no.
 */
export async function isAdminNow(client: Client, guildId: string, userId: string): Promise<boolean> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild?.available) return false;
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  return member?.permissions.has(PermissionFlagsBits.Administrator) ?? false;
}

async function dismiss(interaction: ButtonInteraction): Promise<void> {
  await interaction.deferUpdate().catch(() => {});
  await interaction.message.delete().catch(() => {});
}

const nextPage = (pageText: string | undefined, action: string) => (parseInt(pageText ?? '', 10) || 1) + (action === 'next' ? 1 : -1);

export async function handleButton(interaction: ButtonInteraction): Promise<unknown> {
  const parts = interaction.customId.split(':');
  const [prefix, action = '', guildId = ''] = parts;
  const locale = userLocale(interaction);
  const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;

  // DM / housekeeping buttons — keep working during maintenance
  switch (prefix) {
    case 'dmremove': // dmremove:<kind>:<userId>
      if (parts[2] !== interaction.user.id) return say(interaction, 'common.not_your_message');
      return dismiss(interaction);

    case 'memreset': { // memreset:<scope>:<guildId>:<userId>
      if (parts[3] !== interaction.user.id) return say(interaction, 'common.not_your_message');
      await interaction.deferUpdate(); // the lookup can outlast Discord's 3 s window
      if (!RESET_SCOPES.has(action) || !await isAdminNow(interaction.client, guildId, interaction.user.id)) {
        return say(interaction, 'common.admins_only');
      }
      if (action === 'history') await resetGuildHistory(guildId);
      else if (action === 'messages') await resetGuildMessages(guildId);
      else await Promise.all([resetGuildMemory(guildId), resetGuildMessages(guildId)]);
      return dismiss(interaction);
    }

    case 'announce': // announce:remove:<guildId>
      if (!isAdmin && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return say(interaction, 'common.admins_only');
      return dismiss(interaction);

    case 'statsremove': // statsremove:<guildId>
      if (!isAdmin) return say(interaction, 'common.admins_only');
      clearStatsMessage(action);
      return dismiss(interaction);

    case 'donate': // donate:show, the donation card's "Show addresses" (works in DMs too)
      return action === 'show' ? interaction.reply(buildDonateReply(locale)) : undefined;

    case 'setup': // setup:start — the setup card's "Get started"
      return say(interaction, 'setup.start.reply');

    case 'history': // history:<prev|next>:<guildId>:<page>:<userId>
      if (parts[4] !== interaction.user.id) return say(interaction, 'common.not_your_message');
      return interaction.update(buildHistoryMessage(guildId, nextPage(parts[3], action), interaction.user.id, locale)).catch(() => {});
  }

  if (!interaction.inCachedGuild()) return;

  if (prefix === 'queuepage') { // queuepage:<prev|next>:<guildId>:<page>:<userId>
    if (parts[4] !== interaction.user.id || guildId !== interaction.guildId) return say(interaction, 'common.not_your_message');
    const state = getState(guildId);
    if (!await canControlPlayback(interaction, state)) return;
    return interaction.update(buildQueueMessage(guildId, state, nextPage(parts[3], action), interaction.user.id, locale)).catch(() => {});
  }

  if (prefix !== 'music') return; // music:<action>:<guildId>[:<trackSeq>]
  // A card's buttons only ever act on the server the card is in.
  if (guildId !== interaction.guildId) return say(interaction, 'common.not_your_message');

  // Only the playback-control buttons are gated by maintenance.
  if (maintenanceBlocks(interaction.user.id, interaction.guildId)) return interaction.reply(ephemeral(maintenanceMessage(locale)));

  const permKey = BUTTON_PERM[action];
  const denied = action === 'pladd' ? playlistAddDenial(interaction.member, null) : permKey && denial(interaction.member, permKey, null);
  if (denied) return say(interaction, denied.key, denied.vars);

  const state = getState(guildId);
  if (!await canControlPlayback(interaction, state)) return;
  if (stalePress(action, parts[3], state.trackSeq)) return say(interaction, 'card.stale');
  const cd = getButtonCooldownRemaining(state, interaction.user.id);
  if (cd > 0) return say(interaction, 'common.slow_down', { seconds: cd });

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const followUp = (key: MessageKey, vars?: Vars) => interaction.followUp(ephemeral(t(locale, key, vars)));

  if (action === 'disconnect') {
    // Leave even when Discord doesn't take the answer.
    await followUp('disconnect.done').catch(() => {});
    return disconnectGuild(guildId);
  }
  if (action === 'stop') {
    await stopPlayback(guildId);
    return followUp('stop.done');
  }

  state.textChannelId = interaction.channelId;

  switch (action) {
    case 'like': {
      if (!state.current) return followUp('common.nothing_playing');
      const { result } = await addLikedSong(guildId, interaction.user.id, state.current);
      if (result === 'added') void upsertController(guildId, state);
      const key = result === 'added' ? 'like.added' : result === 'duplicate' ? 'like.duplicate' : result === 'full' ? 'like.full' : 'common.nothing_playing';
      const openBtn = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setEmoji('❤️')
          .setLabel(t(locale, 'like.open_panel'))
          .setURL(`${config.publicUrl}/dashboard/${guildId}/playlists`)
      );
      return interaction.editReply({
        content: t(locale, key, { title: state.current.info.title.slice(0, 80), max: TRACKS_PER_PLAYLIST }),
        components: [openBtn]
      });
    }

    case 'toggle': {
      const paused = await togglePause(guildId); // also refreshes the card
      return followUp(paused == null ? 'common.nothing_playing' : paused ? 'pause.paused' : 'pause.resumed');
    }
    case 'skip': {
      if (!state.current) return followUp('common.nothing_playing');
      const vote = castSkipVote(interaction.guild, state, interaction.user.id);
      if (vote.status === 'voted' || vote.status === 'already') {
        void upsertController(guildId, state);
        return followUp(vote.status === 'already' ? 'voteskip.already' : 'voteskip.voted', { votes: vote.votes, needed: vote.needed });
      }
      await stopTrack(guildId);
      return vote.status === 'passed'
        ? followUp('voteskip.passed', { votes: vote.votes, needed: vote.needed })
        : followUp('skip.done');
    }

    case 'clearqueue':
      await clearQueue(guildId); // also refreshes the card
      return followUp('queue.cleared');

    case 'queue':
      await upsertController(guildId, state);
      return interaction.editReply(buildQueueMessage(guildId, state, 1, interaction.user.id, locale));

    case 'loop': {
      if (!state.current) return followUp('common.nothing_playing');
      const mode = await toggleLoopMode(guildId);
      return followUp(mode === 'track' ? 'loop.track' : mode === 'queue' ? 'loop.queue' : 'loop.off');
    }

    case 'autoplay': {
      const on = !getFeatures(guildId).autoplay.enabled; // the saved setting, never the home 24/7 channel's override
      await setAutoplay(guildId, on); // also refreshes the card
      return followUp(on ? 'autoplay.on' : 'autoplay.off');
    }

    case 'shuffle': {
      const q = state.queue;
      if (!q.length) return followUp('queue.empty');
      for (let i = q.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [q[i], q[j]] = [q[j]!, q[i]!];
      }
      void syncNextTrack(guildId); // the song after this one changed: crossfade into the new one
      await upsertController(guildId, state);
      return followUp('queue.shuffled');
    }

    case 'pladd': {
      if (!state.current) return followUp('common.nothing_playing');
      const lists = await listPlaylists(guildId);
      if (!lists.length) return followUp('playlist.none');
      const menu = new StringSelectMenuBuilder().setCustomId(playlistPickId(guildId, state.current.info.uri, state.trackSeq)).setPlaceholder(t(locale, 'playlist.pick'))
        .addOptions(lists.map(p => ({ label: p.name.slice(0, 100), description: t(locale, 'card.tracks', { count: p.tracks }), value: String(p.id) })));
      return interaction.editReply({
        content: t(locale, 'playlist.pick_text', { title: state.current.info.title.slice(0, 200) }),
        components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)]
      });
    }

    case 'replay': {
      const last = state.lastPlayed;
      if (!last?.uri && !last?.title) return followUp('replay.nothing');
      if (state.queue.length >= MAX_QUEUE) return followUp('common.queue_full', { max: MAX_QUEUE });
      try {
        await ensurePlayer(interaction);
      } catch (err) {
        if (err instanceof UserError) return followUp(err.key, err.vars);
        throw err;
      }
      const node = pickNode(interaction.client);
      if (!node) return followUp('common.music_server_down');
      const [track] = tracksOf(await node.rest.resolve(last.uri || `ytsearch:${cleanQuery(last.title)}`));
      if (!track) return followUp('replay.not_found');
      // The lookup took a moment: the bot may be leaving, or the queue filled up.
      if (peekState(guildId) !== state || state.disconnecting) return followUp('voice.leaving');
      if (state.queue.length >= MAX_QUEUE) return followUp('common.queue_full', { max: MAX_QUEUE });
      state.queue.unshift({ ...track, ...requester(interaction) });
      void syncNextTrack(guildId);
      if (state.current) await upsertController(guildId, state);
      else await playNext(guildId);
      return followUp('replay.done');
    }
  }
}
