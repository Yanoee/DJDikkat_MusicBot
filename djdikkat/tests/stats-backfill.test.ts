// Stats backfill checks — `npm test`. No DB: the SQL twin of sourceFromUrl
// uses the same patterns, the pause rules for the length lookups, and which
// links get looked up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_SQL, canLookUp, lookupPause, sourceSql } from '../src/services/stats-backfill.ts';
import { SOURCE_PATTERNS, sourceFromUrl } from '../src/services/song-key.ts';

// 2026-11-16 at hh:mm TRT (UTC+3), as epoch ms.
const trt = (hh: number, mm: number, ss = 0) => Date.UTC(2026, 10, 16, hh - 3, mm, ss);

test('KEY_SQL is the contract expression', () => {
  assert.equal(KEY_SQL, "UNHEX(MD5(IF(url IS NULL OR url = '', CONCAT('t:', LOWER(TRIM(title))), LOWER(TRIM(url)))))");
});

test('sourceSql: one parameter per placeholder, the same patterns in the same order as JS', () => {
  const { sql, params } = sourceSql();
  assert.equal(sql.split('?').length - 1, params.length);
  SOURCE_PATTERNS.forEach(([key, re], i) => {
    assert.equal(params[i * 2], re);
    assert.equal(params[i * 2 + 1], key);
  });
  assert.equal(params.at(-2), '^https?://');
  // Each pattern alone decides its source, as the first matching WHEN does in SQL.
  const samples: Record<string, string> = {
    youtube: 'https://youtube.com/x', spotify: 'https://open.spotify.com/x', soundcloud: 'https://soundcloud.com/x',
    deezer: 'https://deezer.com/x', applemusic: 'https://music.apple.com/x', bandcamp: 'https://a.bandcamp.com/x', twitch: 'https://twitch.tv/x'
  };
  for (const [key, re] of SOURCE_PATTERNS) {
    assert.ok(new RegExp(re).test(samples[key]!), key);
    assert.equal(sourceFromUrl(samples[key]), key);
  }
});

test('lookupPause: waits through 03:50–04:40 TRT (the NodeLink updater), to the minute', () => {
  assert.equal(lookupPause(trt(3, 49, 59), 0), 0);
  assert.equal(lookupPause(trt(3, 50), 0), 50 * 60_000);
  assert.equal(lookupPause(trt(4, 0, 30), 0), 39 * 60_000 + 30_000);
  assert.equal(lookupPause(trt(4, 40), 0), 0);
  assert.equal(lookupPause(trt(15, 0), 0), 0);
});

test('lookupPause: more than 15 servers playing waits a minute', () => {
  assert.equal(lookupPause(trt(12, 0), 15), 0);
  assert.equal(lookupPause(trt(12, 0), 16), 60_000);
  // The updater window wins (longer).
  assert.ok(lookupPause(trt(4, 0), 40) > 60_000);
});

test('canLookUp: only YouTube, SoundCloud, Spotify and Deezer links', () => {
  assert.equal(canLookUp('https://www.youtube.com/watch?v=x'), true);
  assert.equal(canLookUp('https://soundcloud.com/a/b'), true);
  assert.equal(canLookUp('https://open.spotify.com/track/1'), true);
  assert.equal(canLookUp('https://www.deezer.com/track/1'), true);
  assert.equal(canLookUp('https://music.apple.com/x'), false);
  assert.equal(canLookUp('https://example.com/a.mp3'), false);
  assert.equal(canLookUp('/local/a.mp3'), false);
  assert.equal(canLookUp(null), false);
});
