/************************************************************
 * DJ DIKKAT v8.0.0 - Live Worldwide Radio Stations
 * 46 verified real stations across 16 countries with local
 * artwork logos, live online/offline health monitoring, and
 * worldwide directory search via radio-browser.info.
 * Author: Yanoee
 ************************************************************/

export interface RadioStation {
  id: string;
  name: string;
  genre: string;
  country: string;
  url: string;
  logo: string;
  online: boolean;
  checkedAt?: number;
}

interface CuratedDef {
  id: string;
  name: string;
  genre: string;
  country: string;
  url: string;
}

const CURATED_DEFS: readonly CuratedDef[] = [
  // Global & Iconic Online Stations
  { id: 'int-lofi',        name: 'Lofi Girl Radio',          genre: 'Lo-Fi',     country: 'INT', url: 'https://play.streamafrica.net/lofiradio' },
  { id: 'int-nightride',   name: 'Nightride FM',             genre: 'Synthwave', country: 'INT', url: 'https://stream.nightride.fm/nightride.mp3' },
  { id: 'int-chillsynth',  name: 'Nightride Chillsynth',     genre: 'Synthwave', country: 'INT', url: 'https://stream.nightride.fm/chillsynth.mp3' },
  { id: 'int-darksynth',   name: 'Nightride Darksynth',      genre: 'Synthwave', country: 'INT', url: 'https://stream.nightride.fm/darksynth.mp3' },

  // United Kingdom (UK)
  { id: 'gb-capital',      name: 'Capital FM UK',            genre: 'Hits',      country: 'UK',  url: 'https://media-ice.musicradio.com/CapitalMP3' },
  { id: 'gb-capitalxtra',  name: 'Capital XTRA',             genre: 'Hip-Hop',   country: 'UK',  url: 'https://media-ice.musicradio.com/CapitalXTRANationalMP3' },
  { id: 'gb-heart',        name: 'Heart UK',                 genre: 'Pop',       country: 'UK',  url: 'https://media-ice.musicradio.com/HeartLondonMP3' },
  { id: 'gb-radiox',       name: 'Radio X UK',               genre: 'Rock',      country: 'UK',  url: 'https://media-ice.musicradio.com/RadioXUKMP3' },
  { id: 'gb-classic',      name: 'Classic FM UK',            genre: 'Classical', country: 'UK',  url: 'https://media-ice.musicradio.com/ClassicFMMP3' },

  // United States (US)
  { id: 'us-hot97',        name: 'HOT 97 New York',          genre: 'Hip-Hop',   country: 'US',  url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/WQHTFM.mp3' },
  { id: 'us-paradise',     name: 'Radio Paradise',           genre: 'Rock',      country: 'US',  url: 'https://stream.radioparadise.com/aac-128' },
  { id: 'us-181hits',      name: '181.FM Power 181',         genre: 'Hits',      country: 'US',  url: 'https://listen.181fm.com/181-power_128k.mp3' },
  { id: 'us-kiis',         name: '181.FM The Beat',          genre: 'Hip-Hop',   country: 'US',  url: 'https://listen.181fm.com/181-beat_128k.mp3' },
  { id: 'us-181rock',      name: '181.FM Classic Rock',      genre: 'Rock',      country: 'US',  url: 'https://listen.181fm.com/181-eagle_128k.mp3' },
  { id: 'us-groovesalad',  name: 'SomaFM Groove Salad',      genre: 'Chill',     country: 'US',  url: 'https://ice2.somafm.com/groovesalad-128-mp3' },
  { id: 'us-vaporwaves',   name: 'SomaFM Vaporwaves',        genre: 'Synthwave', country: 'US',  url: 'https://ice2.somafm.com/vaporwaves-128-mp3' },
  { id: 'us-metal',        name: 'SomaFM Metal Detector',    genre: 'Rock',      country: 'US',  url: 'https://ice2.somafm.com/metal-128-mp3' },
  { id: 'us-defcon',       name: 'SomaFM DEF CON Radio',     genre: 'Gaming',    country: 'US',  url: 'https://ice2.somafm.com/defcon-128-mp3' },

  // Germany (DE)
  { id: 'de-1live',        name: 'WDR 1LIVE',                genre: 'Hits',      country: 'DE',  url: 'https://wdr-1live-live.icecastssl.wdr.de/wdr/1live/live/mp3/128/stream.mp3' },
  { id: 'de-sunshine',     name: 'Sunshine Live',            genre: 'Club',      country: 'DE',  url: 'https://stream.sunshine-live.de/live/mp3-192/stream.sunshine-live.de/' },
  { id: 'de-antenne',      name: 'Antenne Bayern',           genre: 'Pop',       country: 'DE',  url: 'https://stream.antenne.de/antenne' },
  { id: 'de-rockant',      name: 'Rock Antenne',             genre: 'Rock',      country: 'DE',  url: 'https://stream.rockantenne.de/rockantenne/stream/mp3' },

  // France (FR)
  { id: 'fr-nrj',          name: 'NRJ France',               genre: 'Hits',      country: 'FR',  url: 'https://scdn.nrjaudio.fm/adwz2/fr/30001/mp3_128.mp3' },
  { id: 'fr-skyrock',      name: 'Skyrock France',           genre: 'Hip-Hop',   country: 'FR',  url: 'https://icecast.skyrock.net/s/natio_mp3_128k' },
  { id: 'fr-fip',          name: 'FIP Radio France',         genre: 'Jazz',      country: 'FR',  url: 'https://icecast.radiofrance.fr/fip-midfi.mp3' },
  { id: 'fr-fip-elec',     name: 'FIP Electro',              genre: 'Club',      country: 'FR',  url: 'https://icecast.radiofrance.fr/fipelectro-midfi.mp3' },
  { id: 'fr-nova',         name: 'Radio Nova France',        genre: 'Chill',     country: 'FR',  url: 'https://novazz.ice.infomaniak.ch/novazz-128.mp3' },

  // Netherlands (NL)
  { id: 'nl-slam',         name: 'SLAM! NL',                 genre: 'Club',      country: 'NL',  url: 'https://stream.slam.nl/slam_mp3' },
  { id: 'nl-qmusic',       name: 'Qmusic NL',                genre: 'Pop',       country: 'NL',  url: 'https://icecast-qmusicnl-cdp.triple-it.nl/Qmusic_nl_live.mp3' },

  // Spain (ES)
  { id: 'es-los40',        name: 'LOS40 Spain',              genre: 'Hits',      country: 'ES',  url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40.mp3' },
  { id: 'es-los40dance',   name: 'LOS40 Dance',              genre: 'Club',      country: 'ES',  url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40_DANCE.mp3' },

  // Italy (IT)
  { id: 'it-rtl1025',      name: 'RTL 102.5 Italy',          genre: 'Pop',       country: 'IT',  url: 'https://streamingv2.shoutcast.com/rtl-1025' },
  { id: 'it-rds',          name: 'RDS 100% Grandi Successi', genre: 'Hits',      country: 'IT',  url: 'https://icstream.rds.radio/rds' },

  // Brazil (BR)
  { id: 'br-mixfm',        name: 'Radio Mix FM Sao Paulo',   genre: 'Pop',       country: 'BR',  url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/MIXFM_SAOPAULOAAC.aac' },
  { id: 'br-bossajazz',    name: 'Bossa Jazz Brasil',        genre: 'Jazz',      country: 'BR',  url: 'https://centova5.transmissaodigital.com:20104/stream' },

  // Canada, Australia, Sweden, Poland, Greece
  { id: 'ca-virgin',       name: 'Virgin Radio Toronto',     genre: 'Hits',      country: 'CA',  url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/CKFMFMAAC.aac' },
  { id: 'au-triplej',      name: 'ABC triple j Australia',   genre: 'Hits',      country: 'AU',  url: 'https://mediaserviceslive.akamaized.net/hls/live/2038308/triplejnsw/masterhq.m3u8' },
  { id: 'se-rixfm',        name: 'RIX FM Sweden',            genre: 'Hits',      country: 'SE',  url: 'https://fm01-ice.stream.khz.se/fm01_mp3' },
  { id: 'pl-rmffm',        name: 'RMF FM Poland',            genre: 'Pop',       country: 'PL',  url: 'https://rs6-krk2.rmfstream.pl/rmf_fm' },
  { id: 'pl-eska',         name: 'Radio ESKA Poland',        genre: 'Hits',      country: 'PL',  url: 'https://ic1.smcdn.pl/2380-1.mp3' },
  { id: 'gr-kiss',         name: 'Kiss 92.9 Athens',         genre: 'Pop',       country: 'GR',  url: 'https://kissfm.live24.gr/kissfmathens' },

  // Japan & South Korea (JP / KR)
  { id: 'int-listenmoe',   name: 'LISTEN.moe J-Pop',         genre: 'Anime',     country: 'JP',  url: 'https://listen.moe/stream' },
  { id: 'int-kpop',        name: 'LISTEN.moe K-Pop',         genre: 'Pop',       country: 'KR',  url: 'https://listen.moe/kpop/stream' },

  // Turkey (TR - Top 5 Icons)
  { id: 'tr-powerturk',    name: 'PowerTurk FM',             genre: 'Turkish',   country: 'TR',  url: 'https://listen.powerapp.com.tr/powerturk/mpeg/icecast.audio' },
  { id: 'tr-kralpop',      name: 'Kral Pop Radyo',           genre: 'Turkish',   country: 'TR',  url: 'https://dygedge.radyotvonline.net/kralpop/playlist.m3u8' },
  { id: 'tr-metrofm',      name: 'Metro FM',                 genre: 'Hits',      country: 'TR',  url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/METRO_FM_SC' },
  { id: 'tr-joyturk',      name: 'JoyTurk FM',               genre: 'Turkish',   country: 'TR',  url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/JOY_TURK_SC' },
  { id: 'tr-alemfm',       name: 'Alem FM',                  genre: 'Turkish',   country: 'TR',  url: 'https://turkmedya.radyotvonline.net/alemfmaac' }
];

const healthMap = new Map<string, { online: boolean; checkedAt: number }>();
const HEALTH_TTL_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 3800;
let lastSweepAt = 0;
let sweepPromise: Promise<void> | null = null;

function toStation(d: CuratedDef): RadioStation {
  const h = healthMap.get(d.url);
  return {
    ...d,
    logo: `/img/radio/${d.id}.png`,
    online: h ? h.online : true,
    checkedAt: h?.checkedAt
  };
}

export const CURATED_STATIONS: readonly RadioStation[] = CURATED_DEFS.map(toStation);

export function setStationHealth(url: string, online: boolean): void {
  healthMap.set(url, { online, checkedAt: Date.now() });
}

async function probeUrl(url: string): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'DJDIKKAT/8.0 (https://www.djdikkat.com)', 'Icy-MetaData': '0' }
    });
    const ok = res.status >= 200 && res.status < 400;
    await res.body?.cancel().catch(() => {});
    return ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Background health sweep for all curated stations (at most once every 5 minutes). */
export function ensureHealthSweep(): void {
  const now = Date.now();
  if (sweepPromise || (lastSweepAt > 0 && now - lastSweepAt < HEALTH_TTL_MS)) return;
  lastSweepAt = now;
  sweepPromise = (async () => {
    const batchSize = 8;
    for (let i = 0; i < CURATED_DEFS.length; i += batchSize) {
      const slice = CURATED_DEFS.slice(i, i + batchSize);
      await Promise.all(slice.map(async d => {
        const ok = await probeUrl(d.url);
        healthMap.set(d.url, { online: ok, checkedAt: Date.now() });
      }));
    }
  })().finally(() => { sweepPromise = null; });
}

export function getCuratedStations(): RadioStation[] {
  ensureHealthSweep();
  return CURATED_DEFS.map(toStation);
}

const SEARCH_TIMEOUT_MS = 4500;
const searchCache = new Map<string, { at: number; list: RadioStation[] }>();
const CACHE_TTL_MS = 10 * 60 * 1000;
const BLOCKED_HOSTS = ['duhnet.tv'];

function isSafeHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 400) return false;
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    if (u.protocol !== 'https:') return false;
    if (h === 'localhost' || h.endsWith('.localhost') || /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.startsWith('[')) return false;
    if (BLOCKED_HOSTS.some(b => h === b || h.endsWith(`.${b}`))) return false;
    return true;
  } catch {
    return false;
  }
}

export function findCuratedStation(query: string): RadioStation | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const hit = CURATED_DEFS.find(s =>
    s.id === q || s.url === query.trim() || s.name.toLowerCase().includes(q) || s.genre.toLowerCase().includes(q)
  );
  return hit ? toStation(hit) : null;
}

