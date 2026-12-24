import { speakSong, buildLine } from '../src/music/radio-lines.ts';
// Radio host timing — `npm test`. A fake NodeLink player and a fake Flowery:
// a greeting whose voice can't be loaded is tried once, and nothing (no
// jingle, no ducking) plays without a voice. Each song waits for the host's
// 1.5 s start delay, so this file takes a few seconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Player } from 'shoukaku';
import { getState } from '../src/music/state.ts';
import { getGuildMemory } from '../src/services/memory.ts';
import { defaultFeatures } from '../src/services/features.ts';
import type { Radio } from '../src/services/features.ts';
import { onSongStart, radioResumed, radioSongCount, resetRadio } from '../src/music/radio.ts';
import type { QueueTrack } from '../src/lib/types.ts';

console.debug = () => {};

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

/** Sets the server's radio in memory only (no DB write). */
function setUp(guildId: string, radio: Partial<Radio>, locale: 'en' | 'tr') {
  const settings = getGuildMemory(guildId).settings;
  settings.locale = locale;
  settings.features = { ...defaultFeatures(), radio: { ...defaultFeatures().radio, enabled: true, ...radio } };
}

/** A player that logs volume changes, mix layers and what it was asked to load. */
function fakePlayer(guildId: string) {
  const log: string[] = [];
  const resolved: string[] = [];
  const player = {
    update: async (o: { volume?: number }) => { log.push(`volume ${o.volume}`); },
    node: {
      rest: {
        sessionId: 's1',
        resolve: async (id: string) => {
          resolved.push(id);
          if (id.startsWith('gtts:')) return { loadType: 'empty', data: {} };
          // NodeLink's Flowery URL asks for the voice by id.
          const voice = id.includes('voice=Andrew') ? 'a1' : 'j1';
          const uri = id.startsWith('ftts://') ? `https://api.flowery.pw/v1/tts?voice=${voice}&text=x` : id;
          return { loadType: 'track', data: { encoded: `enc:${id.slice(0, 20)}`, info: { uri, title: 't', author: 'a', length: 3000, isStream: false, identifier: 'x', sourceName: 'x', isSeekable: true, position: 0 }, pluginInfo: {} } };
        },
        getPlayer: async () => ({ track: { encoded: getState(guildId).current?.encoded }, paused: false, state: { position: 600 } }),
        fetch: async ({ options }: { options: { method?: string } }) => {
          if (options.method === 'POST') { log.push('mix layer'); return { id: `L${log.length}` }; }
          return options.method === 'DELETE' ? {} : { mixes: [] };
        }
      }
    }
  };
  return { player: player as unknown as Player, log, resolved };
}

const song = (n: number): QueueTrack => ({
  encoded: `song${n}`,
  info: { title: `Song ${n}`, author: 'Someone', length: 200_000, isStream: false, identifier: `id${n}`, sourceName: 'youtube', uri: `https://www.youtube.com/watch?v=id${n}`, isSeekable: true, position: 0 },
  pluginInfo: {}, requesterId: '1', requesterTag: 'someone'
} as QueueTrack);

test('a greeting that can\'t be voiced is tried once, with no jingle and no ducking', { timeout: 30_000 }, async () => {
  const realFetch = globalThis.fetch;
  // Flowery lists the English voices but every render fails; Wikipedia / anything else is down too.
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes('/v1/tts/voices')) {
      return new Response(JSON.stringify({ voices: [{ id: 'j1', name: 'Jeremy - Energetic Promoter' }, { id: 'a1', name: 'Andrew' }] }), { status: 200 });
    }
    return new Response('down', { status: 503 });
  }) as typeof fetch;
  const guildId = '900000000000000001';
  // every: 0 = the host only talks on the session's first song (the greeting).
  setUp(guildId, { every: 0, trivia: false, names: false, jingles: true }, 'en');
  const { player, log, resolved } = fakePlayer(guildId);
  const state = getState(guildId);
  state.player = player;
  state.voiceChannelId = 'vc';
  const triedOn: number[] = [];
  try {
    for (let n = 1; n <= 3; n++) {
      const track = song(n);
      state.current = track;
      state.played = [track, ...state.played];
      state.startedAt = Date.now();
      const before = resolved.length;
      onSongStart(guildId);
      await wait(3000);
      if (resolved.slice(before).some(id => id.startsWith('ftts://'))) triedOn.push(n);
    }
  } finally {
    globalThis.fetch = realFetch;
    resetRadio(guildId);
    state.player = null;
    state.current = null;
  }
  assert.deepEqual(triedOn, [1], 'greeting tried on the first song only');
  assert.ok(!resolved.some(id => id.includes('jingles/')), `no jingle loaded: ${resolved.join(' | ')}`);
  assert.deepEqual(log, [], 'nothing played, the music never went down');
});

test('radioResumed carries the song count over a restart', () => {
  const guildId = '900000000000000002';
  radioResumed(guildId, 42);
  assert.equal(radioSongCount(guildId), 42);
  radioResumed(guildId, Number.NaN);
  radioResumed(guildId, 7);
  assert.equal(radioSongCount(guildId), 42);
  resetRadio(guildId);
  assert.equal(radioSongCount(guildId), 0);
});

test('speakSong and buildLine never speak placeholder Unknown Title aloud', () => {
  assert.deepEqual(speakSong('Unknown Title', 'Unknown Artist', 'en'), { title: '', artist: null });
  assert.deepEqual(speakSong('icecast.audio', 'unknown', 'en'), { title: '', artist: null });
  const enLine = buildLine('next', { song: { title: 'Unknown Title', author: 'Unknown Artist' } }, 'en');
  assert.doesNotMatch(enLine, /unknown/i);
  const trLine = buildLine('next', { song: { title: 'Unknown Title', author: 'Unknown Artist' } }, 'tr');
  assert.doesNotMatch(trLine, /unknown/i);
});
