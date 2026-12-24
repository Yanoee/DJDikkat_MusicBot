/************************************************************
 * DJ DIKKAT - Music Bot
 * Strict Karaoke Song Eligibility Engine
 * Prevents karaoke mode from running on meme videos, long
 * mixes, podcasts, live streams, instrumentals, tempo-edited
 * uploads, or fuzzy mismatched LRCLIB hits.
 * Author: Yanoee
 ************************************************************/
import { cleanTrackForLyrics } from './lyrics.ts';
import type { LyricsResult } from './lyrics.ts';

export type KaraokeRejectReason =
  | 'ok'
  | 'checking'
  | 'nothing_playing'
  | 'live_stream'
  | 'duration_too_short'
  | 'duration_too_long'
  | 'non_karaoke_video'
  | 'tempo_altered'
  | 'instrumental'
  | 'no_synced_lyrics'
  | 'incomplete_lyrics'
  | 'lyrics_mismatch';

export interface KaraokeTrackInfo {
  title: string;
  author?: string;
  length: number;
  isStream?: boolean;
  sourceName?: string;
}

export interface KaraokeVerdict {
  eligible: boolean;
  checking: boolean;
  reason: KaraokeRejectReason;
  confidence: number;
}

const MIN_DURATION_MS = 45_000;
const MAX_DURATION_MS = 9 * 60 * 1000; // 9 minutes max (allows Bohemian Rhapsody / Hotel California, blocks 50m mixes)
const STUDIO_SOURCES = new Set(['spotify', 'applemusic', 'deezer', 'ytmusic']);

const NON_KARAOKE_RE = /\b(memes?|shitpost|earrape|compilation|1\s*hour|2\s*hours|10\s*hours|24\s*hours|podcast|episode|ep\.?\s*\d+|reaction|gameplay|walkthrough|playthrough|asmr|rain\s*sounds|white\s*noise|brown\s*noise|sleep\s*music|study\s*beats|lofi\s*beats|full\s*album|mixtape|dj\s*set|megamix|nonstop\s*mix|sound\s*effects?|sfx|interview|stand\s*up|comedy\s*skit|parody\s*edit|funny\s*moments|highlights|trailer|unboxing|vlog|tutorial|beats\s*to\s*relax|ambient\s*mix|chill\s*mix|type\s*beat|free\s*beat)\b/i;

const TEMPO_ALTERED_RE = /\b(sped\s*up|speed\s*up|slowed\s*(\+|and|&)?\s*reverb|slowed\s*down|nightcore|daycore|8d\s*audio|bass\s*boosted|pitched\s*(up|down)|chopped\s*and\s*screwed)\b/i;

const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'and', 've', 'bir', 'official', 'video', 'audio', 'music', 'lyrics', 'lyric', 'hd', 'hq', '4k', 'mv', 'ft', 'feat', 'remix', 'live', 'version']);

