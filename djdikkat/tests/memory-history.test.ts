// Reset memory / history, stat keys and banner caching — `npm test`. In memory
// only: no Discord, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiddenByReset, resetSettings } from '../src/services/memory.ts';
import type { GuildSettings } from '../src/services/memory.ts';
import { defaultFeatures } from '../src/services/features.ts';
import { getGuildStatsRaw } from '../src/services/stats.ts';
import { memoPromise } from '../src/lib/memo.ts';

test('reset memory keeps the features (AutoMod rule ids, reminder opt-out) and the last weekly card', () => {
  const features = { ...defaultFeatures(), reminder: { enabled: false } };
  features.links.ruleId = '900000000000000009';
  const old: GuildSettings = {
    defaultTextChannelId: '1', announceChannelId: '2', locale: 'tr', permissions: null, welcome: null, features,
    inviterId: '3', cardAccent: '#ff0000', lastCommandTime: '2026-12-01T00:00:00.000Z', lastAnnouncementAt: '2026-12-02T00:00:00.000Z'
  };
  const fresh = resetSettings(old);
  assert.equal(fresh.features, features);
  assert.equal(fresh.features?.links.ruleId, '900000000000000009');
  assert.equal(fresh.features?.reminder.enabled, false);
  assert.equal(fresh.lastAnnouncementAt, '2026-12-02T00:00:00.000Z');
  assert.equal(fresh.locale, null);
  assert.equal(fresh.announceChannelId, null);
  assert.equal(fresh.cardAccent, null);
});

test('plays from before a history reset stay hidden after a restart', () => {
  const cleared = '2026-12-01T12:00:00.000Z';
  assert.equal(hiddenByReset(new Date('2026-12-01T11:59:59.000Z'), cleared), true);
  assert.equal(hiddenByReset(new Date('2026-12-01T12:00:00.000Z'), cleared), true);
  assert.equal(hiddenByReset(new Date('2026-12-01T12:00:01.000Z'), cleared), false);
  assert.equal(hiddenByReset(new Date('2020-01-01T00:00:00.000Z'), undefined), false);
  assert.equal(hiddenByReset(new Date('2020-01-01T00:00:00.000Z'), 'garbage'), false);
});

test('stat counters have no prototype: a song called "__proto__" is just a key', () => {
  const stats = getGuildStatsRaw('100000000000000077');
  assert.equal(Object.getPrototypeOf(stats.totals.songsByTitle), null);
  assert.equal(Object.getPrototypeOf(stats.totals.songsByUrl), null);
  assert.equal(Object.getPrototypeOf(stats.totals.users), null);
  stats.totals.songsByTitle['__proto__'] = 3;
  assert.deepEqual(Object.keys(stats.totals.songsByTitle), ['__proto__']);
});

test('a failed banner draw is forgotten, a good one is kept', async () => {
  const cache = new Map<string, Promise<string>>();
  let calls = 0;
  await assert.rejects(memoPromise(cache, 'en', async () => { calls++; throw new Error('draw failed'); }));
  await Promise.resolve();
  assert.equal(cache.has('en'), false);
  assert.equal(await memoPromise(cache, 'en', async () => { calls++; return 'png'; }), 'png');
  assert.equal(await memoPromise(cache, 'en', async () => { calls++; return 'other'; }), 'png');
  assert.equal(calls, 2);
});
