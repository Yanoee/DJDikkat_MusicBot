// Public stats checks — `npm test`. The pure shaping only, no DB: TRT day windows,
// exclusions from the public lists, trending ranks, milestone crossings, growth,
// listening peaks, and a whole snapshot assembled from fixture rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, assemble, cleanArtist, dayStartMs, growthSeries, hoursMilestones, isPublicUrl, lastDays, nextMilestones, normSource,
  notePeak, parseHidden, parsePeaks, pickTrending, publicArtwork, publicUrl, rankArtists, rankSongs, serverMilestones, songRef,
  trtDay, weekdayIndex, windows
} from '../src/services/global-stats.ts';
import type { AggRow, AssembleInput, EventRow, MetaRow, PlayRow, PublicStats, Ranked } from '../src/services/global-stats.ts';

const H = 3_600_000;
const YT = 'https://www.youtube.com/watch?v=';
const ART = 'https://i.ytimg.com/vi/x/hqdefault.jpg';

test('trtDay / dayStartMs: days turn at 00:00 Istanbul (21:00 UTC)', () => {
  assert.equal(trtDay(Date.parse('2026-11-15T20:59:59Z')), '2026-11-15');
  assert.equal(trtDay(Date.parse('2026-11-15T21:00:00Z')), '2026-11-16');
  assert.equal(new Date(dayStartMs('2026-11-16')).toISOString(), '2026-11-15T21:00:00.000Z');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('windows: today, 7 and 30 days count today; the week before is days 13..7', () => {
  const w = windows(Date.parse('2026-11-16T10:00:00Z'));
  assert.equal(w.today, '2026-11-16');
  assert.equal(new Date(w.day).toISOString(), '2026-11-15T21:00:00.000Z');
  assert.equal(trtDay(w.week), '2026-11-10');
  assert.equal(trtDay(w.prevWeek), '2026-11-03');
  assert.equal(trtDay(w.month), '2026-10-18');
  const days = lastDays('2026-11-16', 30);
  assert.equal(days.length, 30);
  assert.equal(days[0], '2026-10-18');
  assert.equal(days[29], '2026-11-16');
});

test('weekdayIndex: Monday = 0, Sunday = 6', () => {
  assert.equal(weekdayIndex('2026-11-16'), 0); // a Monday
  assert.equal(weekdayIndex('2026-11-15'), 6);
});

test('public links: music hosts only, https shown, credentials and ports refused', () => {
  assert.equal(isPublicUrl(`${YT}abc`), true);
  assert.equal(isPublicUrl('https://youtu.be/abc'), true);
  assert.equal(isPublicUrl('https://artist.bandcamp.com/track/x'), true);
  assert.equal(isPublicUrl('https://open.spotify.com/track/1'), true);
  assert.equal(isPublicUrl('https://spotify.com/track/1'), false);
  assert.equal(isPublicUrl('https://evil-youtube.com/x'), false);
  assert.equal(isPublicUrl('https://youtube.com.evil.net/x'), false);
  assert.equal(isPublicUrl('https://user:pw@youtube.com/x'), false);
  assert.equal(isPublicUrl('https://youtube.com:8080/x'), false);
  assert.equal(isPublicUrl('http://192.168.1.4/song.mp3'), false);
  assert.equal(isPublicUrl('/home/apps/music/a.mp3'), false);
  assert.equal(isPublicUrl(null), false);
  assert.equal(publicUrl('http://youtube.com/watch?v=a'), null);
  assert.equal(publicUrl(`${YT}a`), `${YT}a`);
  assert.equal(publicUrl('https://open.spotify.com/track/abc?si=secret#x'), 'https://open.spotify.com/track/abc');
  assert.equal(publicUrl('https://www.youtube.com/watch?v=abc&list=PL1&si=t'), 'https://www.youtube.com/watch?v=abc');
});

test('publicArtwork: only the CSP image hosts, https', () => {
  assert.equal(publicArtwork(ART), ART);
  assert.equal(publicArtwork('https://i1.sndcdn.com/a.jpg'), 'https://i1.sndcdn.com/a.jpg');
  assert.equal(publicArtwork('https://e-cdns-images.dzcdn.net/a.jpg'), 'https://e-cdns-images.dzcdn.net/a.jpg');
  assert.equal(publicArtwork('https://sndcdn.com/a.jpg'), null);
  assert.equal(publicArtwork('http://i.ytimg.com/a.jpg'), null);
  assert.equal(publicArtwork('https://tracker.example/a.png'), null);
});

test('normSource / parseHidden / cleanArtist', () => {
  assert.equal(normSource('YouTube'), 'youtube');
  assert.equal(normSource('ytmusic'), 'youtube');
  assert.equal(normSource('Apple Music'), 'applemusic');
  assert.equal(normSource('vimeo'), 'other');
  assert.equal(normSource(null), 'other');
  assert.deepEqual(parseHidden('["Secret ", "x", 3, ""]'), ['secret', 'x']);
  assert.deepEqual(parseHidden('not json'), []);
  assert.deepEqual(parseHidden(null), []);
  assert.equal(cleanArtist('Tarkan - Topic'), 'Tarkan');
  assert.equal(cleanArtist('  Unknown Artist '), null);
  assert.equal(cleanArtist(''), null);
});

const play = (id: number, o: Partial<PlayRow> = {}): PlayRow =>
  ({ id, key: `k${id}`, title: `Song ${id}`, url: `${YT}${id}`, artwork: ART, author: `Artist ${id}`, source: 'youtube', ...o });

test('songRef: local, http, off-host, missing link and hidden titles stay off the lists', () => {
  assert.equal(songRef(play(1, { source: 'local', url: `${YT}1` }), undefined, []), null);
  assert.equal(songRef(play(2, { source: 'http' }), undefined, []), null);
  assert.equal(songRef(play(3, { url: 'https://cdn.example.com/a.mp3', source: 'other' }), undefined, []), null);
  assert.equal(songRef(play(4, { url: null }), undefined, []), null);
  assert.equal(songRef(play(5, { title: 'My SECRET mix' }), undefined, ['secret']), null);
  const ok = songRef(play(6, { artwork: 'https://bad.example/a.png' }), undefined, ['secret']);
  assert.deepEqual(ok, { title: 'Song 6', author: 'Artist 6', artwork: null, url: `${YT}6`, source: 'youtube' });
  // song_meta wins for the title / author (the backfill's cleaner data); the play's link is used.
  const meta: MetaRow = { title: 'Real Title', author: 'Real Artist - Topic', url: null, artwork: ART, source: 'youtube', lengthMs: 1, isStream: false };
  assert.deepEqual(songRef(play(7, { artwork: null }), meta, []), { title: 'Real Title', author: 'Real Artist', artwork: ART, url: `${YT}7`, source: 'youtube' });
  // No play row (old song): the meta row alone works.
  assert.equal(songRef(undefined, { ...meta, url: `${YT}m` }, [])?.url, `${YT}m`);
});

test('rankSongs: ranks are given after exclusions, missing rows are skipped', () => {
  const plays = new Map([[1, play(1)], [2, play(2, { source: 'local' })], [3, play(3)]]);
  const rows = [{ key: 'k1', plays: 9, lastId: 1 }, { key: 'k2', plays: 8, lastId: 2 }, { key: 'kx', plays: 7, lastId: 99 }, { key: 'k3', plays: 5, lastId: 3 }];
  const out = rankSongs(rows, plays, new Map(), [], 10);
  assert.deepEqual(out.map(r => [r.key, r.rank, r.plays]), [['k1', 1, 9], ['k3', 2, 5]]);
  assert.equal(rankSongs(rows, plays, new Map(), [], 1).length, 1);
});

test('rankArtists: "X - Topic" merges into X, hidden and unknown names dropped', () => {
  const plays = new Map([[1, play(1)], [2, play(2, { artwork: null })], [3, play(3)]]);
  const rows = [
    { name: 'Tarkan', plays: 5, lastId: 2 }, { name: 'Tarkan - Topic', plays: 4, lastId: 1 },
    { name: 'Unknown', plays: 50, lastId: 3 }, { name: 'Secret Band', plays: 40, lastId: 3 }, { name: 'Sezen Aksu', plays: 6, lastId: 3 }
  ];
  assert.deepEqual(rankArtists(rows, plays, new Map(), ['secret'], 10), [
    { name: 'Tarkan', plays: 9, artwork: ART },
    { name: 'Sezen Aksu', plays: 6, artwork: ART }
  ]);
});

const ranked = (key: string, plays: number, rank: number): Ranked =>
  ({ key, plays, rank, title: key, author: null, artwork: null, url: `${YT}${key}`, source: 'youtube' });

test('pickTrending: biggest risers, shown in this week\'s chart order, with last week\'s place', () => {
  const cur = [ranked('a', 30, 1), ranked('b', 20, 2), ranked('c', 10, 3), ranked('d', 4, 4), ranked('e', 1, 5)];
  const prev = [ranked('a', 29, 1), ranked('b', 25, 2), ranked('c', 1, 7)];
  const out = pickTrending(cur, prev, new Map([['d', 1]]));
  // b fell (not trending), e has 1 play; c gained 9, d gained 3, a gained 1.
  assert.deepEqual(out.map(t => [t.title, t.rank, t.prev, t.prevRank]), [['a', 1, 29, 1], ['c', 3, 1, 7], ['d', 4, 1, null]]);
  assert.equal('key' in out[0]!, false);
  assert.equal(pickTrending(cur, prev, new Map(), 2).map(t => t.title).join(), 'c,d');
});

const ev = (kind: EventRow['kind'], iso: string): EventRow => ({ kind, at: new Date(iso) });

test('serverMilestones: the first time the running count reaches each threshold', () => {
  const events = [ev('join', '2026-01-01T10:00:00Z'), ev('join', '2026-01-02T10:00:00Z'), ev('leave', '2026-01-03T10:00:00Z'),
    ev('join', '2026-01-04T10:00:00Z'), ev('join', '2026-01-05T10:00:00Z')];
  assert.deepEqual(serverMilestones(events, [2, 3]), [
    { kind: 'servers', value: 2, at: '2026-01-02T10:00:00.000Z' },
    { kind: 'servers', value: 3, at: '2026-01-05T10:00:00.000Z' }
  ]);
});

test('hoursMilestones: day precision (noon TRT), several thresholds on one day', () => {
  const out = hoursMilestones([{ d: '2026-01-01', ms: 5 * H }, { d: '2026-01-02', ms: 200 * H }], [10, 100, 500]);
  assert.deepEqual(out, [
    { kind: 'hours', value: 10, at: '2026-01-02T09:00:00.000Z' },
    { kind: 'hours', value: 100, at: '2026-01-02T09:00:00.000Z' }
  ]);
});

test('nextMilestones: the next threshold, doubling past the end', () => {
  assert.deepEqual(nextMilestones({ plays: 0, servers: 450, hours: 60000 }), [
    { kind: 'plays', value: 1000, current: 0 },
    { kind: 'servers', value: 500, current: 450 },
    { kind: 'hours', value: 100000, current: 60000 }
  ]);
});

test('growthSeries: counted back from the live count, clamped at 0, weekly past 400 days', () => {
  const events = [ev('join', '2026-11-13T22:00:00Z'), ev('join', '2026-11-14T10:00:00Z'), ev('leave', '2026-11-15T10:00:00Z')];
  // end of 11-16 = 7 (live); 11-15 = 7 (nothing on 11-16); 11-14 = 7 + the leave on 11-15 = 8
  assert.deepEqual(growthSeries(events, '2026-11-16', 7), [{ d: '2026-11-14', servers: 8 }, { d: '2026-11-15', servers: 7 }, { d: '2026-11-16', servers: 7 }]);
  // Missing old joins: the early days go down (never below 0), the last day stays the live count.
  assert.deepEqual(growthSeries(events, '2026-11-16', 0), [{ d: '2026-11-14', servers: 1 }, { d: '2026-11-15', servers: 0 }, { d: '2026-11-16', servers: 0 }]);
  assert.deepEqual(growthSeries([ev('join', '2026-11-15T10:00:00Z'), ev('join', '2026-11-16T10:00:00Z')], '2026-11-16', 1),
    [{ d: '2026-11-15', servers: 0 }, { d: '2026-11-16', servers: 1 }]);
  assert.deepEqual(growthSeries([], '2026-11-16', 3), [{ d: '2026-11-16', servers: 3 }]);
  const long = growthSeries([ev('join', '2024-01-01T10:00:00Z')], '2026-11-16', 400);
  assert.ok(long.length < 200);
  assert.deepEqual(long.at(-1), { d: '2026-11-16', servers: 400 });
  assert.equal(long.at(-2)!.d, '2026-11-09');
});

test('notePeak / parsePeaks: today resets at TRT midnight, ever only grows', () => {
  const p = parsePeaks('{"day":"2026-11-15","today":9,"ever":{"n":12,"at":"2026-11-01T18:00:00.000Z"}}');
  assert.equal(notePeak(p, 5, Date.parse('2026-11-15T20:00:00Z')), false);
  assert.equal(p.today, 9);
  assert.equal(notePeak(p, 5, Date.parse('2026-11-15T21:00:00Z')), true); // 00:00 TRT
  assert.deepEqual([p.day, p.today, p.ever.n], ['2026-11-16', 5, 12]);
  notePeak(p, 13, Date.parse('2026-11-15T22:00:00Z'));
  assert.deepEqual(p.ever, { n: 13, at: '2026-11-15T22:00:00.000Z' });
  assert.deepEqual(parsePeaks('garbage'), { day: '', today: 0, ever: { n: 0, at: null } });
});

// ── A whole snapshot ──────────────────────────────────────

const NOW = Date.parse('2026-11-16T10:00:00Z'); // Monday 13:00 TRT
const agg = (d: string, h: number, s: string | null, plays: number, o: Partial<AggRow> = {}): AggRow =>
  ({ d, h, s, plays, listened: plays * 200_000, estimated: 0, skips: 0, finished: plays, auto: 0, lenSum: plays * 200_000, lenN: plays, ...o });
const song = (title: string, plays: number) => ({ title, author: 'A', artwork: null, url: `${YT}${title}`, source: 'youtube' as const, plays });
const emptyTop = () => ({ songs: [], artists: [] });

function fixture(o: Partial<AssembleInput> = {}): AssembleInput {
  return {
    now: NOW,
    window: [
      agg('2026-11-16', 12, 'youtube', 10, { estimated: 400_000, skips: 2, auto: 3 }),
      agg('2026-11-16', 9, 'spotify', 5),
      agg('2026-11-12', 21, 'youtube', 20),
      agg('2026-10-20', 20, null, 4, { lenN: 0, lenSum: 0 })
    ],
    historic: [agg('2026-05-01', 0, 'youtube', 100, { estimated: 100 * 200_000 }), agg('2026-05-01', 0, 'local', 7),
      agg('2026-11-16', 0, 'youtube', 999)], // overlaps the window: must be ignored
    dayListeners: new Map([['2026-11-16', 6]]),
    distinct: { day: { listeners: 6, servers: 3 }, week: { listeners: 9, servers: 4 }, month: { listeners: 11, servers: 5 }, all: { listeners: 8, servers: 40 } },
    newSongs: new Map([['2026-11-16', 4], ['2026-11-12', 2]]),
    songTotal: 300,
    events: [ev('join', '2026-04-01T10:00:00Z'), ev('join', '2026-11-16T08:00:00Z'), ev('leave', '2026-11-16T09:00:00Z')],
    top: { day: { songs: [song('x', 3)], artists: [] }, week: emptyTop(), month: emptyTop(), all: { songs: [song('y', 90)], artists: [] } },
    trending: [],
    longest: null,
    since: '2026-04-01T10:00:00.000Z',
    playsReached: [{ kind: 'plays', value: 100, at: '2026-05-01T12:00:00.000Z' }],
    liveServers: 41,
    peakEver: { n: 12, at: '2026-11-01T18:00:00.000Z' },
    backfill: { done: 10, total: 300 },
    features: { autoplay: 1, transitions: 2, radio: 3, welcome: 4, languages: [{ code: 'tr', servers: 30 }, { code: 'en', servers: 11 }] },
    ...o
  };
}

test('assemble: ranges, 30 zero-filled days, heat map, sources and records add up', () => {
  const s: Omit<PublicStats, 'live'> = assemble(fixture());
  assert.equal(s.v, 1);
  assert.equal(s.days.length, 30);
  assert.equal(s.days[0]!.d, '2026-10-18');
  assert.deepEqual(s.days.at(-1), { d: '2026-11-16', plays: 15, listenedMs: 3_000_000, newSongs: 4, joined: 1, left: 1, listeners: 6 });

  assert.deepEqual(s.ranges.day, {
    plays: 15, newSongs: 4, listenedMs: 3_000_000, estimatedMs: 400_000, listeners: 6, activeServers: 3,
    serversJoined: 1, serversLeft: 1, skips: 2, finished: 15, avgLengthMs: 200_000, autoplayPlays: 3
  });
  assert.equal(s.ranges.week.plays, 35);
  assert.equal(s.ranges.week.newSongs, 6);
  assert.equal(s.ranges.month.plays, 39);
  assert.equal(s.ranges.month.avgLengthMs, 200_000); // the play without a known length doesn't drag it down
  // all = everything before the window (the overlapping historic row ignored) + the window
  assert.equal(s.ranges.all.plays, 146);
  assert.equal(s.ranges.all.estimatedMs, 400_000 + 100 * 200_000);
  assert.ok(s.ranges.all.estimatedMs <= s.ranges.all.listenedMs);
  assert.equal(s.ranges.all.listeners, 11); // never below the 30-day count
  assert.equal(s.ranges.all.activeServers, 40);
  assert.equal(s.ranges.all.newSongs, 300);
  assert.deepEqual([s.ranges.all.serversJoined, s.ranges.all.serversLeft], [2, 1]);

  assert.equal(s.heatmap.length, 7);
  assert.ok(s.heatmap.every(row => row.length === 24));
  assert.equal(s.heatmap[0]![12], 10); // Monday 12:00
  assert.equal(s.heatmap[3]![21], 20); // Thursday 2026-11-12, 21:00
  assert.equal(s.heatmap.flat().reduce((a, b) => a + b, 0), 39);

  assert.deepEqual(s.sources.month, [{ key: 'youtube', plays: 30 }, { key: 'spotify', plays: 5 }, { key: 'other', plays: 4 }]);
  assert.deepEqual(s.sources.all[0], { key: 'youtube', plays: 130 });
  assert.ok(s.sources.all.some(x => x.key === 'local' && x.plays === 7));

  assert.deepEqual(s.records.busiestDay, { d: '2026-05-01', plays: 107 });
  assert.equal(s.records.mostPlayed?.title, 'y');
  assert.equal(s.records.topDayToday?.title, 'x');
  assert.deepEqual(s.records.peakListeners, { n: 12, at: '2026-11-01T18:00:00.000Z' });

  assert.equal(s.growth.at(-1)!.servers, 41);
  assert.equal(s.growth.at(-1)!.d, '2026-11-16');
  assert.deepEqual(s.next.map(n => n.kind), ['plays', 'servers', 'hours']);
  assert.deepEqual(s.next[1], { kind: 'servers', value: 50, current: 41 });
  // ~8.1 h and 2 servers so far: only the plays milestone is reached.
  assert.deepEqual(s.milestones, [{ kind: 'plays', value: 100, at: '2026-05-01T12:00:00.000Z' }]);
  assert.deepEqual(s.next[2], { kind: 'hours', value: 10, current: 8 });
});

test('assemble: milestones of every kind come out oldest first', () => {
  const s = assemble(fixture({
    historic: [agg('2026-05-01', 0, 'youtube', 100, { listened: 11 * H })],
    events: Array.from({ length: 10 }, (_, i) => ev('join', `2026-04-0${(i % 9) + 1}T10:00:00Z`)).sort((a, b) => a.at.getTime() - b.at.getTime())
  }));
  assert.deepEqual(s.milestones.map(m => `${m.kind}${m.value}`), ['servers10', 'hours10', 'plays100']); // hours: noon TRT = 09:00 UTC
});

test('assemble: a brand-new install is all zeros and empty lists, never a crash', () => {
  const s = assemble(fixture({
    window: [], historic: [], dayListeners: new Map(), newSongs: new Map(), songTotal: 0, events: [], since: null, playsReached: [],
    distinct: { day: { listeners: 0, servers: 0 }, week: { listeners: 0, servers: 0 }, month: { listeners: 0, servers: 0 }, all: { listeners: 0, servers: 0 } },
    top: { day: emptyTop(), week: emptyTop(), month: emptyTop(), all: emptyTop() }, liveServers: 0, backfill: { done: 0, total: 0 },
    peakEver: { n: 0, at: null }
  }));
  assert.equal(s.days.length, 30);
  assert.ok(s.days.every(d => d.plays === 0));
  assert.equal(s.ranges.all.plays, 0);
  assert.equal(s.ranges.all.avgLengthMs, 0);
  assert.deepEqual(s.sources, { month: [], all: [] });
  assert.deepEqual(s.milestones, []);
  assert.equal(s.records.busiestDay, null);
  assert.equal(s.records.mostPlayed, null);
  assert.equal(s.records.topDayToday, null);
  assert.deepEqual(s.growth, [{ d: '2026-11-16', servers: 0 }]);
  // A JSON round trip keeps it identical (no Dates, no Maps, no undefined).
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('assemble: a song played once today is not "most replayed"', () => {
  const s = assemble(fixture({ top: { day: { songs: [song('x', 1)], artists: [] }, week: emptyTop(), month: emptyTop(), all: emptyTop() } }));
  assert.equal(s.records.topDayToday, null);
  assert.equal(s.records.mostPlayed, null);
});

test('assemble: the snapshot never carries IDs (no 17-20 digit numbers anywhere)', () => {
  const json = JSON.stringify(assemble(fixture()));
  assert.equal(/\d{17,20}/.test(json), false);
});

// dayStartMs + windows agree for the whole 30-day list
test('lastDays ends at windows().today', () => {
  const w = windows(NOW);
  assert.equal(lastDays(w.today, 30)[0], trtDay(w.month));
});

// Saved plays milestones and the "failed before any audio" filter.
import { COUNTED, parseMilestones } from '../src/services/global-stats.ts';

test('saved plays milestones: known thresholds with a real date only', () => {
  const saved = parseMilestones('{"1000":"2026-05-01T12:00:00.000Z","5000":"later","1234":"2026-05-02T00:00:00.000Z","10000":5}');
  assert.deepEqual([...saved], [[1000, '2026-05-01T12:00:00.000Z']]);
  assert.equal(parseMilestones('not json').size, 0);
  assert.equal(parseMilestones(null).size, 0);
  assert.equal(parseMilestones('[1,2]').size, 0);
});

test('a song that failed before any audio is not counted', () => {
  assert.equal(COUNTED(), "NOT (end_reason <=> 'error' AND listened_ms <=> 0)");
  assert.equal(COUNTED('p.'), "NOT (p.end_reason <=> 'error' AND p.listened_ms <=> 0)");
});
