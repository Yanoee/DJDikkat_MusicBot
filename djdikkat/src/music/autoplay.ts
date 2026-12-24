/************************************************************
 * DJ DIKKAT - Music Bot
 * Autoplay
 * When the queue runs out, a few songs like the ones people
 * asked for lately. Seeds are only songs a person queued
 * (pickSeeds), never autoplay's own picks, so a session can't
 * drift one hop further with every batch.
 * For each seed we ask several recommendation lists at once,
 * the seed's "home" service first: YouTube Music's radio and
 * YouTube's own Mix for YouTube songs, Spotify's mix for
 * Spotify songs. A song is only looked up on the other service
 * when the search hit really is that song (matchScore), since
 * a wrong first hit (an OST track → "Soviet March") is what
 * used to send autoplay off into the weeds.
 * Every candidate is then scored against the seeds (same
 * artist, shared title words, how many lists agree, length)
 * and penalised for what the server skipped lately or for
 * versions nobody asked for (nightcore, 1 hour loops, ...).
 * The server's autoplay settings then shape the batch: style
 * (familiar / mix / discover artists), a max length, no
 * repeats of what played in the last hours, and the seeds'
 * language (dropped only when it alone would leave nothing).
 * Author: Yanoee
 ************************************************************/
import type { Track } from 'shoukaku';
import { fold, matchScore, tracksOf } from './search.ts';
import type { Resolver } from './search.ts';
import type { QueueTrack } from '../lib/types.ts';
import type { AutoplayStyle } from '../services/features.ts';
import { HISTORY_MAX, getHistoryPage } from '../services/memory.ts';
import * as db from '../services/db.ts';
import { getConfig } from '../services/config-store.ts';
import { fetchYouTubeRelated } from './yt-related.ts';

export const AUTOPLAY_BATCH = 3;

// ── Text helpers (pure, exported for tests) ──────────────────

// Same word split as search.ts: apostrophes join ("Yuri's" → "yuris").
const tokens = (text: string): string[] =>
  fold(text).replace(/['’‘`´]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// Words that say nothing about which song it is: upload decoration and glue.
const STOPWORDS = new Set([
  'official', 'video', 'audio', 'lyrics', 'lyric', 'hd', 'hq', '4k', '1080p', '720p', 'remastered', 'remaster', 'master',
  'feat', 'ft', 'featuring', 'prod', 'music', 'musica', 'musik', 'muzik', 'mv', 'version', 'edit', 'original', 'full',
  'extended', 'visualizer', 'visualiser', 'topic', 'vevo', 'explicit', 'clean', 'remix', 'mix', 'live', 'new', 'from',
  'with', 'subs', 'sub', 'track', 'song', 'single', 'album', 'sozleri', 'klip', 'akustik', 'cover', 'records',
  'the', 'and', 'for', 'you', 'your', 'are', 'was', 'not', 'but', 'all', 'this', 'that', 'its', 'our', 'out',
  'bir', 'ile', 'ben', 'sen', 'gibi', 'icin', 'der', 'die', 'das', 'und', 'les', 'del', 'los', 'las', 'una', 'que'
]);
// Genre markers. "OST" in two titles only says "both are game/film music", not
// "same game", so these are a small separate bonus, never distinctive words
// (and never put in the avoid set: skipping one OST mustn't ban every OST).
const GENRE_WORDS = new Set(['ost', 'soundtrack', 'soundtracks', 'theme', 'score', 'bgm', 'opening', 'ending', 'anime', 'instrumental', 'orchestral', 'game']);

// Versions people rarely want unless the seed already is one (synced with search.ts).
const VARIANTS: [kind: string, re: RegExp][] = [
  ['cover', /\bcover\b/], ['karaoke', /\bkaraoke\b/], ['8d', /\b8d\b/],
  ['slowed', /\b(slowed|yavaslatilmis)\b/], ['nightcore', /\bnightcore\b/],
  ['sped', /\b(sped\s*up|speed\s*(?:ed\s*)?up|hizlandirilmis)\b/], ['reverb', /\breverb\b/],
  ['remix', /\b(remix|rmx)\b/], ['live', /\b(live|canli|concert|konser)\b/],
  ['mashup', /\bmashup\b/], ['boosted', /\bboosted\b/], ['tiktok', /\btiktok\b/],
  ['hours', /\b(\d+|one|two|ten)\s*(hours?|hrs?|saat)\b/], ['loop', /\bloop(ed)?\b/]
];

/** Which unwanted versions (cover, nightcore, 1 hour, ...) a title says it is. */
export function variantsOf(title: string): Set<string> {
  const text = fold(title);
  return new Set(VARIANTS.filter(([, re]) => re.test(text)).map(([kind]) => kind));
}

const squash = (text: string) => tokens(text).join('');

/**
 * A channel name as the artist people would write in a title: "Tarkan -
 * Topic", "TarkanVEVO" and "Tarkan Official" → "Tarkan", "PinkFloydVEVO" →
 * "Pink Floyd". Not folded.
 */
export function channelArtist(author: string): string {
  let name = author.replace(/\s*-\s*topic\s*$/i, '').replace(/\s*\bofficial\s*$/i, '');
  // VEVO channels run the words together: split them where the case changes.
  if (/vevo\s*$/i.test(name)) name = name.replace(/\s*vevo\s*$/i, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  return name.trim() || author.trim();
}

/**
 * Artist keys of a track, folded and space-free so "DuaLipaVEVO", "Dua Lipa -
 * Topic" and "Dua Lipa" agree; "Calvin Harris, Dua Lipa" gives both.
 */
export function artistKeys(author: string): string[] {
  const parts = author
    .replace(/\s*-\s*topic\s*$/i, '').replace(/vevo\s*$/i, '').replace(/\s*official\s*$/i, '')
    .split(/\s*(?:,|&|\+|\/|;|\s+x\s+|\bfeat\b\.?|\bft\b\.?|\bwith\b|\band\b)\s*/i);
  return [...new Set(parts.map(squash).filter(k => k.length >= 2))];
}

const NOISE_BRACKET = /\b(official|video|audio|lyrics?|hd|hq|4k|remaster(ed)?|visuali[sz]er|mv|explicit|clean|feat|ft|featuring|with|from|prod|sozleri|klip|subs?|1080p|720p)\b/i;

/**
 * The song name a title is about: noise brackets ("(Official Video)",
 * "[HD]", "(feat. X)"), a trailing "ft. X", Spotify's " - Remastered 2011" and
 * an "Artist - " prefix (when it is the author) removed. Not folded.
 */
export function cleanTitle(title: string, author = '', suffixes = true): string {
  let text = title.replace(/[([{【]([^)\]}】]*)[)\]}】]/g, (whole, inner: string) => (NOISE_BRACKET.test(inner) ? ' ' : whole));
  text = text.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, '');
  const parts = text.split(/\s+[-–—|]\s+/);
  if (parts.length > 1 && author) {
    const artists = artistKeys(author);
    const head = squash(parts[0]!);
    if (head && artists.some(a => head === a || (Math.min(a.length, head.length) >= 4 && (head.includes(a) || a.includes(head))))) parts.shift();
  }
  // Spotify style suffix: "Song - Remastered 2011", "Song - From Barbie The Album", "Song - Live".
  while (suffixes && parts.length > 1 && /\b(remaster(ed)?|version|edit|from|live|mono|stereo|mix)\b/i.test(parts.at(-1)!)) parts.pop();
  const out = parts.join(' - ').replace(/\s+/g, ' ').trim();
  return out || title.trim();
}

