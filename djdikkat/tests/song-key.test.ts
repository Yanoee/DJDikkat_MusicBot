// Song key + play accounting checks — `npm test`. The key must match the SQL
// expression's input (lower-cased, spaces trimmed, title when there's no link),
// sources, the end reasons and the listened clock with pauses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  endReasonFor, knownLength, listenedMs, normaliseSource, readClock, setClockPaused, songKey, sourceFromUrl, startClock, MAX_LISTENED_MS
} from '../src/services/song-key.ts';

const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest();

test('songKey: the link, lower-cased and trimmed, like LOWER(TRIM(url))', () => {
  assert.deepEqual(songKey('Any', '  HTTPS://YouTu.be/AbC  '), md5('https://youtu.be/abc'));
  assert.equal(songKey('Any', 'https://youtu.be/abc').length, 16);
  // The title doesn't matter when there is a link.
  assert.deepEqual(songKey('One', 'https://youtu.be/x'), songKey('Two', 'https://youtu.be/x'));
});

test('songKey: no link (null, empty or spaces only, like url = \'\') = "t:" + title', () => {
  assert.deepEqual(songKey('  Song Name ', null), md5('t:song name'));
  assert.deepEqual(songKey('Song Name', ''), md5('t:song name'));
  assert.deepEqual(songKey('Song Name', '   '), md5('t:song name'));
  assert.deepEqual(songKey('Song Name', undefined), md5('t:song name'));
  // SQL TRIM only drops spaces; inner spaces and other whitespace stay.
  assert.deepEqual(songKey('a  b', null), md5('t:a  b'));
  assert.deepEqual(songKey('\tx', null), md5('t:\tx'));
});

test('songKey: lower-cases like MariaDB (Turkish İ = i, Σ = σ anywhere)', () => {
  assert.deepEqual(songKey('İstanbul Işık', null), md5('t:istanbul işık'));
  assert.deepEqual(songKey('ΟΔΟΣ', null), md5('t:οδοσ'));
});

test('sourceFromUrl: services by host, other links http, files local', () => {
  assert.equal(sourceFromUrl('https://www.youtube.com/watch?v=x'), 'youtube');
  assert.equal(sourceFromUrl('https://music.youtube.com/watch?v=x'), 'youtube');
  assert.equal(sourceFromUrl('https://youtu.be/x'), 'youtube');
  assert.equal(sourceFromUrl('HTTPS://M.YOUTUBE.COM/watch?v=x'), 'youtube');
  assert.equal(sourceFromUrl('https://open.spotify.com/track/1'), 'spotify');
  assert.equal(sourceFromUrl('https://soundcloud.com/a/b'), 'soundcloud');
  assert.equal(sourceFromUrl('https://www.deezer.com/track/1'), 'deezer');
  assert.equal(sourceFromUrl('https://music.apple.com/us/album/x'), 'applemusic');
  assert.equal(sourceFromUrl('https://artist.bandcamp.com/track/x'), 'bandcamp');
  assert.equal(sourceFromUrl('https://www.twitch.tv/name'), 'twitch');
  assert.equal(sourceFromUrl('https://example.com/a.mp3'), 'http');
  assert.equal(sourceFromUrl('http://radio.example:8000/stream'), 'http');
  assert.equal(sourceFromUrl('/home/apps/music/a.mp3'), 'local');
  assert.equal(sourceFromUrl('file:///a.mp3'), 'local');
  assert.equal(sourceFromUrl(null), 'other');
  assert.equal(sourceFromUrl('  '), 'other');
  assert.equal(sourceFromUrl('ytsearch:abc'), 'other');
});

test('sourceFromUrl: look-alike hosts are not the service', () => {
  assert.equal(sourceFromUrl('https://youtube.com.evil.example/x'), 'http');
  assert.equal(sourceFromUrl('https://notyoutube.com/x'), 'http');
  assert.equal(sourceFromUrl('https://user@youtube.com/x'), 'http');
  assert.equal(sourceFromUrl('https://evil.example/?u=https://youtube.com/'), 'http');
  assert.equal(sourceFromUrl('https://youtube.com:443/watch'), 'youtube');
});

test('normaliseSource: NodeLink names first, the link when the name is unknown', () => {
  assert.equal(normaliseSource('youtube', null), 'youtube');
  assert.equal(normaliseSource('ytmusic', null), 'youtube');
  assert.equal(normaliseSource('Apple Music', null), 'applemusic');
  assert.equal(normaliseSource('http', 'https://example.com/x.mp3'), 'http');
  assert.equal(normaliseSource('local', '/x.mp3'), 'local');
  assert.equal(normaliseSource('somethingnew', 'https://open.spotify.com/track/1'), 'spotify');
  assert.equal(normaliseSource(null, null), 'other');
});

test('endReasonFor: what was asked wins, load failures are errors, a plain end is finished', () => {
  assert.equal(endReasonFor('finished', null), 'finished');
  assert.equal(endReasonFor('', null), 'finished');
  assert.equal(endReasonFor('crossfading', null), 'finished');
  assert.equal(endReasonFor('GAPLESS', null), 'finished');
  assert.equal(endReasonFor('stopped', 'skipped'), 'skipped');           // skip button / command / panel
  assert.equal(endReasonFor('crossfading', 'skipped'), 'skipped');       // skip that blends in
  assert.equal(endReasonFor('stopped', 'stopped'), 'stopped');           // Stop
  assert.equal(endReasonFor('stopped', 'error'), 'error');               // stuck song
  assert.equal(endReasonFor('stopped', null), 'stopped');                // a stop nobody asked for
  assert.equal(endReasonFor('loadFailed', null), 'error');
  assert.equal(endReasonFor('LOAD_FAILED', 'skipped'), 'error');
  assert.equal(endReasonFor('cleanup', null), 'error');
});

test('listened clock: pauses don\'t count, double pause/resume is harmless', () => {
  const c = startClock(1000);
  assert.equal(readClock(c, 61_000), 60_000);
  setClockPaused(c, true, 61_000);
  setClockPaused(c, true, 70_000);           // already paused
  assert.equal(readClock(c, 500_000), 60_000);
  setClockPaused(c, false, 500_000);
  setClockPaused(c, false, 510_000);         // already playing: keeps the first resume
  assert.equal(readClock(c, 530_000), 90_000);
  const paused = startClock(0, true);
  assert.equal(readClock(paused, 99_999), 0);
  setClockPaused(paused, false, 100_000);
  assert.equal(readClock(paused, 105_000), 5000);
});

test('listenedMs: capped at the song\'s length, streams at 24 h, never negative', () => {
  const c = startClock(0);
  assert.equal(listenedMs(c, 300_000, 200_000), 200_000);
  assert.equal(listenedMs(c, 150_000, 200_000), 150_000);
  assert.equal(listenedMs(c, 2 * MAX_LISTENED_MS, null), MAX_LISTENED_MS);
  assert.equal(listenedMs(startClock(1000), 0, 200_000), 0);   // clock went backwards
});

test('knownLength: streams and nonsense are null', () => {
  assert.equal(knownLength(215_000, false), 215_000);
  assert.equal(knownLength(215_000, true), null);
  assert.equal(knownLength(0, false), null);
  assert.equal(knownLength(Number.MAX_SAFE_INTEGER, false), null);
  assert.equal(knownLength(undefined, false), null);
});