/** Searches curated presets first, then queries radio-browser.info for live HTTPS stations worldwide. */
export async function searchRadioStations(rawQuery: string, limit = 50): Promise<RadioStation[]> {
  ensureHealthSweep();
  const q = rawQuery.trim();
  if (!q) return getCuratedStations();

  const ql = q.toLowerCase();
  const local = CURATED_DEFS
    .filter(s => s.id.includes(ql) || s.name.toLowerCase().includes(ql) || s.genre.toLowerCase().includes(ql) || s.country.toLowerCase() === ql)
    .map(toStation);

  const hit = searchCache.get(ql);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return [...local, ...hit.list].slice(0, limit);
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT_MS);
  try {
    const api = `https://de1.api.radio-browser.info/json/stations/search?name=${encodeURIComponent(q)}&limit=24&order=clickcount&reverse=true`;
    const res = await fetch(api, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'DJDIKKAT/8.0 (https://www.djdikkat.com)' }
    });
    if (!res.ok) return local.slice(0, limit);
    const raw = await res.json() as Array<{
      stationuuid?: string; name?: string; tags?: string; countrycode?: string;
      url_resolved?: string; lastcheckok?: number;
    }>;
    const seen = new Set(local.map(s => s.url));
    const remote: RadioStation[] = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const url = item.url_resolved;
      if (!isSafeHttpsUrl(url) || seen.has(url)) continue;
      if (/\.pls(\?|$)/i.test(url)) continue;
      const name = (item.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 70);
      if (!name) continue;
      seen.add(url);
      remote.push({
        id: item.stationuuid ?? url.slice(0, 24),
        name,
        genre: (item.tags ?? '').split(',')[0]?.trim().slice(0, 22) || 'Radio',
        country: (item.countrycode ?? 'INT').toUpperCase().slice(0, 4),
        url,
        logo: '',
        online: item.lastcheckok === 1
      });
    }
    if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value!);
    searchCache.set(ql, { at: Date.now(), list: remote });
    return [...local, ...remote].slice(0, limit);
  } catch {
    return local.slice(0, limit);
  } finally {
    clearTimeout(timer);
  }
}
