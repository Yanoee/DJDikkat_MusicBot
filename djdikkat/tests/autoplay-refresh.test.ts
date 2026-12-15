// "New picks" (autoplay refresh) checks — `npm test`. The pure parts: what a
// refresh does with a queue, taking the picks out, putting them back when
// nothing new is found, and the 20 s cooldown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshPlan, refreshRefusal, refreshWait, restorePicks, splitAutoplay } from '../src/music/autoplay.ts';
import type { RefreshCheck } from '../src/music/autoplay.ts';

const person = (id: string) => ({ id, autoplay: false });
const pick = (id: string) => ({ id, autoplay: true });
const ids = (list: { id: string }[]) => list.map(q => q.id);

test('refreshPlan: empty queue fills, only picks are swapped, people first means trim or nothing', () => {
  assert.equal(refreshPlan([]), 'fill');
  assert.equal(refreshPlan([pick('a'), pick('b')]), 'fill');
  assert.equal(refreshPlan([person('p'), pick('a')]), 'trim');
  assert.equal(refreshPlan([person('p'), person('q')]), 'nothing');
  // A queue item without the flag is a person's song.
  assert.equal(refreshPlan([{}]), 'nothing');
});

test('splitAutoplay: people\'s songs stay in order, the picks come out in order', () => {
  const { kept, removed } = splitAutoplay([person('p1'), pick('a1'), person('p2'), pick('a2'), pick('a3')]);
  assert.deepEqual(ids(kept), ['p1', 'p2']);
  assert.deepEqual(ids(removed), ['a1', 'a2', 'a3']);
});

test('restorePicks: nothing new found puts the old picks back exactly as they were', () => {
  const queue = [pick('a1'), pick('a2'), pick('a3')];
  const { kept, removed } = splitAutoplay(queue);
  assert.deepEqual(restorePicks(kept, removed), queue);
  // A song someone added during the look stays first, like enqueueRequested keeps it.
  assert.deepEqual(ids(restorePicks([person('new')], removed)), ['new', 'a1', 'a2', 'a3']);
});

test('refreshRefusal: off (incl. stop after reached) before busy, busy before cooldown, cooldown before nothing', () => {
  const ok: RefreshCheck = { active: true, stopAfter: 10, run: 3, busy: false, wait: 0, plan: 'fill' };
  assert.equal(refreshRefusal(ok), null);
  assert.equal(refreshRefusal({ ...ok, plan: 'trim' }), null);
  assert.equal(refreshRefusal({ ...ok, active: false, busy: true, wait: 5 }), 'off');
  // Stop after reached: off, so it never costs the cooldown; never (0) has no limit.
  assert.equal(refreshRefusal({ ...ok, run: 10, busy: true, wait: 5 }), 'off');
  assert.equal(refreshRefusal({ ...ok, run: 12 }), 'off');
  assert.equal(refreshRefusal({ ...ok, stopAfter: 0, run: 50 }), null);
  assert.equal(refreshRefusal({ ...ok, busy: true, wait: 5, plan: 'nothing' }), 'busy');
  assert.equal(refreshRefusal({ ...ok, wait: 5, plan: 'nothing' }), 'cooldown');
  assert.equal(refreshRefusal({ ...ok, plan: 'nothing' }), 'nothing');
});

test('refreshWait: whole seconds left, at least 1, 0 once the cooldown passed', () => {
  const NOW = 1_800_000_000_000;
  assert.equal(refreshWait(undefined, NOW, 20_000), 0);
  assert.equal(refreshWait(NOW, NOW, 20_000), 20);
  assert.equal(refreshWait(NOW - 500, NOW, 20_000), 20);
  assert.equal(refreshWait(NOW - 19_999, NOW, 20_000), 1);
  assert.equal(refreshWait(NOW - 20_000, NOW, 20_000), 0);
  assert.equal(refreshWait(NOW - 60_000, NOW, 20_000), 0);
});
