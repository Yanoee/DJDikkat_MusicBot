import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from 'shoukaku';
import { parseDurationMs, extractRelatedVideos } from '../src/music/yt-related.ts';
import { isPoisonedYtRec, pickSimilar, type Seed } from '../src/music/autoplay.ts';

function mkTrack(id: string, title: string, author: string, opts: Partial<Track['info']> & { encoded?: string } = {}): Track {
  return {
    encoded: opts.encoded ?? `enc-${id}`,
    info: {
      identifier: id,
      isSeekable: true,
      author,
      length: opts.length ?? 200_000,
      isStream: opts.isStream ?? false,
      position: 0,
      title,
      uri: opts.uri ?? `https://www.youtube.com/watch?v=${id}`,
      artworkUrl: undefined,
      isrc: undefined,
      sourceName: opts.sourceName ?? 'youtube'
    },
    pluginInfo: {}
  } as Track;
}

describe('yt-related parser', () => {
  it('parses MM:SS and H:MM:SS durations and rejects LIVE/SHORTS', () => {
    assert.equal(parseDurationMs('18:42'), (18 * 60 + 42) * 1000);
    assert.equal(parseDurationMs('1:51:59'), (3600 + 51 * 60 + 59) * 1000);
    assert.equal(parseDurationMs('0:45'), 45_000);
    assert.equal(parseDurationMs('LIVE'), 0);
    assert.equal(parseDurationMs('SHORTS'), 0);
    assert.equal(parseDurationMs(''), 0);
  });

  it('extracts lockupViewModel and compactVideoRenderer and skips LIVE/Shorts/duplicates', () => {
    const payload = {
      contents: {
        twoColumnWatchNextResults: {
          secondaryResults: {
            secondaryResults: {
              results: [
                {
                  lockupViewModel: {
                    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                    contentId: '3KzooXHOyRg',
                    contentImage: {
                      thumbnailViewModel: {
                        overlays: [{
                          thumbnailBottomOverlayViewModel: {
                            badges: [{ thumbnailBadgeViewModel: { text: '1:51:59', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT' } }]
                          }
                        }]
                      }
                    },
                    metadata: {
                      lockupMetadataViewModel: {
                        title: { content: 'The Skyrim Mysteries Iceberg (Part 2)' },
                        metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'EpicNate' } }] }] } }
                      }
                    }
                  }
                },
                {
                  lockupViewModel: {
                    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                    contentId: 'Live1234567',
                    contentImage: {
                      thumbnailViewModel: {
                        overlays: [{
                          thumbnailBottomOverlayViewModel: {
                            badges: [{ thumbnailBadgeViewModel: { text: 'LIVE', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' } }]
                          }
                        }]
                      }
                    },
                    metadata: {
                      lockupMetadataViewModel: {
                        title: { content: '24/7 Live Radio' },
                        metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'StreamChannel' } }] }] } }
                      }
                    }
                  }
                },
                {
                  lockupViewModel: {
                    contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
                    contentId: 'PL123456789'
                  }
                },
                {
                  compactVideoRenderer: {
                    videoId: 'qH-tc49m_hY',
                    title: { simpleText: 'The Craziest Scandal in Math Right Now' },
                    longBylineText: { runs: [{ text: 'fern' }] },
                    lengthText: { simpleText: '24:10' }
                  }
                },
                {
                  // duplicate of first video
                  compactVideoRenderer: {
                    videoId: '3KzooXHOyRg',
                    title: { simpleText: 'Duplicate' },
                    longBylineText: { runs: [{ text: 'EpicNate' }] },
                    lengthText: { simpleText: '1:51:59' }
                  }
                }
              ]
            }
          }
        }
      }
    };

    const items = extractRelatedVideos(payload);
    assert.equal(items.length, 2);
    assert.equal(items[0]!.info.identifier, '3KzooXHOyRg');
    assert.equal(items[0]!.info.author, 'EpicNate');
    assert.equal(items[0]!.info.length, (3600 + 51 * 60 + 59) * 1000);
    assert.equal(items[0]!.encoded, '');
    assert.equal(items[1]!.info.identifier, 'qH-tc49m_hY');
    assert.equal(items[1]!.info.author, 'fern');
    assert.equal(items[1]!.info.length, (24 * 60 + 10) * 1000);
  });
});

