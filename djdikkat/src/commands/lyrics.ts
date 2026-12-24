/************************************************************
 * DJ DIKKAT - Music Bot
 * /lyrics, /stage, and /karaoke
 * Live synced lyrics lookup, clean /k/<slug> Stage invite
 * lookup, strict Karaoke song check, and Random Karaoke Song.
 * Author: Yanoee
 ************************************************************/
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';
import { enqueueRequested, getState, peekState } from '../music/state.ts';
import { ensurePlayer, pickNode, playNext } from '../music/player.ts';
import { search } from '../music/search.ts';
import { fetchLyrics } from '../music/lyrics.ts';
import { evaluateKaraokeEligibility } from '../music/karaoke-eligibility.ts';
import { isValidKaraokeCategory, pickRandomKaraokeCandidates, rememberKaraokePick } from '../music/karaoke-catalog.ts';
import type { KaraokeCategory } from '../music/karaoke-catalog.ts';
import { syncNextTrack } from '../music/transitions.ts';
import { upsertController } from '../ui/player-card.ts';
import { query } from '../services/db.ts';
import { config } from '../config.ts';
import { localizations, t } from '../i18n/index.ts';
import { playbackState, slash, userLocale } from './shared.ts';
import type { Command } from './shared.ts';
import type { QueueTrack } from '../lib/types.ts';

async function activeStageSlug(guildId: string): Promise<{ slug: string; title: string; mode: string } | null> {
  const rows = await query<{ slug: string; title: string; mode: string }[]>(
    "SELECT slug, title, mode FROM stage_events WHERE guild_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1",
    [guildId]
  ).catch(() => []);
  return rows[0] ?? null;
}

export const lyrics: Command = {
  data: slash('lyrics', 'cmd.lyrics').addStringOption(o => o
    .setName('query')
    .setDescription(t('en', 'cmd.lyrics.query'))
    .setDescriptionLocalizations(localizations('cmd.lyrics.query'))
    .setRequired(false)),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const locale = userLocale(interaction);
    const typed = interaction.options.getString('query')?.trim() ?? '';
    const state = peekState(interaction.guildId);

    let rawTitle = typed;
    let rawAuthor = '';
    let durationMs = 0;

    if (!rawTitle) {
      if (!state?.current) {
        await interaction.editReply(t(locale, 'common.nothing_playing'));
        return;
      }
      rawTitle = state.current.info.title;
      rawAuthor = state.current.info.author ?? '';
      durationMs = state.current.info.isStream ? 0 : state.current.info.length;
    }

    const res = await fetchLyrics(rawTitle, rawAuthor, durationMs);
    const ev = await activeStageSlug(interaction.guildId);
    const btnUrl = ev ? `${config.publicUrl}/k/${ev.slug}` : `${config.publicUrl}/dashboard/${interaction.guildId}/karaoke`;
    const btnLabel = ev ? t(locale, 'lyrics.open_stage') : (locale === 'tr' ? 'Karaoke Etkinligi Kur' : 'Set Up Karaoke Stage');
    const stageBtn = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🎤').setLabel(btnLabel).setURL(btnUrl)
    );

    if (!res.found || (!res.plain && !res.lines.length)) {
      await interaction.editReply({
        content: t(locale, 'lyrics.not_found', { title: rawTitle.slice(0, 80) }),
        components: [stageBtn]
      });
      return;
    }

    const body = res.plain || res.lines.map(l => l.text).join('\n');
    const clipped = body.length > 3600 ? `${body.slice(0, 3550).trimEnd()}\n\n...` : body;
    const header = `### 🎤 ${res.trackName || rawTitle}${res.artistName ? ` - ${res.artistName}` : ''}`;
    const card = new ContainerBuilder()
      .setAccentColor(0x3b82c4)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${header}\n\n${clipped}`))
      .addActionRowComponents(stageBtn);

    await interaction.editReply({ flags: MessageFlags.IsComponentsV2, components: [card] });
  }
};

export const stage: Command = {
  data: slash('stage', 'cmd.stage'),

  async execute(interaction) {
    const locale = userLocale(interaction);
    const isTr = locale === 'tr';
    const state = peekState(interaction.guildId);
    const ev = await activeStageSlug(interaction.guildId);
    const nowText = state?.current
      ? `\n\n🎵 **${state.current.info.title.slice(0, 90)}**`
      : '';

    const buttons: ButtonBuilder[] = [];
    let bodyText: string;

    if (ev) {
      bodyText = `## 🎤 ${ev.title}\n${t(locale, 'stage.body')}${nowText}`;
      buttons.push(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🎤').setLabel(t(locale, 'stage.open')).setURL(`${config.publicUrl}/k/${ev.slug}`),
        new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🖥️').setLabel(t(locale, 'stage.panel')).setURL(`${config.publicUrl}/dashboard/${interaction.guildId}/karaoke`)
      );
    } else {
      bodyText = isTr
        ? `## 🎤 ${t(locale, 'stage.title')}\nBu sunucuda su an aktif bir Karaoke etkinligi yok. Sunucu Yoneticisi veya DJ, Web Panel'den bir etkinlik olusturup davet karti gonderebilir.${nowText}`
        : `## 🎤 ${t(locale, 'stage.title')}\nThere is no active Karaoke event right now. A Server Admin or DJ can launch one and send an invite card from the Web Panel.${nowText}`;
      buttons.push(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🖥️').setLabel(isTr ? 'Karaoke Kurulumu' : 'Launch Karaoke Event').setURL(`${config.publicUrl}/dashboard/${interaction.guildId}/karaoke`)
      );
    }

    const card = new ContainerBuilder()
      .setAccentColor(0xcd412b)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(bodyText))
      .addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));

    await interaction.reply({ flags: (MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral) as number, components: [card] });
  }
};

