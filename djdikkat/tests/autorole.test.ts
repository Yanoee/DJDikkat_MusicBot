// Auto-role — `npm test`. Runs discord.js's own role manager on a fake REST
// client: no Discord, no database. A role someone else gave while the cache was
// stale survives, and a failed role doesn't stop the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Collection } from 'discord.js';
import type { GuildMember } from 'discord.js';
import { addRolesSingly } from '../src/services/features.ts';

const load = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const RoleManager = load(`${ROOT}node_modules/discord.js/src/managers/GuildMemberRoleManager.js`);

const GUILD = '100000000000000001', USER = '200000000000000002';
const OURS = '300000000000000003', OURS_TOO = '300000000000000004', THEIRS = '400000000000000005';

/**
 * A member as the bot caches them (no roles), while Discord already has THEIRS,
 * given by another bot a moment ago. `fail` = roles Discord refuses, with the error code.
 */
function staleMember(fail: Record<string, number> = {}) {
  const discord = new Set([THEIRS]);
  const calls: string[] = [];
  const role = (id: string) => ({ id });
  const guild = {
    id: GUILD,
    roles: {
      everyone: role(GUILD),
      cache: new Collection([GUILD, OURS, OURS_TOO, THEIRS].map(id => [id, role(id)])),
      resolveId: (id: string) => id
    }
  };
  const rest = {
    put: async (route: string) => {
      const id = route.split('/').at(-1)!;
      calls.push(`PUT ${id}`);
      if (fail[id]) throw Object.assign(new Error('refused'), { code: fail[id] });
      discord.add(id);
    },
    patch: async () => { throw new Error('a whole-list write'); }
  };
  const member = { id: USER, guild, client: { rest }, _roles: [] as string[], _clone() { return { ...this }; } };
  Object.assign(member, { roles: new RoleManager(member) });
  return { member: member as unknown as GuildMember, discord, calls };
}

test('a role another bot gave a moment ago survives auto-role', async () => {
  const { member, discord, calls } = staleMember();
  await addRolesSingly(member, [OURS, OURS_TOO], 'test');
  assert.deepEqual(calls, [`PUT ${OURS}`, `PUT ${OURS_TOO}`]);
  assert.deepEqual([...discord].sort(), [OURS, OURS_TOO, THEIRS]);
});

test('one refused role does not stop the others; a member who left does', async () => {
  const refused = staleMember({ [OURS]: 50013 });
  await addRolesSingly(refused.member, [OURS, OURS_TOO], 'test');
  assert.ok(refused.discord.has(OURS_TOO));

  const left = staleMember({ [OURS]: 10007 });
  await addRolesSingly(left.member, [OURS, OURS_TOO], 'test');
  assert.deepEqual(left.calls, [`PUT ${OURS}`]);
});

test('every role write in the bot takes one id', () => {
  const src = `${ROOT}src/`;
  let seen = 0;
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    const code = readFileSync(`${src}${file}`, 'utf8').replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '');
    assert.ok(!/\broles\.set\(/.test(code), `${file}: roles.set`);
    for (const call of code.matchAll(/\broles\.(?:add|remove)\(([^,)]+)/g)) {
      seen++;
      assert.ok(['id', 'role', 'roleId'].includes(call[1]!.trim()), `${file}: ${call[0]}`);
    }
  }
  assert.ok(seen >= 3);
});

// Which roles the panel may save for auto-role. Fake roles and members, no Discord.
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import type { Guild } from 'discord.js';
import { cleanAutoroles, isDangerousRole } from '../src/services/features.ts';

const OWNER = '500000000000000001', MOD = '500000000000000002', HELPER = '500000000000000003';
const LOW = '700000000000000001', HIGH = '700000000000000002', BANNER = '700000000000000003', LOCKED = '700000000000000004';

function roleGuild() {
  const role = (id: string, position: number, perms = 0n, editable = true) => ({ id, position, editable, permissions: new PermissionsBitField(perms) });
  const roles = [role(GUILD, 0), role(LOW, 1), role(HIGH, 5), role(BANNER, 2, PermissionFlagsBits.BanMembers), role(LOCKED, 3, 0n, false)];
  return { id: GUILD, ownerId: OWNER, roles: { cache: new Collection(roles.map(r => [r.id, r])) } } as unknown as Guild;
}
/** A member whose highest role sits at `highest`. */
function actor(guild: Guild, id: string, highest: number, perms: bigint) {
  return {
    id, guild, permissions: new PermissionsBitField(perms),
    roles: { highest: { comparePositionTo: (r: { position: number }) => highest - r.position } }
  } as unknown as GuildMember;
}

test('auto-role: the owner adds any safe role; dangerous, locked and @everyone never', () => {
  const guild = roleGuild();
  const owner = actor(guild, OWNER, 0, 0n);
  assert.deepEqual(cleanAutoroles(guild, [LOW, HIGH, BANNER, LOCKED, GUILD, 'nope', 42], [], owner), [LOW, HIGH]);
});

test('auto-role: Manage Roles adds only roles below their highest; without it nothing new', () => {
  const guild = roleGuild();
  assert.deepEqual(cleanAutoroles(guild, [LOW, HIGH], [], actor(guild, MOD, 3, PermissionFlagsBits.ManageRoles)), [LOW]);
  assert.deepEqual(cleanAutoroles(guild, [LOW, HIGH], [], actor(guild, HELPER, 9, 0n)), []);
  assert.deepEqual(cleanAutoroles(guild, [LOW], [], null), []);
});

test('auto-role: roles saved before stay, except dangerous ones', () => {
  const guild = roleGuild();
  const helper = actor(guild, HELPER, 0, 0n);
  assert.deepEqual(cleanAutoroles(guild, [HIGH, BANNER, LOW], [HIGH, BANNER], helper), [HIGH]);
  assert.deepEqual(cleanAutoroles(guild, 'not a list', [HIGH], helper), []);
});

test('dangerous roles: any moderation power', () => {
  for (const flag of [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.BanMembers, PermissionFlagsBits.KickMembers]) {
    assert.equal(isDangerousRole({ permissions: new PermissionsBitField(flag) }), true);
  }
  assert.equal(isDangerousRole({ permissions: new PermissionsBitField(PermissionFlagsBits.SendMessages) }), false);
});