describe('video-aware autoplay', () => {
  it('detects poisoned ytrec fallback (Stray Kids for EpicNate)', () => {
    const seed = mkTrack('SCHpzvmw_PU', "Chiliad - Gaming's Greatest Mystery", 'EpicNate', { length: 3619_000 });
    const strayKids = [
      mkTrack('sk111111111', 'Eternity', 'Stray Kids'),
      mkTrack('sk222222222', 'VOLCANO', 'Stray Kids')
    ];
    assert.equal(isPoisonedYtRec(strayKids, seed), true);

    const realMatch = [
      mkTrack('en111111111', 'Fallout Mysteries', 'EpicNate'),
      mkTrack('sk111111111', 'Eternity', 'Stray Kids')
    ];
    assert.equal(isPoisonedYtRec(realMatch, seed), false);
  });

  it('picks related gaming creators + EpicNate instead of Stray Kids in familiar mode', async () => {
    const seed: Seed = {
      track: mkTrack('SCHpzvmw_PU', "Chiliad - Gaming's Greatest Mystery", 'EpicNate', { length: 3619_000 }),
      weight: 1
    };
    const watchStubs = [
      mkTrack('3KzooXHOyRg', 'The Skyrim Mysteries Iceberg (Part 2)', 'EpicNate', { encoded: '', length: 4200_000 }),
      mkTrack('mTolQeOISoA', "Was Rockstar Lying About GTA6's Rooftops?", 'Any Austin', { encoded: '', length: 1400_000 }),
      mkTrack('vjsw8yKWOOM', 'The Truth Behind The Epsilon Program - GTA V', 'Fizhy', { encoded: '', length: 1800_000 }),
      mkTrack('9AnI5jxL-us', 'GTA V Final Mystery (Mt. Chiliad)', 'oddheader', { encoded: '', length: 1200_000 }),
      mkTrack('U2AOs8Tyo00', "Fallout's Mysterious Strangers", 'EpicNate', { encoded: '', length: 2400_000 })
    ];
    const resolvedByUri = new Map(watchStubs.map(t => [t.info.uri!, { ...t, encoded: `live-${t.info.identifier}` }]));

    const resolve = async (id: string) => {
      if (id.startsWith('ytrec:')) {
        return { loadType: 'playlist', data: { tracks: [mkTrack('sk111111111', 'Eternity', 'Stray Kids'), mkTrack('sk222222222', 'VOLCANO', 'Stray Kids')] } } as any;
      }
      if (id.includes('list=RD')) return { loadType: 'empty', data: {} } as any;
      if (id.startsWith('spsearch:')) return { loadType: 'empty', data: {} } as any;
      const live = resolvedByUri.get(id);
      return live ? { loadType: 'track', data: live } as any : { loadType: 'empty', data: {} } as any;
    };

    const picks = await pickSimilar(resolve, [seed], new Set(), {
      count: 5,
      style: 'familiar',
      maxLengthMs: 10 * 60_000,
      relatedFetcher: async () => watchStubs
    });

    assert.equal(picks.length, 5);
    assert.ok(picks.every(p => p.track.info.author !== 'Stray Kids'));
    assert.ok(picks.every(p => p.track.encoded.startsWith('live-')));
    const authors = new Set(picks.map(p => p.track.info.author));
    assert.ok(authors.has('EpicNate'));
    assert.ok(authors.has('Any Austin'));
    assert.ok(authors.has('oddheader'));
  });

  it('picks fern / Veritasium / Be Smart for Vsauce in discover mode', async () => {
    const seed: Seed = {
      track: mkTrack('s86-Z-CbaHA', 'The Banach-Tarski Paradox', 'Vsauce', { length: 1440_000 }),
      weight: 1
    };
    const watchStubs = [
      mkTrack('ffUnNaQTfZE', 'Supertasks', 'Vsauce', { encoded: '', length: 1200_000 }),
      mkTrack('qH-tc49m_hY', 'The Craziest Scandal in Math Right Now', 'fern', { encoded: '', length: 1500_000 }),
      mkTrack('08qlns-fS5o', "Your Cells Don't Look Like This", 'Be Smart', { encoded: '', length: 900_000 }),
      mkTrack('094y1Z2wpJg', 'The Simplest Math Problem No One Can Solve', 'Veritasium', { encoded: '', length: 1320_000 })
    ];
    const resolvedByUri = new Map(watchStubs.map(t => [t.info.uri!, { ...t, encoded: `live-${t.info.identifier}` }]));

    const resolve = async (id: string) => {
      if (id.startsWith('ytrec:')) return { loadType: 'playlist', data: { tracks: [mkTrack('pop11111111', 'Random Pop', 'Pop Star')] } } as any;
      if (id.includes('list=RD') || id.startsWith('spsearch:')) return { loadType: 'empty', data: {} } as any;
      const live = resolvedByUri.get(id);
      return live ? { loadType: 'track', data: live } as any : { loadType: 'empty', data: {} } as any;
    };

    const picks = await pickSimilar(resolve, [seed], new Set(), {
      count: 3,
      style: 'discover',
      relatedFetcher: async () => watchStubs
    });

    assert.equal(picks.length, 3);
    const authors = picks.map(p => p.track.info.author);
    assert.ok(authors.includes('fern'));
    assert.ok(authors.includes('Veritasium'));
    assert.ok(!authors.includes('Random Pop'));
  });

  it('keeps normal music autoplay untouched when ytmix has real music tracks', async () => {
    let watchCalled = false;
    const seed: Seed = {
      track: mkTrack('dQw4w9WgXcQ', 'Never Gonna Give You Up', 'Rick Astley', { length: 213_000, sourceName: 'youtube' }),
      weight: 1
    };
    const musicRec = [
      mkTrack('ra111111111', 'Together Forever', 'Rick Astley', { length: 205_000 }),
      mkTrack('ah111111111', 'Take On Me', 'a-ha', { length: 225_000 })
    ];
    const resolve = async (id: string) => {
      if (id.startsWith('ytrec:') || id.includes('list=RD')) return { loadType: 'playlist', data: { tracks: musicRec } } as any;
      return { loadType: 'empty', data: {} } as any;
    };

    const picks = await pickSimilar(resolve, [seed], new Set(), {
      count: 2,
      style: 'mix',
      relatedFetcher: async () => { watchCalled = true; return []; }
    });

    assert.equal(watchCalled, false);
    assert.equal(picks.length, 2);
    assert.equal(picks[0]!.track.info.title, 'Together Forever');
  });
});
