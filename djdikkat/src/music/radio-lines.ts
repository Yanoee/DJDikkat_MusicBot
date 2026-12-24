/************************************************************
 * DJ DIKKAT - Music Bot
 * Radio host lines
 * What the radio host says between songs: "Up next... coming
 * in right now: Grinder." Pure text, no I/O; radio.ts picks
 * the moment and speaks it through Flowery TTS.
 * The Turkish lines are written in Turkish, not translated,
 * so they need real Turkish suffixes on names and titles
 * (Tarkan'dan, Kuzu Kuzu'yu, Bender'ın). trSuffix does that
 * and says null when it can't tell how a foreign word is
 * pronounced; every kind then still has suffix-free lines,
 * so a wrong ending is never spoken.
 * "..." is a radio pause: both voices hold a beat on it.
 * Author: Yanoee
 ************************************************************/
import { cleanTitle } from './autoplay.ts';
import type { Locale } from '../i18n/index.ts';

export type LineKind = 'next' | 'after' | 'request' | 'autoplay' | 'greeting' | 'milestone' | 'trivia' | 'jingle_tag' | 'same_artist' | 'long_song';
export const LINE_KINDS: readonly LineKind[] = ['next', 'after', 'request', 'autoplay', 'greeting', 'milestone', 'trivia', 'jingle_tag', 'same_artist', 'long_song'];

/**
 * A song as the player knows it. `name`: the requester, already cleaned
 * (speakable.ts); null = say "a listener". `artist`: the confirmed singer
 * (radio.ts: Spotify, a "- Topic" channel, a trivia match); null = not sure,
 * so no artist is said (a random upload is never "by xXGamer99Xx");
 * undefined = guess from the title / channel as before. `minutes`: the song's length.
 */
export interface SongRef { title: string; author?: string; name?: string | null; artist?: string | null; minutes?: number }

/** Trivia fact from trivia.ts (§4). Only the shape is needed here. */
export interface FactLike { kind: string; data: Record<string, string> }

export interface LineData {
  song?: SongRef;        // the song starting now
  prev?: SongRef;        // the one that just ended ('after')
  seed?: SongRef;        // what autoplay based its pick on ('autoplay')
  server?: string;       // server name ('greeting')
  count?: number;        // songs played this session ('milestone')
  fact?: FactLike;       // ('trivia')
  now?: Date;            // greeting time; default: now
  festive?: boolean;     // holiday season theme active (mixes in cozy winter greetings)
  avoid?: string;        // the last line spoken, so the same one doesn't come twice in a row
  /**
   * The wordings said so far this session (radio.ts keeps one per server):
   * a wording isn't used again until every other one that fits was, so the
   * host doesn't sound the same. buildLine adds what it picks.
   */
  used?: Set<string>;
}

/** Same artist, ignoring case, accents and punctuation ("Pink Floyd" = "pink floyd"). */
export function sameArtist(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return !!a && !!b && key(a).length > 0 && key(a) === key(b);
}

export type Rng = () => number;

/** Song counts that get a milestone line: 10, 25, 50, 100, then every 50. */
export const isMilestone = (count: number) => count === 10 || count === 25 || (count >= 50 && count % 50 === 0);

// ── Speech cleaning ──────────────────────────────────────────

const TITLE_MAX = 60;
const ARTIST_MAX = 40;

// Emojis, joiners, variation selectors, music notes, stars, box drawing.
const SYMBOLS = /[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️⃣\p{So}\p{Co}]/gu;
// Upload decoration that cleanTitle keeps when it isn't in brackets.
const NOISE_WORDS = /\b(official\s+(music\s+)?video|official\s+audio|lyric\s+video|music\s+video|visuali[sz]er|lyrics?|full\s+hd|hd|hq|4k|1080p|720p|m\/v|mv|explicit|audio\s+only)\b/gi;
// Channels that aren't the artist: say no artist rather than "by Best OST Uploads".
const CHANNEL_NOISE = /\b(records|recordings|channel|uploads?|gaming|lyrics?|music\s*tv|ost|soundtracks?|various|unknown|nightcore|8d|hd|tv|plak|müzik|muzik|official\s+channel|playlist)\b/i;
// A " - " part that says which game/film/version, not who sings it.
const SOURCE_PART = /\b(ost|soundtrack|theme|from|remix|mix|version|ver|edit|live|cover|remaster(ed)?|instrumental|acoustic|akustik)\b/i;

const capAt = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : text.slice(0, max)).replace(/[\s,;:&-]+$/, '');
};

/** Spoken "and" between artists / in titles ("Simon & Garfunkel"). */
const andWord = (locale: Locale) => (locale === 'tr' ? 've' : 'and');