function normalizeAscii(input: string): string {
  return input
    .toLowerCase()
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(input: string): string[] {
  return normalizeAscii(input)
    .split(' ')
    .filter(w => w.length >= 2 && !STOP_WORDS.has(w));
}

export function tokenOverlap(a: string, b: string): number {
  const na = normalizeAscii(a);
  const nb = normalizeAscii(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if ((na.length >= 4 && nb.includes(na)) || (nb.length >= 4 && na.includes(nb))) return 0.9;

  const ta = tokenize(a);
  const tb = tokenize(b);
  if (!ta.length || !tb.length) return 0;
  const setA = new Set(ta);
  const setB = new Set(tb);
  let hits = 0;
  for (const w of setA) {
    if (setB.has(w)) hits++;
  }
  const minSz = Math.min(setA.size, setB.size);
  const maxSz = Math.max(setA.size, setB.size);
  // Weighted blend of containment and Jaccard so extra words don't falsely match unrelated titles
  return (hits / minSz) * 0.65 + (hits / maxSz) * 0.35;
}

/** Fast metadata-only pre-check (runs synchronously before calling LRCLIB). */
export function precheckKaraokeTrack(track: KaraokeTrackInfo): KaraokeRejectReason {
  if (track.isStream || track.sourceName === 'http' || track.sourceName === 'local') {
    return 'live_stream';
  }
  const len = Number(track.length) || 0;
  if (len > 0 && len < MIN_DURATION_MS) return 'duration_too_short';
  if (len > MAX_DURATION_MS) return 'duration_too_long';

  const combined = `${track.title} ${track.author ?? ''}`;
  if (TEMPO_ALTERED_RE.test(combined)) return 'tempo_altered';
  if (NON_KARAOKE_RE.test(combined)) return 'non_karaoke_video';

  return 'ok';
}

/** Full strict Karaoke Mode eligibility verdict combining metadata + synced lyrics quality. */
export function evaluateKaraokeEligibility(
  track: KaraokeTrackInfo | null,
  lyrics: LyricsResult | null
): KaraokeVerdict {
  if (!track) {
    return { eligible: false, checking: false, reason: 'nothing_playing', confidence: 0 };
  }
  const pre = precheckKaraokeTrack(track);
  if (pre !== 'ok') {
    return { eligible: false, checking: false, reason: pre, confidence: 0 };
  }
  if (lyrics === null) {
    return { eligible: false, checking: true, reason: 'checking', confidence: 0 };
  }
  if (lyrics.instrumental) {
    return { eligible: false, checking: false, reason: 'instrumental', confidence: 0 };
  }
  if (!lyrics.found || !lyrics.synced || lyrics.lines.length < 6) {
    return { eligible: false, checking: false, reason: 'no_synced_lyrics', confidence: 0 };
  }

  // Verify timestamp span covers real singing (reject tiny 2-second spam LRC files)
  const nonEmpty = lyrics.lines.filter(l => l.text.trim().length > 0);
  if (nonEmpty.length < 6) {
    return { eligible: false, checking: false, reason: 'incomplete_lyrics', confidence: 0 };
  }
  const spanMs = nonEmpty[nonEmpty.length - 1]!.timeMs - nonEmpty[0]!.timeMs;
  const trackMs = Number(track.length) || 0;
  if (spanMs < 20_000 || (trackMs > 60_000 && spanMs < trackMs * 0.18)) {
    return { eligible: false, checking: false, reason: 'incomplete_lyrics', confidence: 0.2 };
  }

  // Strict identity verification (anti-false-positive on YouTube meme/random searches)
  const cleaned = cleanTrackForLyrics(track.title, track.author ?? '');
  const titleSim = Math.max(
    tokenOverlap(cleaned.title, lyrics.trackName),
    tokenOverlap(track.title, lyrics.trackName)
  );
  const artistSim = cleaned.artist
    ? Math.max(
        tokenOverlap(cleaned.artist, lyrics.artistName),
        tokenOverlap(track.author ?? '', lyrics.artistName),
        tokenOverlap(track.title, lyrics.artistName)
      )
    : 0;

  const isStudio = STUDIO_SOURCES.has((track.sourceName ?? '').toLowerCase());
  if (titleSim < 0.60) {
    return { eligible: false, checking: false, reason: 'lyrics_mismatch', confidence: titleSim };
  }
  if (!isStudio && artistSim < 0.35 && titleSim < 0.85) {
    return { eligible: false, checking: false, reason: 'lyrics_mismatch', confidence: (titleSim + artistSim) / 2 };
  }

  // Tiered duration tolerance: tight on studio audio, slightly looser on official music videos with intros
  if (trackMs > 0 && lyrics.durationSec && lyrics.durationSec > 0) {
    const diffSec = Math.abs(lyrics.durationSec - trackMs / 1000);
    const maxDiff = isStudio ? 14 : (titleSim >= 0.80 && artistSim >= 0.50 ? 24 : 15);
    if (diffSec > maxDiff) {
      return { eligible: false, checking: false, reason: 'lyrics_mismatch', confidence: 0.3 };
    }
  }

  const confidence = Math.min(1, Number((titleSim * 0.65 + Math.max(artistSim, isStudio ? 0.8 : 0.4) * 0.35).toFixed(2)));
  return { eligible: true, checking: false, reason: 'ok', confidence };
}
