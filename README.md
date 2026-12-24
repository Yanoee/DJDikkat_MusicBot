<p align="center">
  <a href="https://www.djdikkat.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/hero-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset=".github/readme/hero-light.svg">
      <img src=".github/readme/hero-dark.svg" alt="DJ DIKKAT, free music bot for Discord. Press play. We handle the rest." width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://www.djdikkat.com/invite"><img src="https://img.shields.io/badge/Add_to_Discord-b5651d?style=for-the-badge&logo=discord&logoColor=white" alt="Add to Discord"></a>
  <a href="https://www.djdikkat.com"><img src="https://img.shields.io/badge/djdikkat.com-3b82c4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Website"></a>
  <a href="https://www.djdikkat.com/dashboard"><img src="https://img.shields.io/badge/Web_panel-1c1a17?style=for-the-badge" alt="Web panel"></a>
  <a href="https://www.djdikkat.com/discord?from=github"><img src="https://img.shields.io/badge/Support_server-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Support server"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Version-v8.3.0-b5651d?style=flat-square" alt="Version v8.3.0">
  <img src="https://img.shields.io/badge/Node.js-24+-3b82c4?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/discord.js-14-3b82c4?style=flat-square&logo=discord&logoColor=white" alt="discord.js 14">
  <img src="https://img.shields.io/badge/TypeScript-strict-3b82c4?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript, strict">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-5e5a54?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#whats-new">What's new</a> ·
  <a href="#features">Features</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#languages">Languages</a> ·
  <a href="#under-the-hood">Under the hood</a> ·
  <a href="#contribute">Contribute</a> ·
  <a href="#free-forever">Free forever</a>
</p>

**DJ DIKKAT** is a free Discord music bot. Type `/play`, and it plays YouTube, YouTube Music, Spotify, Apple Music, Deezer, SoundCloud and 48+ live worldwide radio stations with smooth DJ transitions, synced lyrics, an interactive Karaoke & Party Stage, a radio host, free 24/7 mode and autoplay that stays on your vibe. It comes with its own web panel, welcome cards and moderation basics.

No premium. No ads. No vote locks. Built by one person, free for everyone.

<p align="center"><img src=".github/readme/divider.svg" alt="" width="100%"></p>

<p>
  <a name="whats-new"></a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/01-whats-new-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/01-whats-new-light.svg">
    <img src=".github/readme/01-whats-new-dark.svg" alt="01 What's new in v8.3" width="100%">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/now-playing-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/now-playing-light.svg">
    <img src=".github/readme/now-playing-dark.svg" alt="The player card: now playing, with crossfade, volume leveling, smart autoplay and the radio host on air" width="85%">
  </picture>
</p>

**v8.3.0: Animated Club Bartender & Drinks Menu, DJ-Only Booth, 4-Step Setup Wizard, Concert Jumbotron & Mic Scoring.** Everything below is live, and music playback stays 100% free.

| | |
|:---:|---|
| 🍸 | **Animated Club Bartender & 10 Free Session Coins.** Click the animated Bartender behind the bar to order 8 club drinks and glasses (Club Lager, Neon Martini, VIP Champagne, Bottle Service, free Club Water, and more) using 10 free play-only coins per session, carried live in your avatar's hand on stage. |
| 🎧 | **DJ-Only Booth & Behind-Bar Protection.** The raised DJ Booth behind the turntables is locked strictly to Server Admins and DJ roles on both client and server, while behind the bar stays exclusive to the Bartender. |
| 🎛️ | **4-Step Interactive Event Wizard & Voice Room Studio.** Launch events cleanly step-by-step with forced Title Card fields, a full Voice Room Creator (custom room name, category picker, user limit, and boost-tier bitrate), and zero-refresh live bot permission auto-detection. |
| 🎤 | **Concert Jumbotron, Vocal Remover & Mic Scoring.** Drift-free 60 FPS synced lyrics with 4-beat countdown cues, live **Vocals: REMOVED / GUIDE VOCALS** toggle, Character Creator on entry, full-bleed widescreen Stage, and local browser mic Sing-Along Scoring with server leaderboard. |
| 📚 | **134-Hit Worldwide Karaoke Songbook & Queue Protection.** Browse and queue 134 verified sing-along hits across Pop, Rock, Turkish, Throwbacks, World Hits and Duets (`/karaoke random`), while keeping your server queue and autoplay seeds protected. |
| 👑 | **Expanded Pixel Wardrobe, Unlocks API & Faster Website.** 36 semantic pixel items (capes, crowns, balaclavas, horns, hats, guitars, golden mics, props, hairstyles, shoes), 22 hair colors, Top.gg vote unlocks, VIP/Donor/Promoter tiers, minified pre-compressed bundles, and 6 music sources + 48+ live radio stations. |