/**
 * Distinctive title words: folded, without stopwords, genre words, numbers,
 * words shorter than 3 letters and the artist's own name. "Red Alert 2 -
 * Yuri's Revenge Music - Drok" → red, alert, yuris, revenge, drok.
 */
export function titleWords(title: string, author = ''): Set<string> {
  const own = new Set(tokens(author));
  return new Set(tokens(cleanTitle(title, author))
    .filter(w => w.length >= 3 && !/^\d+$/.test(w) && !STOPWORDS.has(w) && !GENRE_WORDS.has(w) && !own.has(w)));
}

const hasGenre = (title: string) => tokens(title).some(w => GENRE_WORDS.has(w));

/**
 * Title + artist, folded, decoration removed, so the same song from another
 * source still counts as played ("Sezen Aksu - Gülümse (Official Video)" by
 * Sezen Aksu and Spotify's "Gülümse" give the same key).
 */
export const songKey = (title: string, author = '', suffixes = true) =>
  `${tokens(cleanTitle(title, author, suffixes)).join(' ')}|${artistKeys(author)[0] ?? ''}`;

/**
 * Every key a track can be "played" under, for building and checking the
 * played set. History keeps titles only, so the title alone (and, for YouTube
 * uploads, "Artist - Title") count too.
 */
export function playedKeys(title: string, author = '', uri?: string | null): string[] {
  const sources: [text: string, by: string][] = [[title, author], [title, ''], [cleanTitle(title, author), '']];
  // The channel cleaned up ("Tarkan - Topic" → "Tarkan"), as a "Tarkan - Kuzu Kuzu" upload in the history would say it.
  if (author) sources.push([`${channelArtist(author)} - ${cleanTitle(title, author)}`, '']);
  // A " - ... Mix" suffix cut can leave only the artist ("Some DJ - Deep House Mix
  // 2024" → "some dj"), a key every song of theirs would share: keep that one whole.
  const own = new Set([...artistKeys(author), squash(author)]);
  const keys = sources.map(([text, by]) => {
    const key = songKey(text, by);
    const name = key.slice(0, key.lastIndexOf('|')).replace(/ /g, '');
    return !name || own.has(name) ? songKey(text, by, false) : key;
  });
  // History has no artist: its titles get the uncut key too, to meet the one above.
  if (!author) keys.push(songKey(title, '', false));
  keys.push(...coreKeys(title, author));
  if (uri) keys.push(uri);
  return [...new Set(keys)];
}

/**
 * "Song core" keys: the title's last " - " / ": " part (track number like
 * "07." and "Re-Master" removed) paired with each distinctive word of the rest.
 * Fan uploads of soundtracks put the uploader in `author`, so songKey can't
 * see that "Command & Conquer Red Alert 2 - Yuri's Revenge Expansion Music -
 * Trance L. Vania" (medalex195) and "Command & Conquer: Red Alert 2 Yuri's
 * Revenge - 07. Trance L. Vania (Re-Master, HD/HQ)" (Repulsive Music) are one
 * song; they share core "trance l vania" + "red". A title with no context part
 * gives none, so two unrelated songs both called "Tension" never collide.
 */
export function coreKeys(title: string, author = ''): string[] {
  const parts = cleanTitle(title, author).split(/\s+[-–—|]\s+|:\s+/);
  if (parts.length < 2) return [];
  const last = parts.pop()!
    .replace(/^\s*(?:track\s*)?\d{1,3}\s*(?:[.):-]\s*|\s+)/i, '')
    .replace(/\bre-?master(ed)?\b/gi, ' ');
  const core = tokens(last);
  if (core.join('').length < 3 || core.every(w => /^\d+$/.test(w))) return [];
  const context = [...titleWords(parts.join(' '))].filter(w => !core.includes(w));
  return context.map(w => `core:${core.join(' ')}~${w}`);
}

// ── Seeds ────────────────────────────────────────────────────

export interface SeedEntry { track: QueueTrack; at: number }
export interface Seed { track: Track; weight: number }

const SESSION_MS = 30 * 60_000;
const MIN_SEED_MS = 45_000; // ignore short meme/comedy clips as seeds when real songs exist
const SEED_WEIGHTS = [1, 0.72, 0.5];

const isMusicLength = (e: SeedEntry) => !e.track.info.isStream && (!e.track.info.length || e.track.info.length >= MIN_SEED_MS);

/**
 * Pure. Newest people-requested songs of this listening session: max 3 from
 * the last 30 min, newest first (weights 1, 0.72, 0.5); none in 30 min -> just
 * the newest one; none -> []. Short clips (<45s) and live streams are skipped
 * whenever normal-length songs exist so meme clips cannot hijack autoplay.
 */
export function pickSeeds(requested: SeedEntry[], now: number): Seed[] {
  const newest = [...requested].sort((a, b) => b.at - a.at);
  const seen = new Set<string>();
  const distinct = newest.filter(e => {
    const key = songKey(e.track.info.title, e.track.info.author);
    return !seen.has(key) && !!seen.add(key);
  });
  const musical = distinct.filter(isMusicLength);
  const source = musical.length ? musical : distinct;
  const recent = source.filter(e => now - e.at <= SESSION_MS).slice(0, SEED_WEIGHTS.length);
  const chosen = recent.length ? recent : source.slice(0, 1);
  return chosen.map((e, i) => ({ track: e.track, weight: SEED_WEIGHTS[i]! }));
}

// ── Avoid set (songs skipped / removed lately) ───────────────

export interface Avoid { artists: Set<string>; words: Set<string> }

const AVOID_MS = 60 * 60_000;
const AVOID_CAP = 30;
const rejected = new Map<string, { artists: string[]; words: string[]; at: number }[]>();

/** An autoplay pick was skipped right away or removed: steer away from its artist and title for an hour. */
export function noteRejected(guildId: string, track: Track, now = Date.now()): void {
  const list = (rejected.get(guildId) ?? []).filter(e => now - e.at < AVOID_MS);
  list.unshift({ artists: artistKeys(track.info.author), words: [...titleWords(track.info.title, track.info.author)], at: now });
  rejected.set(guildId, list.slice(0, AVOID_CAP));
}

/** What this server rejected in the last hour. */
export function avoidFor(guildId: string, now = Date.now()): Avoid {
  const list = (rejected.get(guildId) ?? []).filter(e => now - e.at < AVOID_MS);
  if (list.length) rejected.set(guildId, list); else rejected.delete(guildId);
  return { artists: new Set(list.flatMap(e => e.artists)), words: new Set(list.flatMap(e => e.words)) };
}