export const karaoke: Command = {
  data: new SlashCommandBuilder()
    .setName('karaoke')
    .setDescription('Play a verified random karaoke song or check if the current song supports karaoke')
    .setDescriptionLocalizations({ tr: 'Dogrulanmis rastgele karaoke sarkisi cal veya su anki sarkiyi kontrol et' })
    .setDMPermission(false)
    .addSubcommand(sub => sub
      .setName('random')
      .setDescription('Play a verified random song with synced karaoke lyrics')
      .setDescriptionLocalizations({ tr: 'Senkron sozlu dogrulanmis rastgele karaoke sarkisi cal' })
      .addStringOption(o => o
        .setName('category')
        .setDescription('Pick a karaoke vibe category')
        .setDescriptionLocalizations({ tr: 'Karaoke kategori sec' })
        .setRequired(false)
        .addChoices(
          { name: 'All Hits', value: 'all' },
          { name: 'Pop Classics', value: 'pop' },
          { name: 'Rock Anthems', value: 'rock' },
          { name: 'Turkish Hits', value: 'turkish' },
          { name: '90s / 2000s Throwbacks', value: 'throwback' },
          { name: 'Duets & Party', value: 'duets' }
        )))
    .addSubcommand(sub => sub
      .setName('check')
      .setDescription('Check if the currently playing song is valid for Karaoke mode')
      .setDescriptionLocalizations({ tr: 'Su an calan sarkinin Karaoke moduna uygun olup olmadigini kontrol et' })),

  async execute(interaction) {
    const locale = userLocale(interaction);
    const isTr = locale === 'tr';
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'check') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const state = peekState(interaction.guildId);
      if (!state?.current) {
        await interaction.editReply(t(locale, 'common.nothing_playing'));
        return;
      }
      const info = state.current.info;
      const lyr = info.isStream ? null : await fetchLyrics(info.title, info.author ?? '', info.length);
      const verdict = evaluateKaraokeEligibility(
        { title: info.title, author: info.author ?? '', length: info.length, isStream: info.isStream, sourceName: info.sourceName },
        lyr
      );
      if (verdict.eligible) {
        await interaction.editReply(isTr
          ? `✅ **${info.title}** Karaoke icin hazir! (${lyr?.lines.length ?? 0} senkron satir)`
          : `✅ **${info.title}** is ready for Karaoke! (${lyr?.lines.length ?? 0} synced lines)`);
      } else {
        await interaction.editReply(isTr
          ? `❌ **Bu sarki Karaoke icin uygun degil.** (${info.title.slice(0, 70)})`
          : `❌ **This song is not for Karaoke.** (${info.title.slice(0, 70)})`);
      }
      return;
    }

    // sub === 'random'
    const stateCheck = await playbackState(interaction);
    if (!stateCheck) return;
    await interaction.deferReply();

    const rawCat = interaction.options.getString('category') ?? 'all';
    const cat: KaraokeCategory = isValidKaraokeCategory(rawCat) ? rawCat : 'all';
    const guild = interaction.guild!;
    const state = getState(guild.id);
    await ensurePlayer({ guildId: guild.id, guild, user: interaction.user, client: interaction.client });
    state.textChannelId = interaction.channelId;

    const node = pickNode(interaction.client);
    if (!node) {
      await interaction.editReply(t(locale, 'common.music_server_down'));
      return;
    }

    const candidates = pickRandomKaraokeCandidates(guild.id, cat, 6);
    for (const pick of candidates) {
      const { tracks } = await search(id => node.rest.resolve(id), pick.query, 3, guild.id).catch(() => ({ tracks: [] }));
      const tr = tracks[0];
      if (!tr || !tr.info.uri) continue;
      const lyr = await fetchLyrics(tr.info.title, tr.info.author ?? '', tr.info.length);
      const verdict = evaluateKaraokeEligibility(
        { title: tr.info.title, author: tr.info.author ?? '', length: tr.info.length, isStream: tr.info.isStream, sourceName: tr.info.sourceName },
        lyr
      );
      if (!verdict.eligible) continue;

      rememberKaraokePick(guild.id, pick.id);
      const qt: QueueTrack = {
        ...tr,
        requesterId: interaction.user.id,
        requesterTag: interaction.user.tag
      };
      enqueueRequested(state, [qt]);
      if (state.current) {
        void syncNextTrack(guild.id);
        await upsertController(guild.id, state);
      } else {
        await playNext(guild.id);
      }
      await interaction.editReply(isTr
        ? `🎤 Rastgele Karaoke Sarkisi eklendi: **${tr.info.title}** (${pick.artist})`
        : `🎤 Queued Random Karaoke Song: **${tr.info.title}** (${pick.artist})`);
      return;
    }

    await interaction.editReply(isTr
      ? '❌ Su an uygun bir Karaoke sarkisi yuklenemedi, lutfen tekrar dene.'
      : '❌ Could not load a verified Karaoke track right now, please try again.');
  }
};
