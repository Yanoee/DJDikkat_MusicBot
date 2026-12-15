// Home server rules — `npm test`. Reading the layout, how soon the bot goes
// back to the listening room, the voice status, and the song request rules
// (which links, which songs, how many, how often, where they go in the queue).
// The live part (joining, Discord calls) isn't run here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionsBitField } from 'discord.js';
import {
  BACK_MS, IDLE_STATUS, LISTEN_REJOIN_GAP_MS, LISTEN_RETRY_MS, REQUEST_COOLDOWN_MS, REQUEST_MAX_MS, REQUEST_QUEUE_MAX, STATUS_MAX,
  cooldownLeft, homeRequest, keepsVoice, layoutAfterRead, listenOnly, onAir, parseLayout, rejoinDelay, requestCheck, requestLink,
  VOTE_COOLDOWN_MS, homeVote, mayPress, requestSlot, trackCheck, voiceStatus, votesNeeded
} from '../src/music/home.ts';
import type { HomeLayout } from '../src/music/home.ts';
import { getAutoplay, getFeatures, getRadio, setLiveOverride } from '../src/services/features.ts';
import { homeHooks } from '../src/music/player.ts';
import { enqueueRequested } from '../src/music/state.ts';
import type { GuildState } from '../src/music/state.ts';
import type { QueueTrack } from '../src/lib/types.ts';

const LISTEN = '100000000000000001';
const OTHER = '100000000000000009';
const REQUESTS = '100000000000000002';
const STAFF = '100000000000000003';
const LAYOUT: HomeLayout = { listen: LISTEN, requests: null, staffRole: null };

test('parseLayout: JSON text or an object, the listen channel ID only', () => {
  const raw = { roles: {}, channels: { listen: LISTEN, general: OTHER, welcome: OTHER }, messages: {} };
  assert.deepEqual(parseLayout(raw), LAYOUT);
  assert.deepEqual(parseLayout(JSON.stringify(raw)), LAYOUT);
  assert.deepEqual(parseLayout(Buffer.from(JSON.stringify(raw))), LAYOUT);
});

test('parseLayout: #requests and the team role when the layout has them', () => {
  const raw = { roles: { staff: STAFF, tester: OTHER }, channels: { listen: LISTEN, requests: REQUESTS }, messages: {} };
  assert.deepEqual(parseLayout(raw), { listen: LISTEN, requests: REQUESTS, staffRole: STAFF });
  assert.deepEqual(parseLayout({ roles: { staff: 'x' }, channels: { listen: LISTEN, requests: 42 } }), LAYOUT);
});

test('parseLayout: no listen channel (or no layout) = feature off', () => {
  for (const raw of [undefined, null, '', '{', 'null', 42, [], {}, { channels: null }, { channels: {} }, { channels: { listen: '' } },
    { channels: { listen: 'abc' } }, { channels: { listen: 42 } }, { channels: { stage: LISTEN, testRoom: OTHER } }]) {
    assert.equal(parseLayout(raw), null, JSON.stringify(raw) ?? 'undefined');
  }
});

test('rejoinDelay: soon from another channel, at most once per 10 minutes after leaving the 24/7 channel', () => {
  const now = 50 * 60_000;
  assert.equal(rejoinDelay(false, now, now - 1000), BACK_MS);
  // Joined long ago: the short retry.
  assert.equal(rejoinDelay(true, now, now - 60 * 60_000), LISTEN_RETRY_MS);
  assert.equal(rejoinDelay(true, now, 0), LISTEN_RETRY_MS);
  // Kicked a minute after joining: wait out the rest of the 10 minutes.
  assert.equal(rejoinDelay(true, now, now - 60_000), LISTEN_REJOIN_GAP_MS - 60_000);
  assert.ok(rejoinDelay(true, now, now - LISTEN_REJOIN_GAP_MS + 1000) >= LISTEN_RETRY_MS);
});