// ── Scoring (pure, exported for tests) ───────────────────────

/** One place a candidate showed up: which seed's list, at which rank. */
export interface Hit { seed: number; list: string; rank: number; primary: boolean }
export interface Scored { score: number; seed: number; related: boolean }

// Weights inside a seed's relevance (0..1).
const BASE = 0.22;        // being recommended for the seed at all
const W_ARTIST = 0.3;     // same artist/channel (half for the artist named in the title)
const W_WORDS = 0.3;      // shared distinctive title words, by word length
const W_GENRE = 0.05;     // both are OST/theme/... music
const W_RANK = 0.2;       // near the top of the list (secondary lists count 0.75)
const WATCH_BASE = 0.42;  // YouTube Watch-Next (collaborative video-to-video graph)
const W_WATCH_RANK = 0.24;// top Watch-Next picks carry strong creator/topic relevance

/**
 * Pure (exported for tests). True when ytrec returned generic trending fallback
 * songs (zero channel/artist or distinctive title word overlap with the seed).
 */
export function isPoisonedYtRec(tracks: readonly Track[], seed: Track): boolean {
  if (!tracks.length) return false;
  const seedWords = titleWords(seed.info.title, seed.info.author);
  for (const t of tracks) {
    if (artistMatch(t, seed) > 0) return false;
    if (seedWords.size && shared(titleWords(t.info.title, t.info.author), seedWords).length > 0) return false;
  }
  return true;
}
// Outside the seed weight.
const W_DURATION = 0.1;   // as long as the seeds typically are
const W_LISTS = 0.12;     // per extra list it appears in, max 2 extra
/** Picks need at least this; below it only "related" songs are used as a fallback. */
export const PASS_SCORE = 0.45;
/** Last resort when nothing related came back: one song, if it reaches this. */
export const LOW_SCORE = 0.2;

const wordWeight = (words: Iterable<string>) => [...words].reduce((sum, w) => sum + Math.min(w.length, 6), 0);
const shared = (a: Set<string>, b: Set<string>) => [...a].filter(w => b.has(w));

function artistMatch(track: Track, seed: Track): number {
  const mine = artistKeys(track.info.author);
  const theirs = artistKeys(seed.info.author);
  if (mine.some(a => theirs.includes(a))) return 1;
  // "Frank Klepacki - Hell March" uploaded by a fan channel, or "X ft. Seed Artist".
  const myTitle = squash(track.info.title);
  const seedTitle = squash(seed.info.title);
  if (theirs.some(a => a.length >= 4 && myTitle.includes(a)) || mine.some(a => a.length >= 4 && seedTitle.includes(a))) return 0.5;
  return 0;
}

const median = (values: number[]) => {
  const sorted = values.filter(v => v > 0).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0;
};

/**
 * Pure. How good `track` is as a follow-up to `seeds`, given where it was
 * found (`hits`). For each hit: seed weight × (BASE + artist + words + genre +
 * rank); the best hit counts, then + duration closeness (× that seed's
 * weight) + agreement between lists, minus penalties: avoid-set artist (0.4)
 * and words (0.15 each, max 0.3), over 15 min unless a seed is over 10 min
 * (0.5), under 40 s (0.3), an unwanted version (0.5). Live streams score -1.
 * `related`: shares an artist or a distinctive word with some seed.
 */
export function scoreCandidate(track: Track, hits: Hit[], seeds: Seed[], avoid?: Avoid): Scored {
  const { title, author, length, isStream } = track.info;
  if (isStream || !hits.length) return { score: -1, seed: hits[0]?.seed ?? 0, related: false };
  const words = titleWords(title, author);
  const genre = hasGenre(title);

  const isWatch = hits.every(h => h.list === 'ytwatch');
  let best = -Infinity;
  let bestSeed = hits[0]!.seed;
  let related = false;
  for (const hit of hits) {
    const seed = seeds[hit.seed];
    if (!seed) continue;
    const artist = artistMatch(track, seed.track);
    const common = shared(words, titleWords(seed.track.info.title, seed.track.info.author));
    const watchHit = hit.list === 'ytwatch';
    if (artist > 0 || common.length || (watchHit && hit.rank < 12)) related = true;
    const base = watchHit ? WATCH_BASE : BASE;
    const rankW = watchHit ? W_WATCH_RANK : W_RANK;
    const rel = base + W_ARTIST * artist + W_WORDS * Math.min(1, wordWeight(common) / 10)
      + (genre && hasGenre(seed.track.info.title) ? W_GENRE : 0)
      + rankW * (hit.primary ? 1 : 0.75) / (1 + hit.rank / 8);
    if (seed.weight * rel > best) { best = seed.weight * rel; bestSeed = hit.seed; }
  }
  if (best === -Infinity) return { score: -1, seed: bestSeed, related: false };

  let score = best;
  const typical = median(seeds.map(s => s.track.info.length));
  if (typical && length) {
    const ratio = length / typical;
    const near = ratio >= 0.6 && ratio <= 1.6 ? 1 : ratio >= 0.4 && ratio <= 2.5 ? 0.3 : 0;
    score += W_DURATION * near * (seeds[bestSeed]?.weight ?? 1);
  }
  const lists = new Set(hits.map(h => `${h.seed}:${h.list}`)).size;
  score += W_LISTS * Math.min(2, lists - 1);

  if (avoid) {
    if (artistKeys(author).some(a => avoid.artists.has(a))) score -= 0.4;
    score -= Math.min(0.3, 0.15 * [...words].filter(w => avoid.words.has(w)).length);
  }
  const seedLong = seeds.some(s => s.track.info.length > 10 * 60_000);
  if (!isWatch && length > 15 * 60_000 && !seedLong) score -= 0.5;
  const minClipMs = isWatch ? 45_000 : 40_000;
  if (length > 0 && length < minClipMs && !seeds.every(s => s.track.info.length && s.track.info.length < 60_000)) score -= 0.3;
  const seedVariants = new Set(seeds.flatMap(s => [...variantsOf(s.track.info.title)]));
  if ([...variantsOf(title)].some(v => !seedVariants.has(v))) score -= 0.5;
  return { score, seed: bestSeed, related };
}

/**
 * Pure. The first `count` items (already best-first), at most one per artist
 * when there are enough different artists, never more than two. Every credited
 * artist counts, so "Cold Heart" (Elton John, Dua Lipa) after a Dua Lipa song
 * is a second Dua Lipa song. `caps` widens that (the familiar style).
 */
export function diversify<T extends { track: Track }>(items: T[], count: number, caps: readonly number[] = [1, 2]): T[] {
  const out: T[] = [];
  const perArtist = new Map<string, number>();
  const artistsOf = (item: T) => {
    const keys = artistKeys(item.track.info.author);
    return keys.length ? keys : [squash(item.track.info.author)];
  };
  for (const cap of caps) {
    for (const item of items) {
      if (out.length >= count) return out;
      if (out.includes(item)) continue;
      const artists = artistsOf(item);
      if (artists.some(a => (perArtist.get(a) ?? 0) >= cap)) continue;
      out.push(item);
      for (const a of artists) perArtist.set(a, (perArtist.get(a) ?? 0) + 1);
    }
  }
  return out;
}