<br>

<p>
  <a name="features"></a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/02-features-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/02-features-light.svg">
    <img src=".github/readme/02-features-dark.svg" alt="02 Features" width="100%">
  </picture>
</p>

### Playback & Radio

- **6 sources + 48+ worldwide stations.** Search by name with live suggestions, paste a YouTube, YouTube Music, Spotify, Apple Music, Deezer or SoundCloud link (tracks, albums, playlists and artists), or tune live radio with `/station`.
- **One player card.** Artwork, a moving progress bar and one clean row of buttons including one-click **Like**. It reposts itself for each new song so it never gets buried in chat, and safely cleans up stale cards across stops and restarts.
- **Smart search.** Forgives typos and works without Turkish letters: `baris manco` finds *Barış Manço*. Auto-dubbed YouTube videos play their original audio.
- **Queue controls.** Loop one song or the whole queue, shuffle any time, jump to any timestamp with `/seek`, set an auto-leave `/sleep` timer, enable round-robin **Fair Queue**, or turn on **Vote-to-Skip** and **Free 24/7 Mode** (with Smart Idle Saver).
- **Sound effects.** Bass boost, nightcore, vaporwave, slowed + reverb, 8D, karaoke, soft, treble and echo.
- **Song Request channel.** Pin a permanent player with a button-based "Request a Song" modal in a dedicated `#music` channel (zero message-content intent required).

### Karaoke & Party Stage

- **Clean event lifecycle.** Admins and DJs launch Karaoke Night or Party Stage events from the Web Panel with two editable titles, a selectable room theme, access rules (all members or specific roles) and optional automatic voice room creation with matching permissions.
- **Animated GIF Discord invite cards.** Posted directly into chosen server channels, updated live in place whenever titles change, and automatically deleted alongside the temporary voice channel when the event ends.
- **Verified Karaoke Songbook & Queue Guard.** Strict Karaoke checks flag non-lyrical clips cleanly, while the interactive 134-hit Songbook and `/karaoke random` play verified sing-along hits across Pop, Rock, Turkish Hits, Throwbacks, World Hits and Duets with live Vocal Remover and automatic queue snapshot/restore.
- **Concert Jumbotron, Mic Scoring & Custom Wardrobe.** Members sign in through Discord OAuth without needing Web Panel admin access, customize a permanent pixel avatar (wardrobe, capes, headgear, hand props, 22 hair colors and Top.gg/VIP/Donor/Promoter unlocks), sing along with opt-in local browser mic pitch/rhythm scoring and climb the server leaderboard.

### DJ transitions, Smart autoplay & Radio host

- **Crossfade** from 0 to 12 seconds (default 4 s), **soft fades** on pause, resume, skip, stop and seek, and **volume leveling** to keep loud and quiet tracks balanced. Configured via `/transitions` or the Web Panel.
- **Smart autoplay.** Learns only from songs people asked for, checks YouTube mixes and related video graphs so music and long-form videos stay on topic, and steers away when you skip an autoplay pick early.
- **Radio host.** Natural English and Turkish intros between tracks with real trivia (Spotify and Wikipedia) and original stock or custom jingles. Off until you turn it on with `/radio`.

### Playlists & Liked Songs

- Server playlists with up to 200 songs and custom covers in the Web Panel.
- One-click **Like** button on the Discord player card saves straight to your server's pinned **Liked Songs** playlist.
- Import playlists from YouTube, Spotify, Apple Music, Deezer or SoundCloud.
- Play any playlist with `/playlist play`, or add the current track with `/playlist add`.

### Web panel

Type `/panel` in your server and the bot DMs you a one-time login link (single-use, expires in 10 minutes).

