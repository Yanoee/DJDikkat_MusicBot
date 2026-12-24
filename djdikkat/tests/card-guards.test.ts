import test from 'node:test';
import assert from 'node:assert/strict';
import { isProtectedCard, deleteMessage, setHomeCard } from '../src/ui/player-card.ts';
import { saveV8Settings } from '../src/services/v8-settings.ts';

test('isProtectedCard blocks deletion of pinned, non-bot, home, and request-channel cards', () => {
  const botId = '999999999999999999';
  const guildId = '111111111111111111';

  // Ordinary unpinned bot card -> allowed to clean up
  assert.equal(isProtectedCard(botId, { id: 'm1', channelId: 'c1', pinned: false, author: { id: botId } }, guildId), false);

  // Pinned card -> NEVER auto-delete
  assert.equal(isProtectedCard(botId, { id: 'm2', channelId: 'c1', pinned: true, author: { id: botId } }, guildId), true);

  // Another user's message -> NEVER auto-delete
  assert.equal(isProtectedCard(botId, { id: 'm3', channelId: 'c1', pinned: false, author: { id: '123456' } }, guildId), true);

  // Permanent Request Channel card -> NEVER auto-delete
  saveV8Settings(guildId, { requestChannel: { channelId: '222222222222222222', messageId: '333333333333333333' } });
  assert.equal(isProtectedCard(botId, { id: '333333333333333333', channelId: '222222222222222222', pinned: false, author: { id: botId } }, guildId), true);
  saveV8Settings(guildId, { requestChannel: { channelId: null, messageId: null } });

  // Permanent Home 24/7 card -> NEVER auto-delete
  setHomeCard(g => g === guildId ? 'c-home' : null);
  assert.equal(isProtectedCard(botId, { id: 'm-home', channelId: 'c-home', pinned: false, author: { id: botId } }, guildId), true);
  setHomeCard(() => null);
});

test('deleteMessage skips pinned cards unless force=true', async () => {
  let deleted = 0;
  const fakeMsg = {
    id: 'm-pin',
    channelId: 'c1',
    pinned: true,
    author: { id: 'bot-1' },
    delete: async () => { deleted++; }
  };
  const fakeClient = {
    user: { id: 'bot-1' },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        guildId: 'g1',
        messages: { fetch: async () => fakeMsg }
      })
    }
  } as unknown as Parameters<typeof deleteMessage>[0];

  const autoRes = await deleteMessage(fakeClient, 'c1', 'm-pin', { guildId: 'g1' });
  assert.equal(autoRes, false);
  assert.equal(deleted, 0);

  const forceRes = await deleteMessage(fakeClient, 'c1', 'm-pin', { guildId: 'g1', force: true });
  assert.equal(forceRes, true);
  assert.equal(deleted, 1);
});
