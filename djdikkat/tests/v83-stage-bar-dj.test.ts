// DJ DIKKAT v8.3.0 Stage DJ Booth permissions, behind-bar restriction & 10-coin Bar drinks tests
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStageRoom,
  upsertStagePlayer,
  orderStageDrink,
  getStageRoomSnapshot,
  isPointBehindBar,
  isPointInDjBooth,
  SESSION_START_COINS,
  BAR_MENU
} from '../src/music/stage-hub.ts';

const GUILD = '900000000000000083';

test('non-DJ players are blocked from DJ booth while DJ roles can step behind turntables', () => {
  clearStageRoom(GUILD);

  const guest = upsertStagePlayer(GUILD, {
    id: '200000000000000001',
    name: 'Guest',
    isDj: false,
    x: 772,
    y: 286,
    seatId: 'dj-spot'
  });
  assert.equal(isPointInDjBooth(guest.x, guest.y, guest.seatId), false, 'guest must be clamped out of DJ booth');
  assert.notEqual(guest.seatId, 'dj-spot');

  const dj = upsertStagePlayer(GUILD, {
    id: '200000000000000002',
    name: 'DJ Bender',
    isDj: true,
    x: 772,
    y: 286,
    seatId: 'dj-spot'
  });
  assert.equal(dj.x, 772);
  assert.equal(dj.y, 286);
  assert.equal(dj.seatId, 'dj-spot');
  assert.equal(dj.isDj, true);
});

test('nobody including DJs can walk behind the bar counter onto the bartender', () => {
  clearStageRoom(GUILD);

  const djAtBar = upsertStagePlayer(GUILD, {
    id: '200000000000000003',
    name: 'Admin',
    isDj: true,
    x: 195,
    y: 260,
    seatId: 'bar-spot'
  });
  assert.equal(isPointBehindBar(djAtBar.x, djAtBar.y, djAtBar.seatId), false, 'behind-bar must stay restricted to bartender');
  assert.notEqual(djAtBar.seatId, 'bar-spot');
});

test('club bar starts each player with 10 free session coins, serves drinks, and keeps Club Water free', () => {
  clearStageRoom(GUILD);
  assert.equal(SESSION_START_COINS, 10);
  assert.ok(BAR_MENU.length >= 8);

  const p = upsertStagePlayer(GUILD, { id: '200000000000000004', name: 'Bender' });
  assert.equal(p.coins, 10);
  assert.equal(p.heldDrink, null);

  const r1 = orderStageDrink(GUILD, p.id, 'Bender', 'martini');
  assert.equal(r1.ok, true);
  assert.equal(r1.coins, 9);
  assert.equal(r1.heldDrink, 'martini');

  // Buy Bottle Service twice (4 + 4 = 8 coins -> 1 coin left)
  assert.equal(orderStageDrink(GUILD, p.id, 'Bender', 'bottle_service').coins, 5);
  assert.equal(orderStageDrink(GUILD, p.id, 'Bender', 'bottle_service').coins, 1);

  // Overspending fails cleanly without deducting
  const fail = orderStageDrink(GUILD, p.id, 'Bender', 'bottle_service');
  assert.equal(fail.ok, false);
  assert.equal(fail.error, 'not_enough_coins');
  assert.equal(fail.coins, 1);

  // Free Club Water works even at 0 coins
  assert.equal(orderStageDrink(GUILD, p.id, 'Bender', 'lager').coins, 0);
  const water = orderStageDrink(GUILD, p.id, 'Bender', 'water');
  assert.equal(water.ok, true);
  assert.equal(water.coins, 0);
  assert.equal(water.heldDrink, 'water');

  // Put down glass clears heldDrink
  const cleared = orderStageDrink(GUILD, p.id, 'Bender', 'none');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.heldDrink, null);

  const snap = getStageRoomSnapshot(GUILD, 0);
  assert.ok(snap.events.some(e => e.type === 'drink'), 'expected drink broadcast event');
});
