/************************************************************
 * DJ DIKKAT - Music Bot
 * Curated Worldwide Top 135+ Karaoke Catalog & Smart Algorithm
 * Iconic sing-along hits across 6 categories with language,
 * era, difficulty, and energy metadata, smart anti-repeat &
 * artist-diversity selection, and catalog search/filtering.
 * Author: Yanoee
 ************************************************************/

export type KaraokeCategory = 'all' | 'pop' | 'rock' | 'turkish' | 'throwback' | 'world' | 'duets';
export type KaraokeEnergy = 'chill' | 'groove' | 'hype' | 'anthem';

export interface KaraokeSongEntry {
  id: string;
  title: string;
  artist: string;
  category: Exclude<KaraokeCategory, 'all'>;
  durationSec: number;
  lang: 'en' | 'tr' | 'es' | 'fr' | 'ko' | 'ja' | 'it';
  era: string;
  difficulty: 1 | 2 | 3;
  energy: KaraokeEnergy;
  query: string;
}

export const KARAOKE_CATEGORIES: { id: KaraokeCategory; en: string; tr: string }[] = [
  { id: 'all',       en: 'All Hits',       tr: 'Tum Hitler' },
  { id: 'pop',       en: 'Pop Icons',      tr: 'Pop Ikonlari' },
  { id: 'rock',      en: 'Rock Anthems',   tr: 'Rock Marslari' },
  { id: 'turkish',   en: 'Turkish Hits',   tr: 'Turkce Hitler' },
  { id: 'throwback', en: '90s / 2000s',    tr: '90lar / 2000ler' },
  { id: 'world',     en: 'World & Latin',  tr: 'Dunya & Latin' },
  { id: 'duets',     en: 'Duets & Party',  tr: 'Duet & Parti' }
];

type RawRow = [
  Exclude<KaraokeCategory, 'all'>,
  string, // title
  string, // artist
  number, // durationSec
  KaraokeSongEntry['lang'],
  string, // era
  1 | 2 | 3, // difficulty
  KaraokeEnergy
];