test('voiceStatus: "🎵 title — author", at most 120 characters', () => {
  assert.equal(voiceStatus('Song', 'Artist'), '🎵 Song — Artist');
  assert.equal(voiceStatus('  Song \n Two ', ''), '🎵 Song Two');
  assert.equal(voiceStatus(null, undefined), IDLE_STATUS);
  assert.equal(voiceStatus('  ', ''), IDLE_STATUS);
  const long = voiceStatus('x'.repeat(300), 'y'.repeat(50));
  assert.equal(long.length, STATUS_MAX);
  assert.ok(long.startsWith('🎵 xxx') && long.endsWith('…'));
  assert.equal(voiceStatus('a'.repeat(STATUS_MAX - '🎵 '.length), '').length, STATUS_MAX);
});


test('layoutAfterRead: a failed query keeps the last layout, a working one decides', () => {
  const raw = { channels: { listen: LISTEN } };
  assert.deepEqual(layoutAfterRead(LAYOUT, { ok: false }), LAYOUT);
  assert.equal(layoutAfterRead(null, { ok: false }), null);
  assert.equal(layoutAfterRead(LAYOUT, { ok: true, raw: undefined }), null); // the row is gone: off
  assert.deepEqual(layoutAfterRead(null, { ok: true, raw }), LAYOUT);
  assert.deepEqual(layoutAfterRead(LAYOUT, { ok: true, raw: { channels: { listen: OTHER } } }), { listen: OTHER, requests: null, staffRole: null });
});

// ── Requests ────────────────────────────────────────────────

const V = 'dQw4w9WgXcQ';
const YT = `https://www.youtube.com/watch?v=${V}`;
const YTM = `https://music.youtube.com/watch?v=${V}`;

