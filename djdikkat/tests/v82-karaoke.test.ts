// DJ DIKKAT v8.2.0 karaoke sync clock, lyric cleaning & worldwide songbook tests
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getState, syncPosition, livePositionMs } from '../src/music/state.ts';
import { cleanTrackForLyrics } from '../src/music/lyrics.ts';
import {
  KARAOKE_CATALOG,
  browseKaraokeCatalog,
  findKaraokeSongById,
  pickSmartKaraokeCandidates
} from '../src/music/karaoke-catalog.ts';

test('livePositionMs extrapolates smoothly when playing and freezes when paused', () => {
  const st = getState('900000000000000082');
  st.current = {
    encoded: 'abc',
    info: { title: 'Test', author: 'Artist', length: 200_000, isStream: false, uri: 'https://example.com/t' },
    requester: { id: '1', name: 'Tester' }
  } as never;
  st.paused = false;
  st.filter = null;

  const baseNow = Date.now() - 1500;
  syncPosition(st, 10_000, baseNow);
  const playingPos = livePositionMs(st, baseNow + 1500);
  assert.ok(playingPos >= 11_450 && playingPos <= 11_550, `expected ~11500, got ${playingPos}`);

  // When paused, position stays pinned at last synced ms
  st.paused = true;
  assert.equal(livePositionMs(st, baseNow + 8000), 10_000);

  // Never exceeds track length
  st.paused = false;
  assert.equal(livePositionMs(st, baseNow + 999_000), 200_000);
});

test('cleanTrackForLyrics strips remaster, official video, soundtrack, and topic noise', () => {
  const a = cleanTrackForLyrics('Queen - Bohemian Rhapsody (Remastered 2011) [Official Music Video]', 'Queen Official');
  assert.equal(a.title, 'Bohemian Rhapsody');
  assert.equal(a.artist, 'Queen');

  const b = cleanTrackForLyrics('Shallow (From "A Star Is Born" Soundtrack) [HD 4K]', 'Lady Gaga - Topic');
  assert.equal(b.title, 'Shallow');
  assert.equal(b.artist, 'Lady Gaga');

  const c = cleanTrackForLyrics('Billie Jean (Official Video)', 'MichaelJacksonVEVO');
  assert.equal(c.title, 'Billie Jean');
});

test('worldwide karaoke catalog has 130+ iconic tracks with search and diversity', () => {
  assert.ok(KARAOKE_CATALOG.length >= 130, `expected >= 130 tracks, got ${KARAOKE_CATALOG.length}`);
  const boh = browseKaraokeCatalog({ q: 'bohemian rhapsody' })[0];
  assert.ok(boh && boh.artist === 'Queen', 'Bohemian Rhapsody missing');
  assert.equal(findKaraokeSongById(boh.id)?.title, 'Bohemian Rhapsody');

  const bj = browseKaraokeCatalog({ q: 'billie jean' })[0];
  assert.ok(bj && bj.artist === 'Michael Jackson', 'Billie Jean missing');
  assert.equal(findKaraokeSongById(bj.id)?.title, 'Billie Jean');

  const mj = browseKaraokeCatalog({ q: 'michael jackson' });
  assert.ok(mj.length >= 3, `expected >= 3 Michael Jackson tracks, got ${mj.length}`);

  const tr = browseKaraokeCatalog({ category: 'turkish' });
  assert.ok(tr.length >= 15, `expected >= 15 Turkish hits, got ${tr.length}`);

  const picks = pickSmartKaraokeCandidates('900000000000000082', { category: 'all', count: 10 });
  assert.equal(picks.length, 10);
  const artists = new Set(picks.map(p => p.artist.toLowerCase()));
  assert.ok(artists.size >= 8, `expected strong artist diversity, got ${artists.size}/10 unique`);
});