const RAW_SONGS: RawRow[] = [
  // ── Global Pop Icons ──────────────────────────────────────────────
  ['pop', 'Billie Jean', 'Michael Jackson', 294, 'en', '80s', 2, 'groove'],
  ['pop', 'Beat It', 'Michael Jackson', 258, 'en', '80s', 2, 'hype'],
  ['pop', 'Smooth Criminal', 'Michael Jackson', 257, 'en', '80s', 3, 'hype'],
  ['pop', 'Thriller', 'Michael Jackson', 357, 'en', '80s', 2, 'groove'],
  ['pop', 'Blinding Lights', 'The Weeknd', 200, 'en', '2020s', 1, 'hype'],
  ['pop', 'Save Your Tears', 'The Weeknd', 215, 'en', '2020s', 1, 'groove'],
  ['pop', 'Rolling in the Deep', 'Adele', 228, 'en', '2010s', 3, 'anthem'],
  ['pop', 'Someone Like You', 'Adele', 285, 'en', '2010s', 2, 'chill'],
  ['pop', 'Hello', 'Adele', 295, 'en', '2010s', 3, 'anthem'],
  ['pop', 'Uptown Funk', 'Mark Ronson', 270, 'en', '2010s', 2, 'hype'],
  ['pop', 'Just the Way You Are', 'Bruno Mars', 220, 'en', '2010s', 1, 'groove'],
  ['pop', 'Locked Out of Heaven', 'Bruno Mars', 233, 'en', '2010s', 2, 'hype'],
  ['pop', 'Grenade', 'Bruno Mars', 222, 'en', '2010s', 2, 'anthem'],
  ['pop', 'Shape of You', 'Ed Sheeran', 233, 'en', '2010s', 1, 'groove'],
  ['pop', 'Perfect', 'Ed Sheeran', 263, 'en', '2010s', 1, 'chill'],
  ['pop', 'Bad Romance', 'Lady Gaga', 294, 'en', '2000s', 2, 'hype'],
  ['pop', 'Poker Face', 'Lady Gaga', 237, 'en', '2000s', 1, 'hype'],
  ['pop', 'Shallow', 'Lady Gaga', 215, 'en', '2010s', 3, 'anthem'],
  ['pop', 'Dancing Queen', 'ABBA', 231, 'en', '70s', 2, 'anthem'],
  ['pop', 'Mamma Mia', 'ABBA', 213, 'en', '70s', 1, 'hype'],
  ['pop', 'Gimme! Gimme! Gimme!', 'ABBA', 292, 'en', '70s', 2, 'hype'],
  ['pop', 'I Wanna Dance with Somebody', 'Whitney Houston', 291, 'en', '80s', 3, 'hype'],
  ['pop', 'I Will Always Love You', 'Whitney Houston', 271, 'en', '90s', 3, 'anthem'],
  ['pop', 'Viva La Vida', 'Coldplay', 242, 'en', '2000s', 1, 'anthem'],
  ['pop', 'Yellow', 'Coldplay', 266, 'en', '2000s', 1, 'chill'],
  ['pop', 'Fix You', 'Coldplay', 295, 'en', '2000s', 2, 'anthem'],
  ['pop', 'Levitating', 'Dua Lipa', 203, 'en', '2020s', 2, 'hype'],
  ['pop', 'Dont Start Now', 'Dua Lipa', 183, 'en', '2020s', 2, 'groove'],
  ['pop', 'Flowers', 'Miley Cyrus', 200, 'en', '2020s', 1, 'groove'],
  ['pop', 'Party in the U.S.A.', 'Miley Cyrus', 202, 'en', '2000s', 1, 'hype'],
  ['pop', 'Shake It Off', 'Taylor Swift', 219, 'en', '2010s', 1, 'hype'],
  ['pop', 'Blank Space', 'Taylor Swift', 231, 'en', '2010s', 1, 'groove'],
  ['pop', 'Cruel Summer', 'Taylor Swift', 178, 'en', '2010s', 2, 'hype'],
  ['pop', 'As It Was', 'Harry Styles', 167, 'en', '2020s', 1, 'groove'],
  ['pop', 'Watermelon Sugar', 'Harry Styles', 174, 'en', '2020s', 1, 'groove'],
  ['pop', 'Take On Me', 'a-ha', 225, 'en', '80s', 3, 'hype'],
  ['pop', 'Careless Whisper', 'George Michael', 300, 'en', '80s', 2, 'chill'],
  ['pop', 'Africa', 'Toto', 295, 'en', '80s', 2, 'anthem'],
  ['pop', 'Every Breath You Take', 'The Police', 253, 'en', '80s', 1, 'chill'],
  ['pop', 'Counting Stars', 'OneRepublic', 257, 'en', '2010s', 2, 'hype'],
  ['pop', 'Firework', 'Katy Perry', 228, 'en', '2010s', 2, 'anthem'],
  ['pop', 'Roar', 'Katy Perry', 223, 'en', '2010s', 2, 'hype'],
  ['pop', 'Fly Me to the Moon', 'Frank Sinatra', 147, 'en', '60s', 1, 'chill'],
  ['pop', 'My Way', 'Frank Sinatra', 276, 'en', '60s', 2, 'anthem'],
  ['pop', 'Cant Help Falling in Love', 'Elvis Presley', 180, 'en', '60s', 1, 'chill'],
  ['pop', 'Back to Black', 'Amy Winehouse', 241, 'en', '2000s', 2, 'chill'],
  ['pop', 'Valerie', 'Amy Winehouse', 219, 'en', '2000s', 2, 'groove'],
  ['pop', 'Rocket Man', 'Elton John', 281, 'en', '70s', 2, 'chill'],
  ['pop', 'Im Still Standing', 'Elton John', 183, 'en', '80s', 2, 'hype'],

  // ── Rock & Sing-Along Anthems ─────────────────────────────────────
  ['rock', 'Bohemian Rhapsody', 'Queen', 354, 'en', '70s', 3, 'anthem'],
  ['rock', 'Dont Stop Me Now', 'Queen', 209, 'en', '70s', 2, 'hype'],
  ['rock', 'We Are the Champions', 'Queen', 179, 'en', '70s', 2, 'anthem'],
  ['rock', 'Somebody to Love', 'Queen', 296, 'en', '70s', 3, 'anthem'],
  ['rock', 'Livin on a Prayer', 'Bon Jovi', 249, 'en', '80s', 3, 'anthem'],
  ['rock', 'Its My Life', 'Bon Jovi', 224, 'en', '2000s', 2, 'hype'],
  ['rock', 'Dont Stop Believin', 'Journey', 250, 'en', '80s', 3, 'anthem'],
  ['rock', 'Mr. Brightside', 'The Killers', 222, 'en', '2000s', 2, 'hype'],
  ['rock', 'Wonderwall', 'Oasis', 258, 'en', '90s', 1, 'anthem'],
  ['rock', 'Dont Look Back in Anger', 'Oasis', 288, 'en', '90s', 2, 'anthem'],
  ['rock', 'Smells Like Teen Spirit', 'Nirvana', 301, 'en', '90s', 2, 'hype'],
  ['rock', 'Come As You Are', 'Nirvana', 219, 'en', '90s', 1, 'groove'],
  ['rock', 'In the End', 'Linkin Park', 216, 'en', '2000s', 2, 'anthem'],
  ['rock', 'Numb', 'Linkin Park', 187, 'en', '2000s', 2, 'anthem'],
  ['rock', 'Sweet Child O Mine', 'Guns N Roses', 356, 'en', '80s', 3, 'anthem'],
  ['rock', 'Sweet Caroline', 'Neil Diamond', 203, 'en', '60s', 1, 'anthem'],
  ['rock', 'Hotel California', 'Eagles', 391, 'en', '70s', 2, 'chill'],
  ['rock', 'Zombie', 'The Cranberries', 306, 'en', '90s', 2, 'anthem'],
  ['rock', 'Seven Nation Army', 'The White Stripes', 231, 'en', '2000s', 1, 'hype'],
  ['rock', 'Creep', 'Radiohead', 238, 'en', '90s', 2, 'chill'],
  ['rock', 'Boulevard of Broken Dreams', 'Green Day', 260, 'en', '2000s', 1, 'anthem'],
  ['rock', 'Bring Me to Life', 'Evanescence', 236, 'en', '2000s', 3, 'hype'],
  ['rock', 'Take Me Home Country Roads', 'John Denver', 190, 'en', '70s', 1, 'anthem'],
  ['rock', 'Eye of the Tiger', 'Survivor', 245, 'en', '80s', 2, 'hype'],
  ['rock', 'The Final Countdown', 'Europe', 310, 'en', '80s', 2, 'anthem'],
  ['rock', 'Summer of 69', 'Bryan Adams', 216, 'en', '80s', 2, 'hype'],
  ['rock', 'I Love Rock N Roll', 'Joan Jett', 175, 'en', '80s', 1, 'hype'],
  ['rock', 'Dreams', 'Fleetwood Mac', 257, 'en', '70s', 1, 'chill'],
  ['rock', 'Californication', 'Red Hot Chili Peppers', 329, 'en', '90s', 2, 'groove'],
  ['rock', 'Do I Wanna Know', 'Arctic Monkeys', 272, 'en', '2010s', 1, 'groove'],
  ['rock', 'Highway to Hell', 'AC/DC', 208, 'en', '70s', 2, 'hype'],

  // ── Turkish Hits (Turkce Pop & Rock) ──────────────────────────────
  ['turkish', 'Simarik', 'Tarkan', 234, 'tr', '90s', 1, 'hype'],
  ['turkish', 'Dudu', 'Tarkan', 274, 'tr', '2000s', 1, 'groove'],
  ['turkish', 'Kuzu Kuzu', 'Tarkan', 235, 'tr', '2000s', 2, 'hype'],
  ['turkish', 'Olurum Sana', 'Tarkan', 245, 'tr', '90s', 2, 'hype'],
  ['turkish', 'Yolla', 'Tarkan', 252, 'tr', '2010s', 1, 'hype'],
  ['turkish', 'Gulumse', 'Sezen Aksu', 302, 'tr', '90s', 2, 'chill'],
  ['turkish', 'Tukenicez', 'Sezen Aksu', 262, 'tr', '80s', 2, 'anthem'],
  ['turkish', 'Rakkas', 'Sezen Aksu', 240, 'tr', '90s', 2, 'hype'],
  ['turkish', 'Firuze', 'Sezen Aksu', 304, 'tr', '80s', 2, 'chill'],
  ['turkish', 'Senden Daha Guzel', 'Duman', 233, 'tr', '2000s', 1, 'anthem'],
  ['turkish', 'Her Seyi Yak', 'Duman', 284, 'tr', '2000s', 2, 'anthem'],
  ['turkish', 'Bu Aksam', 'Duman', 236, 'tr', '2000s', 1, 'groove'],
  ['turkish', 'Kufi', 'Duman', 228, 'tr', '2020s', 1, 'hype'],
  ['turkish', 'Bir Derdim Var', 'Mor ve Otesi', 213, 'tr', '2000s', 2, 'anthem'],
  ['turkish', 'Cambaz', 'Mor ve Otesi', 230, 'tr', '2000s', 2, 'hype'],
  ['turkish', 'Oyunbozan', 'Mor ve Otesi', 266, 'tr', '2000s', 2, 'anthem'],
  ['turkish', 'We Could Be the Same', 'maNga', 183, 'en', '2010s', 2, 'hype'],
  ['turkish', 'Cevapsiz Sorular', 'maNga', 272, 'tr', '2000s', 2, 'anthem'],
  ['turkish', 'Bir Kadin Cizeceksin', 'maNga', 239, 'tr', '2000s', 2, 'hype'],
  ['turkish', 'Paramparca', 'Teoman', 236, 'tr', '2000s', 1, 'anthem'],
  ['turkish', 'Istanbulda Sonbahar', 'Teoman', 210, 'tr', '2000s', 1, 'chill'],
  ['turkish', 'Antidepresan', 'Mabel Matiz', 196, 'tr', '2020s', 1, 'groove'],
  ['turkish', 'Oyle Kolaysa', 'Mabel Matiz', 258, 'tr', '2010s', 2, 'groove'],
  ['turkish', 'Everyway That I Can', 'Sertab Erener', 156, 'en', '2000s', 2, 'hype'],
  ['turkish', 'Rengarenk', 'Sertab Erener', 244, 'tr', '2010s', 2, 'hype'],
  ['turkish', 'Gulpembe', 'Baris Manco', 305, 'tr', '80s', 1, 'anthem'],
  ['turkish', 'Daglar Daglar', 'Baris Manco', 225, 'tr', '70s', 1, 'anthem'],
  ['turkish', 'Ceviz Agaci', 'Cem Karaca', 260, 'tr', '80s', 2, 'anthem'],
  ['turkish', 'Tamirci Ciragi', 'Cem Karaca', 258, 'tr', '70s', 2, 'anthem'],
  ['turkish', 'Sil Bastan', 'Sebnem Ferah', 310, 'tr', '2000s', 3, 'anthem'],
  ['turkish', 'Sigara', 'Sebnem Ferah', 279, 'tr', '2000s', 2, 'chill'],
  ['turkish', 'Yakar Gecerim', 'Ajda Pekkan', 236, 'tr', '2010s', 2, 'hype'],
  ['turkish', 'Tutamiyorum Zamani', 'Kenan Dogulu', 264, 'tr', '90s', 2, 'anthem'],
  ['turkish', 'Aşkın Olayım', 'Simge', 247, 'tr', '2010s', 1, 'anthem'],

  // ── 90s / 2000s Throwbacks ────────────────────────────────────────
  ['throwback', 'I Want It That Way', 'Backstreet Boys', 213, 'en', '90s', 1, 'anthem'],
  ['throwback', 'Everybody Backstreets Back', 'Backstreet Boys', 225, 'en', '90s', 2, 'hype'],
  ['throwback', 'Toxic', 'Britney Spears', 198, 'en', '2000s', 2, 'hype'],
  ['throwback', 'Baby One More Time', 'Britney Spears', 210, 'en', '90s', 2, 'hype'],
  ['throwback', 'Oops I Did It Again', 'Britney Spears', 211, 'en', '2000s', 2, 'hype'],
  ['throwback', 'Umbrella', 'Rihanna', 275, 'en', '2000s', 2, 'anthem'],
  ['throwback', 'Diamonds', 'Rihanna', 225, 'en', '2010s', 2, 'anthem'],
  ['throwback', 'We Found Love', 'Rihanna', 215, 'en', '2010s', 1, 'hype'],
  ['throwback', 'Lose Yourself', 'Eminem', 326, 'en', '2000s', 3, 'hype'],
  ['throwback', 'Without Me', 'Eminem', 290, 'en', '2000s', 3, 'hype'],
  ['throwback', 'Wannabe', 'Spice Girls', 173, 'en', '90s', 2, 'hype'],
  ['throwback', 'Bye Bye Bye', 'NSYNC', 200, 'en', '2000s', 2, 'hype'],
  ['throwback', 'Hips Dont Lie', 'Shakira', 218, 'en', '2000s', 2, 'hype'],
  ['throwback', 'Crazy in Love', 'Beyonce', 236, 'en', '2000s', 3, 'hype'],
  ['throwback', 'Halo', 'Beyonce', 261, 'en', '2000s', 3, 'anthem'],
  ['throwback', 'Complicated', 'Avril Lavigne', 244, 'en', '2000s', 2, 'groove'],
  ['throwback', 'Sk8er Boi', 'Avril Lavigne', 204, 'en', '2000s', 2, 'hype'],
  ['throwback', 'Since U Been Gone', 'Kelly Clarkson', 188, 'en', '2000s', 3, 'anthem'],
  ['throwback', 'Hey Ya!', 'Outkast', 235, 'en', '2000s', 2, 'hype'],
  ['throwback', 'Blue Da Ba Dee', 'Eiffel 65', 223, 'en', '90s', 1, 'hype'],
  ['throwback', 'Barbie Girl', 'Aqua', 196, 'en', '90s', 1, 'hype'],
  ['throwback', 'All Star', 'Smash Mouth', 200, 'en', '90s', 1, 'hype'],
  ['throwback', 'A Thousand Miles', 'Vanessa Carlton', 237, 'en', '2000s', 2, 'anthem'],
  ['throwback', 'Yeah!', 'Usher', 250, 'en', '2000s', 2, 'hype'],

  // ── World, Latin, K-Pop & European Classics ───────────────────────
  ['world', 'Despacito', 'Luis Fonsi & Daddy Yankee', 228, 'es', '2010s', 2, 'hype'],
  ['world', 'Gangnam Style', 'PSY', 219, 'ko', '2010s', 2, 'hype'],
  ['world', 'Dynamite', 'BTS', 199, 'en', '2020s', 2, 'hype'],
  ['world', 'Kill This Love', 'BLACKPINK', 191, 'ko', '2010s', 2, 'hype'],
  ['world', 'Alors on danse', 'Stromae', 206, 'fr', '2010s', 1, 'groove'],
  ['world', 'Derniere Danse', 'Indila', 213, 'fr', '2010s', 2, 'anthem'],
  ['world', 'Beggin', 'Maneskin', 211, 'en', '2010s', 2, 'hype'],
  ['world', 'Livin la Vida Loca', 'Ricky Martin', 243, 'en', '90s', 2, 'hype'],
  ['world', 'Waka Waka', 'Shakira', 202, 'en', '2010s', 1, 'hype'],
  ['world', 'Gasolina', 'Daddy Yankee', 192, 'es', '2000s', 2, 'hype'],
  ['world', 'Bamboleo', 'Gipsy Kings', 205, 'es', '80s', 2, 'hype'],
  ['world', 'Lemon', 'Kenshi Yonezu', 255, 'ja', '2010s', 2, 'chill'],
  ['world', 'Idol', 'YOASOBI', 213, 'ja', '2020s', 3, 'hype'],
  ['world', 'Volare', 'Gipsy Kings', 218, 'it', '80s', 1, 'anthem'],

  // ── Duets & Crowd Party Hits ──────────────────────────────────────
  ['duets', 'Die With A Smile', 'Lady Gaga & Bruno Mars', 251, 'en', '2020s', 2, 'anthem'],
  ['duets', 'APT.', 'ROSE & Bruno Mars', 170, 'en', '2020s', 1, 'hype'],
  ['duets', 'Dont Go Breaking My Heart', 'Elton John & Kiki Dee', 265, 'en', '70s', 2, 'hype'],
  ['duets', 'Summer Nights', 'John Travolta & Olivia Newton-John', 216, 'en', '70s', 2, 'hype'],
  ['duets', 'Youre the One That I Want', 'John Travolta & Olivia Newton-John', 170, 'en', '70s', 2, 'hype'],
  ['duets', 'Aint No Mountain High Enough', 'Marvin Gaye & Tammi Terrell', 151, 'en', '60s', 2, 'anthem'],
  ['duets', 'Under Pressure', 'Queen & David Bowie', 248, 'en', '80s', 3, 'anthem'],
  ['duets', 'Senorita', 'Shawn Mendes & Camila Cabello', 191, 'en', '2010s', 1, 'groove'],
  ['duets', 'Love the Way You Lie', 'Eminem & Rihanna', 263, 'en', '2010s', 3, 'anthem'],
  ['duets', 'Empire State of Mind', 'Jay-Z & Alicia Keys', 276, 'en', '2000s', 3, 'anthem'],
  ['duets', 'Just Give Me a Reason', 'Pink & Nate Ruess', 242, 'en', '2010s', 2, 'anthem'],
  ['duets', 'Time of My Life', 'Bill Medley & Jennifer Warnes', 287, 'en', '80s', 2, 'anthem'],
  ['duets', 'A Whole New World', 'Brad Kane & Lea Salonga', 160, 'en', '90s', 2, 'chill'],
  ['duets', 'Let It Go', 'Idina Menzel', 224, 'en', '2010s', 3, 'anthem'],
  ['duets', 'YMCA', 'Village People', 287, 'en', '70s', 1, 'hype'],
  ['duets', 'Never Gonna Give You Up', 'Rick Astley', 213, 'en', '80s', 1, 'hype'],
  ['duets', 'September', 'Earth Wind & Fire', 215, 'en', '70s', 2, 'hype'],
  ['duets', 'I Gotta Feeling', 'Black Eyed Peas', 289, 'en', '2000s', 1, 'hype']
];