test('requestLink: allowed single-track links, cleaned up', () => {
  const cases: [string, string][] = [
    ['https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'],
    ['https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc123', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'],
    ['https://open.spotify.com/intl-tr/track/4uLU6hMCjMI75M1A2tKUQC', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'],
    ['https://open.spotify.com/intl-pt-br/track/4uLU6hMCjMI75M1A2tKUQC?si=x', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'],
    [YT, YT],
    [`https://youtube.com/watch?v=${V}`, YT],
    [`https://m.youtube.com/watch?v=${V}&feature=share`, YT],
    [`https://www.youtube.com/watch?v=${V}&list=PL1234567890&index=3&start_radio=1`, YT],
    [`https://www.youtube.com/watch?v=${V}&t=42s`, YT],
    [`https://youtu.be/${V}`, YT],
    [`https://youtu.be/${V}?si=abc&t=10`, YT],
    [`https://www.youtube.com/shorts/${V}`, YT],
    [`https://youtube.com/shorts/${V}?feature=share`, YT],
    [YTM, YTM],
    [`https://music.youtube.com/watch?v=${V}&list=RDAMVM${V}`, YTM],
    ['https://soundcloud.com/artist-name/song-title', 'https://soundcloud.com/artist-name/song-title'],
    ['https://soundcloud.com/artist-name/song-title/', 'https://soundcloud.com/artist-name/song-title'],
    ['https://soundcloud.com/artist-name/song-title?si=abc&utm_source=clipboard', 'https://soundcloud.com/artist-name/song-title'],
    ['https://m.soundcloud.com/artist-name/song-title', 'https://soundcloud.com/artist-name/song-title'],
    ['https://on.soundcloud.com/AbC123xyz', 'https://on.soundcloud.com/AbC123xyz'],
    // As pasted: no scheme, <no embed>, spaces around it.
    [`youtu.be/${V}`, YT],
    [`<${YT}>`, YT],
    [`  ${YT}  `, YT],
    [`http://www.youtube.com/watch?v=${V}`, YT]
  ];
  for (const [input, want] of cases) assert.equal(requestLink(input), want, input);
});

test('requestLink: playlists, albums, artists, sets, text, other hosts and two links are refused', () => {
  const refused: unknown[] = [
    'https://open.spotify.com/album/4aawyAB9vmqN3uQ7FjRGTy',
    'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
    'https://open.spotify.com/artist/0OdUWJ0sBjDrqHygGUXeCF',
    'https://open.spotify.com/track/',
    'https://spotify.link/abc123',
    'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
    'https://www.youtube.com/playlist?list=PL1234567890',
    'https://www.youtube.com/watch?list=PL1234567890',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/@SomeChannel',
    'https://www.youtube.com/live/dQw4w9WgXcQ',
    'https://music.youtube.com/playlist?list=OLAK5uy_abc',
    'https://music.youtube.com/browse/MPREb_abc',
    'https://youtu.be/',
    'https://soundcloud.com/artist-name',
    'https://soundcloud.com/artist-name/sets/my-playlist',
    'https://soundcloud.com/artist-name/likes',
    'https://soundcloud.com/artist-name/tracks',
    'https://soundcloud.com/artist-name/albums',
    'https://soundcloud.com/artist-name/song/comments',
    'https://example.com/song.mp3',
    'https://www.youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'https://vimeo.com/123456',
    'ftp://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com:8080/watch?v=dQw4w9WgXcQ',
    'never gonna give you up',
    `${YT} ${YT}`,
    `${YT}\nhttps://youtu.be/${V}`,
    'check this out https://youtu.be/dQw4w9WgXcQ',
    '',
    '   ',
    null,
    undefined,
    42,
    { url: YT },
    `${YT}&x=${'a'.repeat(600)}`
  ];
  for (const input of refused) assert.equal(requestLink(input), null, String(input));
});

test('requestCheck: one song per person, ten minutes apart, ten waiting at most', () => {
  assert.equal(REQUEST_QUEUE_MAX, 10);
  assert.equal(requestCheck({ hasRequest: false, queued: 0 }), null);
  assert.equal(requestCheck({ hasRequest: false, queued: REQUEST_QUEUE_MAX - 1 }), null);
  assert.equal(requestCheck({ hasRequest: false, queued: REQUEST_QUEUE_MAX }), 'queue_full');
  assert.equal(requestCheck({ hasRequest: true, queued: 0 }), 'has_request');
  assert.equal(requestCheck({ hasRequest: true, queued: REQUEST_QUEUE_MAX }), 'has_request');
  assert.equal(requestCheck({ hasRequest: false, queued: 0, cooldownMs: 1 }), 'cooldown');
  assert.equal(requestCheck({ hasRequest: true, queued: 0, cooldownMs: 1 }), 'has_request');
  assert.equal(requestCheck({ hasRequest: false, queued: REQUEST_QUEUE_MAX, cooldownMs: 1 }), 'cooldown');
  assert.equal(requestCheck({ hasRequest: false, queued: 0, cooldownMs: 0 }), null);
});

test('cooldownLeft: ten minutes from the last request', () => {
  const now = 100 * 60_000;
  assert.equal(REQUEST_COOLDOWN_MS, 10 * 60_000);
  assert.equal(cooldownLeft(undefined, now), 0);
  assert.equal(cooldownLeft(now, now), REQUEST_COOLDOWN_MS);
  assert.equal(cooldownLeft(now - 4 * 60_000, now), 6 * 60_000);
  assert.equal(cooldownLeft(now - REQUEST_COOLDOWN_MS, now), 0);
  assert.equal(cooldownLeft(now - 60 * 60_000, now), 0);
});

test('trackCheck: exactly one song, not live, 5:00 at most', () => {
  const song = (length: number, isStream = false) => ({ info: { length, isStream } });
  assert.equal(trackCheck([]), 'not_found');
  assert.equal(trackCheck([song(1000), song(2000)]), 'playlist');
  assert.equal(trackCheck([song(0, true)]), 'stream');
  assert.equal(trackCheck([song(9_999_999, true)]), 'stream');
  assert.equal(trackCheck([song(0)]), 'stream');
  assert.equal(trackCheck([song(REQUEST_MAX_MS + 1)]), 'too_long');
  assert.equal(trackCheck([song(REQUEST_MAX_MS)]), null);
  assert.equal(trackCheck([song(3 * 60_000)]), null);
});

test('requestSlot: after the songs people asked for, before autoplay and seed picks', () => {
  const person = { requesterId: '300000000000000001' };
  const auto = { requesterId: '' };
  assert.equal(requestSlot([]), 0);
  assert.equal(requestSlot([person, person]), 2);
  assert.equal(requestSlot([auto, auto]), 0);
  assert.equal(requestSlot([person, auto, person]), 1);
  // Seed and autoplay picks carry flags too; a person-tagged one still counts as filler.
  assert.equal(requestSlot([person, { requesterId: '', seed: true }]), 1);
  assert.equal(requestSlot([{ ...person, autoplay: true }, person]), 0);
});

test('enqueueRequested: a person\'s song goes ahead of the home seed, like ahead of autoplay', () => {
  const song = (title: string, extra: Partial<QueueTrack> = {}) => ({ info: { title }, requesterId: '', requesterTag: '', ...extra }) as unknown as QueueTrack;
  const state = { queue: [song('asked', { requesterId: '300000000000000001' }), song('seed 1', { seed: true }), song('seed 2', { seed: true })] } as GuildState;
  enqueueRequested(state, [song('owner', { requesterId: '300000000000000002' })]);
  assert.deepEqual(state.queue.map(q => q.info.title), ['asked', 'owner', 'seed 1', 'seed 2']);
  // Without seed tags (every other server) nothing changes: the end of the queue.
  const plain = { queue: [song('a', { requesterId: '1' }), song('b')] } as GuildState;
  enqueueRequested(plain, [song('c', { requesterId: '2' })]);
  assert.deepEqual(plain.queue.map(q => q.info.title), ['a', 'b', 'c']);
});

// ── Off without a home server ───────────────────────────────

test('without a home server started, nothing is overridden, hooked or answered', async () => {
  assert.equal(onAir(LISTEN), false);
  assert.equal(keepsVoice(LISTEN, LISTEN), false);
  const none = new PermissionsBitField();
  assert.equal(listenOnly(LISTEN, '300000000000000001', none), false);
  assert.equal(listenOnly(null, '300000000000000001', null), false);
  assert.equal(getAutoplay('1').enabled, false);
  assert.equal(getAutoplay('1').stopAfter, 10);
  assert.equal(getRadio('1').enabled, false);
  assert.equal(homeHooks.onAir('1'), false);
  assert.equal(homeHooks.idle('1'), false);
  assert.equal(homeHooks.voiceStatus('1', '🎵 Playing: x'), false);
  assert.deepEqual(await homeRequest('300000000000000001', YT), { ok: false, error: 'not_home' });
  assert.deepEqual(await homeRequest('nope', YT), { ok: false, error: 'error' });
});

test('the 24/7 override changes what the player reads, never the saved settings', () => {
  const HOME = '200000000000000001';
  setLiveOverride(guildId => guildId === HOME ? { autoplay: true, radio: true } : null);
  try {
    assert.equal(getAutoplay(HOME).enabled, true);
    assert.equal(getAutoplay(HOME).stopAfter, 0);
    assert.equal(getRadio(HOME).enabled, true);
    // Saved values (toggles, the panel, the public stats read these) stay as they are.
    assert.equal(getFeatures(HOME).autoplay.enabled, false);
    assert.equal(getFeatures(HOME).autoplay.stopAfter, 10);
    assert.equal(getFeatures(HOME).radio.enabled, false);
    // Other servers see nothing.
    assert.equal(getAutoplay('1').enabled, false);
    assert.equal(getRadio('1').enabled, false);
  } finally {
    setLiveOverride(() => null);
  }
});

test('the listening room override forces autoplay and the radio host off', () => {
  const HOME = '200000000000000001';
  setLiveOverride(guildId => guildId === HOME ? { autoplay: false, radio: false } : null);
  try {
    assert.equal(getAutoplay(HOME).enabled, false);
    assert.equal(getAutoplay(HOME).stopAfter, getFeatures(HOME).autoplay.stopAfter);
    assert.equal(getRadio(HOME).enabled, false);
  } finally {
    setLiveOverride(() => null);
  }
});

test('vote-skip: more than half of the room; nothing happens outside the home server', async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 10].map(votesNeeded), [1, 2, 2, 3, 3, 6]);
  assert.deepEqual(await homeVote('123456789012345678', '223456789012345678', 'skip', 1), { result: 'nothing' });
  assert.equal(mayPress(undefined, 1), true);
  assert.equal(mayPress(1000, 1000 + VOTE_COOLDOWN_MS - 1), false);
  assert.equal(mayPress(1000, 1000 + VOTE_COOLDOWN_MS), true);
});