function tidy(text: string, locale: Locale): string {
  return text
    .replace(SYMBOLS, ' ')
    .replace(/#\S+/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    // Bare links ("discord.gg/abc", "www.site.com") are never read out either.
    .replace(/\b(?:www\.)?[\w-]+\.(?:com|net|org|gg|tv|io|me|xyz|co|app|dev|link|ly|ru)(?:\.tr)?(?:\/\S*)?/gi, ' ')
    .replace(/[_*~`|"“”«»]+/g, ' ')
    .replace(/\s+(&|\+)\s+/g, ` ${andWord(locale)} `)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Artist name as said aloud, or null when it's a channel name / empty. */
export function speakArtist(author: string | undefined, locale: Locale = 'en'): string | null {
  if (!author) return null;
  let text = author
    .replace(/\s*-\s*topic\s*$/i, '').replace(/vevo\s*$/i, '').replace(/\s*official\s*$/i, '')
    .replace(/[([{【][^)\]}】]*[)\]}】]/g, ' ');
  text = tidy(text, locale);
  // "A, B, C" / "A feat. B" / "A x B" → the first two, joined by "and".
  const names = text.split(/\s*(?:,|;|\/|\s+x\s+|\bfeat\b\.?|\bft\b\.?|\bfeaturing\b)\s*/i).filter(Boolean);
  text = names.slice(0, 2).join(` ${andWord(locale)} `);
  if (!text || CHANNEL_NOISE.test(text) || !/\p{L}/u.test(text)) return null;
  return capAt(text, ARTIST_MAX);
}

/**
 * Title and artist as the host says them. cleanTitle drops "(Official
 * Video)", feat., "Artist - " and Spotify's " - Remastered"; here also every
 * other bracket, emojis, hashtags and upload words go, and an "Artist - Song"
 * upload by some channel becomes Song by Artist. Titles over 60 characters are
 * cut at a word.
 */
const UNKNOWN_TITLE = /^(?:unknown(?:\s+(?:title|track|song|artist))?|untitled|n\/a|none|null|undefined|icecast\.audio|audio\.mp3|stream(?:\.\w+)?)$/i;

export function speakSong(title: string, author = '', locale: Locale = 'en'): { title: string; artist: string | null } {
  const rawTrim = title.trim();
  if (!rawTrim || UNKNOWN_TITLE.test(rawTrim)) return { title: '', artist: speakArtist(author, locale) };
  let text = cleanTitle(title, author)
    .replace(/[([{【][^)\]}】]*[)\]}】]/g, ' ')
    .replace(/[([{【].*$/, ' ')                    // an unclosed bracket: drop the rest
    .replace(NOISE_WORDS, ' ');
  text = tidy(text, locale);
  let artist = speakArtist(author, locale);
  let parts = text.split(/\s+[-–—:]\s+|\s+\/\/\s+/).map(p => p.trim()).filter(Boolean);
  // "Hell March - Red Alert OST": the tail names the source, not the singer.
  while (parts.length > 1 && SOURCE_PART.test(parts.at(-1)!)) parts.pop();
  if (parts.length === 2) {
    // "Frank Klepacki - Hell March" uploaded by anyone: part one is the artist.
    artist = speakArtist(parts[0], locale) ?? artist;
    parts = [parts[1]!];
  }
  let spoken = parts.join(', ').replace(/^[\s,.\-–—:;]+|[\s,.\-–—:;!?]+$/g, '').trim();
  if (!spoken || !/[\p{L}\p{N}]/u.test(spoken)) spoken = tidy(title, locale).replace(/[\s,.\-–—:;!?]+$/g, '');
  if (!spoken || UNKNOWN_TITLE.test(spoken)) return { title: '', artist };
  return { title: capAt(spoken, TITLE_MAX), artist };
}

/** Server name as said aloud, or null. */
export function speakServer(name: string | undefined, locale: Locale = 'en'): string | null {
  if (!name) return null;
  const text = tidy(name.replace(/[([{【][^)\]}】]*[)\]}】]/g, ' '), locale).replace(/[^\p{L}\p{N}\s'’.,!-]/gu, ' ').replace(/\s+/g, ' ').trim();
  return /\p{L}/u.test(text) ? capAt(text, 32) : null;
}

// ── Turkish numbers ─────────────────────────────────────────

const ONES = ['', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz'];
const TENS = ['', 'on', 'yirmi', 'otuz', 'kırk', 'elli', 'altmış', 'yetmiş', 'seksen', 'doksan'];

function below1000(n: number): string[] {
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), o = n % 10;
  const out: string[] = [];
  if (h > 1) out.push(ONES[h]!);
  if (h) out.push('yüz');
  if (t) out.push(TENS[t]!);
  if (o) out.push(ONES[o]!);
  return out;
}

/**
 * A whole number in Turkish words: 1996 → "bin dokuz yüz doksan altı".
 * Written out because a TTS voice may read "1996" digit by digit, and a word
 * takes a plain suffix without an apostrophe ("doksan altı yılında").
 */
export function trNumber(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'sıfır';
  const words: string[] = [];
  const millions = Math.floor(n / 1_000_000), thousands = Math.floor((n % 1_000_000) / 1000), rest = n % 1000;
  if (millions) words.push(...below1000(millions), 'milyon');
  if (thousands === 1) words.push('bin');
  else if (thousands) words.push(...below1000(thousands), 'bin');
  words.push(...below1000(rest));
  return words.join(' ');
}

/** Turkish ordinal in words: 25 → "yirmi beşinci", 4 → "dördüncü". */
export function trOrdinal(n: number): string {
  const words = trNumber(n).split(' ');
  const last = words.pop()!;
  const base = last === 'dört' ? 'dörd' : last;
  const i = fourWay(lastVowel(base)!);
  words.push(VOWELS.includes(base.at(-1)!) ? `${base}nc${i}` : `${base}${i}nc${i}`);
  return words.join(' ');
}

// ── Turkish suffixes ────────────────────────────────────────

/**
 * Turkish cases the lines use: ablative (-dan), genitive (-ın), accusative
 * (-ı), dative (-a), locative (-da), instrumental (-la, "ile" glued on) and
 * the past copula (-ydı: "Kuzu Kuzu'ydu").
 */
export type TrCase = 'abl' | 'gen' | 'acc' | 'dat' | 'loc' | 'ins' | 'cop';

const VOWELS = 'aeıioöuü';
const BACK = 'aıou';
const VOICELESS = 'fstkçşhp';   // "fıstıkçı şahap": a d after these becomes t

const lastVowel = (sound: string) => [...sound].reverse().find(ch => VOWELS.includes(ch));
const twoWay = (v: string) => (BACK.includes(v) ? 'a' : 'e');
const fourWay = (v: string) => ({ a: 'ı', ı: 'ı', o: 'u', u: 'u', e: 'i', i: 'i', ö: 'ü', ü: 'ü' })[v] ?? 'i';

// Loanwords that take front endings although their last vowel is back.
const FRONT_LOANS: Record<string, string> = {
  dikkat: 'dikket', saat: 'saet', kalp: 'kelp', hayal: 'hayel', hal: 'hel', gol: 'göl', rol: 'röl', alkol: 'alköl',
  kontrol: 'kontröl', petrol: 'petröl', sembol: 'semböl', kabul: 'kabül', meşgul: 'meşgül', istiklal: 'istiklel',
  ihtimal: 'ihtimel', hakikat: 'hakiket', kemal: 'kemel', celal: 'celel', cemal: 'cemel', iqbal: 'ikbel'
};

const TR_LETTERS = /[çğıöşüÇĞİÖŞÜ]/;
const TR_WORDS = /(?:^|\s)(ve|bir|ben|sen|biz|aşk|ask|gel|git|yok|var|beni|seni|bana|sana|gibi|için|icin|kalbim|gönül|gonul|sevda|yar|yarim|bu|şu|ne|olmaz|yeter|gece|gidiyorum|seviyorum|dudu|kuzu|tarkan|sezen|aksu|barış|baris|manço|manco|ajda|pekkan|teoman|duman|mor|ötesi|sertab|gülşen|hadise|kenan|doğulu|mabel|matiz|ezhel|ceza|sagopa|norm|ender)(?=\s|$)/i;

/** True when a phrase reads as Turkish (Turkish letters or common Turkish words / names). */
export const looksTurkish = (phrase: string) => TR_LETTERS.test(phrase) || TR_WORDS.test(phrase.toLocaleLowerCase('tr'));

/**
 * The last word of a name/title spelled the way a Turkish ear hears it, or
 * null when we can't tell. Digits are read as Turkish number words ("Red
 * Alert 2" → "iki"). English-looking words (w, x, th, ee, silent e, final y,
 * ...) are unsure on purpose: the line picker then uses a shape without a suffix.
 */
function sound(text: string, turkish: boolean): string | null {
  const word = text.trim().replace(/[\s.,!?;:'’"…)\]}-]+$/u, '').match(/[\p{L}\p{N}]+$/u)?.[0];
  if (!word) return null;
  const digits = word.match(/\d+$/)?.[0];
  if (digits) return digits.length > 9 ? null : trNumber(Number(digits)).split(' ').pop()!;
  if (turkish || TR_LETTERS.test(word)) {
    const lower = word.toLocaleLowerCase('tr');
    return FRONT_LOANS[lower] ?? lower;
  }
  if (word.length < 2) return null;
  if (word.length <= 4 && word === word.toUpperCase() && !/[AEIOU]/.test(word)) return null;   // "TNT", "DJ": spelled out
  const w = word.toLowerCase();
  if (FRONT_LOANS[w]) return FRONT_LOANS[w];
  if (!/[aeiouy]/.test(w)) return null;
  // "Grinder", "Bender", "Matters": an English -er(s) is heard as "ır(s)".
  if (/[^aeiou]ers?$/.test(w) && !/(w|x|q|th|sh|ph|gh)/.test(w)) return w.replace(/ers?$/, m => (m === 'ers' ? 'ırs' : 'ır'));
  // Any other English plural or -es ("Dragons", "Roses", "Hades") has a vowel before the s we
  // can't know, and a silent b ("Numb", "Bomb") hides the vowel: unsure.
  if (/(?:[^aeiou]|e)s$/.test(w) || /mb$/.test(w)) return null;
  // English spellings a Turkish reading would get wrong. ay/ey/oy only at the
  // end (Day, Money, Boy), so Zeynep, Ayla and Beyza still read Turkish.
  if (/(w|x|q|th|sh|ph|gh|ee|oo|ou|ea|aw|ow|ie|ue|ui|au|ai|oa)/.test(w) || /(ay|ey|oy)$/.test(w)) return null;
  if (/[^aeiou]y$/.test(w)) return null;                                  // Story, Lady
  if (/[aiouy][^aeiouy]e$/.test(w) || /(nce|dge|tch|ble|ple|tle)$/.test(w)) return null;   // Fame, Dance, Fire
  return w.replace(/ch$/, 'ç').replace(/ck$/, 'k').replace(/c$/, 'k');    // March → Març, Rock, 2Pac → Pak
}

/**
 * Turkish ending for a proper name or title, apostrophe included:
 * trSuffix('Tarkan', 'abl') → "Tarkan'dan", ('Kuzu Kuzu', 'acc') → "Kuzu
 * Kuzu'yu", ('Bender', 'gen') → "Bender'ın", ('Hell March', 'acc') → "Hell
 * March'ı", ('Red Alert 2', 'abl') → "Red Alert 2'den". Null when unsure how
 * the last word is pronounced. `context` (title + artist) says whether the
 * words are Turkish; defaults to the text itself.
 */
export function trSuffix(text: string, kind: TrCase, context = text): string | null {
  const base = text.trim().replace(/[\s.,!?;:'’…-]+$/u, '');
  const s = sound(base, looksTurkish(context));
  if (!s) return null;
  const v = lastVowel(s);
  if (!v) return null;
  const endsVowel = VOWELS.includes(s.at(-1)!);
  const hard = !endsVowel && VOICELESS.includes(s.at(-1)!);
  const a = twoWay(v), i = fourWay(v);
  const d = hard ? 't' : 'd';
  const y = endsVowel ? 'y' : '';
  const ending = {
    abl: `${d}${a}n`,
    loc: `${d}${a}`,
    dat: `${y}${a}`,
    acc: `${y}${i}`,
    gen: `${endsVowel ? 'n' : ''}${i}n`,
    ins: `${y}l${a}`,
    cop: `${y}${d}${i}`
  }[kind];
  return `${base}'${ending}`;
}

// "bir dinleyici" is a common noun: plain endings, no apostrophe.
const LISTENER_TR: Record<TrCase | 'nom', string> = {
  nom: 'bir dinleyici', abl: 'bir dinleyiciden', gen: 'bir dinleyicinin', acc: 'bir dinleyiciyi',
  dat: 'bir dinleyiciye', loc: 'bir dinleyicide', ins: 'bir dinleyiciyle', cop: 'bir dinleyiciydi'
};

// ── Line building ───────────────────────────────────────────

interface Song { t: string; a: string | null; ctx: string; name: string | null | undefined; min: number | null }
interface Ctx {
  song: Song | null; prev: Song | null; seed: Song | null;
  server: string | null; count: number; fact: FactLike | null; hour: number | null; year: number;
  weekend: boolean; festive: boolean;
}
type Tpl = (c: Ctx) => string | null | undefined | false | '';

const toSong = (ref: SongRef | undefined, locale: Locale): Song | null => {
  if (!ref?.title) return null;
  const spoken = speakSong(ref.title, ref.author ?? '', locale);
  // A title of only emojis / symbols / a link leaves nothing to say: no "coming in right now: ."
  if (!/[\p{L}\p{N}]/u.test(spoken.title)) return null;
  const artist = ref.artist === undefined ? spoken.artist : ref.artist ? speakArtist(ref.artist, locale) : null;
  const min = ref.minutes !== undefined && ref.minutes >= 1 ? Math.floor(ref.minutes) : null;
  return { t: spoken.title, a: artist, ctx: `${ref.title} ${ref.artist ?? ref.author ?? ''}`, name: ref.name, min };
};

/** Turkish case form of a song title / artist, null when unsure. */
const tT = (s: Song | null, k: TrCase) => (s ? trSuffix(s.t, k, s.ctx) : null);
const tA = (s: Song | null, k: TrCase) => (s?.a ? trSuffix(s.a, k, s.ctx) : null);
/** Turkish requester form; "bir dinleyici" when the name was filtered out. */
const tN = (name: string | null | undefined, k: TrCase | 'nom') =>
  name ? (k === 'nom' ? name : trSuffix(name, k, name)) : LISTENER_TR[k];
const enN = (name: string | null | undefined) => name || 'a listener';
const trNom = (name: string | null | undefined) => name || LISTENER_TR.nom;

/** Uppercase first letter; Turkish-aware (i → İ) only in Turkish lines, so an English "isabel" isn't "İsabel". */
const cap = (text: string, locale: Locale = 'tr') => text.charAt(0).toLocaleUpperCase(locale === 'tr' ? 'tr' : 'en') + text.slice(1);

const by = (s: Song) => (s.a ? `, by ${s.a}` : '');

// Hour of day in Istanbul for Turkish servers.
function istanbulHour(now: Date): number {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', hour: 'numeric', hourCycle: 'h23' }).format(now);
  return Number(h) % 24;
}

const isNight = (h: number | null) => h !== null && (h >= 23 || h < 5);
const isMorning = (h: number | null) => h !== null && h >= 5 && h < 11;
const isDay = (h: number | null) => h !== null && h >= 11 && h < 18;
const isEvening = (h: number | null) => h !== null && h >= 18 && h < 23;

const GREET_EN = (hour: number | null) => {
  if (hour === null) return 'Hey everybody';
  if (hour >= 5 && hour < 11) return 'Good morning';
  if (hour >= 11 && hour < 18) return 'Good afternoon';
  if (hour >= 18 && hour < 23) return 'Good evening';
  return 'Hey night owls';
};

// Lines with an artist (c.song.a / c.prev.a) only come up when the artist is
// confirmed (SongRef.artist); otherwise the host uses the ones without.
const EN: Record<LineKind, Tpl[]> = {
  next: [
    c => c.song && `Up next... coming in right now: ${c.song.t}.`,
    c => c.song && `Here we go... ${c.song.t}${by(c.song)}.`,
    c => c.song && `And now... ${c.song.t}. Turn it up!`,
    c => c.song?.a && `Coming in hot... ${c.song.a}, with ${c.song.t}.`,
    c => c.song && `Keep it locked... this is ${c.song.t}.`,
    c => c.song && `Next up on D J Dikkat... ${c.song.t}.`,
    c => c.song && `No breaks, no waiting... ${c.song.t}, right now.`,
    c => c.song?.a && `Right on time... here's ${c.song.a}, with ${c.song.t}.`,
    c => c.song && `Alright, here's one you'll want to turn up... ${c.song.t}.`,
    c => c.song && `Settle in, this is a good one... ${c.song.t}.`,
    c => c.song && `Okay, let's keep this going... here comes ${c.song.t}.`,
    c => c.song && `You're tuned in to D J Dikkat, and this is ${c.song.t}.`,
    c => c.song && `No talking over this one, I promise... ${c.song.t}.`,
    c => c.song && `Next on the playlist... ${c.song.t}. Enjoy.`,
    c => c.song && `Let's change gears a little... here's ${c.song.t}.`,
    c => c.song && `This next one is a favourite around here... ${c.song.t}.`,
    c => c.song && `Here it comes... ${c.song.t}.`,
    c => c.song && `Volume up, everybody... this is ${c.song.t}.`,
    c => c.song && `Let's roll... ${c.song.t}, right now.`,
    c => c.song && `Fresh off the queue... ${c.song.t}.`,
    c => c.song && `Ready? Here's ${c.song.t}.`,
    c => c.song && `The next one's a good one... ${c.song.t}.`,
    c => c.song && `Coming at you right now... ${c.song.t}.`,
    c => c.song && `And the music keeps on playing... here's ${c.song.t}.`,
    c => c.song && `Let's hear it... ${c.song.t}.`,
    c => c.song && `Stay with me for this one... ${c.song.t}.`,
    c => c.song && `On the air right now... ${c.song.t}.`,
    c => c.song && `Here's a song for you... ${c.song.t}.`,
    c => c.song && `Don't go anywhere... ${c.song.t} is on.`,
    c => c.song && `Let's keep the good times going... ${c.song.t}.`,
    c => c.song?.a && `Here's ${c.song.t}, from ${c.song.a}.`,
    c => c.song?.a && `Now playing on D J Dikkat... ${c.song.a}, and ${c.song.t}.`,
    c => c.song?.a && `One of the greats... ${c.song.a}. This is ${c.song.t}.`,
    c => c.song?.a && `Give it up for ${c.song.a}... here's ${c.song.t}.`,
    c => c.song?.a && `Coming up right now, from ${c.song.a}... ${c.song.t}. Turn it up!`,
    c => c.song?.a && `If you know ${c.song.a}, you know this one... ${c.song.t}.`,
    c => c.song?.a && `Here's some ${c.song.a} for you... ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} is up next... with ${c.song.t}.`,
    c => c.song?.a && `Time for ${c.song.a}... this is ${c.song.t}.`,
    c => c.song?.a && `Let's hear from ${c.song.a}... here's ${c.song.t}.`,
    c => c.song?.a && `Next, a little ${c.song.a}... ${c.song.t}.`,
    c => c.song && `Oh, I've been waiting to spin this one... ${c.song.t}.`,
    c => c.song && `Drop whatever you're doing for a second... ${c.song.t} is up.`,
    c => c.song && `Hands off the skip button... trust me on this one. ${c.song.t}.`,
    c => c.song && `You're gonna smile when this kicks in... ${c.song.t}.`,
    c => c.song && `Let the speakers breathe... here comes ${c.song.t}.`,
    c => c.song && `This one hits different with headphones on... ${c.song.t}.`,
    c => c.song && `No filler here, only good music... ${c.song.t}.`,
    c => c.song && `Just sit back, let it play... ${c.song.t}.`,
    c => c.song && `Alright, turn that dial up a notch... ${c.song.t}.`,
    c => c.song && `A little mood booster coming right up... ${c.song.t}.`,
    c => c.song && `You know the vibe... ${c.song.t}, right now.`,
    c => c.song && `Nothing beats a track like this... ${c.song.t}.`,
    c => c.song && `Let's keep the energy flowing... ${c.song.t}.`,
    c => c.song && `Easy listening, great company... here's ${c.song.t}.`,
    c => c.song?.a && `Nobody does it quite like ${c.song.a}... here's ${c.song.t}.`,
    c => c.song?.a && `Always a good moment for ${c.song.a}... ${c.song.t}.`,
    c => c.song?.a && `Oh yes, ${c.song.a} is in the building... ${c.song.t}!`,
    c => c.song?.a && `Pure gold from ${c.song.a}... this is ${c.song.t}.`,
    c => c.song?.a && `Let's give the floor to ${c.song.a}... ${c.song.t}.`,
    c => c.song?.a && `A classic vibe from ${c.song.a}... here's ${c.song.t}.`,
    c => c.song && isNight(c.hour) && `Late night radio hits different... here's ${c.song.t}.`,
    c => c.song && isNight(c.hour) && `For everyone still awake out there... ${c.song.t}.`,
    c => c.song && isMorning(c.hour) && `Coffee in one hand, music in the other... here's ${c.song.t}.`,
    c => c.song && isEvening(c.hour) && `Winding down the evening right... this is ${c.song.t}.`,
    c => c.song && c.weekend && `Weekend energy is alive... turn up ${c.song.t}!`,
    c => c.song && c.weekend && `No alarms tomorrow... let's enjoy ${c.song.t}.`,
    c => c.song && c.festive && `Warm winter vibes on D J Dikkat... here's ${c.song.t}.`
  ],
  // Whole lines. Most "after" lines are built from two parts instead: an
  // EN_OUT sentence about the song that ended + a "next" line (see lineFor).
  after: [
    c => c.prev && c.song && `That was ${c.prev.t}${by(c.prev)}. Up next... coming in right now: ${c.song.t}.`,
    c => c.prev && c.song && `You just heard ${c.prev.t}. Keep it here... ${c.song.t} is next.`,
    c => c.prev && c.song && `That was ${c.prev.t}... and we keep rolling. Here's ${c.song.t}.`,
    c => c.prev && c.song && `Hope you enjoyed ${c.prev.t}. Now... turn it up for ${c.song.t}!`,
    c => c.prev && c.song && `From ${c.prev.t}... straight into ${c.song.t}. Stay with us.`,
    c => c.prev?.a && c.song && `${c.prev.a}, with ${c.prev.t}. And coming in right now... ${c.song.t}.`,
    c => c.prev && c.prev.name !== undefined && c.song && `That was ${c.prev.t}, ${enN(c.prev.name)}'s pick. And now... ${c.song.t}.`,
    c => c.prev && c.song && `${c.prev.t}, done. No time to breathe... here comes ${c.song.t}!`,
    c => c.prev?.a && c.song?.a && !sameArtist(c.prev.a, c.song.a) && `From ${c.prev.a} to ${c.song.a}... that's how we do it. Here's ${c.song.t}.`,
    c => c.prev && c.song && `${c.prev.t} is done, but we're just getting started... ${c.song.t}, coming in right now.`,
    c => c.prev && c.song && `Two great songs back to back... we just played ${c.prev.t}, and now it's ${c.song.t}.`,
    c => c.prev && c.song?.a && `That was ${c.prev.t}... now from ${c.song.a}, here's ${c.song.t}.`,
    c => c.prev && c.song && `Still humming ${c.prev.t}... and now we're diving straight into ${c.song.t}.`,
    c => c.prev && c.song && `Hard to follow ${c.prev.t}, honestly... let's see what ${c.song.t} can do.`,
    c => c.prev && c.song && `We just wrapped up ${c.prev.t}, and the next one is already knocking... ${c.song.t}.`,
    c => c.prev && c.song && `Smooth handoff from ${c.prev.t} right into ${c.song.t}.`,
    c => c.prev && c.song && `If ${c.prev.t} put you in a good mood, wait till you hear ${c.song.t}.`,
    c => c.prev?.a && c.song?.a && !sameArtist(c.prev.a, c.song.a) && `We just heard ${c.prev.a}, and now ${c.song.a} takes over... ${c.song.t}.`,
    c => c.prev && c.song && `One great track out, another one in... bye to ${c.prev.t}, hello to ${c.song.t}.`,
    c => c.prev && c.song && `That's a wrap on ${c.prev.t}... keep those headphones on for ${c.song.t}.`,
    c => c.prev && c.song && `Leaving ${c.prev.t} behind... let's ride into ${c.song.t}.`,
    c => c.prev && c.song?.a && `After ${c.prev.t}, it's ${c.song.a}'s turn on the mic... ${c.song.t}.`
  ],
  request: [
    c => c.song && c.song.name && `This one goes out to ${c.song.name}... ${c.song.t}!`,
    c => c.song && `A request from ${enN(c.song.name)}... here's ${c.song.t}.`,
    c => c.song && `${cap(enN(c.song.name), 'en')} asked for it, so here it is... ${c.song.t}.`,
    c => c.song && `Coming in right now, requested by ${enN(c.song.name)}: ${c.song.t}.`,
    c => c.song && c.song.name && `Shout-out to ${c.song.name} for this one... ${c.song.t}!`,
    c => c.song && c.song.name && `You asked, we play. ${c.song.name}, this is ${c.song.t}.`,
    c => c.song && `Next, a pick from ${enN(c.song.name)}... ${c.song.t}${by(c.song)}.`,
    c => c.song && `Straight from the request line... ${c.song.t}, for ${enN(c.song.name)}.`,
    c => c.song && `We've got a request here... ${enN(c.song.name)} wants to hear ${c.song.t}. Coming right up.`,
    c => c.song?.name && `${c.song.name}, great choice. Here's ${c.song.t}.`,
    c => c.song && `The request line is open, and ${enN(c.song.name)} just called in... this is ${c.song.t}.`,
    c => c.song?.name && `This one's for ${c.song.name}, and for everyone listening... ${c.song.t}.`,
    c => c.song?.name && `${c.song.name} has good taste... here's ${c.song.t}.`,
    c => c.song?.name && `Somebody asked for this, and that somebody is ${c.song.name}... ${c.song.t}!`,
    c => c.song?.name && c.song.a && `${c.song.name} asked for some ${c.song.a}... and here it is. ${c.song.t}.`,
    c => c.song?.a && `Request from ${enN(c.song.name)}: ${c.song.t}, from ${c.song.a}. Enjoy!`,
    c => c.song?.a && `Big thanks to ${enN(c.song.name)} for this pick... ${c.song.a}, with ${c.song.t}.`,
    c => c.song?.name && `Keep the requests coming, just like ${c.song.name} did... here's ${c.song.t}.`,
    c => c.song?.name && `${c.song.name} picked this one... ${c.song.t}. Good call!`,
    c => c.song && `Here's one from the request list... ${c.song.t}, for ${enN(c.song.name)}.`,
    c => c.song?.name && `${c.song.name}, this one's all yours... ${c.song.t}.`,
    c => c.song?.name && `Hey ${c.song.name}, I've got your song right here... ${c.song.t}!`,
    c => c.song?.name && `Give it up for ${c.song.name} for picking a banger... ${c.song.t}!`,
    c => c.song?.name && `${c.song.name} walked up to the booth and handed me this... ${c.song.t}.`,
    c => c.song?.name && `Okay ${c.song.name}, I see you... great taste. Here's ${c.song.t}.`,
    c => c.song?.name && `Passing the aux cord to ${c.song.name}... ${c.song.t} is on!`,
    c => c.song?.name && `This one has ${c.song.name}'s name all over it... ${c.song.t}.`,
    c => c.song?.name && `${c.song.name} knows what the room needs... here comes ${c.song.t}.`,
    c => c.song?.name && `Special delivery for ${c.song.name}... ${c.song.t}, coming in hot!`,
    c => c.song?.name && `Big respect to ${c.song.name} for queueing this one... ${c.song.t}.`,
    c => c.song?.name && `${c.song.name} just made everybody's day a little better... ${c.song.t}.`,
    c => c.song?.name && c.song.a && `${c.song.name} wanted some ${c.song.a}, and who am I to say no... ${c.song.t}.`,
    c => c.song && `Fresh from the listener queue... ${c.song.t}, thanks to ${enN(c.song.name)}.`,
    c => c.song?.name && `Hands up if you love ${c.song.name}'s taste... this is ${c.song.t}.`,
    c => c.song?.name && `Right off ${c.song.name}'s wishlist... ${c.song.t}.`,
    c => c.song?.name && `You're up, ${c.song.name}... turn it up for ${c.song.t}!`,
    c => c.song && `Another listener pick on the air... ${c.song.t}, courtesy of ${enN(c.song.name)}.`
  ],
  autoplay: [
    c => c.song && `The queue's empty, but the music isn't... here's ${c.song.t}.`,
    c => c.song && c.seed && `Autoplay found something like ${c.seed.t}... here's ${c.song.t}.`,
    c => c.song && `We picked this one for you... ${c.song.t}${by(c.song)}.`,
    c => c.song && c.seed && `If you liked ${c.seed.t}, you'll love this... ${c.song.t}.`,
    c => c.song && `Keeping the vibe going... here's ${c.song.t}.`,
    c => c.song && `No requests in the line... so here's one from us. ${c.song.t}.`,
    c => c.song && `Fresh pick, same vibe... ${c.song.t}.`,
    c => c.song && `Add your own songs any time... meanwhile, here's ${c.song.t}.`,
    c => c.song && `The queue's run dry, so let me pick one for you... ${c.song.t}.`,
    c => c.song && `Nobody's asked for anything, so here's a little something from me... ${c.song.t}.`,
    c => c.song && c.seed && `Since you liked ${c.seed.t}, I think you'll enjoy this one... ${c.song.t}.`,
    c => c.song && c.seed && `Staying in the same mood as ${c.seed.t}... here's ${c.song.t}.`,
    c => c.song && `Let's keep the music going... my pick for you is ${c.song.t}.`,
    c => c.song && `Here's a song I think fits right in... ${c.song.t}.`,
    c => c.song?.a && `Here's some ${c.song.a} for you... ${c.song.t}.`,
    c => c.song?.a && `Autoplay is on, and it found some ${c.song.a}... this is ${c.song.t}.`,
    c => c.song && `Got a song in mind? Add it to the queue. Until then... ${c.song.t}.`,
    c => c.song && `Something new for you... ${c.song.t}. Hope you like it.`,
    c => c.song && `Autoplay picked this one for you... ${c.song.t}.`,
    c => c.song && `Still no requests? No problem... here's ${c.song.t}.`,
    c => c.song && c.seed && `Something in the same spirit as ${c.seed.t}... ${c.song.t}.`,
    c => c.song && `The music doesn't stop just because the queue did... ${c.song.t}.`,
    c => c.song && `I dug through the crates for this one... ${c.song.t}.`,
    c => c.song && c.seed && `Felt like ${c.seed.t} deserved a proper follow-up... here's ${c.song.t}.`,
    c => c.song && `Taking the wheel for a minute... let's try ${c.song.t}.`,
    c => c.song && `Trust the DJ on this one... ${c.song.t}.`,
    c => c.song && `My turn on the aux... coming in with ${c.song.t}.`,
    c => c.song && c.seed && `Matching that ${c.seed.t} energy... here comes ${c.song.t}.`,
    c => c.song && `Queue's wide open, so I'm spinning a favourite... ${c.song.t}.`,
    c => c.song?.a && `Thought the room could use some ${c.song.a} right now... ${c.song.t}.`,
    c => c.song && `Keeping the momentum alive... this is ${c.song.t}.`,
    c => c.song && `Autoplay's on duty... let's see how you like ${c.song.t}.`,
    c => c.song && `Whenever you're ready, drop a request... until then, enjoy ${c.song.t}.`,
    c => c.song && c.seed && `Riding the same wave as ${c.seed.t}... ${c.song.t}.`,
    c => c.song && `Picked this straight for the vibe in here... ${c.song.t}.`
  ],
  greeting: [
    c => `Hey everybody, welcome to D J Dikkat${c.server ? ` on ${c.server}` : ''}! Turn it up... let's go.`,
    c => `You're locked in to D J Dikkat.${c.server ? ` ${c.server},` : ''} let's get this party started!`.replace('. let', '. Let'),
    c => c.server && `Hello, ${c.server}! D J Dikkat is on the air.`,
    () => `Welcome in, everyone... this is D J Dikkat, and the music starts right now.`,
    c => `Good to have you here${c.server ? `, ${c.server}` : ''}! D J Dikkat, live and loud.`,
    c => `It's D J Dikkat time! Grab your headphones${c.server ? `, ${c.server}` : ''}... here we go.`,
    () => `D J Dikkat is on the air... sit back, turn it up, and enjoy the ride.`,
    c => `Hello and welcome to D J Dikkat${c.server ? `, ${c.server}` : ''}! Pull up a chair, the music's about to start.`,
    c => `Hey there${c.server ? `, ${c.server}` : ''}! You've found D J Dikkat... great music, no breaks.`,
    () => `Welcome, welcome! This is D J Dikkat, and I'll be with you all session long.`,
    c => `Good to see you${c.server ? `, ${c.server}` : ''}! D J Dikkat is live. Add your songs, and I'll keep them coming.`,
    () => `D J Dikkat here... the speakers are warm, the playlist is ready. Let's go!`,
    c => c.server && `Hey, ${c.server}! D J Dikkat is on the air... let's make some noise.`,
    () => `And we're live! This is D J Dikkat. Sit back and enjoy the music.`,
    () => `Welcome to the show! I'm D J Dikkat, and you're in for a good one.`,
    c => `${GREET_EN(c.hour)}${c.server ? `, ${c.server}` : ''}! D J Dikkat is live... settle in and let's play some music.`,
    c => `${GREET_EN(c.hour)}, everyone! Good to be back on the mic... this is D J Dikkat.`,
    c => isMorning(c.hour) && `Good morning${c.server ? `, ${c.server}` : ''}! Grab your coffee, D J Dikkat is easing us into the day.`,
    c => isMorning(c.hour) && `Rise and shine! D J Dikkat is on the air to get your morning moving.`,
    c => isDay(c.hour) && `Good afternoon${c.server ? `, ${c.server}` : ''}! Taking a break or getting stuff done, D J Dikkat has the soundtrack.`,
    c => isDay(c.hour) && `Midday check-in on D J Dikkat... hope your day's going smooth.`,
    c => isEvening(c.hour) && `Good evening${c.server ? `, ${c.server}` : ''}! Kick your feet up, D J Dikkat is on the air.`,
    c => isEvening(c.hour) && `Evening vibes are officially on... welcome to D J Dikkat.`,
    c => isNight(c.hour) && `Late night crew, I see you! D J Dikkat is keeping you company through the night.`,
    c => isNight(c.hour) && `Welcome to the midnight session on D J Dikkat... quiet world, good music.`,
    c => c.weekend && `Happy weekend${c.server ? `, ${c.server}` : ''}! D J Dikkat is live... let's make it a great one.`,
    c => c.festive && `Happy holidays${c.server ? `, ${c.server}` : ''}! Cozy winter vibes on D J Dikkat... glad you're here.`,
    c => c.festive && `Season's greetings, everyone! Grab something warm and enjoy the music on D J Dikkat.`,
    c => c.festive && `It's festive season on D J Dikkat! Wishing you all a warm, happy holiday... let's play.`
  ],
  milestone: [
    c => `That's song number ${c.count}! Thanks for keeping D J Dikkat busy.`,
    c => `${c.count} songs and counting... and we're not stopping now.`,
    c => `Look at that... ${c.count} songs on the air! Keep those requests coming.`,
    c => `Song number ${c.count}! You've got great taste, everyone.`,
    c => `We just hit ${c.count} songs. Stay with us, there's more to come.`,
    c => `${c.count} songs in... and the party's still going!`,
    c => `${c.count} songs played already! You're all great listeners.`,
    c => `That's ${c.count} songs on D J Dikkat this session... thanks for sticking around.`,
    c => `Song number ${c.count}, and we're still going strong!`,
    c => `${c.count} songs! If you're still here, you're a real one.`,
    c => `We just passed ${c.count} songs... let's see how far we can go.`,
    c => `Nice, that's ${c.count}! Thanks for the requests, everyone.`,
    c => `Whoa, we just hit ${c.count} songs! You all really know how to keep a session alive.`,
    c => `${c.count} tracks deep... not a single bad vibe so far.`,
    c => `Give yourselves a hand... ${c.count} songs played and the energy is still high!`,
    c => `Can you believe it? Song number ${c.count} already. Time flies with good tunes.`,
    c => `Milestone check: ${c.count} songs on the air! Let's keep this rolling.`,
    c => `That makes ${c.count} songs together today. Appreciate every single one of you.`,
    c => `${c.count} songs in... we're officially in marathon mode now!`,
    c => `Big number ${c.count}! Thanks for keeping D J Dikkat spinning.`
  ],
  trivia: [],   // built by enTrivia / enFacts
  jingle_tag: [
    () => `You're locked in to D J Dikkat.`,
    () => `This is D J Dikkat... don't touch that dial.`,
    () => `D J Dikkat... your requests, your radio.`,
    () => `Stay tuned... D J Dikkat.`,
    () => `D J Dikkat... on the air, all the time.`,
    () => `Turn it up... you're listening to D J Dikkat.`,
    () => `The music never stops... D J Dikkat.`,
    () => `D J Dikkat... great music, every day.`,
    () => `You're listening to D J Dikkat. Good to have you.`,
    () => `D J Dikkat... the radio in your Discord.`,
    () => `More music, less talk... D J Dikkat.`,
    () => `Stay right here... this is D J Dikkat.`,
    () => `D J Dikkat... where the music never stops.`,
    () => `Good company, great tracks... D J Dikkat.`,
    () => `Keeping your voice channel alive... D J Dikkat.`,
    () => `D J Dikkat... all vibes, no commercials.`,
    () => `Right here in your headphones... D J Dikkat.`,
    () => `You pick the songs, we bring the vibe... D J Dikkat.`,
    () => `Twenty-four seven good energy... D J Dikkat.`,
    () => `Stay cozy, stay tuned... D J Dikkat.`,
    () => `D J Dikkat... your soundtrack, your way.`
  ],
  same_artist: [
    c => c.song?.a && `Two in a row from ${c.song.a}! Here's ${c.song.t}.`,
    c => c.song?.a && `We're staying with ${c.song.a}... this is ${c.song.t}.`,
    c => c.song?.a && `More ${c.song.a} coming up... ${c.song.t}.`,
    c => c.song?.a && `Can't get enough of ${c.song.a}? Me neither. Here's ${c.song.t}.`,
    c => c.song?.a && `Another one from ${c.song.a}... ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} again, and why not... ${c.song.t}.`,
    c => c.song?.a && `Back to back ${c.song.a}! Now it's ${c.song.t}.`,
    c => c.song?.a && c.prev && `That was ${c.prev.t}, and we're sticking with ${c.song.a}... here's ${c.song.t}.`,
    c => c.song?.a && `Still with ${c.song.a}... here's ${c.song.t}.`,
    c => c.song?.a && c.prev && `Double ${c.song.a}! After ${c.prev.t}, here's ${c.song.t}.`,
    c => c.song?.a && `Somebody in here is a huge ${c.song.a} fan... and I love it. Here's ${c.song.t}.`,
    c => c.song?.a && `We're on a ${c.song.a} streak! Keeping it going with ${c.song.t}.`,
    c => c.song?.a && `One ${c.song.a} song wasn't enough... so here's ${c.song.t}.`,
    c => c.song?.a && `It's officially ${c.song.a} hour on D J Dikkat... ${c.song.t}!`,
    c => c.song?.a && `Not leaving ${c.song.a} just yet... up next, ${c.song.t}.`,
    c => c.song?.a && `Back for round two with ${c.song.a}... this is ${c.song.t}.`,
    c => c.song?.a && `If it ain't broke, don't fix it... more ${c.song.a}, with ${c.song.t}.`,
    c => c.song?.a && `Two straight from ${c.song.a}... turn up ${c.song.t}!`
  ],
  long_song: [
    c => c.song && `This one's a long one... ${c.song.t}. Grab a drink and enjoy.`,
    c => c.song?.min != null && `Settle in, ${c.song.t} runs over ${c.song.min} minutes.`,
    c => c.song?.min != null && `Get comfortable... ${c.song.t} is a long ride, ${c.song.min} minutes of it.`,
    c => c.song && `Here's ${c.song.t}. It's a long one, so sit back and enjoy.`,
    c => c.song?.min != null && `Long song alert! ${c.song.t}, over ${c.song.min} minutes. Enjoy every one of them.`,
    c => c.song?.min != null && `No need to skip... ${c.song.t} takes its time. ${c.song.min} minutes, here we go.`,
    c => c.song?.min != null && `Grab a snack, this one goes for ${c.song.min} minutes... ${c.song.t}.`,
    c => c.song && `A long one for you... ${c.song.t}${by(c.song)}.`,
    c => c.song?.min != null && `Take a deep breath... ${c.song.t} is coming, and it's ${c.song.min} minutes long.`,
    c => c.song?.min != null && `${c.song.t}... over ${c.song.min} minutes of music. Let's go.`,
    c => c.song && `Time to lean back and get lost in this one... ${c.song.t}.`,
    c => c.song?.min != null && `No rush at all... ${c.song.t} gives us ${c.song.min} whole minutes to vibe.`,
    c => c.song && `This is a proper journey of a track... ${c.song.t}. Don't touch that skip button.`,
    c => c.song?.min != null && `We're settling in for ${c.song.min} minutes with ${c.song.t}... enjoy the ride.`,
    c => c.song && `Pour yourself a drink, we're here for a while... ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} really took their time on this masterpiece... ${c.song.t}.`,
    c => c.song && `Big track coming up... ${c.song.t}. Worth every second.`,
    c => c.song?.min != null && `${c.song.min} minutes of pure atmosphere... here's ${c.song.t}.`
  ]
};

// About the song that just ended; an "after" line puts a "next" line behind one of these.
const EN_OUT: Tpl[] = [
  c => c.prev && `That was ${c.prev.t}.`,
  c => c.prev && `You just heard ${c.prev.t}.`,
  c => c.prev && `${c.prev.t}... what a song.`,
  c => c.prev && `That was ${c.prev.t}... great track.`,
  c => c.prev && `Beautiful. That was ${c.prev.t}.`,
  c => c.prev && `That one never gets old... ${c.prev.t}.`,
  c => c.prev && `Love that one. ${c.prev.t}, everybody.`,
  c => c.prev && `${c.prev.t}, done and dusted.`,
  c => c.prev && `Hope you enjoyed ${c.prev.t}.`,
  c => c.prev && `Hope that one put you in a good mood... that was ${c.prev.t}.`,
  c => c.prev && `And that was ${c.prev.t}.`,
  c => c.prev && `What a tune... ${c.prev.t}.`,
  c => c.prev && `Nice. That was ${c.prev.t}.`,
  c => c.prev && `There it is... ${c.prev.t}.`,
  c => c.prev && `That was ${c.prev.t}, and you're still with us... good.`,
  c => c.prev && `So good. ${c.prev.t}, right there.`,
  c => c.prev?.a && `That was ${c.prev.t}, from ${c.prev.a}.`,
  c => c.prev?.a && `${c.prev.a} with ${c.prev.t}... what a classic.`,
  c => c.prev?.a && `We just heard ${c.prev.a}, with ${c.prev.t}.`,
  c => c.prev?.a && `That was ${c.prev.a}... ${c.prev.t}.`,
  c => c.prev?.a && `Big thanks to ${c.prev.a} for that one... ${c.prev.t}.`,
  c => c.prev?.a && `${c.prev.t}, by ${c.prev.a}. Love it.`,
  c => c.prev && c.prev.name !== undefined && `That was ${c.prev.t}, ${enN(c.prev.name)}'s pick.`,
  c => c.prev?.name && `Thanks to ${c.prev.name} for that one... ${c.prev.t}.`,
  c => c.prev && `Man, ${c.prev.t} always hits the spot.`,
  c => c.prev && `Still vibing to ${c.prev.t}... what a ride.`,
  c => c.prev && `That chorus on ${c.prev.t} is going to be stuck in my head all day.`,
  c => c.prev && `Chef's kiss on that one... ${c.prev.t}.`,
  c => c.prev && `You can't beat ${c.prev.t}. Simply can't.`,
  c => c.prev && `Ooh, ${c.prev.t} went by way too fast.`,
  c => c.prev && `That was ${c.prev.t}... absolute mood.`,
  c => c.prev && `Respect to whoever added ${c.prev.t}.`,
  c => c.prev?.a && `${c.prev.a} never misses... that was ${c.prev.t}.`,
  c => c.prev?.a && `Huge sound from ${c.prev.a} with ${c.prev.t}.`,
  c => c.prev?.name && `${c.prev.name} really nailed the vibe with ${c.prev.t}.`,
  c => c.prev && `Alright, taking a breath after ${c.prev.t}.`,
  c => c.prev && `That was ${c.prev.t}... hope you sang along.`,
  c => c.prev && `Nothing but good energy on ${c.prev.t}.`
];

// Short tails that hand over to the song after a greeting / milestone line.
const EN_TAIL: Record<'greeting' | 'milestone', Tpl[]> = {
  greeting: [
    c => c.song && `First up... ${c.song.t}.`,
    c => c.song && `Kicking things off... ${c.song.t}.`,
    c => c.song && `And we start with ${c.song.t}.`,
    c => c.song && `Let's start things off with ${c.song.t}.`,
    c => c.song && `Our first song... ${c.song.t}.`,
    c => c.song?.a && `Opening the show with ${c.song.a}... ${c.song.t}.`,
    c => c.song?.a && `And the first song is ${c.song.t}, from ${c.song.a}.`,
    c => c.song && `Let's set the mood with ${c.song.t}.`,
    c => c.song && `Starting strong... here's ${c.song.t}!`,
    c => c.song && `Easing in with ${c.song.t}.`,
    c => c.song && `First track on deck... ${c.song.t}. Enjoy!`
  ],
  milestone: [
    c => c.song && `Here's ${c.song.t}.`,
    c => c.song && `Coming in right now: ${c.song.t}.`,
    c => c.song && `And now... ${c.song.t}.`,
    c => c.song && `Let's keep going with ${c.song.t}.`,
    c => c.song && `Next up... ${c.song.t}.`,
    c => c.song && `Here comes ${c.song.t}${by(c.song)}.`,
    c => c.song && `Celebrating with ${c.song.t}!`,
    c => c.song && `Turning it up for ${c.song.t}.`,
    c => c.song && `Rolling right into ${c.song.t}.`,
    c => c.song && `Let's hear ${c.song.t}!`
  ]
};

const GREET_TR = (hour: number | null) => {
  if (hour === null) return 'Merhabalar';
  if (hour >= 5 && hour < 11) return 'Günaydın';
  if (hour >= 11 && hour < 18) return 'İyi günler';
  if (hour >= 18 && hour < 23) return 'İyi akşamlar';
  return 'Gece kuşlarına selam';
};

// Written in Turkish, not translated. Names and titles mostly sit where they
// need no ending: "X imzalı", "X ile", "X için", "X şarkısını" (the ending
// goes on "şarkı", never on the name), "X idi". The few lines with an ending
// on a name go through tT / tA / tN, which skip the line when unsure.
const TR: Record<LineKind, Tpl[]> = {
  next: [
    c => c.song && `Şimdi sırada... ${c.song.t} var. Sesi açın!`,
    c => c.song && `Ve şimdi... ${c.song.t} geliyor!`,
    c => c.song && `Sıradaki parçamız... ${c.song.t}. Keyfini çıkarın!`,
    c => { const a = tA(c.song, 'abl'); return a && `Hemen geçiyoruz... ${a} ${c.song!.t}!`; },
    c => c.song?.a && `Şimdi ${c.song.a}... ${c.song.t} ile karşınızda!`,
    c => c.song && `Durmak yok, devam ediyoruz... karşınızda ${c.song.t}!`,
    c => c.song && `Sesi biraz açın... çünkü sırada ${c.song.t} var!`,
    c => c.song && `Dicey Dikkat'te sıradaki şarkı... ${c.song.t}.`,
    c => c.song?.a && `Sırada ${c.song.a} var... ${c.song.t}. Eşlik edin!`,
    c => c.song && `Sıradaki şarkı geliyor... ${c.song.t}.`,
    c => c.song && `Hiç ara vermeden devam... ${c.song.t}!`,
    c => c.song && `Sesi biraz yükseltin, çünkü şimdi ${c.song.t} çalıyor.`,
    c => c.song && `Kulaklar bizde... ${c.song.t} başlıyor!`,
    c => c.song && `Hadi bakalım, sıra ${c.song.t} şarkısında.`,
    c => c.song && `Şimdi biraz ${c.song.t} dinleyelim.`,
    c => c.song && `Yerinizden kalkmayın... ${c.song.t} geliyor.`,
    c => c.song && `Ve müzik devam ediyor... ${c.song.t}.`,
    c => c.song && `Dicey Dikkat'te şimdi ${c.song.t} çalıyor.`,
    c => c.song && `Bizden ayrılmayın... sırada ${c.song.t} var.`,
    c => c.song && `Sözü fazla uzatmıyorum... ${c.song.t}!`,
    c => c.song && `Şimdi çok güzel bir parça geliyor... ${c.song.t}.`,
    c => c.song && `Keyfiniz yerinde olsun... ${c.song.t} başlıyor.`,
    c => c.song && `İşte geliyor... ${c.song.t}!`,
    c => c.song && `Hazır mısınız? ${c.song.t} geliyor!`,
    c => c.song && `Bir sonraki durağımız... ${c.song.t}.`,
    c => c.song && `Yayın kaldığı yerden devam ediyor... şimdi ${c.song.t}.`,
    c => c.song && `Güzel bir şarkıyla devam edelim... ${c.song.t}.`,
    c => c.song && `Listede sıradaki parça... ${c.song.t}.`,
    c => c.song && `Biraz daha müzik, biraz daha keyif... ${c.song.t}.`,
    c => c.song && `Hemen başlıyoruz... ${c.song.t}.`,
    c => c.song?.a && `Şimdi ${c.song.a} imzalı ${c.song.t} geliyor!`,
    c => c.song?.a && `${c.song.a} yorumuyla... ${c.song.t}.`,
    c => c.song?.a && `Sırada ${c.song.a} var... hem de ${c.song.t} ile.`,
    c => c.song?.a && `Biraz ${c.song.a} dinleyelim mi? İşte ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} hayranları buraya! Şimdi ${c.song.t}.`,
    c => c.song?.a && `Şimdi sahne ${c.song.a} için... ${c.song.t}!`,
    c => c.song?.a && `Karşınızda ${c.song.a}... ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} ile devam ediyoruz... ${c.song.t}.`,
    c => c.song?.a && `Kaçırmayın, ${c.song.a} imzalı ${c.song.t} başlıyor.`,
    c => { const a = tA(c.song, 'gen'); return a && `Şimdi ${a} güzel şarkılarından biri... ${c.song!.t}.`; },
    c => { const a = tA(c.song, 'abl'); return a && `Sıradaki şarkı ${a} geliyor... ${c.song!.t}!`; },
    c => c.song && `İşte beklediğimiz an... ${c.song.t} şimdi yayında!`,
    c => c.song && `Bunu sakın geçmeyin, pişman olursunuz... ${c.song.t}.`,
    c => c.song && `Kulaklığı takanlar çok şanslı... ${c.song.t} geliyor.`,
    c => c.song && `Şöyle arkamıza yaslanalım... ${c.song.t} başlıyor.`,
    c => c.song && `Modunuzu anında yükseltecek bir parça... ${c.song.t}!`,
    c => c.song && `Bazen tek gereken iyi bir şarkıdır... işte ${c.song.t}.`,
    c => c.song && `Ruhunuza iyi gelecek bir parça... ${c.song.t}.`,
    c => c.song && `Enerjiyi hiç düşürmüyoruz... ${c.song.t} geliyor!`,
    c => c.song && `Gülümseten şarkılar kuşağında şimdi ${c.song.t} var.`,
    c => c.song && `Lafı hiç uzatmadan müziğe geçelim... ${c.song.t}.`,
    c => c.song && `Bu parça ortama çok yakışacak... ${c.song.t}.`,
    c => c.song && `Sesi bir tık daha açalım mı? ${c.song.t} başlıyor!`,
    c => c.song && `Sıradaki şarkı tam keyiflik... ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} dedin mi akan sular durur... ${c.song.t} geliyor!`,
    c => c.song?.a && `${c.song.a} her zaman iyi gelir... şimdi ${c.song.t}.`,
    c => c.song?.a && `Sahneyi ${c.song.a} devralıyor... ${c.song.t}!`,
    c => c.song?.a && `Efsane isim ${c.song.a}... bu kez ${c.song.t} ile.`,
    c => c.song?.a && `İyi ki varsın ${c.song.a}... şimdi ${c.song.t} dinliyoruz.`,
    c => c.song && isNight(c.hour) && `Gece yayınında bu şarkı bir başka gider... ${c.song.t}.`,
    c => c.song && isNight(c.hour) && `Hâlâ uyanık olan herkese gelsin... ${c.song.t}.`,
    c => c.song && isMorning(c.hour) && `Sabah kahvenize eşlik edecek bir parça... ${c.song.t}.`,
    c => c.song && isEvening(c.hour) && `Akşamın yorgunluğunu atalım... ${c.song.t} geliyor.`,
    c => c.song && c.weekend && `Hafta sonu keyfi başlasın... ${c.song.t}!`,
    c => c.song && c.weekend && `Yarın alarm yok, keyfine bak... ${c.song.t}.`,
    c => c.song && c.festive && `Sıcacık kış havasında sıradaki parçamız... ${c.song.t}.`
  ],
  // Whole lines. Most "after" lines are two parts: a TR_OUT sentence + a "next" line (see lineFor).
  after: [
    c => { const a = tA(c.prev, 'abl'), p = tT(c.prev, 'cop'); return a && p && c.song && `${a} ${p}... Şimdi sırada ${c.song.t} var. Sesi açın, devam ediyoruz!`; },
    c => c.prev && c.song && `Az önce dinlediğiniz parça: ${c.prev.t}. Ve şimdi... ${c.song.t}!`,
    c => c.prev && c.song && `Evet, ${c.prev.t} bitti... ama durmak yok! Şimdi ${c.song.t}.`,
    c => { const p = tT(c.prev, 'gen'); return p && c.song && `${p} ardından... sıra geldi ${c.song.t} parçasına!`; },
    c => { const p = tT(c.prev, 'cop'); return p && c.song && `Buraya kadar ${p}... Şimdi sesi açın, sırada ${c.song.t} var!`; },
    c => { const p = tT(c.prev, 'acc'); return p && c.song && `${p} dinlediniz... Hemen ardından, ${c.song.t} geliyor!`; },
    c => {
      if (!c.prev || c.prev.name === undefined || !c.song) return null;
      const n = tN(c.prev.name, 'gen');
      return n && `${c.prev.t}, ${n} isteğiydi. Ve şimdi... ${c.song.t} geliyor!`;
    },
    c => c.prev && c.song && `${c.prev.t} ile ısındık... şimdi sırada ${c.song.t} var. Bizden ayrılmayın!`,
    c => c.prev && c.song && `${c.prev.t} bitti, sıra geldi ${c.song.t} şarkısına!`,
    c => c.prev && c.song && `Bir şarkı bitti, bir şarkı başlıyor... ${c.prev.t} gitti, ${c.song.t} geldi!`,
    c => c.prev && c.song && `${c.prev.t} çaldı, şimdi de ${c.song.t} çalıyor. Bizden ayrılmayın!`,
    c => c.prev?.a && c.song?.a && !sameArtist(c.prev.a, c.song.a) && `${c.prev.a} ile ${c.prev.t} bitti... şimdi ${c.song.a} ile ${c.song.t} başlıyor.`
  ],
  request: [
    c => { const n = tN(c.song?.name, 'gen'); return c.song && n && `${cap(n)} isteği geliyor... ${c.song.t}!`; },
    c => { const n = tN(c.song?.name, 'gen'); return c.song && n && `Şimdi ${c.song.t}... ${n} seçimi. Sesi açın!`; },
    c => c.song && `İstek parçamız geldi... ${tN(c.song.name, 'nom')} istedi, biz çalıyoruz: ${c.song.t}!`,
    c => c.song && `Şimdi bir istek... gönderen ${tN(c.song.name, 'nom')}. Sırada ${c.song.t} var!`,
    c => c.song?.name && `${c.song.name}, bu şarkı senin için... ${c.song.t} geliyor!`,
    c => { const n = tN(c.song?.name, 'abl'); return c.song && n && `Bu istek ${n} geldi... ${c.song.t}, hepinize gelsin!`; },
    c => { const n = c.song?.name && trSuffix(c.song.name, 'dat'); return c.song && n && `${n} selamlar... İstediğin ${c.song.t} şimdi yayında!`; },
    c => c.song && `İstekleriniz bizim için emir... ${c.song.t}, ${tN(c.song.name, 'nom')} istedi!`,
    c => c.song && `İstek hattımız açık! ${cap(trNom(c.song.name))} ${c.song.t} şarkısını istedi.`,
    c => c.song?.name && `${c.song.name}, bu şarkı tam senin tarzın... ${c.song.t}!`,
    c => c.song?.name && `${c.song.name}, isteğin geldi... ${c.song.t} şimdi yayında!`,
    c => c.song && `${cap(trNom(c.song.name))} güzel bir seçim yapmış... ${c.song.t}.`,
    c => c.song?.name && `${c.song.name} için çalıyoruz... ${c.song.t}!`,
    c => c.song?.name && `Sevgili ${c.song.name}, istediğin şarkı geldi... ${c.song.t}.`,
    c => c.song?.name && `${c.song.name}, zevkine sağlık! ${c.song.t} geliyor.`,
    c => c.song?.name && `Teşekkürler ${c.song.name}, harika bir seçim... ${c.song.t}.`,
    c => c.song?.a && `${cap(trNom(c.song.name))} biraz ${c.song.a} dinlemek istedi... işte ${c.song.t}!`,
    c => { const n = tN(c.song?.name, 'gen'); return c.song?.a && n && `${cap(n)} isteği: ${c.song.a} imzalı ${c.song.t}.`; },
    c => c.song && `İstek listesinden geliyor... ${c.song.t}. İsteyen ${tN(c.song.name, 'nom')}, çalan Dicey Dikkat!`,
    c => c.song?.name && `${c.song.name}, sen istedin, biz çaldık... ${c.song.t}!`,
    c => c.song?.name && `${c.song.name} yine zevkini konuşturmuş... ${c.song.t} geliyor!`,
    c => c.song?.name && `Helal olsun ${c.song.name}, tam yerinden bir seçim... ${c.song.t}.`,
    c => c.song?.name && `Mikrofonu ${c.song.name} devraldı desek yeri... işte ${c.song.t}!`,
    c => c.song?.name && `${c.song.name} bu odanın havasını iyi biliyor... ${c.song.t}.`,
    c => c.song?.name && `Özel istek ${c.song.name} tarafından geldi... ${c.song.t}, keyifle dinleyin.`,
    c => c.song?.name && `${c.song.name} ne dinleyeceğini gerçekten biliyor... ${c.song.t}!`,
    c => c.song?.name && `Bu güzel şarkı için alkışlar ${c.song.name} için... ${c.song.t}.`,
    c => c.song?.name && `Sıradaki bomba ${c.song.name} tarafından bırakıldı... ${c.song.t}!`,
    c => c.song?.name && `${c.song.name} dedi ki bunu açın... biz de açtık! ${c.song.t}.`,
    c => c.song?.name && c.song.a && `${c.song.name} biraz ${c.song.a} olsun dedi, hemen geldi... ${c.song.t}!`,
    c => c.song && `Dinleyici listesinden sıcacık bir istek... ${c.song.t}, isteyen ${trNom(c.song.name)}.`,
    c => c.song?.name && `${c.song.name} günümüzü güzelleştirdi... işte ${c.song.t}.`,
    c => c.song?.name && `İstek sırası sende ${c.song.name}... sesi aç, ${c.song.t} başlıyor!`
  ],
  autoplay: [
    c => c.song && `Kuyruk bitti ama müzik bitmez! Sırada ${c.song.t} var.`,
    c => c.song && `Sizin için seçtik... ${c.song.t} geliyor.`,
    c => c.song && c.seed && `${c.seed.t} sevenlere gelsin... ${c.song.t}!`,
    c => { const s = tT(c.seed, 'acc'); return s && c.song && `${s} beğendiyseniz, bunu da seveceksiniz... ${c.song.t}!`; },
    c => c.song && `Bu da bizden... ${c.song.t}. İsterseniz kuyruğa şarkı ekleyin, hemen çalalım!`,
    c => c.song && `Liste bitti, Dicey Dikkat devam ediyor... Şimdi ${c.song.t}!`,
    c => c.song && `Kuyrukta şarkı kalmadı ama merak etmeyin... ${c.song.t} geliyor.`,
    c => { const s = tT(c.seed, 'dat'); return s && c.song && `${s} benzer bir şey seçtik... ${c.song.t}. Keyfini çıkarın!`; },
    c => c.song && `Kimse şarkı eklemedi ama sorun yok... ${c.song.t} geliyor.`,
    c => c.song && `Kuyruk boş kalınca seçimi biz yapıyoruz... ${c.song.t}.`,
    c => c.song && `Otomatik çalma devrede... sırada ${c.song.t} var.`,
    c => c.song && c.seed && `${c.seed.t} havasından çıkmayalım... ${c.song.t}.`,
    c => c.song && c.seed && `${c.seed.t} çaldıktan sonra bunu da seveceğinizi düşündük... ${c.song.t}.`,
    c => c.song && `Aklınızda bir şarkı varsa kuyruğa ekleyin... o zamana kadar ${c.song.t}.`,
    c => c.song && `Müzik susmasın diye bizden bir seçim... ${c.song.t}.`,
    c => c.song && `Benzer bir şarkı bulduk... ${c.song.t}. Umarım beğenirsiniz.`,
    c => c.song?.a && `Bizden size biraz ${c.song.a}... ${c.song.t}.`,
    c => c.song?.a && `Otomatik çalma bu sefer ${c.song.a} imzalı bir şarkı buldu... ${c.song.t}.`,
    c => c.song && `Sessizlik olmaz, müzik devam! ${c.song.t}.`,
    c => c.song && `Sıra boş ama Dicey Dikkat boş durmaz... ${c.song.t}.`,
    c => c.song && `Arşivden güzel bir şey çıkardım... ${c.song.t}.`,
    c => c.song && c.seed && `${c.seed.t} sonrası bu parça cuk oturur dedim... ${c.song.t}!`,
    c => c.song && `Direksiyona biraz ben geçeyim... ${c.song.t} geliyor.`,
    c => c.song && `Bana güvenin, bunu seveceksiniz... ${c.song.t}.`,
    c => c.song && `Bu sefer seçimi bana bıraktınız... ${c.song.t} ile devam.`,
    c => c.song && c.seed && `${c.seed.t} enerjisini koruyoruz... karşınızda ${c.song.t}.`,
    c => c.song?.a && `Şu an ortama biraz ${c.song.a} yakışır diye düşündüm... ${c.song.t}.`,
    c => c.song && `Ritim hiç düşmesin... benden size ${c.song.t}.`,
    c => c.song && `İstediğiniz an şarkı ekleyin, o zamana kadar keyif bizden... ${c.song.t}.`,
    c => c.song && `Otomatik çalma güzel bir sürpriz yaptı... ${c.song.t}!`,
    c => c.song && `Havanıza uygun bir parça seçtim... buyurun, ${c.song.t}.`
  ],
  greeting: [
    c => `${GREET_TR(c.hour)}${c.server ? `, ${c.server}` : ''}! Dicey Dikkat yayında... Sesi açın, başlıyoruz!`,
    c => `${GREET_TR(c.hour)}, sevgili dinleyiciler! Burası Dicey Dikkat.`,
    c => `Dicey Dikkat'e hoş geldiniz! ${GREET_TR(c.hour)}${c.server ? `, ${c.server}` : ''}... Müzik başlıyor.`,
    c => `${GREET_TR(c.hour)}! Müzik bizden, keyif sizden... Dicey Dikkat yayında.`,
    c => c.server && `${c.server} sunucusundaki herkese selam! ${GREET_TR(c.hour)}, Dicey Dikkat başlıyor.`,
    c => `${GREET_TR(c.hour)}! Dicey Dikkat ile müzik dolu bir yayına hazır mısınız?`,
    c => isNight(c.hour) && `Gece kuşları, buradayız! Dicey Dikkat bu saatte de yayında.`,
    c => isMorning(c.hour) && `Günaydın! Kahveler hazırsa... Dicey Dikkat ile güne başlıyoruz.`,
    c => `${GREET_TR(c.hour)}! Ben Dicey Dikkat, bugün müziğiniz benden.`,
    c => `${GREET_TR(c.hour)}${c.server ? `, ${c.server}` : ''}! Hoş geldiniz, yayınımız başlıyor.`,
    () => `Selam millet! Dicey Dikkat yayında, kulaklar hazır mı?`,
    c => `${GREET_TR(c.hour)}! Şarkıları siz ekleyin, gerisini bana bırakın... Dicey Dikkat yayında.`,
    () => `Hoş geldiniz! Arkanıza yaslanın, müziği açıyorum.`,
    c => c.server && `${c.server} ailesine selamlar! Dicey Dikkat yayında.`,
    c => isEvening(c.hour) && `İyi akşamlar! Akşamın keyfi Dicey Dikkat ile çıkar.`,
    c => isDay(c.hour) && `İyi günler! Günün ortasında biraz müzik iyi gelir... Dicey Dikkat yayında.`,
    c => isNight(c.hour) && `Uykusuzlar kulübüne hoş geldiniz! Dicey Dikkat gece de yayında.`,
    c => isMorning(c.hour) && `Günaydın! Güne güzel bir şarkıyla başlamaya ne dersiniz?`,
    c => isNight(c.hour) && `Gece yarısı yayınına hoş geldiniz... şehir uyurken Dicey Dikkat sizinle.`,
    c => isNight(c.hour) && `Gece kuşlarına selamlar${c.server ? `, ${c.server}` : ''}! Sabaha kadar müzik bizden.`,
    c => isEvening(c.hour) && `İyi akşamlar${c.server ? `, ${c.server}` : ''}! Günün yorgunluğunu birlikte atalım.`,
    c => isDay(c.hour) && `İyi günler! İş güç arasında biraz nefes almak için doğru yerdesiniz.`,
    c => c.weekend && `Mutlu hafta sonları${c.server ? `, ${c.server}` : ''}! Dicey Dikkat yayında, keyifler yerinde olsun.`,
    c => c.weekend && `Hafta sonu geldi, müzik sesini açma vakti! Dicey Dikkat yayında.`,
    c => c.festive && `Mutlu yıllar, keyifli kışlar${c.server ? `, ${c.server}` : ''}! Sıcacık yılbaşı havasında Dicey Dikkat yayında.`,
    c => c.festive && `Yılbaşı sezonu başladı! Çayınızı kahvenizi alın, Dicey Dikkat ile keyfe başlayalım.`,
    c => c.festive && `Herkese sıcacık, neşeli bir tatil sezonu diliyoruz... Dicey Dikkat yayında!`
  ],
  milestone: [
    c => `Tam ${trNumber(c.count)} şarkı oldu! Siz istedikçe biz çalıyoruz.`,
    c => `${cap(trNumber(c.count))} şarkıyı geride bıraktık... ama daha bitmedi!`,
    c => `${cap(trOrdinal(c.count))} şarkıya geldik... Bizden ayrılmayın!`,
    c => `Saydık, tam ${trNumber(c.count)} şarkı! Dicey Dikkat'te kalın.`,
    c => `Bu yayının ${trOrdinal(c.count)} şarkısı... Sesi açın!`,
    c => `${cap(trNumber(c.count))} şarkı ve hâlâ buradayız! Devam ediyoruz.`,
    c => `${cap(trNumber(c.count))} şarkı oldu bile! Zaman nasıl da geçiyor.`,
    c => `Tam ${trNumber(c.count)} şarkı çaldık... siz istedikçe devam!`,
    c => `Bu yayında ${trNumber(c.count)} şarkıyı geride bıraktık. Teşekkürler!`,
    c => `${cap(trNumber(c.count))} şarkı! Hâlâ buradaysanız, en sadık dinleyicimiz sizsiniz.`,
    c => `${cap(trNumber(c.count))} şarkı ve saymaya devam ediyoruz!`,
    c => `${cap(trOrdinal(c.count))} şarkıya ulaştık! İstekleriniz için teşekkürler.`,
    c => `Vay be, tam ${trNumber(c.count)} şarkı olmuş! Ortam hiç soğumuyor.`,
    c => `${cap(trNumber(c.count))} şarkı devirdik... bugün harika gidiyoruz!`,
    c => `Kendinize bir alkış... tam ${trNumber(c.count)} şarkıdır buradayız.`,
    c => `İnanabiliyor musunuz? Şimdiden ${trOrdinal(c.count)} şarkıdayız!`,
    c => `Tam ${trNumber(c.count)} parça... iyi müzikle zaman su gibi akıyor.`,
    c => `${cap(trNumber(c.count))} şarkı oldu, maraton devam ediyor!`
  ],
  trivia: [],   // built by trTrivia / trFacts
  jingle_tag: [
    () => `Dicey Dikkat'te kalın.`,
    () => `Burası Dicey Dikkat... Frekansı bozmayın!`,
    () => `Dicey Dikkat... Sizin radyonuz.`,
    () => `Sesi açın... Dicey Dikkat yayında!`,
    () => `Dicey Dikkat... İstek sizden, müzik bizden.`,
    () => `Ayrılmayın, Dicey Dikkat'tesiniz.`,
    () => `Dicey Dikkat... Müzik hiç durmasın.`,
    () => `Dicey Dikkat... Discord'un radyosu.`,
    () => `Burası Dicey Dikkat, iyi ki buradasınız.`,
    () => `Dicey Dikkat... Her gün güzel müzik.`,
    () => `Az laf, çok müzik... Dicey Dikkat.`,
    () => `Dicey Dikkat dinliyorsunuz.`,
    () => `Dicey Dikkat... Müzik burada hiç bitmez.`,
    () => `İyi sohbet, güzel müzik... Dicey Dikkat.`,
    () => `Ses kanalının en iyi arkadaşı... Dicey Dikkat.`,
    () => `Reklam yok, kesinti yok... sadece Dicey Dikkat.`,
    () => `Kulaklığınızda hep güzel enerji... Dicey Dikkat.`,
    () => `Şarkı sizden, keyif bizden... Dicey Dikkat.`,
    () => `Yirmi dört saat iyi müzik... Dicey Dikkat.`
  ],
  same_artist: [
    c => c.song?.a && `${c.song.a} ile devam! Arka arkaya ikinci şarkı... ${c.song.t}.`,
    c => c.song?.a && `Bir şarkı daha ${c.song.a} imzalı... ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} bizi bırakmıyor... şimdi ${c.song.t}.`,
    c => { const a = tA(c.song, 'dat'); return a && `${a} doyamadık, değil mi? Şimdi ${c.song!.t}.`; },
    c => c.song?.a && `Yine ${c.song.a}! Bu sefer ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} rüzgârı esmeye devam ediyor... ${c.song.t}.`,
    c => c.song?.a && `Aynı sanatçıyla devam ediyoruz... ${c.song.a}, ${c.song.t}.`,
    c => c.song?.a && c.prev && `${c.prev.t} bitti ama ${c.song.a} bitmedi... şimdi ${c.song.t}.`,
    c => c.song?.a && `Arka arkaya ${c.song.a}! Sırada ${c.song.t} var.`,
    c => c.song?.a && `${c.song.a} sevenler bugün şanslı... şimdi ${c.song.t}.`,
    c => c.song?.a && `Belli ki burada sıkı bir ${c.song.a} hayranı var... ${c.song.t} geliyor!`,
    c => c.song?.a && `${c.song.a} serisine bağladık... sırada ${c.song.t} var.`,
    c => c.song?.a && `Tek şarkı yetmedi, ${c.song.a} ile devam... ${c.song.t}!`,
    c => c.song?.a && `Dicey Dikkat'te ${c.song.a} saati ilan ediyoruz... ${c.song.t}.`,
    c => c.song?.a && `${c.song.a} keyfi yarım kalmasın... şimdi ${c.song.t}.`,
    c => c.song?.a && `İkinci turda yine ${c.song.a}... ${c.song.t} başlıyor!`
  ],
  long_song: [
    c => c.song && `Bu şarkı biraz uzun... ${c.song.t}. Çayınızı alın, keyfinize bakın.`,
    c => c.song?.min != null && `${c.song.t} ${trNumber(c.song.min)} dakikadan uzun sürüyor... arkanıza yaslanın.`,
    c => c.song?.min != null && `Uzun bir yolculuğa hazır olun... ${c.song.t}, ${trNumber(c.song.min)} dakikayı aşan bir şarkı.`,
    c => c.song && `Acele yok, bu şarkı zamanını alıyor... ${c.song.t}.`,
    c => c.song && `Kahvenizi tazeleyin, ${c.song.t} uzun bir parça.`,
    c => c.song && `Sakın geçmeyin, sonuna kadar dinlemeye değer... ${c.song.t}.`,
    c => c.song && `Uzun soluklu bir parça geliyor... ${c.song.t}. Keyfini çıkarın.`,
    c => c.song?.min != null && `Şimdi uzun bir şarkı... ${c.song.t}, ${trNumber(c.song.min)} dakikadan fazla. İyi dinlemeler!`,
    c => c.song && `Rahatça yerleşin, ${c.song.t} kısa sürmeyecek.`,
    c => c.song?.a && `${c.song.a} imzalı uzun bir parça... ${c.song.t}. Arkanıza yaslanın.`,
    c => c.song && `Şimdi kendimizi müziğe bırakma vakti... ${c.song.t} başlıyor.`,
    c => c.song?.min != null && `Acelemiz yok... ${c.song.t} ile tam ${trNumber(c.song.min)} dakika keyif yapacağız.`,
    c => c.song && `Bu parça başlı başına bir yolculuk... ${c.song.t}, sakın geçmeyin.`,
    c => c.song && `İçeceğinizi yanınıza alın, bir süre buradayız... ${c.song.t}.`,
    c => c.song && `Her saniyesine değecek büyük bir eser geliyor... ${c.song.t}.`,
    c => c.song?.min != null && `${cap(trNumber(c.song.min))} dakikalık harika bir atmosfer... ${c.song.t}.`
  ]
};

// About the song that just ended; an "after" line puts a "next" line behind one of these.
const TR_OUT: Tpl[] = [
  c => c.prev && `Az önce ${c.prev.t} çaldı.`,
  c => c.prev && `${c.prev.t} bitti.`,
  c => c.prev && `${c.prev.t}... ne şarkı ama!`,
  c => c.prev && `Dinlediğiniz şarkı ${c.prev.t} idi.`,
  c => c.prev && `Ne güzeldi... ${c.prev.t}.`,
  c => c.prev && `Ah, ${c.prev.t}... her dinleyişte ayrı güzel.`,
  c => c.prev && `Harikaydı! Az önce ${c.prev.t} çaldı.`,
  c => c.prev && `${c.prev.t} sona erdi, ama yayın devam ediyor.`,
  c => c.prev && `Kulaklarımızın pası silindi... ${c.prev.t} çaldı.`,
  c => c.prev && `${c.prev.t} bitti ama tadı damağımızda kaldı.`,
  c => c.prev && `Güzel bir parçaydı... ${c.prev.t}.`,
  c => c.prev && `${c.prev.t} çaldı, umarım siz de keyif aldınız.`,
  c => c.prev && `${c.prev.t} ile keyfimiz yerine geldi.`,
  c => c.prev && `Az önce çalan şarkı ${c.prev.t} idi.`,
  c => c.prev && `Evet, ${c.prev.t} böyleydi.`,
  c => c.prev && `Bu güzel şarkı ${c.prev.t} idi.`,
  c => c.prev?.a && `Az önce ${c.prev.a} imzalı ${c.prev.t} çaldı.`,
  c => c.prev?.a && `${c.prev.a} yorumuyla ${c.prev.t} dinlediniz.`,
  c => c.prev?.a && `${c.prev.a} ve ${c.prev.t}... ne güzeldi.`,
  c => c.prev?.a && `${c.prev.a} hep iyi gelir... az önce ${c.prev.t} çaldı.`,
  c => { const a = tA(c.prev, 'abl'), p = tT(c.prev, 'cop'); return a && p && `${a} ${p}.`; },
  c => { const p = tT(c.prev, 'acc'); return p && `${p} dinlediniz.`; },
  c => { if (!c.prev || c.prev.name === undefined) return null; const n = tN(c.prev.name, 'gen'); return n && `${c.prev.t}, ${n} isteğiydi.`; },
  c => { const n = c.prev?.name && trSuffix(c.prev.name, 'dat'); return n && `Bu güzel istek için ${n} teşekkürler... ${c.prev!.t} çaldı.`; },
  c => c.prev && `Off, ${c.prev.t} gerçekten çok iyi geldi.`,
  c => c.prev && `${c.prev.t} nakaratı dilime dolandı bile.`,
  c => c.prev && `${c.prev.t} ne çabuk bitti öyle ya.`,
  c => c.prev && `Efsaneydi... az önce ${c.prev.t} çaldı.`,
  c => c.prev && `${c.prev.t} bitti, ama enerjisi hâlâ odada.`,
  c => c.prev?.a && `${c.prev.a} hiç yanıltmıyor... az önce ${c.prev.t} dinledik.`,
  c => c.prev?.name && `${c.prev.name} gerçekten çok iyi seçmiş... ${c.prev.t} harikaydı.`,
  c => c.prev && `Bir nefes alalım... ${c.prev.t} böyle geçti.`,
  c => c.prev && `Umarım eşlik etmişsinizdir... ${c.prev.t} çaldı.`,
  c => c.prev && `Keyfimize keyif kattı... ${c.prev.t}.`
];

const TR_TAIL: Record<'greeting' | 'milestone', Tpl[]> = {
  greeting: [
    c => c.song && `İlk şarkımız... ${c.song.t}!`,
    c => c.song && `Açılışı ${c.song.t} ile yapıyoruz!`,
    c => c.song && `İlk parça geliyor... ${c.song.t}.`,
    c => c.song && `İlk şarkı şimdi başlıyor... ${c.song.t}.`,
    c => c.song && `Hemen ilk şarkıyla başlayalım... ${c.song.t}!`,
    c => c.song?.a && `Açılış ${c.song.a} imzalı ${c.song.t} ile!`,
    c => c.song && `Ortamı ısıtalım... ${c.song.t} başlıyor.`,
    c => c.song && `Güzel bir başlangıç yapalım... ${c.song.t}!`,
    c => c.song && `İlk parçamız hazır... ${c.song.t}, keyifli dinlemeler.`
  ],
  milestone: [
    c => c.song && `Şimdi sırada... ${c.song.t}.`,
    c => c.song && `Ve şimdi... ${c.song.t}!`,
    c => c.song && `Sırada ${c.song.t} var.`,
    c => c.song && `Devam ediyoruz... ${c.song.t}.`,
    c => c.song && `Sıradaki şarkı ${c.song.t}.`,
    c => c.song && `Şimdi ${c.song.t} geliyor.`,
    c => c.song && `Bunu ${c.song.t} ile kutlayalım!`,
    c => c.song && `Hız kesmeden ${c.song.t} başlıyor!`,
    c => c.song && `Sesi açın, ${c.song.t} geliyor!`
  ]
};

// ── Trivia ───────────────────────────────────────────────────
// Fact shapes come from trivia.ts (FactKind): released {year}, album {album,
// year?}, soundtrack {work, medium, year?}, composer {composer, artist? = the
// singer wrote it}, origin {artist, nationality, role}, born {artist, year},
// genre {artist, genre}. Facts are names and years only, so every sentence
// is a fixed frame around them.

const yearOk = (y: string | undefined): y is string => !!y && /^\d{4}$/.test(y) && Number(y) >= 1000 && Number(y) <= 2100;

const MEDIUM_EN: Record<string, string> = { game: 'video game', film: 'film', series: 'TV series', anime: 'anime', musical: 'musical' };
// "<work> oyunu için" / "<work> oyunundan": the case goes on the common noun, never on the name.
const MEDIUM_TR: Record<string, [of: string, from: string]> = {
  game: ['oyunu', 'oyunundan'], film: ['filmi', 'filminden'], series: ['dizisi', 'dizisinden'],
  anime: ['animesi', 'animesinden'], musical: ['müzikali', 'müzikalinden']
};
const ROLE_EN: Record<string, string> = {
  singer: 'singer', rapper: 'rapper', band: 'band', musician: 'musician', composer: 'composer',
  dj: 'D J', producer: 'producer', songwriter: 'songwriter'
};
const ROLE_TR: Record<string, string> = {
  singer: 'şarkıcı', rapper: 'rapçi', band: 'grup', musician: 'müzisyen', composer: 'besteci',
  dj: 'dicey', producer: 'prodüktör', songwriter: 'söz yazarı'
};
// Spotify genre tags are English; only the ones with a natural Turkish name are said in Turkish.
const GENRE_TR: Record<string, string> = {
  pop: 'pop', rock: 'rock', 'turkish pop': 'Türkçe pop', 'turkish rock': 'Türk rock', 'anadolu rock': 'Anadolu rock',
  'turkish hip hop': 'Türkçe rap', 'turkish trap': 'Türkçe trap', 'hip hop': 'hip hop', rap: 'rap', trap: 'trap',
  arabesk: 'arabesk', 'turkish folk': 'türkü', 'turkish classical': 'Türk sanat müziği', jazz: 'caz', metal: 'metal',
  'heavy metal': 'heavy metal', classical: 'klasik müzik', electronic: 'elektronik müzik', edm: 'elektronik dans müziği',
  'video game music': 'oyun müziği', soundtrack: 'film müziği', 'k-pop': 'K-pop', 'r&b': 'R&B', house: 'house', techno: 'tekno'
};

const article = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

// A fact value as said aloud ("Command & Conquer" → "and" / "ve").
const field = (f: FactLike, key: string, locale: Locale) => {
  const v = f.data[key]?.trim();
  return v ? capAt(tidy(v, locale), 48) : undefined;
};

function factParts(c: Ctx, locale: Locale) {
  const f = c.fact!;
  const get = (k: string) => field(f, k, locale);
  return {
    T: c.song?.t ?? get('title'),
    A: get('artist') ?? c.song?.a ?? undefined,
    year: yearOk(f.data.year) ? f.data.year : undefined,
    get
  };
}

function enTrivia(c: Ctx): Tpl[] {
  if (!c.fact) return [];
  const { T, A, year, get } = factParts(c, 'en');
  if (!T) return [];
  switch (c.fact.kind) {
    case 'released': return !year ? [] : [
      () => `${T}... did you know? This one came out in ${year}.`,
      () => `Here's ${T}, first released back in ${year}.`,
      () => `A trip back to ${year}... this is ${T}.`
    ];
    case 'album': { const album = get('album'); return !album ? [] : [
      () => `${T}... from the album ${album}${year ? `, released in ${year}` : ''}.`,
      () => `Did you know? ${T} is on the album ${album}.`,
      () => `Off the album ${album}... here's ${T}.`
    ]; }
    case 'soundtrack': {
      const work = get('work'), medium = MEDIUM_EN[c.fact.data.medium ?? ''];
      return !work ? [] : [
        () => medium && `Fun fact: ${T} comes from the ${year ? `${year} ` : ''}${medium} ${work}.`,
        () => `Straight from ${work}... here's ${T}.`,
        () => `${T}... did you know? It's from ${work}.`
      ];
    }
    case 'composer': {
      const composer = get('composer');
      if (!composer) return [];
      return c.fact.data.artist ? [
        () => `Fun fact: ${composer} wrote this one... ${T}.`,
        () => `${T}... written by ${composer}, who sings it too.`
      ] : [
        () => `${T}, composed by ${composer}.`,
        () => `Fun fact: ${T} was written by ${composer}.`
      ];
    }
    case 'origin': {
      const nat = get('nationality'), role = ROLE_EN[c.fact.data.role ?? ''];
      return !A || !nat || !role ? [] : [
        () => `Did you know? ${A} is ${article(nat)} ${nat} ${role}. Here's ${T}.`,
        () => `${T}... from ${A}, ${article(nat)} ${nat} ${role}.`
      ];
    }
    case 'born': return !A || !year ? [] : [
      () => `${A} was born in ${year}... and here's ${T}.`,
      () => `Fun fact: ${A} was born in ${year}. This is ${T}.`
    ];
    case 'genre': { const genre = get('genre'); return !genre ? [] : [
      () => `A little ${genre} for you... this is ${T}.`,
      () => A && `${A}, straight from the ${genre} scene... here's ${T}.`,
      () => `Turning up the ${genre} vibes... here comes ${T}.`
    ]; }
    case 'formed': return !A || !year ? [] : [
      () => `Did you know? ${A} first formed back in ${year}... here's ${T}.`,
      () => `Together since ${year}... ${A}, with ${T}!`,
      () => `Fun fact: ${A} got their start in ${year}. This is ${T}.`
    ];
    case 'hit': {
      const r = c.fact.data.reason;
      return [
        () => r === 'grammy' && `Oh, YES! A Grammy-winning track right here... turn up ${T}!`,
        () => r === 'eurovision' && `Eurovision energy on the air! Here comes ${T}!`,
        () => r === 'chart' && `Absolute chart-topper alert! This one hit number one... ${T}!`,
        () => `Whoa, stop everything! Big crowd favourite incoming... ${T}!`,
        () => `Now THIS is a massive hit... crank the volume for ${T}!`,
        () => A && `Everybody knows this anthem from ${A}... ${T}!`
      ];
    }
    case 'fresh': return !year ? [] : [
      () => `Fresh off the press from ${year}... here's ${T}!`,
      () => `Brand new heat on D J Dikkat... ${T}, straight out of ${year}.`,
      () => `Still warm from the studio! Released in ${year}... ${T}.`
    ];
    default: return [];
  }
}

// "the eighties": said as words; before the fifties a decade isn't said at all.
const DECADE_EN: Record<number, string> = {
  1950: 'the fifties', 1960: 'the sixties', 1970: 'the seventies', 1980: 'the eighties', 1990: 'the nineties',
  2000: 'the two thousands', 2010: 'the twenty-tens', 2020: 'the twenty-twenties'
};

/**
 * English trivia in two parts: a fact sentence or two about "this one"
 * (no title in it) + an EN_HANDOVER that names the song. With the whole
 * lines of enTrivia that gives many more ways to say the same fact.
 */
function enFacts(c: Ctx): Tpl[] {
  if (!c.fact) return [];
  const { T, A, year, get } = factParts(c, 'en');
  if (!T) return [];
  const ago = year ? c.year - Number(year) : 0;
  const old = ago >= 5;   // "that's 2 years ago" isn't a fun fact
  const decade = year ? DECADE_EN[Math.floor(Number(year) / 10) * 10] : undefined;
  switch (c.fact.kind) {
    case 'released': return !year ? [] : [
      () => `Did you know? This one came out in ${year}.`,
      () => `Let's go back to ${year}. This song came out that year, and it still sounds great today.`,
      () => old && `This one came out in ${year}... that's ${ago} years ago now. Time flies when the music's this good.`,
      () => decade && `A little bit of ${decade} for you... this one is from ${year}.`,
      () => old && `Fun fact: this song came out in ${year}. That's ${ago} years of people turning it up!`,
      () => `Here's one from ${year}, and it hasn't aged a day.`,
      () => decade && `Let's take a trip back to ${decade}. This song first came out in ${year}.`,
      () => ago >= 20 && `Oh, what a certified classic! Released in ${year}, over ${ago} years ago, and still undefeated.`,
      () => ago >= 15 && `Throwback alert! This gem dropped in ${year} and still hits just as hard.`
    ];
    case 'album': { const album = get('album'); return !album ? [] : [
      () => `This one is from the album ${album}${year ? `, released in ${year}` : ''}.`,
      () => `Did you know? This song is a track on ${album}. If you like it, the whole album is worth a listen.`,
      () => A && `This one comes from ${A}'s album ${album}.`,
      () => year && `${album} came out in ${year}, and this is one of its songs.`,
      () => year && old && `The album ${album} is ${ago} years old now, and this song is on it.`,
      () => `Quick one for the record collectors... this song is on the album ${album}.`
    ]; }
    case 'soundtrack': {
      const work = get('work'), kind = c.fact.data.medium ?? '', medium = MEDIUM_EN[kind];
      return !work ? [] : [
        () => kind === 'game' && `Gamers, this one's for you. It comes from the video game ${work}.`,
        () => kind === 'game' && `If you've played ${work}, you'll know this one.`,
        () => medium && kind !== 'game' && `If you've seen ${work}, you'll know this one.`,
        () => kind === 'film' && `Movie time! This one is from the ${year ? `${year} ` : ''}film ${work}.`,
        () => `Straight from the ${work} soundtrack... some of you already know this one.`,
        () => medium && `A bit of ${medium} music for you... this one is from ${work}.`
      ];
    }
    case 'composer': {
      const composer = get('composer');
      if (!composer) return [];
      return c.fact.data.artist ? [
        () => `${composer} didn't just sing this one... ${composer} wrote it too.`,
        () => `Fun fact: this song was written by the artist, ${composer}.`
      ] : [
        () => `A bit of background: this song was written by ${composer}.`,
        () => A && !sameArtist(A, composer) && `${composer} wrote this one, and ${A} sings it.`,
        () => `The person behind this one? ${composer}, who wrote it.`
      ];
    }
    case 'origin': {
      const nat = get('nationality'), role = ROLE_EN[c.fact.data.role ?? ''];
      return !A || !nat || !role ? [] : [
        () => `Let's go global... ${A} is ${article(nat)} ${nat} ${role}.`,
        () => `Did you know? ${A} is ${article(nat)} ${nat} ${role}.`,
        () => `Quick fact: ${A} is ${article(nat)} ${nat} ${role}.`
      ];
    }
    case 'born': return !A || !year ? [] : [
      () => `${A} was born in ${year}.`,
      () => `Born in ${year}... ${A}!`,
      () => `Quick fact about ${A}: born in ${year}.`
    ];
    case 'genre': { const genre = get('genre'); return !genre ? [] : [
      () => `Time for some ${genre}.`,
      () => `If you like ${genre}, this one's for you.`,
      () => `A little ${genre} to keep things fresh.`,
      () => A && `${A}, straight from the ${genre} scene.`,
      () => `Switching the mood over to ${genre} for a minute.`,
      () => `Pure ${genre} energy right here.`
    ]; }
    case 'formed': return !A || !year ? [] : [
      () => `Fun fact: ${A} formed all the way back in ${year}.`,
      () => `Did you know? ${A} started making music together in ${year}.`,
      () => ago >= 15 && `${A} formed in ${year}... that's over ${ago} years of great music!`,
      () => `Band trivia: ${A} came together in ${year}.`
    ];
    case 'hit': {
      const r = c.fact.data.reason;
      return [
        () => r === 'grammy' && `Oh, get ready... this one's a Grammy-winning classic!`,
        () => r === 'eurovision' && `Eurovision fans, wake up! You're going to love this one.`,
        () => r === 'chart' && `This track went all the way to number one on the charts!`,
        () => `Hands up, everybody! A massive fan favourite is coming in right now.`,
        () => `Oh, YES! Turn the speakers up for this absolute anthem.`,
        () => `You already know the words to this one... huge hit incoming!`
      ];
    }
    case 'fresh': return !year ? [] : [
      () => `Brand new music alert! This one dropped in ${year}.`,
      () => `Fresh off the press from ${year}... love spinning new releases.`,
      () => `Keeping the playlist up to date with a ${year} release.`
    ];
    default: return [];
  }
}

// Names the song after an enFacts sentence.
const EN_HANDOVER: Tpl[] = [
  c => c.song && `Here's ${c.song.t}.`,
  c => c.song && `Here it is... ${c.song.t}.`,
  c => c.song && `This is ${c.song.t}.`,
  c => c.song && `Enjoy... ${c.song.t}.`,
  c => c.song && `Let's hear it... ${c.song.t}.`,
  c => c.song && `Turn it up for ${c.song.t}.`,
  c => c.song && `Coming in right now... ${c.song.t}.`,
  c => c.song && `Here comes ${c.song.t}.`,
  c => c.song && `Give it a listen... ${c.song.t}.`,
  c => c.song && `Right on cue... ${c.song.t}!`,
  c => c.song && `Let it play... ${c.song.t}.`,
  c => c.song && `Volume up for ${c.song.t}!`,
  c => c.song && `Now on the air... ${c.song.t}.`,
  c => c.song && `All yours... ${c.song.t}.`,
  c => c.song && `Take it away... ${c.song.t}!`,
  c => c.song && `Sit back for ${c.song.t}.`
];

function trTrivia(c: Ctx): Tpl[] {
  if (!c.fact) return [];
  const { T, A, year: yr, get } = factParts(c, 'tr');
  if (!T) return [];
  // Years in words: no digit-by-digit reading, and "yılında" needs no apostrophe.
  const year = yr ? trNumber(Number(yr)) : undefined;
  switch (c.fact.kind) {
    case 'released': return !year ? [] : [
      () => `${T}... Biliyor muydunuz? Bu şarkı ${year} yılında çıktı.`,
      () => `Şimdi ${T}... tam ${year} yılından bir parça!`,
      () => `${cap(year)} yılına gidiyoruz... ${T}!`
    ];
    case 'album': { const album = get('album'); return !album ? [] : [
      () => `${T}... ${album} albümünden geliyor.`,
      () => `Küçük bir bilgi: ${T}, ${album} albümünde yer alıyor.`,
      () => year && `${album} albümünden, ${year} yılından... ${T}!`
    ]; }
    case 'soundtrack': {
      const work = get('work'), medium = MEDIUM_TR[c.fact.data.medium ?? ''];
      return !work || !medium ? [] : [
        () => `Biliyor muydunuz? ${T} aslında ${work} ${medium[0]} için yapıldı.`,
        () => `${work} ${medium[1]}... ${T}!`,
        () => c.fact!.data.medium === 'game' && `Oyuncular buraya! ${work} oyunundan... ${T}.`,
        () => year && `${cap(year)} yapımı ${work} ${medium[1]}... Şimdi ${T}!`
      ];
    }
    case 'composer': {
      const composer = get('composer');
      if (!composer) return [];
      return c.fact.data.artist ? [
        () => `Bu şarkıyı ${composer} kendisi yazdı... ${T}!`,
        () => `${T}... Hem besteleyen hem söyleyen ${composer}.`
      ] : [
        () => `${T}... Bestesi ${composer} imzalı.`,
        () => `Besteci koltuğunda ${composer} var... Şimdi ${T}!`
      ];
    }
    case 'origin': {
      const nat = get('nationality'), role = ROLE_TR[c.fact.data.role ?? ''];
      return !A || !nat || !role ? [] : [
        () => `Biliyor muydunuz? ${A}, ${nat} bir ${role}. Şimdi... ${T}!`,
        () => `${T}... ${nat} ${role} ${A} geliyor!`
      ];
    }
    case 'born': return !A || !year ? [] : [
      () => `${A}, ${year} doğumlu... Şimdi ${T}!`,
      () => `Küçük bir bilgi: ${A} ${year} yılında doğdu. Ve şimdi... ${T}!`
    ];
    case 'genre': {
      const genre = GENRE_TR[(c.fact.data.genre ?? '').trim().toLowerCase()];
      return !genre ? [] : [
        () => `Biraz ${genre} zamanı... ${T}!`,
        () => A && `${A}, ${genre} dünyasından... ${T} geliyor!`,
        () => `${cap(genre, 'tr')} havasına geçelim... karşınızda ${T}.`
      ];
    }
    case 'formed': return !A || !year ? [] : [
      () => `Biliyor muydunuz? ${A}, ${year} yılında kuruldu... şimdi ${T}!`,
      () => `${cap(year)} yılından beri müzik yapan ${A}... karşınızda ${T}.`,
      () => `Küçük bir grup bilgisi: ${A} ${year} yılında bir araya geldi. İşte ${T}!`
    ];
    case 'hit': {
      const r = c.fact.data.reason;
      return [
        () => r === 'grammy' && `Aman dikkat! Grammy ödüllü bir efsane geliyor... ${T}!`,
        () => r === 'eurovision' && `Eurovision ruhu yayında! Sesi açın... ${T}!`,
        () => r === 'chart' && `Listeleri bir numaradan sallamış bir parça... karşınızda ${T}!`,
        () => `Herkes dursun! Gerçek bir efsane geliyor... sesi sonuna kadar açın, ${T}!`,
        () => `İşte ortalığı ayağa kaldıracak bir hit... ${T}!`,
        () => A && `${A} deyince akla gelen dev parça... ${T}!`
      ];
    }
    case 'fresh': return !year ? [] : [
      () => `Fırından yeni çıktı! ${cap(year)} yılından taptaze bir parça... ${T}!`,
      () => `Yepyeni bir şarkı yayında... ${year} yapımı ${T}!`,
      () => `Sıcağı sıcağına, ${year} yılından... ${T} geliyor!`
    ];
    default: return [];
  }
}

// "seksenler": decades as Turkish say them; before the fifties none.
const DECADE_TR: Record<number, string> = {
  1950: 'elliler', 1960: 'altmışlar', 1970: 'yetmişler', 1980: 'seksenler', 1990: 'doksanlar',
  2000: 'iki binler', 2010: 'iki bin onlar', 2020: 'iki bin yirmiler'
};
// "<work> oyununu oynadıysanız / filmini izlediyseniz": the ending sits on the common noun.
const MEDIUM_TR_ACC: Record<string, string> = { game: 'oyununu', film: 'filmini', series: 'dizisini', anime: 'animesini', musical: 'müzikalini' };

/**
 * Turkish trivia in two parts, like enFacts: a sentence about "bu şarkı"
 * (no title in it, so no ending on a foreign title) + a TR_HANDOVER that
 * names the song. Years and counts in words.
 */
function trFacts(c: Ctx): Tpl[] {
  if (!c.fact) return [];
  const { T, A, year: yr, get } = factParts(c, 'tr');
  if (!T) return [];
  const year = yr ? trNumber(Number(yr)) : undefined;
  const agoN = yr ? c.year - Number(yr) : 0;
  const ago = agoN >= 5 ? trNumber(agoN) : undefined;   // "iki yıl önce" isn't a fun fact
  const decade = yr ? DECADE_TR[Math.floor(Number(yr) / 10) * 10] : undefined;
  switch (c.fact.kind) {
    case 'released': return !year ? [] : [
      () => `Biliyor muydunuz? Bu şarkı ${year} yılında çıktı.`,
      () => ago && `Bu şarkı ${year} yılında çıkmış... üzerinden ${ago} yıl geçmiş!`,
      () => decade && `Biraz ${decade} havası... bu şarkı ${year} yılından.`,
      () => `Zamanda küçük bir yolculuk yapalım... ${year} yılına gidiyoruz.`,
      () => `${cap(year)} yılından geliyor ama hâlâ ilk günkü gibi taze.`,
      () => ago && `${cap(ago)} yıllık bir şarkı bu... ama hiç eskimemiş.`,
      () => decade && `${cap(decade)} sevenler buraya! Bu şarkı ${year} yılında çıktı.`,
      () => agoN >= 20 && ago && `Gerçek bir klasik geliyor! ${cap(year)} yılında çıktı, tam ${ago} yıldır dimdik ayakta.`,
      () => agoN >= 15 && `Nostalji rüzgârı! ${cap(year)} yılında çıkan bu şaheser hâlâ ilk günkü gibi.`
    ];
    case 'album': { const album = get('album'); return !album ? [] : [
      () => `Bu şarkı ${album} albümünde yer alıyor.`,
      () => `${album} albümünden bir parça... albümün tamamı da dinlemeye değer.`,
      () => year && `${album} albümü ${year} yılında çıktı, bu şarkı da o albümden.`,
      () => A && `${A} imzalı ${album} albümünden geliyor.`,
      () => `Plak koleksiyoncularına küçük bir not: bu şarkı ${album} albümünde.`,
      () => ago && `${album} albümü ${ago} yaşında, bu şarkı da o albümden.`
    ]; }
    case 'soundtrack': {
      const work = get('work'), kind = c.fact.data.medium ?? '', medium = MEDIUM_TR[kind], acc = MEDIUM_TR_ACC[kind];
      return !work || !medium ? [] : [
        () => kind === 'game' && `Oyuncular, bu sizin için! Bu parça ${work} oyunundan.`,
        () => kind === 'game' && `${work} oyununu oynadıysanız bu müziği hemen tanırsınız.`,
        () => kind !== 'game' && acc && `${work} ${acc} izlediyseniz bu müziği tanırsınız.`,
        () => `Bu parça ${work} ${medium[1]}... bazılarınız hemen tanıyacak.`,
        () => kind === 'film' && year && `Sinema zamanı! Bu şarkı ${year} yapımı ${work} filminden.`,
        () => `Biraz da ${work} müziği... bu şarkı oradan geliyor.`
      ];
    }
    case 'composer': {
      const composer = get('composer');
      if (!composer) return [];
      return c.fact.data.artist ? [
        () => `Bu şarkıyı ${composer} hem yazdı hem söyledi.`,
        () => `Küçük bir bilgi: şarkının bestesi de ${composer} imzalı.`
      ] : [
        () => `Şarkının bestesi ${composer} imzalı.`,
        () => `Perde arkasında ${composer} var... bu şarkıyı o besteledi.`,
        () => A && !sameArtist(A, composer) && `Bestesi ${composer}, yorumu ${A}.`
      ];
    }
    case 'origin': {
      const nat = get('nationality'), role = ROLE_TR[c.fact.data.role ?? ''];
      return !A || !nat || !role ? [] : [
        () => `Biliyor muydunuz? ${A}, ${nat} bir ${role}.`,
        () => `Dünyayı geziyoruz... ${A}, ${nat} bir ${role}.`,
        () => `Kısa bir bilgi: ${A} ${nat} bir ${role}.`
      ];
    }
    case 'born': return !A || !year ? [] : [
      () => `${A}, ${year} doğumlu.`,
      () => `Küçük bir bilgi: ${A} ${year} yılında doğdu.`,
      () => `${cap(year)} doğumlu bir sanatçı... ${A}.`
    ];
    case 'genre': {
      const genre = GENRE_TR[(c.fact.data.genre ?? '').trim().toLowerCase()];
      return !genre ? [] : [
        () => `Biraz ${genre} zamanı.`,
        () => `${cap(genre, 'tr')} sevenler, bu şarkı sizin için.`,
        () => `Ortamı biraz ${genre} ile değiştirelim.`,
        () => A && `${A}, ${genre} dünyasından.`,
        () => `Şimdi saf ${genre} enerjisi zamanı.`
      ];
    }
    case 'formed': return !A || !year ? [] : [
      () => `Biliyor muydunuz? ${A} tam ${year} yılında kuruldu.`,
      () => `Kısa bir grup bilgisi: ${A}, ${year} yılında bir araya geldi.`,
      () => agoN >= 15 && ago && `${A} ${year} yılında kuruldu... yani ${ago} yılı aşkın bir serüven!`
    ];
    case 'hit': {
      const r = c.fact.data.reason;
      return [
        () => r === 'grammy' && `Hazır olun... Grammy ödüllü dev bir şarkı geliyor!`,
        () => r === 'eurovision' && `Eurovision tutkunları buraya! Çok tanıdık bir melodi geliyor.`,
        () => r === 'chart' && `Zamanında listelerde bir numaraya oturmuş bir parça geliyor!`,
        () => `Eller havaya! Herkesin ezbere bildiği dev bir hit başlıyor.`,
        () => `İşte bu! Sesi sonuna kadar açmalık gerçek bir efsane geliyor.`
      ];
    }
    case 'fresh': return !year ? [] : [
      () => `Fırından yeni çıktı! ${cap(year)} yılından yepyeni bir parça.`,
      () => `Taptaze bir şarkıyla yayını güncel tutuyoruz... ${year} çıkışlı.`,
      () => `Sıcağı sıcağına, ${year} yılının yeni parçalarından biri geliyor.`
    ];
    default: return [];
  }
}

// Names the song after a trFacts sentence.
const TR_HANDOVER: Tpl[] = [
  c => c.song && `İşte ${c.song.t}.`,
  c => c.song && `Karşınızda ${c.song.t}!`,
  c => c.song && `Şimdi ${c.song.t}.`,
  c => c.song && `Buyurun, ${c.song.t}.`,
  c => c.song && `Sesi açın... ${c.song.t}!`,
  c => c.song && `Keyifli dinlemeler... ${c.song.t}.`,
  c => c.song && `Hadi dinleyelim... ${c.song.t}.`,
  c => c.song && `Geliyor... ${c.song.t}!`,
  c => c.song && `Kulaklar bizde... ${c.song.t}.`,
  c => c.song && `Arkanıza yaslanın... ${c.song.t}.`,
  c => c.song && `Başlıyor... ${c.song.t}!`,
  c => c.song && `Şimdi yayında... ${c.song.t}.`,
  c => c.song && `Hep birlikte dinleyelim... ${c.song.t}.`,
  c => c.song && `Sizin için geliyor... ${c.song.t}!`,
  c => c.song && `Keyfini çıkarın... ${c.song.t}.`
];

// ── Picking ─────────────────────────────────────────────────

const finish = (text: string) => text
  .replace(/\s+/g, ' ')
  .replace(/\s+([,.!?])/g, '$1')
  .replace(/([!?])\.(?!\.)/g, '$1')
  .replace(/,\./g, '.')
  .trim();

/** One wording that fits: `id` names the template (same id = same wording, whatever song is in it). */
interface Cand { id: string; text: string }

function cands(group: string, tpls: Tpl[], c: Ctx): Cand[] {
  return tpls.flatMap((f, i) => {
    const s = f(c);
    return typeof s === 'string' && s.length > 0 ? [{ id: `${group}:${i}`, text: finish(s) }] : [];
  });
}

/**
 * A random wording, rotated: with `used`, one not said yet this session;
 * when every one that fits was said, a new round starts, without the one said
 * last. `avoid`: never the exact text just spoken.
 */
function pickFrom(list: Cand[], rng: Rng, used?: Set<string>, avoid?: string): Cand {
  let pool = list;
  if (used) {
    const fresh = list.filter(x => !used.has(x.id));
    if (fresh.length) pool = fresh;
    else {
      let last: string | undefined;
      for (const id of used) if (list.some(x => x.id === id)) last = id;   // a Set keeps the order things were said in
      for (const x of list) if (x.id !== last) used.delete(x.id);
      pool = list.length > 1 ? list.filter(x => x.id !== last) : list;
    }
  }
  let i = Math.min(pool.length - 1, Math.floor(Math.max(0, rng()) * pool.length));
  if (avoid && pool.length > 1 && pool[i]!.text === avoid) i = (i + 1) % pool.length;
  const pick = pool[i]!;
  if (used) { used.delete(pick.id); used.add(pick.id); }
  return pick;
}

// How often an "after" / trivia line is one of the whole lines rather than two parts put together.
const WHOLE_SHARE = 0.3;

/** Whole lines or, when both parts fit, part one + part two: each part rotated on its own. */
function wholeOrParts(whole: Cand[], first: Cand[], second: Cand[], rng: Rng, data: LineData): string | null {
  const parts = first.length > 0 && second.length > 0;
  if (parts && (!whole.length || rng() >= WHOLE_SHARE)) {
    return finish(`${pickFrom(first, rng, data.used).text} ${pickFrom(second, rng, data.used).text}`);
  }
  return whole.length ? pickFrom(whole, rng, data.used, data.avoid).text : null;
}

function lineFor(k: LineKind, c: Ctx, lang: Locale, rng: Rng, data: LineData): string | null {
  const en = lang === 'en';
  if (k === 'trivia') {
    if (!c.fact) return null;
    const group = `${lang}:trivia:${c.fact.kind}`;
    const whole = cands(group, en ? enTrivia(c) : trTrivia(c), c);
    const facts = cands(`${lang}:fact:${c.fact.kind}`, en ? enFacts(c) : trFacts(c), c);
    return wholeOrParts(whole, facts, cands(`${lang}:hand`, en ? EN_HANDOVER : TR_HANDOVER, c), rng, data);
  }
  if (k === 'after') {
    return wholeOrParts(cands(`${lang}:after`, (en ? EN : TR).after, c), cands(`${lang}:out`, en ? EN_OUT : TR_OUT, c), cands(`${lang}:next`, (en ? EN : TR).next, c), rng, data);
  }
  const list = cands(`${lang}:${k}`, (en ? EN : TR)[k], c);
  if (!list.length) return null;
  let line = pickFrom(list, rng, data.used, data.avoid).text;
  // A greeting / milestone also hands over to the song that's starting.
  if ((k === 'greeting' || k === 'milestone') && c.song) {
    const tails = cands(`${lang}:tail:${k}`, (en ? EN_TAIL : TR_TAIL)[k], c);
    if (tails.length) line = finish(`${line} ${pickFrom(tails, rng, data.used).text}`);
  }
  return line;
}

// When a kind has nothing to say (no previous song, unknown fact), the line falls back.
const FALLBACK: Partial<Record<LineKind, LineKind>> = {
  after: 'next', request: 'next', autoplay: 'next', trivia: 'next', next: 'jingle_tag', same_artist: 'after', long_song: 'next'
};

/**
 * One spoken line. Pure apart from `rng` (default Math.random), `data.now`
 * (default: now) and `data.used` (the wordings it picks are added). Never
 * empty: a kind without the data it needs falls back to 'next', and 'next'
 * without a song to a station ID.
 */
export function buildLine(kind: LineKind, data: LineData, locale: Locale, rng: Rng = Math.random): string {
  const lang: Locale = locale === 'tr' ? 'tr' : 'en';
  const now = data.now ?? new Date();
  const c: Ctx = {
    song: toSong(data.song, lang), prev: toSong(data.prev, lang), seed: toSong(data.seed, lang),
    server: speakServer(data.server, lang),
    count: Math.max(1, Math.floor(data.count ?? 1)),
    fact: data.fact ?? null,
    hour: lang === 'tr' ? istanbulHour(now) : now.getUTCHours(),
    year: now.getUTCFullYear(),
    weekend: [0, 5, 6].includes(now.getUTCDay()),
    festive: !!data.festive
  };
  let k: LineKind | undefined = kind;
  while (k) {
    const line = lineFor(k, c, lang, rng, data);
    if (line) return line;
    k = FALLBACK[k];
  }
  return lang === 'tr' ? 'Dicey Dikkat\'te kalın.' : 'You\'re locked in to D J Dikkat.';
}
