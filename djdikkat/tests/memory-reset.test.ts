// The health DM's reset buttons — `npm test`. Fake ids and a fake client only:
// no Discord, no database. Only someone who is Administrator right now passes,
// and a refused press never gets as far as the reset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import type { ButtonInteraction, Client } from 'discord.js';
import { handleButton, isAdminNow } from '../src/components/buttons.ts';

const GUILD = '100000000000000001', USER = '200000000000000002';

/** A client with one server; `member` is what Discord answers for the user. */
function fakeClient(member: bigint | 'gone', available = true) {
  const asked: unknown[] = [];
  const guild = {
    available,
    members: {
      fetch: async (options: unknown) => {
        asked.push(options);
        if (member === 'gone') throw new Error('Unknown Member');
        return { permissions: new PermissionsBitField(member) };
      }
    }
  };
  return { asked, client: { guilds: { cache: new Map([[GUILD, guild]]) } } as unknown as Client };
}

test('Administrator right now passes, always asked fresh', async () => {
  const { client, asked } = fakeClient(PermissionFlagsBits.Administrator);
  assert.equal(await isAdminNow(client, GUILD, USER), true);
  assert.deepEqual(asked, [{ user: USER, force: true }]);
});

test('lost Administrator, left, unknown or unavailable server: no', async () => {
  assert.equal(await isAdminNow(fakeClient(PermissionFlagsBits.ManageGuild).client, GUILD, USER), false);
  assert.equal(await isAdminNow(fakeClient(0n).client, GUILD, USER), false);
  assert.equal(await isAdminNow(fakeClient('gone').client, GUILD, USER), false);
  assert.equal(await isAdminNow(fakeClient(PermissionFlagsBits.Administrator).client, '300000000000000003', USER), false);
  assert.equal(await isAdminNow(fakeClient(PermissionFlagsBits.Administrator, false).client, GUILD, USER), false);
});

test('a refused press says Admins only and leaves the message (so: no reset)', async () => {
  const cases = [['all', 0n], ['history', 0n], ['messages', 0n], ['everything', PermissionFlagsBits.Administrator]] as const;
  for (const [scope, perms] of cases) {
    const said: string[] = [];
    let deleted = false;
    const press = {
      customId: `memreset:${scope}:${GUILD}:${USER}`,
      user: { id: USER }, locale: 'en-US', memberPermissions: null, deferred: false, replied: false,
      client: fakeClient(perms).client,
      deferUpdate: async () => { press.deferred = true; },
      followUp: async (payload: { content: string }) => { said.push(payload.content); },
      message: { delete: async () => { deleted = true; } }
    };
    await handleButton(press as unknown as ButtonInteraction);
    assert.equal(said.length, 1, scope);
    assert.match(said[0]!, /Admins only/, scope);
    assert.equal(deleted, false, scope);
  }
});
