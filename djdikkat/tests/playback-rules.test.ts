// Playback rules — `npm test`. Card buttons from an older song, the "Add to
// playlist" picker's id, link text escaping, which servers count as joined
// while the bot was offline, and the guild state checks (live state, playing
// count, no enqueue during a teardown). The live part (Discord, NodeLink) isn't run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlaylistPickId, playlistPickId, stalePress } from '../src/components/buttons.ts';
import { linkText, mdLink } from '../src/ui/pager.ts';
import { MISSED_JOIN_MAX_AGE_MS, joinedWhileOffline } from '../src/events/guild.ts';
import { armInactivity, clearState, enqueueRequested, getPlayingCount, getState, isLive } from '../src/music/state.ts';
import { BREAKER_FAILS, clearBreaker } from '../src/music/player.ts';
import type { QueueTrack } from '../src/lib/types.ts';

const GUILD = '400000000000000001';
const song = (title: string): QueueTrack =>
  ({ encoded: title, info: { title, uri: `https://example.com/${title}` }, requesterId: '1', requesterTag: 'a' }) as unknown as QueueTrack;

test('stalePress: song buttons from a card drawn for another song', () => {
  assert.equal(stalePress('skip', '4', 5), true);
  assert.equal(stalePress('toggle', '4', 5), true);
  assert.equal(stalePress('loop', '4', 5), true);
  assert.equal(stalePress('pladd', '4', 5), true);
  assert.equal(stalePress('skip', '5', 5), false);
  // Not about the song, or an old card without a seq: acts as before.
  assert.equal(stalePress('stop', '4', 5), false);
  assert.equal(stalePress('queue', '4', 5), false);
  assert.equal(stalePress('skip', undefined, 5), false);
  assert.equal(stalePress('skip', 'x', 5), false);
});

test('playlistPickId: carries the song link when it fits, else the trackSeq', () => {
  const uri = 'https://www.youtube.com/watch?v=eJeBW0PV_jI';
  const id = playlistPickId(GUILD, uri, 7);
  assert.equal(id, `pladd:${GUILD}:${uri}`);
  assert.ok(id.length <= 100);
  assert.deepEqual(parsePlaylistPickId(id), { guildId: GUILD, ref: uri });
  const long = `https://example.com/${'x'.repeat(120)}`;
  assert.equal(playlistPickId(GUILD, long, 7), `pladd:${GUILD}:#7`);
  assert.equal(playlistPickId(GUILD, undefined, 7), `pladd:${GUILD}:#7`);
  assert.deepEqual(parsePlaylistPickId(`pladd:${GUILD}:#7`), { guildId: GUILD, ref: '#7' });
  // A picker from before this change: the song playing now.
  assert.deepEqual(parsePlaylistPickId(`pladd:${GUILD}`), { guildId: GUILD, ref: '' });
});

test('linkText / mdLink: brackets in a title never break the link', () => {
  assert.equal(linkText('Song [Live]'), 'Song \\[Live\\]');
  assert.equal(linkText('a\\b'), 'a\\\\b');
  assert.equal(mdLink('Song [Live]', 'https://x.test/1'), '[Song \\[Live\\]](https://x.test/1)');
  assert.equal(mdLink('Song [Live]', null), 'Song [Live]');
});

test('joinedWhileOffline: after the bot was last seen, within a week, never without a reference', () => {
  const now = 1_800_000_000_000;
  const lastAlive = now - 3600_000;
  assert.equal(joinedWhileOffline(now - 600_000, lastAlive, now), true);
  assert.equal(joinedWhileOffline(lastAlive - 1, lastAlive, now), false);          // joined while it ran
  assert.equal(joinedWhileOffline(now - 600_000, null, now), false);               // no idea when it last ran
  assert.equal(joinedWhileOffline(null, lastAlive, now), false);
  const longAgo = now - MISSED_JOIN_MAX_AGE_MS - 1;
  assert.equal(joinedWhileOffline(longAgo, longAgo - 1, now), false);              // older than a week
  assert.equal(joinedWhileOffline(now + 60_000, lastAlive, now), false);           // clock skew
});

test('state: a dropped state is no longer live and never arms the idle timer', () => {
  const state = getState(GUILD);
  assert.equal(isLive(state), true);
  clearState(GUILD);
  assert.equal(isLive(state), false);
  armInactivity(state, () => assert.fail('a dead state must not time out'));
  assert.equal(state.inactivityTimer, null);
  assert.equal(state.inactivityUntil, null);
});

test('state: no enqueue while the session is being torn down', () => {
  const state = getState(GUILD);
  state.disconnecting = true;
  enqueueRequested(state, [song('a')]);
  assert.equal(state.queue.length, 0);
  state.disconnecting = false;
  enqueueRequested(state, [song('a')]);
  assert.equal(state.queue.length, 1);
  clearState(GUILD);
});

test('getPlayingCount: a song playing, not paused, not waiting for NodeLink', () => {
  const before = getPlayingCount();
  const state = getState(GUILD);
  state.player = {} as never;
  state.current = song('a');
  assert.equal(getPlayingCount(), before + 1);
  state.paused = true;
  assert.equal(getPlayingCount(), before);
  state.paused = false;
  state.parked = { track: state.current, position: 0, at: 0 };
  assert.equal(getPlayingCount(), before);
  state.player = null;
  clearState(GUILD);
});

test('clearBreaker: a person playing something ends a breaker stop', () => {
  assert.equal(BREAKER_FAILS, 3);
  const state = getState(GUILD);
  state.breaker = true;
  state.failStreak = BREAKER_FAILS;
  clearBreaker(state);
  assert.equal(state.breaker, false);
  assert.equal(state.failStreak, 0);
  clearState(GUILD);
});