export interface Choice { track: Track; score: number; seed: number; related: boolean; lang?: LangFit }

/**
 * Pure. The batch from scored candidates (best first): those that pass, else
 * songs at least related to a seed, else the single best one with a low bar.
 * Autoplay's job is to keep the music going.
 */
export function choosePicks<T extends Choice>(scored: T[], count: number, caps: readonly number[] = [1, 2]): { chosen: T[]; mode: string } {
  const ok = diversify(scored.filter(c => c.score >= PASS_SCORE), count, caps);
  if (ok.length) return { chosen: ok, mode: 'ok' };
  const related = diversify(scored.filter(c => c.related && c.score >= LOW_SCORE), count, caps);
  if (related.length) return { chosen: related, mode: 'related' };
  return { chosen: scored.filter(c => c.score >= LOW_SCORE).slice(0, 1), mode: 'lowbar' };
}

/**
 * Pure. choosePicks, keeping out songs clearly in another language than the
 * seeds when `sameLanguage` is on. Language is the last thing given up: only
 * when every fallback still finds nothing does it pick from all songs, so the
 * setting can never be the reason autoplay goes quiet.
 */
export function chooseWithLanguage<T extends Choice>(scored: T[], count: number, caps: readonly number[], sameLanguage: boolean): { chosen: T[]; mode: string } {
  if (!sameLanguage || !scored.some(c => c.lang === 'other')) return choosePicks(scored, count, caps);
  const strict = choosePicks(scored.filter(c => c.lang !== 'other'), count, caps);
  if (strict.chosen.length) return { chosen: strict.chosen, mode: `${strict.mode}+lang` };
  const relaxed = choosePicks(scored, count, caps);
  return { chosen: relaxed.chosen, mode: `${relaxed.mode}+anylang` };
}

// ── Settings: style, length, language (pure, exported for tests) ──

// Style nudges on top of scoreCandidate; 'mix' adds nothing (the picker as it always was).
const W_FAMILIAR = 0.2;        // familiar: a seed's artist (half for the artist named in the title)
const W_FAMILIAR_OTHER = 0.22; // familiar: anyone else (keeps random single-list picks below PASS_SCORE)
const W_FAMILIAR_WATCH_OTHER = 0.08; // familiar on ytwatch: keep related creators (Any Austin, fern, Veritasium) above PASS_SCORE
const W_DISCOVER_SEED = 0.35;  // discover: a seed's artist (more than the same-artist bonus it got)
const W_DISCOVER_KNOWN = 0.2;  // discover: an artist that played lately
const W_DISCOVER_NEW = 0.1;    // discover: an artist not heard this session
const W_LANG = 0.1;            // same language: a song clearly in the seeds' language

/** Per-artist caps for diversify: familiar lets a seed's artist come back. */
export const styleCaps = (style?: AutoplayStyle): readonly number[] => (style === 'familiar' ? [2, 3] : [1, 2]);

/** Prefix of the artist entries recentKeys adds (a key no song or link ever has). */
export const ARTIST_KEY = 'artist:';

/**
 * Artists of the seeds plus those inside played keys: songKey's
 * "title words|artist" and recentKeys' "artist:" entries. songKey never has a
 * ':', so links and core: keys are skipped.
 */
export function knownArtists(seeds: Seed[], keys: Iterable<string> = []): Set<string> {
  const out = new Set(seeds.flatMap(s => artistKeys(s.track.info.author)));
  for (const k of keys) {
    if (k.startsWith(ARTIST_KEY)) {
      if (k.length > ARTIST_KEY.length) out.add(k.slice(ARTIST_KEY.length));
      continue;
    }
    if (k.includes(':')) continue;
    const artist = k.slice(k.lastIndexOf('|') + 1);
    if (artist) out.add(artist);
  }
  return out;
}

/**
 * How the style moves a candidate's score. familiar: the seeds' artists up,
 * others a little down. discover: the seeds' artists well down, artists that
 * played lately (`known`) down, new ones up. mix: 0.
 */
export function styleBonus(track: Track, seeds: Seed[], style: AutoplayStyle | undefined, known: Set<string>, watchOnly = false): number {
  if (style !== 'familiar' && style !== 'discover') return 0;
  const best = Math.max(0, ...seeds.map(s => artistMatch(track, s.track)));
  if (style === 'familiar') return best >= 1 ? W_FAMILIAR : best > 0 ? W_FAMILIAR / 2 : -(watchOnly ? W_FAMILIAR_WATCH_OTHER : W_FAMILIAR_OTHER);
  if (best >= 1) return -W_DISCOVER_SEED;
  if (best > 0 || artistKeys(track.info.author).some(a => known.has(a))) return -W_DISCOVER_KNOWN;
  return W_DISCOVER_NEW;
}

/** Max length: false only for a known length over the limit. No limit (null / 0) or an unknown length passes. */
export function withinLength(lengthMs: number | null | undefined, maxLengthMs: number | null | undefined): boolean {
  if (!maxLengthMs || !Number.isFinite(maxLengthMs) || maxLengthMs <= 0) return true;
  if (!lengthMs || !Number.isFinite(lengthMs) || lengthMs <= 0) return true;
  return lengthMs <= maxLengthMs;
}

/**
 * The max length to apply for these seeds: none when a seed itself is longer
 * (people are asking for long mixes / sets, and the limit would leave nothing).
 */
export function lengthLimitFor(seeds: Seed[], maxLengthMs: number | null | undefined): number | null {
  if (!maxLengthMs || seeds.some(s => !withinLength(s.track.info.length, maxLengthMs))) return null;
  return maxLengthMs;
}

// Non-Latin scripts: enough of a title's letters in one decides it.
const SCRIPTS: [code: string, re: RegExp][] = [
  ['cyrl', /\p{Script=Cyrillic}/u], ['arab', /\p{Script=Arabic}/u], ['grek', /\p{Script=Greek}/u],
  ['hebr', /\p{Script=Hebrew}/u], ['deva', /\p{Script=Devanagari}/u], ['hang', /\p{Script=Hangul}/u],
  ['thai', /\p{Script=Thai}/u], ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u]
];
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Latin-script languages: letters only that language uses ([re, points each,
 * max]) and common title words (folded, 1 point each, max 3). Add a language
 * by adding a row.
 */