export const KARAOKE_CATALOG: KaraokeSongEntry[] = RAW_SONGS.map(([category, title, artist, durationSec, lang, era, difficulty, energy], idx) => ({
  id: `k_${idx + 1}`,
  title,
  artist,
  category,
  durationSec,
  lang,
  era,
  difficulty,
  energy,
  query: `${artist} - ${title}`
}));

const catalogById = new Map(KARAOKE_CATALOG.map(s => [s.id, s]));
const recentByGuild = new Map<string, string[]>();
const lastArtistByGuild = new Map<string, string>();
const MAX_RECENT = 36;

export function isValidKaraokeCategory(v: unknown): v is KaraokeCategory {
  return typeof v === 'string' && ['all', 'pop', 'rock', 'turkish', 'throwback', 'world', 'duets'].includes(v);
}

export function findKaraokeSongById(id: string): KaraokeSongEntry | null {
  return catalogById.get(id) ?? null;
}

export function browseKaraokeCatalog(opts: { category?: string; q?: string; lang?: string; limit?: number } = {}): KaraokeSongEntry[] {
  const cat = isValidKaraokeCategory(opts.category) ? opts.category : 'all';
  const q = (opts.q ?? '').trim().toLowerCase();
  const lang = (opts.lang ?? '').trim().toLowerCase();
  const limit = Math.min(200, Math.max(1, opts.limit ?? 160));
  return KARAOKE_CATALOG.filter(s => {
    if (cat !== 'all' && s.category !== cat) return false;
    if (lang && lang !== 'all' && s.lang !== lang) return false;
    if (q && !`${s.title} ${s.artist} ${s.era} ${s.category}`.toLowerCase().includes(q)) return false;
    return true;
  }).slice(0, limit);
}

