/************************************************************
 * DJ DIKKAT - Music Bot
 * YouTube Watch-Next ("Up Next") related videos fetcher.
 * Used by autoplay when a YouTube video is not a YouTube Music
 * track (video essays, gaming mysteries, science channels,
 * documentaries, podcasts, etc.), where ytrec falls back to
 * unrelated trending songs.
 * Author: Yanoee
 ************************************************************/
import type { Track } from 'shoukaku';

const VIDEO_ID_RE = /^[\w-]{11}$/;
const SKIP_BADGE_RE = /\b(live|shorts?|premiere|upcoming)\b/i;

/**
 * Pure. Parse a YouTube duration badge ("1:51:59", "18:42", "0:45") into ms.
 * Returns 0 for empty, non-numeric, LIVE, SHORTS, or invalid text.
 */
export function parseDurationMs(text: string | null | undefined): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed || SKIP_BADGE_RE.test(trimmed)) return 0;
  const parts = trimmed.split(':');
  if (parts.length < 2 || parts.length > 3) return 0;
  let seconds = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return 0;
    seconds = seconds * 60 + Number(part);
  }
  return seconds > 0 ? seconds * 1000 : 0;
}

interface BadgeInfo { text: string; isLive: boolean }

function readLockupBadge(lockup: any): BadgeInfo | null {
  const overlays = lockup?.contentImage?.thumbnailViewModel?.overlays;
  if (!Array.isArray(overlays)) return null;
  for (const ov of overlays) {
    const badges = ov?.thumbnailBottomOverlayViewModel?.badges
      ?? ov?.thumbnailOverlayBadgeViewModel?.thumbnailBadges;
    if (!Array.isArray(badges)) continue;
    for (const b of badges) {
      const vm = b?.thumbnailBadgeViewModel;
      if (!vm) continue;
      const style = String(vm.badgeStyle ?? '');
      const text = String(vm.text ?? '').trim();
      const isLive = /LIVE/i.test(style) || SKIP_BADGE_RE.test(text);
      if (isLive || text) return { text, isLive };
    }
  }
  return null;
}

function makeStub(id: string, title: string, author: string, length: number): Track {
  return {
    encoded: '',
    info: {
      identifier: id,
      isSeekable: true,
      author,
      length,
      isStream: false,
      position: 0,
      title,
      uri: `https://www.youtube.com/watch?v=${id}`,
      artworkUrl: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
      isrc: undefined,
      sourceName: 'youtube'
    },
    pluginInfo: {}
  } as Track;
}

/**
 * Pure (exported for tests). Extract playable non-live, non-Short video stubs
 * from a YouTube /youtubei/v1/next response.
 */
export function extractRelatedVideos(data: unknown): Track[] {
  const results = (data as any)?.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results;
  if (!Array.isArray(results)) return [];
  const out: Track[] = [];
  const seen = new Set<string>();

  for (const item of results) {
    let id = '';
    let title = '';
    let author = '';
    let lengthMs = 0;

    if (item?.lockupViewModel) {
      const l = item.lockupViewModel;
      if (l.contentType && l.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') continue;
      id = String(l.contentId ?? '');
      const meta = l.metadata?.lockupMetadataViewModel;
      title = String(meta?.title?.content ?? '').trim();
      const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows;
      author = String(rows?.[0]?.metadataParts?.[0]?.text?.content ?? '').trim();
      const badge = readLockupBadge(l);
      if (badge?.isLive) continue;
      lengthMs = parseDurationMs(badge?.text);
      // Skip items whose metadata clearly marks them as live watching or Shorts.
      const rowText = Array.isArray(rows)
        ? rows.flatMap((r: any) => (r?.metadataParts ?? []).map((p: any) => String(p?.text?.content ?? ''))).join(' ')
        : '';
      if (/\bwatching\b/i.test(rowText)) continue;
    } else if (item?.compactVideoRenderer) {
      const v = item.compactVideoRenderer;
      id = String(v.videoId ?? '');
      title = String(v.title?.simpleText ?? v.title?.runs?.[0]?.text ?? '').trim();
      author = String(v.longBylineText?.runs?.[0]?.text ?? v.shortBylineText?.runs?.[0]?.text ?? '').trim();
      const lenText = String(v.lengthText?.simpleText ?? '').trim();
      if (!lenText || SKIP_BADGE_RE.test(lenText)) continue;
      lengthMs = parseDurationMs(lenText);
    } else {
      continue;
    }

    if (!VIDEO_ID_RE.test(id) || seen.has(id) || !title || !author) continue;
    seen.add(id);
    out.push(makeStub(id, title, author, lengthMs));
  }
  return out;
}

/**
 * Fetch YouTube's Watch-Next related videos for a video ID.
 * Returns null on network/timeout failure, or [] if YouTube returned none.
 */
export async function fetchYouTubeRelated(videoId: string, timeoutMs = 4500): Promise<Track[] | null> {
  if (!VIDEO_ID_RE.test(videoId) || timeoutMs <= 0) return [];
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: JSON.stringify({
        videoId,
        context: { client: { clientName: 'WEB', clientVersion: '2.20260101.00.00', hl: 'en', gl: 'US' } }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    const data = await res.json();
    return extractRelatedVideos(data);
  } catch {
    return null;
  }
}
