// Weekly card timing — `npm test`. A start (every deploy) posts nothing; the
// first look is an hour later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ANNOUNCE_CHECK_MS, scheduleAnnouncements } from '../src/services/announcement.ts';

test('nothing at start, then hourly', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let runs = 0;
  const timer = scheduleAnnouncements(() => { runs++; });
  assert.equal(runs, 0);
  t.mock.timers.tick(ANNOUNCE_CHECK_MS - 1);
  assert.equal(runs, 0);
  t.mock.timers.tick(1);
  assert.equal(runs, 1);
  clearInterval(timer);
});

test('ready.ts only reaches the weekly card through the schedule', () => {
  const code = readFileSync(new URL('../src/events/ready.ts', import.meta.url), 'utf8');
  assert.ok(code.includes('scheduleAnnouncements(() => announceAll(client))'));
  assert.ok(!/await announceAll/.test(code));
});