const LATIN: { code: string; letters: [RegExp, number, number][]; words: Set<string> }[] = [
  {
    code: 'tr',
    letters: [[/[ğışĞİŞ]/g, 2, 4], [/[çöüÇÖÜ]/g, 0.5, 1.5]],
    words: new Set([
      'ask', 'sevda', 'sevdam', 'sevgili', 'sevgilim', 'gonul', 'gonlum', 'yar', 'yarim', 'kalp', 'kalbim', 'sen', 'ben',
      'beni', 'seni', 'bana', 'sana', 'benim', 'senin', 'gel', 'gitme', 'yok', 'degil', 'bir', 'gibi', 'icin', 'cok',
      'hic', 'gece', 'gunes', 'yalan', 'dunya', 'hayat', 'aglama', 'ayrilik', 'guzel', 'turku', 'halay', 'zeybek',
      'arabesk', 'sozleri', 'sarki', 'klip', 'olur', 'olmaz', 'nasil', 'neden', 'simdi', 'bugun', 'yine', 'artik',
      'canim', 'kader', 'hasret', 'sevmek', 'seviyorum', 'derdim', 'yagmur', 'kiz', 'gozlerin', 'gozler', 'unutma'
    ])
  },
  {
    code: 'en',
    letters: [],
    words: new Set([
      'the', 'you', 'your', 'love', 'me', 'my', 'im', 'dont', 'cant', 'wont', 'baby', 'heart', 'night', 'never',
      'forever', 'time', 'life', 'girl', 'boy', 'dance', 'want', 'feel', 'know', 'what', 'when', 'where', 'this', 'that',
      'with', 'without', 'all', 'way', 'world', 'come', 'it', 'is', 'are', 'be', 'we', 'our', 'of', 'to', 'and', 'back',
      'down', 'up', 'light', 'lights', 'tonight', 'dream', 'dreams', 'home', 'away', 'together', 'again', 'stay', 'give',
      'take', 'make', 'say', 'like', 'just', 'every', 'nothing', 'somebody', 'someone', 'little', 'good', 'bad', 'fire',
      'rain', 'sky', 'summer', 'kiss', 'hold', 'alone', 'crazy', 'lonely', 'tears', 'goodbye', 'everybody', 'tell'
    ])
  },
  {
    code: 'fr',
    letters: [[/[éèêëàâùûôïîœæ]/gi, 1, 3]],
    words: new Set([
      'les', 'des', 'une', 'dans', 'pour', 'avec', 'sans', 'mais', 'tout', 'tous', 'rien', 'jamais', 'toujours',
      'coeur', 'amour', 'nuit', 'jour', 'monde', 'vie', 'temps', 'moi', 'toi', 'nous', 'vous', 'elle', 'qui',
      'que', 'pas', 'plus', 'comme', 'bien', 'mal', 'triste', 'seul', 'seule', 'soleil', 'pluie', 'jardin',
      'chaque', 'derriere', 'devant', 'etre', 'faire', 'voir', 'savoir', 'vouloir', 'chanson', 'ete'
    ])
  },
  {
    code: 'es',
    letters: [[/[ñ¿¡]/gi, 2, 4], [/[áéíóú]/gi, 0.75, 2]],
    words: new Set([
      'los', 'las', 'una', 'unos', 'unas', 'por', 'para', 'con', 'sin', 'pero', 'como', 'todo', 'todos', 'nada',
      'nunca', 'siempre', 'amor', 'corazon', 'noche', 'dia', 'mundo', 'vida', 'tiempo', 'alma', 'ojos', 'cielo',
      'contigo', 'conmigo', 'quiero', 'quiere', 'siento', 'puedo', 'solo', 'sola', 'cuando', 'donde', 'quien',
      'porque', 'hasta', 'desde', 'entre', 'sobre', 'mejor', 'llorar', 'bailar', 'cantar', 'sueno', 'beso'
    ])
  },
  {
    code: 'de',
    letters: [[/[ß]/gi, 2.5, 4], [/[ä]/gi, 1.5, 3]],
    words: new Set([
      'der', 'die', 'das', 'und', 'nicht', 'ich', 'du', 'hast', 'ist', 'bin', 'bist', 'sind', 'mit', 'von', 'ein', 'eine', 'fur', 'dich', 'mich', 'mein', 'meine', 'dein', 'deine', 'wir', 'ihr',
      'uns', 'euch', 'auch', 'noch', 'schon', 'immer', 'wieder', 'alles', 'nichts', 'liebe', 'herz', 'nacht',
      'welt', 'leben', 'zeit', 'traum', 'allein', 'hier', 'dort', 'uber', 'unter', 'durch', 'ohne', 'gegen',
      'wenn', 'weil', 'aber', 'oder', 'kann', 'will', 'muss', 'gehen', 'sehen', 'bleiben', 'fliegen', 'schwarz'
    ])
  },
  {
    code: 'pt',
    letters: [[/[ãõ]/gi, 2, 4], [/[áéíóúâêô]/gi, 0.75, 2]],
    words: new Set([
      'nao', 'voce', 'para', 'com', 'sem', 'mais', 'tudo', 'nada', 'sempre', 'nunca', 'coracao', 'noite', 'vida',
      'tempo', 'saudade', 'meu', 'minha', 'seu', 'sua', 'nos', 'eles', 'elas', 'quando', 'onde', 'quem', 'porque',
      'quero', 'posso', 'sinto', 'agora', 'aqui', 'hoje', 'amanha', 'ontem', 'beijo', 'chorar', 'dancar', 'sonho'
    ])
  },
  {
    code: 'it',
    letters: [[/[àèéìòù]/gi, 0.9, 2.5]],
    words: new Set([
      'che', 'non', 'per', 'con', 'senza', 'tutto', 'tutti', 'niente', 'sempre', 'mai', 'amore', 'cuore', 'notte',
      'giorno', 'mondo', 'vita', 'tempo', 'occhi', 'cielo', 'mare', 'sole', 'pioggia', 'mio', 'mia', 'tuo', 'tua',
      'noi', 'voi', 'loro', 'quando', 'dove', 'perche', 'voglio', 'posso', 'sento', 'solo', 'sola', 'insieme'
    ])
  },
  {
    code: 'id',
    letters: [],
    words: new Set([
      'aku', 'kamu', 'kita', 'kami', 'mereka', 'yang', 'dan', 'tidak', 'bukan', 'untuk', 'dengan', 'tanpa', 'dari',
      'dalam', 'cinta', 'hati', 'malam', 'hari', 'dunia', 'hidup', 'waktu', 'rindu', 'sakit', 'sedih', 'bahagia',
      'pergi', 'pulang', 'hilang', 'kembali', 'selalu', 'pernah', 'jangan', 'bisa', 'mau', 'ingin', 'tentang',
      'semua', 'sendiri', 'bersama', 'kenangan', 'terakhir', 'pelukan', 'sayang', 'kasih', 'mantan', 'janji'
    ])
  }
];

/**
 * Pure. The language a song's title (and artist name) is in: a script code
 * ("cyrl", "jpan", ...) or a Latin language ("tr", "en"); null when unclear,
 * e.g. "Tarkan - Kuzu Kuzu" or "Blinding Lights" carry too little to say.
 */
