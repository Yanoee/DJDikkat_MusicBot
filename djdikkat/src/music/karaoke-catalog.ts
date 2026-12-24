/************************************************************
 * DJ DIKKAT - Music Bot
 * Curated Verified Karaoke Song Catalog
 * Pre-selected iconic sing-along hits with reliable LRCLIB
 * time-synced lyrics across 5 categories, with per-guild
 * anti-repeat shuffle memory.
 * Author: Yanoee
 ************************************************************/

export type KaraokeCategory = 'all' | 'pop' | 'rock' | 'turkish' | 'throwback' | 'duets';

export interface KaraokeSongEntry {
  id: string;
  title: string;
  artist: string;
  category: Exclude<KaraokeCategory, 'all'>;
  durationSec: number;
  query: string;
}

export const KARAOKE_CATEGORIES: { id: KaraokeCategory; en: string; tr: string }[] = [
  { id: 'all',       en: 'All Hits',     tr: 'Tum Hitler' },
  { id: 'pop',       en: 'Pop Classics', tr: 'Pop Klasikler' },
  { id: 'rock',      en: 'Rock Anthems', tr: 'Rock Marslari' },
  { id: 'turkish',   en: 'Turkish Hits', tr: 'Turkce Hitler' },
  { id: 'throwback', en: '90s / 2000s',  tr: '90lar / 2000ler' },
  { id: 'duets',     en: 'Duets & Party',tr: 'Duet & Parti' }
];

