// Playback health — `npm test`. The start / failure log behind /health and the
// updater's watch window, the owner alarm rule, the owner DM cooldown, and when
// the restart save may overwrite the last one. No DB, no Discord.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alarmDue, createPlaybackLog, sourceKey } from '../src/music/health.ts';
import { cooldownOver } from '../src/services/owner-notify.ts';
import { mayOverwrite } from '../src/music/resume.ts';

const MIN = 60_000;
const T0 = 1_800_000_000_000;

test('sourceKey: one short lower-case word, unknown without a name', () => {
  assert.equal(sourceKey('YouTube'), 'youtube');
  assert.equal(sourceKey('apple-music'), 'applemusic');
  assert.equal(sourceKey(undefined), 'unknown');
  assert.equal(sourceKey('  '), 'unknown');
  assert.equal(sourceKey('x'.repeat(40)).length, 16);
});

test('since: counts starts and failures from a moment on, by source and reason', () => {
  const log = createPlaybackLog();
  log.add({ at: T0, ok: true, source: 'youtube', reason: null });
  log.add({ at: T0 + MIN, ok: false, source: 'youtube', reason: 'load_failed' });
  log.add({ at: T0 + 2 * MIN, ok: false, source: 'spotify', reason: 'exception' });
  log.add({ at: T0 + 3 * MIN, ok: true, source: 'spotify', reason: null });
  const all = log.since(T0, T0 + 4 * MIN);
  assert.equal(all.starts, 2);
  assert.equal(all.failures, 2);
  assert.deepEqual(all.byReason, { load_failed: 1, exception: 1 });
  assert.deepEqual(all.bySource, { youtube: { starts: 1, failures: 1 }, spotify: { starts: 1, failures: 1 } });
  const later = log.since(T0 + 2 * MIN, T0 + 4 * MIN);
  assert.equal(later.starts, 1);
  assert.equal(later.failures, 1);
  assert.deepEqual(later.byReason, { exception: 1 });
});

test('health: 10 and 60 minute windows, ratio null with nothing in the window', () => {
  const log = createPlaybackLog();
  const now = T0 + 70 * MIN;
  assert.equal(log.health(now).ratio10m, null);
  log.add({ at: T0, ok: false, source: 'youtube', reason: 'stuck' });             // 70 min ago: in neither
  log.add({ at: now - 30 * MIN, ok: true, source: 'youtube', reason: null });    // 60 min window only
  log.add({ at: now - 5 * MIN, ok: true, source: 'youtube', reason: null });
  log.add({ at: now - 4 * MIN, ok: false, source: 'youtube', reason: 'exception' });
  log.add({ at: now - 3 * MIN, ok: false, source: 'youtube', reason: 'exception' });
  log.add({ at: now - 2 * MIN, ok: false, source: 'youtube', reason: 'exception' });
  const h = log.health(now);
  assert.equal(h.starts10m, 1);
  assert.equal(h.failures10m, 3);
  assert.equal(h.starts60m, 2);
  assert.equal(h.failures60m, 3);
  assert.equal(h.ratio10m, 0.75);
});

test('the log keeps 2 hours and a capped number of events', () => {
  const log = createPlaybackLog(2 * 60 * MIN, 100);
  for (let i = 0; i < 300; i++) log.add({ at: T0 + i, ok: true, source: 'youtube', reason: null });
  assert.ok(log.size() <= 100);
  log.add({ at: T0 + 3 * 60 * MIN, ok: true, source: 'youtube', reason: null });
  assert.equal(log.since(0, T0 + 3 * 60 * MIN).starts, 1); // the old ones fell out
});

test('alarmDue: at least 6 failures in 10 min and at least half of the tries failing', () => {
  const h = (failures10m: number, starts10m: number) => ({
    starts10m, failures10m, starts60m: starts10m, failures60m: failures10m,
    ratio10m: starts10m + failures10m ? failures10m / (starts10m + failures10m) : null
  });
  assert.equal(alarmDue(h(6, 6)), true);
  assert.equal(alarmDue(h(12, 0)), true);
  assert.equal(alarmDue(h(5, 0)), false);   // too few
  assert.equal(alarmDue(h(6, 7)), false);   // under half
  assert.equal(alarmDue(h(0, 0)), false);
});

test('cooldownOver: the same key stays quiet for its cooldown', () => {
  assert.equal(cooldownOver(undefined, T0, 30 * MIN), true);
  assert.equal(cooldownOver(T0, T0 + 29 * MIN, 30 * MIN), false);
  assert.equal(cooldownOver(T0, T0 + 30 * MIN, 30 * MIN), true);
});

test('mayOverwrite: no save before the startup restore is done, nor while NodeLink is away', () => {
  assert.equal(mayOverwrite(false, false), false);
  assert.equal(mayOverwrite(true, true), false);
  assert.equal(mayOverwrite(false, true), false);
  assert.equal(mayOverwrite(true, false), true);
});

import { isNoiseFailure } from '../src/music/health.ts';

test('isNoiseFailure: separates user/DRM/voice noise from NodeLink errors', () => {
  assert.equal(isNoiseFailure('This video is not available.'), true);
  assert.equal(isNoiseFailure('Track only provides DRM-protected SoundCloud streams'), true);
  assert.equal(isNoiseFailure('Voice connection timed out for guild 123'), true);
  assert.equal(isNoiseFailure('YouTube media could not be opened'), false);
  assert.equal(isNoiseFailure('no audio for 60000 ms'), false);
  assert.equal(isNoiseFailure(undefined), false);
});

test('alarmDue: ignores noise failures and single-guild spikes when multiple guilds are active', () => {
  const log = createPlaybackLog();
  const now = T0 + 20 * MIN;
  // Guild A has 20 infra failures; Guild B plays 5 songs fine -> only 1 failing guild out of 2 active.
  for (let i = 0; i < 20; i++) log.add({ at: now - MIN, ok: false, source: 'youtube', reason: 'exception', guildId: 'A', noise: false });
  for (let i = 0; i < 5; i++) log.add({ at: now - MIN, ok: true, source: 'youtube', reason: null, guildId: 'B' });
  assert.equal(alarmDue(log.health(now)), false);
  // Once Guild B also fails, alarm fires.
  log.add({ at: now - MIN, ok: false, source: 'youtube', reason: 'exception', guildId: 'B', noise: false });
  assert.equal(alarmDue(log.health(now)), true);
});

test('silent drops (replacesStart): cancel bogus starts and trigger alarm', () => {
  const log = createPlaybackLog();
  const now = T0 + 30 * MIN;
  // 6 tracks start and then silently drop in 3s across 2 guilds
  for (let i = 0; i < 6; i++) {
    const g = i % 2 === 0 ? 'A' : 'B';
    log.add({ at: now - MIN, ok: true, source: 'youtube', reason: null, guildId: g });
    log.add({ at: now - MIN + 3000, ok: false, source: 'youtube', reason: 'dropped', guildId: g, noise: false, replacesStart: true });
  }
  const h = log.health(now);
  assert.equal(h.starts10m, 0);
  assert.equal(h.infraFailures10m, 6);
  assert.equal(h.infraRatio10m, 1);
  assert.equal(h.byReason10m?.dropped, 6);
  assert.equal(alarmDue(h), true);
});
