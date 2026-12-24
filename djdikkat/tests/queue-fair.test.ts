import test from 'node:test';
import assert from 'node:assert/strict';
import { applyQueueGuards, insertFair, parseSeekTime, skipVotesNeeded } from '../src/music/queue-fair.ts';
import type { QueueTrack } from '../src/lib/types.ts';

const mk = (id: string, requesterId: string, length = 180_000, isStream = false): QueueTrack => ({
  encoded: id,
  info: {
    identifier: id, isSeekable: !isStream, author: 'Artist', length, isStream,
    position: 0, title: `Song ${id}`, uri: `https://youtu.be/${id}`, sourceName: 'youtube'
  },
  pluginInfo: {},
  requesterId,
  requesterTag: requesterId
});

test('insertFair interleaves User B ahead of User A round 2+', () => {
  const existing = [mk('a1', 'A'), mk('a2', 'A'), mk('a3', 'A')];
  const out = insertFair(existing, [mk('b1', 'B'), mk('b2', 'B')]);
  assert.deepEqual(out.map(t => t.info.identifier), ['a1', 'b1', 'a2', 'b2', 'a3']);
});

test('insertFair preserves FIFO order within each round', () => {
  const existing = [mk('a1', 'A'), mk('b1', 'B'), mk('a2', 'A')];
  const out = insertFair(existing, [mk('c1', 'C')]);
  assert.deepEqual(out.map(t => t.info.identifier), ['a1', 'b1', 'c1', 'a2']);
});

test('applyQueueGuards blocks duplicates, too-long tracks, and max-per-user', () => {
  const cur = mk('cur', 'A');
  const queue = [mk('q1', 'A'), mk('q2', 'A')];
  const resDup = applyQueueGuards(cur, queue, [mk('cur', 'B'), mk('new1', 'B')], 'B', { noDuplicates: true, maxDurationMin: 0, maxPerUser: 0 });
  assert.deepEqual(resDup.allowed.map(t => t.info.identifier), ['new1']);
  assert.equal(resDup.blockedReason, 'duplicate');

  const resLong = applyQueueGuards(cur, queue, [mk('long', 'B', 20 * 60_000)], 'B', { noDuplicates: false, maxDurationMin: 10, maxPerUser: 0 });
  assert.equal(resLong.allowed.length, 0);
  assert.equal(resLong.blockedReason, 'too_long');

  const resUser = applyQueueGuards(cur, queue, [mk('a3', 'A')], 'A', { noDuplicates: false, maxDurationMin: 0, maxPerUser: 2 });
  assert.equal(resUser.allowed.length, 0);
  assert.equal(resUser.blockedReason, 'user_limit');
});

test('parseSeekTime handles seconds, mm:ss, and hh:mm:ss', () => {
  assert.equal(parseSeekTime('90'), 90_000);
  assert.equal(parseSeekTime('1:30'), 90_000);
  assert.equal(parseSeekTime('1:02:03'), 3_723_000);
  assert.equal(parseSeekTime('1:75'), null);
  assert.equal(parseSeekTime('abc'), null);
});

test('skipVotesNeeded scales cleanly with listener count and ratio', () => {
  assert.equal(skipVotesNeeded(1, 0.5), 1);
  assert.equal(skipVotesNeeded(2, 0.5), 1);
  assert.equal(skipVotesNeeded(3, 0.5), 2);
  assert.equal(skipVotesNeeded(4, 0.5), 2);
  assert.equal(skipVotesNeeded(5, 0.5), 3);
  assert.equal(skipVotesNeeded(6, 0.5), 3);
});