const RAW_SONGS: [Exclude<KaraokeCategory, 'all'>, string, string, number][] = [
  // Global Pop & Classics
  ['pop', 'Blinding Lights', 'The Weeknd', 200],
  ['pop', 'Rolling in the Deep', 'Adele', 228],
  ['pop', 'Someone Like You', 'Adele', 285],
  ['pop', 'Hello', 'Adele', 295],
  ['pop', 'Uptown Funk', 'Mark Ronson', 270],
  ['pop', 'Just the Way You Are', 'Bruno Mars', 220],
  ['pop', 'Locked Out of Heaven', 'Bruno Mars', 233],
  ['pop', 'Grenade', 'Bruno Mars', 222],
  ['pop', 'Shape of You', 'Ed Sheeran', 233],
  ['pop', 'Perfect', 'Ed Sheeran', 263],
  ['pop', 'Bad Romance', 'Lady Gaga', 294],
  ['pop', 'Poker Face', 'Lady Gaga', 237],
  ['pop', 'Shallow', 'Lady Gaga', 215],
  ['pop', 'Dancing Queen', 'ABBA', 231],
  ['pop', 'Mamma Mia', 'ABBA', 213],
  ['pop', 'Gimme! Gimme! Gimme!', 'ABBA', 292],
  ['pop', 'Billie Jean', 'Michael Jackson', 294],
  ['pop', 'Beat It', 'Michael Jackson', 258],
  ['pop', 'Smooth Criminal', 'Michael Jackson', 257],
  ['pop', 'I Wanna Dance with Somebody', 'Whitney Houston', 291],
  ['pop', 'I Will Always Love You', 'Whitney Houston', 271],
  ['pop', 'Viva La Vida', 'Coldplay', 242],
  ['pop', 'Yellow', 'Coldplay', 266],
  ['pop', 'Fix You', 'Coldplay', 295],
  ['pop', 'Levitating', 'Dua Lipa', 203],
  ['pop', 'Dont Start Now', 'Dua Lipa', 183],
  ['pop', 'Flowers', 'Miley Cyrus', 200],
  ['pop', 'Party in the U.S.A.', 'Miley Cyrus', 202],
  ['pop', 'Shake It Off', 'Taylor Swift', 219],
  ['pop', 'Blank Space', 'Taylor Swift', 231],
  ['pop', 'Cruel Summer', 'Taylor Swift', 178],
  ['pop', 'As It Was', 'Harry Styles', 167],
  ['pop', 'Watermelon Sugar', 'Harry Styles', 174],
  ['pop', 'Take On Me', 'a-ha', 225],
  ['pop', 'Careless Whisper', 'George Michael', 300],
  ['pop', 'Africa', 'Toto', 295],
  ['pop', 'Every Breath You Take', 'The Police', 253],
  ['pop', 'Counting Stars', 'OneRepublic', 257],
  ['pop', 'Firework', 'Katy Perry', 228],
  ['pop', 'Roar', 'Katy Perry', 223],

  // Rock & Sing-Along Anthems
  ['rock', 'Bohemian Rhapsody', 'Queen', 354],
  ['rock', 'Dont Stop Me Now', 'Queen', 209],
  ['rock', 'We Are the Champions', 'Queen', 179],
  ['rock', 'Somebody to Love', 'Queen', 296],
  ['rock', 'Livin on a Prayer', 'Bon Jovi', 249],
  ['rock', 'Its My Life', 'Bon Jovi', 224],
  ['rock', 'Dont Stop Believin', 'Journey', 250],
  ['rock', 'Mr. Brightside', 'The Killers', 222],
  ['rock', 'Wonderwall', 'Oasis', 258],
  ['rock', 'Dont Look Back in Anger', 'Oasis', 288],
  ['rock', 'Smells Like Teen Spirit', 'Nirvana', 301],
  ['rock', 'Come As You Are', 'Nirvana', 219],
  ['rock', 'In the End', 'Linkin Park', 216],
  ['rock', 'Numb', 'Linkin Park', 187],
  ['rock', 'Sweet Child O Mine', 'Guns N Roses', 356],
  ['rock', 'Sweet Caroline', 'Neil Diamond', 203],
  ['rock', 'Hotel California', 'Eagles', 391],
  ['rock', 'Zombie', 'The Cranberries', 306],
  ['rock', 'Seven Nation Army', 'The White Stripes', 231],
  ['rock', 'Creep', 'Radiohead', 238],
  ['rock', 'Boulevard of Broken Dreams', 'Green Day', 260],
  ['rock', 'Bring Me to Life', 'Evanescence', 236],
  ['rock', 'Take Me Home Country Roads', 'John Denver', 190],
  ['rock', 'Eye of the Tiger', 'Survivor', 245],
  ['rock', 'The Final Countdown', 'Europe', 310],
  ['rock', 'Summer of 69', 'Bryan Adams', 216],
  ['rock', 'I Love Rock N Roll', 'Joan Jett', 175],

  // Turkish Hits (Turkce Pop & Rock)
  ['turkish', 'Simarik', 'Tarkan', 234],
  ['turkish', 'Dudu', 'Tarkan', 274],
  ['turkish', 'Kuzu Kuzu', 'Tarkan', 235],
  ['turkish', 'Olurum Sana', 'Tarkan', 245],
  ['turkish', 'Yolla', 'Tarkan', 252],
  ['turkish', 'Sendeki Ask', 'Tarkan', 250],
  ['turkish', 'Gulumse', 'Sezen Aksu', 302],
  ['turkish', 'Tukenicez', 'Sezen Aksu', 262],
  ['turkish', 'Rakkas', 'Sezen Aksu', 240],
  ['turkish', 'Senden Daha Guzel', 'Duman', 233],
  ['turkish', 'Her Seyi Yak', 'Duman', 284],
  ['turkish', 'Bu Aksam', 'Duman', 236],
  ['turkish', 'Kufi', 'Duman', 228],
  ['turkish', 'Bir Derdim Var', 'Mor ve Otesi', 213],
  ['turkish', 'Cambaz', 'Mor ve Otesi', 230],
  ['turkish', 'Oyunbozan', 'Mor ve Otesi', 266],
  ['turkish', 'We Could Be the Same', 'maNga', 183],
  ['turkish', 'Cevapsiz Sorular', 'maNga', 272],
  ['turkish', 'Bir Kadin Cizeceksin', 'maNga', 239],
  ['turkish', 'Paramparca', 'Teoman', 236],
  ['turkish', 'Istanbulda Sonbahar', 'Teoman', 210],
  ['turkish', 'Antidepresan', 'Mabel Matiz', 196],
  ['turkish', 'Oyle Kolaysa', 'Mabel Matiz', 258],
  ['turkish', 'Everyway That I Can', 'Sertab Erener', 156],
  ['turkish', 'Rengarenk', 'Sertab Erener', 244],
  ['turkish', 'Gulpembe', 'Baris Manco', 305],
  ['turkish', 'Daglar Daglar', 'Baris Manco', 225],
  ['turkish', 'Ceviz Agaci', 'Cem Karaca', 260],
  ['turkish', 'Tamirci Ciragi', 'Cem Karaca', 258],
  ['turkish', 'Yalnizlik Senfonisi', 'Sezen Aksu', 278],
  ['turkish', 'Sil Bastan', 'Sebnem Ferah', 310],
  ['turkish', 'Sigara', 'Sebnem Ferah', 279],
  ['turkish', 'Yakar Gecerim', 'Ajda Pekkan', 236],
  ['turkish', 'Firuze', 'Sezen Aksu', 304],
  ['turkish', 'Aramam', 'Ibrahim Tatlises', 248],
  ['turkish', 'Tutamiyorum Zamani', 'Kenan Dogulu', 264],

  // 90s / 2000s Throwbacks
  ['throwback', 'I Want It That Way', 'Backstreet Boys', 213],
  ['throwback', 'Everybody Backstreets Back', 'Backstreet Boys', 225],
  ['throwback', 'Toxic', 'Britney Spears', 198],
  ['throwback', 'Baby One More Time', 'Britney Spears', 210],
  ['throwback', 'Oops I Did It Again', 'Britney Spears', 211],
  ['throwback', 'Umbrella', 'Rihanna', 275],
  ['throwback', 'Diamonds', 'Rihanna', 225],
  ['throwback', 'We Found Love', 'Rihanna', 215],
  ['throwback', 'Lose Yourself', 'Eminem', 326],
  ['throwback', 'Without Me', 'Eminem', 290],
  ['throwback', 'Wannabe', 'Spice Girls', 173],
  ['throwback', 'Bye Bye Bye', 'NSYNC', 200],
  ['throwback', 'Hips Dont Lie', 'Shakira', 218],
  ['throwback', 'Whenever Wherever', 'Shakira', 196],
  ['throwback', 'Crazy in Love', 'Beyonce', 236],
  ['throwback', 'Halo', 'Beyonce', 261],
  ['throwback', 'Complicated', 'Avril Lavigne', 244],
  ['throwback', 'Sk8er Boi', 'Avril Lavigne', 204],
  ['throwback', 'Since U Been Gone', 'Kelly Clarkson', 188],
  ['throwback', 'Hey Ya!', 'Outkast', 235],
  ['throwback', 'Blue Da Ba Dee', 'Eiffel 65', 223],
  ['throwback', 'Barbie Girl', 'Aqua', 196],
  ['throwback', 'All Star', 'Smash Mouth', 200],
  ['throwback', 'A Thousand Miles', 'Vanessa Carlton', 237],

  // Duets & Party Bangers
  ['duets', 'Die With A Smile', 'Lady Gaga & Bruno Mars', 251],
  ['duets', 'APT.', 'ROSE & Bruno Mars', 170],
  ['duets', 'Dont Go Breaking My Heart', 'Elton John & Kiki Dee', 265],
  ['duets', 'Summer Nights', 'John Travolta & Olivia Newton-John', 216],
  ['duets', 'Youre the One That I Want', 'John Travolta & Olivia Newton-John', 170],
  ['duets', 'Aint No Mountain High Enough', 'Marvin Gaye & Tammi Terrell', 151],
  ['duets', 'Under Pressure', 'Queen & David Bowie', 248],
  ['duets', 'Senorita', 'Shawn Mendes & Camila Cabello', 191],
  ['duets', 'Love the Way You Lie', 'Eminem & Rihanna', 263],
  ['duets', 'Empire State of Mind', 'Jay-Z & Alicia Keys', 276],
  ['duets', 'Just Give Me a Reason', 'Pink & Nate Ruess', 242],
  ['duets', 'Time of My Life', 'Bill Medley & Jennifer Warnes', 287],
  ['duets', 'A Whole New World', 'Brad Kane & Lea Salonga', 160],
  ['duets', 'Let It Go', 'Idina Menzel', 224],
  ['duets', 'YMCA', 'Village People', 287],
  ['duets', 'Never Gonna Give You Up', 'Rick Astley', 213],
  ['duets', 'September', 'Earth Wind & Fire', 215],
  ['duets', 'I Gotta Feeling', 'Black Eyed Peas', 289],
  ['duets', 'Despacito', 'Luis Fonsi & Daddy Yankee', 228],
  ['duets', 'Gangnam Style', 'PSY', 219]
];