- **Player & Live Lyrics:** search, queue, skip, seek, drag to reorder and follow scrolling synced lyrics in real time.
- **World Radio:** browse 48+ curated global stations with live online/offline status badges and 1-click tune, or search thousands of live streams.
- **Karaoke Stage Console:** launch, edit titles live, manage auto voice rooms, switch themes and end events from one screen.
- **Sound & Queue Guards:** audio effects, autoplay, DJ transitions, radio host, Free 24/7 mode, Fair Queue, Vote-to-Skip and Song Request channel setup.
- **Stats & Settings:** plays per day and per hour, top tracks, top listeners, language and server player card colour.

Server admins (**Manage Server**) always get in, and the bot checks permissions again on every action.

### Server tools

<p align="center"><img src=".github/readme/welcome-card.png" alt="A welcome card for a new member" width="70%"></p>

- **Welcome cards.** A picture card, a text message or both, in a channel and/or as a DM, with your colour and background.
- **Leave messages** and **auto-role** for new members after membership screening.
- **DJ role.** Everyone can play, pause and skip their own songs. The DJ role and admins can also stop, skip anyone's song, loop, shuffle, clear the queue, change sound settings and host Karaoke events. Alone with the bot? Then you can do everything.
- **Permissions.** Music channels, voice channels and rules for every command. Admins can never be locked out.
- **Moderation basics.** A link blocker and word filter built on Discord's own AutoMod, so they keep working even when the bot is offline.
- **History and stats.** Top tracks, top listeners and your server's busiest hours.

<br>

<p>
  <a name="commands"></a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/03-commands-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/03-commands-light.svg">
    <img src=".github/readme/03-commands-dark.svg" alt="03 Commands" width="100%">
  </picture>
</p>

| Command | Options | What it does |
|---|---|---|
| `/play` | `query` | Play a song by name (with live suggestions) or a YouTube / Spotify / Apple Music / Deezer / SoundCloud link |
| `/station` | `query` | Tune into 48+ curated worldwide radio stations or search live streams worldwide |
| `/lyrics` | `query` | Show lyrics for the current song or any search query, with a direct link to the Karaoke Stage |
| `/stage` | | Show the active Karaoke & Party Stage invite link or setup link for this server |
| `/karaoke random` | `category` | Queue a verified Karaoke song with synced lyrics (`all`, `pop`, `rock`, `turkish`, `throwback`, `world`, `duets`) |
| `/karaoke check` | | Check if the currently playing track is valid for Karaoke mode |
| `/seek` | `time` | Jump to a timestamp in the playing track (for example `1:30` or `90`) |
| `/sleep` | `minutes` | Schedule an auto-stop and voice disconnect timer (0 clears the timer) |
| `/playlist play` | `name`, `shuffle` | Queue one of this server's playlists (including **Liked Songs**), in order or shuffled |
| `/playlist add` | `name` | Add the song that's playing to a server playlist |
| `/pause` | | Pause or resume playback |
| `/skip` | | Skip the current song (respects Vote-to-Skip when enabled) |
| `/queue` | | Show the queue, with who asked for each song |
| `/filter` | `effect` | Audio effect: bass boost, nightcore, vaporwave, slowed + reverb, 8D, karaoke, soft, treble, echo. *Off* clears it |
| `/autoplay` | `on` | Keep playing similar songs when the queue runs out. Leave empty to toggle |
| `/transitions` | `on`, `crossfade` (0-12 s), `volume-leveling` | Configure DJ crossfades and volume leveling. No options shows current settings |
| `/radio` | `on`, `every`, `trivia`, `names`, `volume`, `jingles`, `jingle`, `test` | Configure the English/Turkish radio host, frequency, trivia and jingles |
| `/stop` | | Stop playback and clear the queue while staying in voice |
| `/disconnect` | | Stop everything and leave the voice channel |
| `/history` | | Recent plays for this server, sent to your DMs |
| `/stats` | | Top tracks and listeners for this server |
| `/language` | `language` | Auto, English or Türkçe for public messages. Needs **Manage Server** |
| `/panel` | | Get a one-time login link to this server's web panel. Needs **Manage Server** or panel access |
| `/health` | | Bot health report, sent to your DMs. Needs **Administrator** |
| `/donate` | | Support DJ DIKKAT hosting costs (optional, nothing is paywalled) |

