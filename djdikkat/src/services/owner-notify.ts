/************************************************************
 * DJ DIKKAT - Music Bot
 * Owner notify
 * A short DM to the bot owners (BOT_OWNER_IDS) when something
 * needs a person: playback failing everywhere, memory running
 * low, a new NodeLink version. Only the owners ever get these.
 * The same key stays quiet for its cooldown, so a problem that
 * lasts doesn't flood anyone.
 * Author: Yanoee
 ************************************************************/
import type { Client } from 'discord.js';
import { config } from '../config.ts';
import { errMsg } from '../lib/errors.ts';

const MAX_TEXT = 1900;   // Discord allows 2000 characters
const MAX_KEYS = 200;    // remembered keys; old ones go first

let client: Client | null = null;
const lastSent = new Map<string, number>(); // key -> when it last went out

export function initOwnerNotify(c: Client): void {
  client = c;
}

/** False while `key` is still in its cooldown (pure, tests/health.test.ts). */
export function cooldownOver(last: number | undefined, now: number, cooldownMs: number): boolean {
  return last === undefined || now - last >= cooldownMs;
}

/**
 * DMs every owner. Returns how many DMs went out; 0 when the key is still in
 * its cooldown, the bot isn't logged in yet, or every DM failed. Never throws.
 */
export async function notifyOwner(key: string, text: string, cooldownMs = 30 * 60_000): Promise<number> {
  try {
    const c = client;
    if (!c?.isReady() || !config.ownerIds.length) return 0;
    const now = Date.now();
    if (!cooldownOver(lastSent.get(key), now, cooldownMs)) return 0;
    lastSent.delete(key); // re-inserted at the end: the Map stays in send order for the trim below
    lastSent.set(key, now);
    while (lastSent.size > MAX_KEYS) lastSent.delete(lastSent.keys().next().value!);
    const content = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
    let sent = 0;
    for (const id of config.ownerIds) {
      try {
        const user = await c.users.fetch(id);
        await user.send({ content, allowedMentions: { parse: [] } });
        sent++;
      } catch (err) {
        console.warn(`[NOTIFY] DM to owner ${id} failed (${key}): ${errMsg(err)}`);
      }
    }
    if (sent) console.log(`[NOTIFY] ${key}: sent to ${sent} owner(s)`);
    return sent;
  } catch (err) {
    console.warn(`[NOTIFY] ${key} failed: ${errMsg(err)}`);
    return 0;
  }
}