export const KARAOKE_CATALOG: KaraokeSongEntry[] = RAW_SONGS.map(([category, title, artist, durationSec], idx) => ({
  id: `k_${idx + 1}`,
  title,
  artist,
  category,
  durationSec,
  query: `${artist} - ${title}`
}));

const recentByGuild = new Map<string, string[]>();
const MAX_RECENT = 28;

export function isValidKaraokeCategory(v: unknown): v is KaraokeCategory {
  return typeof v === 'string' && ['all', 'pop', 'rock', 'turkish', 'throwback', 'duets'].includes(v);
}

/** Pick up to `count` shuffled verified karaoke candidates avoiding recent guild repeats. */
export function pickRandomKaraokeCandidates(
  guildId: string,
  category: KaraokeCategory = 'all',
  count = 5
): KaraokeSongEntry[] {
  const pool = category === 'all'
    ? KARAOKE_CATALOG
    : KARAOKE_CATALOG.filter(s => s.category === category);
  if (!pool.length) return [];

  const recent = new Set(recentByGuild.get(guildId) ?? []);
  let fresh = pool.filter(s => !recent.has(s.id));
  if (fresh.length < Math.min(3, pool.length)) {
    recentByGuild.delete(guildId);
    fresh = pool.slice();
  }

  // Fisher-Yates shuffle a copy
  const copy = fresh.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, count);
}

export function rememberKaraokePick(guildId: string, songId: string): void {
  const list = recentByGuild.get(guildId) ?? [];
  list.push(songId);
  if (list.length > MAX_RECENT) list.splice(0, list.length - MAX_RECENT);
  recentByGuild.set(guildId, list);
}