**The player card's buttons:** pause / resume, skip, stop, loop (off, one song, the whole queue), one-click **Like** (saves to Liked Songs), and the queue view with shuffle, clear, *Add to playlist* and a link to the web panel.

<br>

<p>
  <a name="languages"></a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/04-languages-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/04-languages-light.svg">
    <img src=".github/readme/04-languages-dark.svg" alt="04 Languages" width="100%">
  </picture>
</p>

DJ DIKKAT speaks **English** and **Türkçe**. Replies follow each user's Discord language, and `/language` sets the server's default for public messages.

Want it in your language? No coding needed. You translate two files, an automatic check catches anything missing, and you're credited on [djdikkat.com/translate](https://www.djdikkat.com/translate).

👉 **[Request a language](https://github.com/Yanoee/DJDikkat_MusicBot/issues/new?template=language-request.yml)** · **[Read the guide](TRANSLATING.md)**

<br>

<p>
  <a name="under-the-hood"></a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/05-self-hosting-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/05-self-hosting-light.svg">
    <img src=".github/readme/05-self-hosting-dark.svg" alt="05 Under the hood" width="100%">
  </picture>
</p>

This repository is the bot itself, in [`djdikkat/`](djdikkat).

### Tech stack

- **Node.js 24+** runs the TypeScript directly (type stripping, no build step). Strict types, no framework.
- **discord.js 14** with Discord Components v2 for the player, lyrics, setup, stage and donate cards.
- **NodeLink** streams the audio (Lavalink v4 API), driven through **Shoukaku 4**. Crossfade, fades, volume leveling, multi-source resolution and the radio host's voice layer are NodeLink features.
- **Spotify Web API, lrclib.net & radio-browser.info** power metadata, synced karaoke lyrics, trivia (with Wikipedia) and worldwide live radio search.
- **MariaDB** (through `mysql2`) stores history, stats, playlists, v8 server settings, avatars and active Karaoke events.
- **@napi-rs/canvas & ffmpeg** render the player cards, welcome cards and looping animated GIF Karaoke invite posters.

| Folder | What's in it |
|---|---|
| `src/commands` | All 23 slash commands (`/play`, `/lyrics`, `/stage`, `/karaoke`, `/station`, `/seek`, `/sleep`, etc.) |
| `src/components`, `src/events` | Buttons, modals, menus and Discord lifecycle events |
| `src/music` | Player, search, Spotify, autoplay, transitions, lyrics, karaoke catalog & eligibility, fair queue, vote-skip, radio stations, radio host, stage hub, restart resume |
| `src/services` | Database, settings, v8 queue guards, permissions, playlists, welcome cards, AutoMod, votes |
| `src/ui` | Player, queue, stats, health, setup, welcome, donate and animated GIF stage invite cards |
| `src/i18n` | English and Turkish localization strings |
| `src/internal` | The bot's localhost-only API for the website and web panel (behind shared secrets) |
| `tests` | `npm test`: 335 tests covering search, autoplay, fair queue, transitions, card guards, radio host, lyrics, karaoke catalog, stage DJ/bar permissions and card rendering |

### Self-hosting

The easiest way to use DJ DIKKAT is to **[add it to your server](https://www.djdikkat.com/invite)**. It's free.

The code is open to read, learn from and run. It's not a one-click install, though: the website, the web panel and the database schema live outside this repo. To run the bot yourself you need:

1. **Node.js 24** or newer.
2. A **NodeLink** node. The bot talks the Lavalink v4 API, but it's built for NodeLink: transitions, Apple Music / Deezer resolution, the radio host, jingles and some effects rely on it.
3. A **MariaDB** database.
4. `ffmpeg` on `PATH` (optional, for animated GIF Karaoke Stage invite cards; falls back to static PNG if unavailable).
5. A Discord bot token, and optionally a Spotify app for Spotify metadata and trivia.

```bash
cd djdikkat
npm ci
npm run typecheck
npm test
npm start   # loads ../shared/.env if it exists
```

<details>
<summary><b>Environment variables</b> (names only, read in <code>src/config.ts</code>)</summary>
<br>

| Required | What it's for |
|---|---|
| `BOT_DISCORD_TOKEN` | The Discord bot token |
| `BOT_NODELINK_HOST`, `BOT_NODELINK_PORT`, `BOT_NODELINK_PASS` | Your NodeLink node |
| `BOT_DB_USER`, `BOT_DB_PASS` | The MariaDB login |
| `COMMON_PUBLIC_URL` | Your website's address, used in links |
| `COMMON_GITHUB_URL`, `COMMON_TOPGG_URL` | Links shown by the bot |
| `OPS_BOT_ADMIN_SECRET` | Secret for the bot's private admin API |

| Optional | What it's for |
|---|---|
| `BOT_DEPLOY_COMMANDS` | `true` registers the slash commands on start |
| `BOT_SPOTIFY_ID`, `BOT_SPOTIFY_SECRET` | Spotify links and trivia |
| `BOT_NODELINK_SECURE` | `true` for a TLS NodeLink connection |
| `BOT_OWNER_IDS`, `BOT_TEST_GUILD_ID` | Who can use the bot during maintenance |
| `COMMON_SUPPORT_GUILD_ID`, `SUPPORT_BOT_SECRET` | Community server 24/7 voice room & support bot requests |
| `COMMON_DONATE_BTC`, `COMMON_DONATE_USDT_TRC20`, `COMMON_DONATE_USDT_BEP20` | Optional donation addresses for `/donate` |
| `COMMON_DB_HOST`, `COMMON_DB_PORT`, `COMMON_DB_NAME` | Database address (defaults: local, 3306, `djdikkat`) |
| `COMMON_BOT_INTERNAL_PORT`, `WEB_BOT_PANEL_SECRET` | The private API for a web panel |
| `COMMON_APPS_DIR`, `COMMON_LOG_DIR` | Where the schema and logs live |

The bot refuses to start and lists what's missing if a required one is empty.

</details>

<br>

<p>
  <a name="contribute"></a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/06-contributing-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/06-contributing-light.svg">
    <img src=".github/readme/06-contributing-dark.svg" alt="06 Contribute" width="100%">
  </picture>
</p>

- 🌍 **Translate.** The quickest way to help. Start with the [translation guide](TRANSLATING.md).
- 💬 **Get help or hang out.** [Join the Discord server](https://www.djdikkat.com/discord?from=github): live listening, song requests, ideas and private tickets.
- 🐛 **Report a bug or share an idea.** [Open an issue](https://github.com/Yanoee/DJDikkat_MusicBot/issues). Say what you did, what you expected and what happened.
- 🛠️ **Send code.** Keep pull requests small and focused, run `npm run typecheck` and `npm test` first, and keep user-facing text in `src/i18n` so it can be translated.

<br>

<p>
  <a name="free-forever"></a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/07-support-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/07-support-light.svg">
    <img src=".github/readme/07-support-dark.svg" alt="07 Free forever" width="100%">
  </picture>
</p>

DJ DIKKAT is free and stays free. There is no premium tier, and there never will be. Every server bill comes out of one hobby developer's pocket. If the bot saves you from paying for another one, you can help keep it running:

<p>
  <a href="https://www.djdikkat.com/donate"><img src="https://img.shields.io/badge/Donate_in_crypto-b5651d?style=for-the-badge&logo=bitcoin&logoColor=white" alt="Donate in crypto"></a>
  <a href="https://www.djdikkat.com/vote"><img src="https://img.shields.io/badge/Vote_on_Top.gg-3b82c4?style=for-the-badge&logo=discord&logoColor=white" alt="Vote on Top.gg"></a>
</p>

- ❤️ **[Donate](https://www.djdikkat.com/donate)**: nothing is ever required, and nothing is locked.
- ⬆️ **[Vote on Top.gg](https://www.djdikkat.com/vote)** so more servers find it, or leave a review.
- ⭐ **Star this repo.** It helps more than you think.

### 🖤 Dedication

DJ DIKKAT is made in memory of **DJ Dikkat (Mehmet Aykın)**, a rapper from Şanlıurfa. It is not official and not affiliated, just a small personal tribute built with respect.

### License

[MIT](LICENSE): do what you want, just don't claim it's yours. Made by [@Yanoee](https://github.com/Yanoee).

<p align="center"><img src=".github/readme/divider.svg" alt="" width="100%"></p>