export function detectLanguage(title: string, author = ''): string | null {
  const raw = `${title} ${author}`;
  const letters = raw.match(/\p{L}/gu) ?? [];
  if (!letters.length) return null;
  for (const [code, re] of SCRIPTS) {
    const n = letters.filter(ch => re.test(ch)).length;
    if (n >= 2 && n >= letters.length * 0.4) return code === 'cjk' ? (letters.some(ch => KANA.test(ch)) ? 'jpan' : 'hani') : code;
  }
  const words = new Set(tokens(cleanTitle(title, author)));
  let best: string | null = null;
  let top = 0;
  let second = 0;
  for (const lang of LATIN) {
    let score = Math.min(3, [...words].filter(w => lang.words.has(w)).length);
    for (const [re, each, max] of lang.letters) score += Math.min(max, (raw.match(re)?.length ?? 0) * each);
    if (score > top) { second = top; top = score; best = lang.code; } else if (score > second) second = score;
  }
  return top >= 1.5 && top >= 2 * second ? best : null;
}

/** Pure. The seeds' language when every seed that says one agrees; null when unclear or mixed. */
export function seedLanguage(seeds: Seed[]): string | null {
  const found = new Set(seeds.map(s => detectLanguage(s.track.info.title, s.track.info.author)).filter((l): l is string => !!l));
  return found.size === 1 ? [...found][0]! : null;
}

export type LangFit = 'match' | 'unknown' | 'other';

/** Pure. A candidate against the seeds' language: same, can't tell, or clearly another one. */
export function languageFit(track: Track, lang: string | null): LangFit {
  if (!lang) return 'unknown';
  const mine = detectLanguage(track.info.title, track.info.author);
  return !mine ? 'unknown' : mine === lang ? 'match' : 'other';
}

// ── Sources ──────────────────────────────────────────────────

const CALL_MS = 3000;      // one NodeLink call
const TOTAL_MS = 5500;     // the whole look-up, incl. a search + recs chain
const MATCH_MIN = 0.6;     // a search hit must really be the seed song to borrow its recs
const MAP_CANDIDATES = 5;

interface SourceResult { name: string; seed: number; primary: boolean; tracks: Track[]; note: string }

const isYouTube = (track: Track) => /^(youtube|ytmusic)$/.test(track.info.sourceName);
const videoId = (track: Track) => (isYouTube(track) && /^[\w-]{11}$/.test(track.info.identifier) ? track.info.identifier : null);

/**
 * Pure (exported for tests). The recommendation lists to ask for a seed, home
 * service first. Only the newest seed asks the secondary ones (load + time).
 */
export function sourcePlan(seed: Track, first: boolean): { name: string; primary: boolean }[] {
  const yt = [{ name: 'ytrec', primary: true }, { name: 'ytmix', primary: true }];
  if (isYouTube(seed)) return first ? [...yt, { name: 'sprec', primary: false }] : yt;
  if (seed.info.sourceName === 'spotify') return first ? [{ name: 'sprec', primary: true }, { name: 'ytrec', primary: false }] : [{ name: 'sprec', primary: true }];
  return first ? [...yt, { name: 'sprec', primary: true }] : [{ name: 'ytrec', primary: true }, { name: 'sprec', primary: true }];
}

export interface PickOptions {
  count?: number;
  avoid?: Avoid;
  guildId?: string;
  /** familiar = the seeds' artists, mix = as scored (default), discover = new artists. */
  style?: AutoplayStyle;
  /** Songs longer than this are left out; unknown lengths pass. null / 0 = no limit; ignored when a seed is longer. */
  maxLengthMs?: number | null;
  /** Keep to the seeds' language when it is clear; given up only if nothing else is left. */
  sameLanguage?: boolean;
  /** Keys of songs this server played in the last hours (recentKeys): treated as played, given up only if nothing else is left. */
  recent?: Set<string>;
  /** Optional override for YouTube Watch-Next related videos (used in tests). */
  relatedFetcher?: (videoId: string, timeoutMs: number) => Promise<Track[] | null>;
}
export interface AutoplayPick { track: Track; seed: Track; score: number }

/**
 * Up to `count` songs like `seeds` (from pickSeeds) that aren't in `played`
 * or `opts.recent` (playedKeys / songKey keys and links of what this server
 * played lately), shaped by the autoplay settings in `opts`.
 * Never throws; [] when nothing at all came back.
 */
