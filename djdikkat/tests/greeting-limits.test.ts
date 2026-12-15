// Welcome and leave messages — `npm test`. Pure helpers only: no Discord.
// Filled-in names keep the embed within Discord's limits, and a name with
// "$" patterns comes out exactly as typed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitEmbedText } from '../src/services/greeting.ts';
import { fillLeave } from '../src/services/features.ts';

test('the embed text stays within 6000 characters, the description gives way first', () => {
  const fit = fitEmbedText('T'.repeat(300), 'D'.repeat(5000), 'F'.repeat(2100));
  assert.equal(fit.title.length, 256);
  assert.equal(fit.footer.length, 2048);
  assert.equal(fit.description.length, 6000 - 256 - 2048);
  assert.ok(fit.title.length + fit.description.length + fit.footer.length <= 6000);
});

test('short embed text is left alone', () => {
  assert.deepEqual(fitEmbedText('Hi', 'Welcome!', ''), { title: 'Hi', description: 'Welcome!', footer: '' });
});

test('leave message: values go in literally, unknown tags stay, 2000 max', () => {
  const vars = { 'user': "$& $' $1", 'user.name': 'N', 'user.tag': 'tag$$', 'server': 'S', 'memberCount': '7', 'date': 'D' };
  assert.equal(fillLeave('{user} left {server} ({memberCount}) {user.tag} {other}', vars), "$& $' $1 left S (7) tag$$ {other}");
  assert.equal(fillLeave('{user}'.repeat(500), { ...vars, user: 'abcdef' }).length, 2000);
});