/**
 * Smart Karaoke Selection Algorithm:
 * - Filters by category and avoids recent songs + back-to-back same artist.
 * - Weights iconic sing-along anthems and applies gentle locale affinity for 'all'.
 */
export function pickSmartKaraokeCandidates(
  guildId: string,
  opts: { category?: KaraokeCategory; locale?: string; energyHint?: KaraokeEnergy; count?: number } = {}
): KaraokeSongEntry[] {
  const category = opts.category ?? 'all';
  const count = opts.count ?? 6;
  const pool = category === 'all'
    ? KARAOKE_CATALOG
    : KARAOKE_CATALOG.filter(s => s.category === category);
  if (!pool.length) return [];

  const recent = new Set(recentByGuild.get(guildId) ?? []);
  const lastArtist = (lastArtistByGuild.get(guildId) ?? '').toLowerCase();

  let fresh = pool.filter(s => !recent.has(s.id));
  if (fresh.length < Math.min(4, pool.length)) {
    recentByGuild.delete(guildId);
    fresh = pool.slice();
  }

  const locale = (opts.locale ?? 'en').toLowerCase();
  const scored = fresh.map(s => {
    let w = 1.0;
    if (s.energy === 'anthem' || s.energy === 'hype') w += 0.35;
    if (opts.energyHint && s.energy === opts.energyHint) w += 0.45;
    if (category === 'all') {
      if (locale.startsWith('tr') && s.lang === 'tr') w += 0.35;
      else if (!locale.startsWith('tr') && s.lang === 'en') w += 0.30;
    }
    if (lastArtist && s.artist.toLowerCase() === lastArtist) w *= 0.15;
    // Weighted random key (Efraimidis-Spirakis style)
    const key = Math.pow(Math.random() || 1e-6, 1 / Math.max(0.05, w));
    return { s, key };
  });

  scored.sort((a, b) => b.key - a.key);
  return scored.slice(0, count).map(x => x.s);
}

/** Backwards-compatible wrapper used by slash command & existing callers. */
export function pickRandomKaraokeCandidates(
  guildId: string,
  category: KaraokeCategory = 'all',
  count = 5
): KaraokeSongEntry[] {
  return pickSmartKaraokeCandidates(guildId, { category, count });
}

export function rememberKaraokePick(guildId: string, songId: string): void {
  const list = recentByGuild.get(guildId) ?? [];
  list.push(songId);
  if (list.length > MAX_RECENT) list.splice(0, list.length - MAX_RECENT);
  recentByGuild.set(guildId, list);
  const entry = catalogById.get(songId);
  if (entry) lastArtistByGuild.set(guildId, entry.artist);
}