export async function pickSimilar(resolve: Resolver, seeds: Seed[], played: Set<string>, opts: PickOptions = {}): Promise<AutoplayPick[]> {
  const count = opts.count ?? AUTOPLAY_BATCH;
  const avoid = opts.avoid ?? (opts.guildId ? avoidFor(opts.guildId) : undefined);
  const { style, recent } = opts;
  if (!seeds.length) return [];
  const deadline = Date.now() + TOTAL_MS;

  const load = async (identifier: string): Promise<Track[] | null> => {
    const ms = Math.min(CALL_MS, deadline - Date.now());
    if (ms <= 0) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(done => { timer = setTimeout(() => done(null), ms); });
    try {
      return await Promise.race([resolve(identifier).then(tracksOf, () => []), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
  // The seed's song on another service, only when the hit really is that song.
  // ytrec and ytmix of a non-YouTube seed need the same ytmsearch: ask NodeLink once.
  const mapped = new Map<string, Promise<{ id: string | null; note: string }>>();
  const mapTo = (prefix: 'spsearch' | 'ytmsearch', seed: Track) => {
    const key = `${prefix}:${seed.encoded}`;
    if (!mapped.has(key)) mapped.set(key, mapSearch(prefix, seed));
    return mapped.get(key)!;
  };
  const mapSearch = async (prefix: 'spsearch' | 'ytmsearch', seed: Track): Promise<{ id: string | null; note: string }> => {
    const title = cleanTitle(seed.info.title, seed.info.author);
    const hits = await load(`${prefix}:${seed.info.author} ${title}`);
    if (!hits) return { id: null, note: 'timeout' };
    const spec = { title, artist: seed.info.author, durationMs: seed.info.length || undefined };
    let best: { track: Track; score: number } | null = null;
    for (const track of hits.slice(0, MAP_CANDIDATES)) {
      const score = matchScore(spec, track);
      if (!best || score > best.score) best = { track, score };
    }
    return best && best.score >= MATCH_MIN ? { id: best.track.info.identifier, note: '' } : { id: null, note: `nomatch ${best ? best.score.toFixed(2) : '-'}` };
  };

  const ask = async (seed: Track, seedIndex: number, name: string, primary: boolean): Promise<SourceResult> => {
    const result = (tracks: Track[] | null, note = '') => ({ name, seed: seedIndex, primary, tracks: tracks ?? [], note: tracks ? note : note || 'timeout' });
    if (name === 'sprec') {
      // NodeLink's sprec uses only the first id, so one call per seed.
      const mapped = seed.info.sourceName === 'spotify' ? { id: seed.info.identifier, note: '' } : await mapTo('spsearch', seed);
      return mapped.id ? result(await load(`sprec:seed_tracks=${mapped.id}`)) : result([], mapped.note);
    }
    let id = videoId(seed);
    if (!id) {
      const mapped = await mapTo('ytmsearch', seed);
      if (!mapped.id) return result([], mapped.note);
      id = mapped.id;
    }
    // ytrec = YouTube Music radio; ytmix = youtube.com's Mix, which stays closer to game/film music.
    return result(await load(name === 'ytrec' ? `ytrec:${id}` : `https://www.youtube.com/watch?v=${id}&list=RD${id}`));
  };

  const fetchRelated = opts.relatedFetcher ?? fetchYouTubeRelated;
  const earlyWatch = new Map<number, Promise<Track[] | null>>();
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i]!.track;
    const vid = videoId(s);
    // Long plain-YouTube videos (video essays, documentaries, podcasts) fetch Watch-Next in parallel right away.
    if (vid && s.info.sourceName === 'youtube' && s.info.length >= 10 * 60_000) {
      earlyWatch.set(i, fetchRelated(vid, Math.min(CALL_MS, Math.max(500, deadline - Date.now()))).catch(() => null));
    }
  }

  const results = await Promise.all(seeds.flatMap((s, i) =>
    sourcePlan(s.track, i === 0).map(p => ask(s.track, i, p.name, p.primary).catch(() => ({ name: p.name, seed: i, primary: p.primary, tracks: [], note: 'error' })))));

  // Non-music YouTube video detection: when a plain YouTube video gets no YouTube Mix
  // and no Spotify match, YouTube Music's ytrec falls back to unrelated trending songs.
  // Drop poisoned ytrec results and pull YouTube's real Watch-Next related videos instead.
  const watchAdditions: Promise<SourceResult | null>[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i]!.track;
    const vid = videoId(seed);
    if (!vid || seed.info.sourceName !== 'youtube') continue;
    const seedRes = results.filter(r => r.seed === i);
    const hasMix = seedRes.some(r => r.name === 'ytmix' && r.tracks.length > 0);
    const hasSp = seedRes.some(r => r.name === 'sprec' && r.tracks.length > 0);
    const nonMusic = !hasMix && !hasSp;
    if (!nonMusic && !earlyWatch.has(i)) continue;
    const promise = earlyWatch.get(i) ?? fetchRelated(vid, Math.min(CALL_MS, Math.max(500, deadline - Date.now()))).catch(() => null);
    watchAdditions.push(promise.then(tracks => {
      const watchTracks = tracks ?? [];
      if (nonMusic && watchTracks.length > 0) {
        for (const r of seedRes) {
          if (r.name === 'ytrec' && r.tracks.length > 0 && isPoisonedYtRec(r.tracks, seed)) {
            r.tracks = [];
            r.note = 'poisoned';
          }
        }
      }
      return { name: 'ytwatch', seed: i, primary: nonMusic, tracks: watchTracks, note: tracks ? '' : 'timeout' };
    }));
  }
  if (watchAdditions.length) {
    for (const r of await Promise.all(watchAdditions)) if (r) results.push(r);
  }

  // Pool: one entry per song (same video, or same title + artist from another service).
  const seedKeys = new Set(seeds.flatMap(s => playedKeys(s.track.info.title, s.track.info.author, s.track.info.uri)));
  const SOURCE_RANK: Record<string, number> = { ytmusic: 0, youtube: 1, spotify: 2 };
  const maxLength = lengthLimitFor(seeds, opts.maxLengthMs);
  const buildPool = (skip: Set<string> | undefined) => {
    const pool = new Map<string, { track: Track; hits: Hit[] }>();
    const byId = new Map<string, string>();
    const byCore = new Map<string, string>();
    for (const r of results) {
      r.tracks.forEach((track, rank) => {
        const { title, author, uri, identifier } = track.info;
        if (!uri || track.info.isStream || !withinLength(track.info.length, maxLength)) return;
        const keys = playedKeys(title, author, uri);
        if (keys.some(k => played.has(k) || seedKeys.has(k) || !!skip?.has(k))) return;
        // Same song from another uploader ("... - 08. Deceiver (Re-Master)") joins the first one's entry.
        const cores = keys.filter(k => k.startsWith('core:'));
        const key = byId.get(identifier) ?? cores.map(k => byCore.get(k)).find(Boolean) ?? songKey(title, author);
        byId.set(identifier, key);
        for (const k of cores) if (!byCore.has(k)) byCore.set(k, key);
        const entry = pool.get(key);
        const hit = { seed: r.seed, list: r.name, rank, primary: r.primary };
        if (!entry) { pool.set(key, { track, hits: [hit] }); return; }
        entry.hits.push(hit);
        // Prefer a version that plays directly (YouTube Music, YouTube) over a mirrored one.
        if ((SOURCE_RANK[track.info.sourceName] ?? 9) < (SOURCE_RANK[entry.track.info.sourceName] ?? 9)) entry.track = track;
      });
    }
    return pool;
  };

  // Settings on top of the score: style nudges, and a small lift for the seeds' language.
  const known = style === 'discover' ? knownArtists(seeds, [...played, ...(recent ?? [])]) : new Set<string>();
  const lang = opts.sameLanguage ? seedLanguage(seeds) : null;
  const scoreAll = (pool: ReturnType<typeof buildPool>): Choice[] => [...pool.values()]
    .map(c => ({ track: c.track, watchOnly: c.hits.every(h => h.list === 'ytwatch'), ...scoreCandidate(c.track, c.hits, seeds, avoid) }))
    .filter(c => c.score > -1)
    .map(({ watchOnly, ...c }) => {
      const fit = lang ? languageFit(c.track, lang) : undefined;
      return { ...c, lang: fit, score: c.score + styleBonus(c.track, seeds, style, known, watchOnly) + (fit === 'match' ? W_LANG : 0) };
    })
    .sort((a, b) => b.score - a.score);
  let scored = scoreAll(buildPool(recent));
  let { chosen, mode } = chooseWithLanguage(scored, count, styleCaps(style), !!lang);
  // No repeats is given up last (after language): a song from the no-repeat
  // window beats silence. Songs of this session (`played`) still never come back.
  if (!chosen.length && recent?.size) {
    scored = scoreAll(buildPool(undefined));
    ({ chosen, mode } = chooseWithLanguage(scored, count, styleCaps(style), !!lang));
    if (chosen.length) mode += '+repeat';
  }
  // Lazy-resolve any chosen ytwatch stub tracks (encoded === '') through NodeLink.
  const resolveStub = async (c: Choice): Promise<Choice | null> => {
    if (c.track.encoded) return c;
    const uri = c.track.info.uri;
    if (!uri) return null;
    const res = await Promise.race([
      resolve(uri).then(tracksOf, () => []),
      new Promise<null>(done => setTimeout(() => done(null), CALL_MS))
    ]);
    const live = res?.[0];
    return live?.encoded ? { ...c, track: live } : null;
  };
  const resolvedChosen = (await Promise.all(chosen.map(resolveStub))).filter((c): c is Choice => c !== null);
  if (resolvedChosen.length < chosen.length) {
    const tried = new Set(chosen.map(c => c.track.info.identifier));
    for (const alt of scored) {
      if (resolvedChosen.length >= count) break;
      if (tried.has(alt.track.info.identifier) || alt.score < LOW_SCORE) continue;
      tried.add(alt.track.info.identifier);
      const ok = await resolveStub(alt);
      if (ok) resolvedChosen.push(ok);
    }
  }
  const picks = resolvedChosen.map(c => ({ track: c.track, seed: seeds[c.seed]!.track, score: Number(c.score.toFixed(3)) }));

  const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39)}…` : text);
  const settings = [style && style !== 'mix' ? style : '', opts.maxLengthMs ? `max ${maxLength ? `${Math.round(maxLength / 60_000)}m` : 'off (long seed)'}` : '',
    recent?.size ? `recent ${recent.size}` : '', opts.sameLanguage ? `lang ${lang ?? '?'}` : ''].filter(Boolean).join(' ');
  console.log(`[AUTOPLAY] seeds: ${seeds.map(s => `"${short(s.track.info.title)}"×${s.weight}`).join(' ')}`
    + ` | sources: ${results.map(r => `${r.seed}:${r.name}=${r.tracks.length}${r.note ? `(${r.note})` : ''}`).join(' ')}`
    + `${settings ? ` | ${settings}` : ''} | pool ${scored.length} | ${mode} | picks: ${picks.map(p => `"${short(p.track.info.title)}" by ${short(p.track.info.author)} ${p.score.toFixed(2)}`).join(', ') || 'none'}`);
  return picks;
}

// ── New picks (refresh, pure, exported for tests) ────────────
// "New picks" swaps the queued autoplay songs for fresh ones. People's
// songs are never touched; player.ts does the lock, the fill and the replies.

/** What a refresh does with this queue: nothing to swap, only take the picks out (people's songs go first anyway), or take them out and pick again. */
export type RefreshPlan = 'nothing' | 'trim' | 'fill';

export function refreshPlan(queue: readonly { autoplay?: boolean }[]): RefreshPlan {
  const picks = queue.some(q => q.autoplay);
  // People's songs still queued: autoplay only fills after them, so picking now would be wasted.
  if (queue.some(q => !q.autoplay)) return picks ? 'trim' : 'nothing';
  return 'fill';
}

/** The queue without autoplay's picks, and the picks in their order (to put back if nothing new is found). */
export function splitAutoplay<T extends { autoplay?: boolean }>(queue: readonly T[]): { kept: T[]; removed: T[] } {
  return { kept: queue.filter(q => !q.autoplay), removed: queue.filter(q => q.autoplay) };
}

/** Nothing new found: the old picks go back after whatever is queued now (songs people added meanwhile stay first). */
export function restorePicks<T>(queue: readonly T[], removed: readonly T[]): T[] {
  return [...queue, ...removed];
}

/** What refreshAutoplay knows before it starts (see refreshRefusal). */
export interface RefreshCheck {
  active: boolean;   // autoplay on, not stopped, no loop, the bot in voice
  stopAfter: number; // the setting (0 = never)
  run: number;       // autoplay songs started in a row (state.autoplayRun)
  busy: boolean;     // a refresh is running, or (idle) playNext is still picking
  wait: number;      // cooldown seconds left
  plan: RefreshPlan;
}
export type RefreshRefusal = 'off' | 'busy' | 'cooldown' | 'nothing';

/**
 * Why a refresh can't run now, or null when it can. Off first: "stop after"
 * reached can't pick anything, so it must not cost the cooldown either.
 */
export function refreshRefusal(c: RefreshCheck): RefreshRefusal | null {
  if (!c.active || (c.stopAfter > 0 && c.stopAfter - c.run <= 0)) return 'off';
  if (c.busy) return 'busy';
  if (c.wait) return 'cooldown';
  return c.plan === 'nothing' ? 'nothing' : null;
}

/** Whole seconds (at least 1) until a refresh may run again, 0 when it may run now. */
export function refreshWait(last: number | undefined, now: number, cooldownMs: number): number {
  if (last === undefined || now - last >= cooldownMs) return 0;
  return Math.max(1, Math.ceil((cooldownMs - (now - last)) / 1000));
}

// ── Recently played (no-repeat window) ───────────────────────

const RECENT_CACHE_MS = 60_000;
const RECENT_DB_MAX = 2000;
const RECENT_ARTISTS_MAX = 500;
const recentCache = new Map<string, { hours: number; at: number; keys: Set<string> }>();

/** Drop a server's cached no-repeat keys when a new track starts playing. */
export function invalidateRecentCache(guildId: string): void {
  recentCache.delete(guildId);
}

/**
 * Pure. Start of the no-repeat window: `hours` back from `now`, but never
 * before the server's history reset (`clearedAt`, ISO time): plays from before
 * it stay in the table for the stats, yet the server asked to forget them.
 */
export function noRepeatSince(now: number, hours: number, clearedAt?: string | null): number {
  const since = now - hours * 3_600_000;
  const cleared = clearedAt ? Date.parse(clearedAt) : Number.NaN;
  return Number.isFinite(cleared) ? Math.max(since, cleared) : since;
}

/**
 * Keys (playedKeys) of every song this server played in the last `hours`,
 * from the play history. The in-memory history covers it unless all of its
 * newest 200 plays are inside the window; then the plays table is asked.
 * Also an `artist:<key>` entry per artist heard in that window (the plays
 * table keeps the author; the in-memory history doesn't), so the discover
 * style knows who played lately. Cached per server for a minute; never throws
 * (empty set on error).
 */
export async function recentKeys(guildId: string, hours: number): Promise<Set<string>> {
  try {
    if (!(hours > 0)) return new Set();
    const now = Date.now();
    const cached = recentCache.get(guildId);
    if (cached && cached.hours === hours && now - cached.at < RECENT_CACHE_MS) return cached.keys;
    const since = noRepeatSince(now, hours, getConfig('historyCleared')?.[guildId]);
    const { entries } = getHistoryPage(guildId, 1, HISTORY_MAX);
    let rows: { title: string; url: string | null }[] = entries.filter(e => Date.parse(e.ts) >= since);
    if (entries.length >= HISTORY_MAX && rows.length === entries.length) {
      rows = await db.query<{ title: string; url: string | null }[]>(
        'SELECT title, url FROM plays WHERE guild_id = ? AND played_at >= ? ORDER BY played_at DESC LIMIT ?',
        [guildId, new Date(since), RECENT_DB_MAX]
      ).catch(() => rows);
    }
    // History keeps titles only (no artist), like the played set autoplayFill builds.
    const keys = new Set(rows.flatMap(r => playedKeys(r.title, '', r.url)));
    if (rows.length) {
      const authors = await db.query<{ author: string | null }[]>(
        'SELECT DISTINCT author FROM plays WHERE guild_id = ? AND played_at >= ? AND author IS NOT NULL LIMIT ?',
        [guildId, new Date(since), RECENT_ARTISTS_MAX]
      ).catch(() => []);
      for (const { author } of authors) for (const a of artistKeys(author ?? '')) keys.add(`${ARTIST_KEY}${a}`);
    }
    // Drop servers whose entry ran out, so the cache only holds servers using autoplay right now.
    for (const [id, entry] of recentCache) if (now - entry.at >= RECENT_CACHE_MS) recentCache.delete(id);
    recentCache.set(guildId, { hours, at: now, keys });
    return keys;
  } catch {
    return new Set();
  }
}
