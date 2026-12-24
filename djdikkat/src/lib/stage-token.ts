/************************************************************
 * DJ DIKKAT - Music Bot
 * Stage URL signer
 * Generates deterministic, read-only HMAC tokens for the
 * public 16-bit Karaoke & Disco Stage URL (/stage/<guild>?t=).
 * Author: Yanoee
 ************************************************************/
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';

function secret(): string {
  return process.env.WEB_BOT_PANEL_SECRET || process.env.BOT_INTERNAL_SECRET || config.discordToken;
}

/** 20-char hex HMAC for a guild's public read-only Stage URL. */
export function stageToken(guildId: string): string {
  return createHmac('sha256', secret()).update(`stage:${guildId}`).digest('hex').slice(0, 20);
}

/** Constant-time verification of a stage token. */
export function verifyStageToken(guildId: string, token: string): boolean {
  if (!/^[a-f0-9]{20}$/.test(token)) return false;
  const expected = stageToken(guildId);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(token));
}

/** Public signed Stage URL for Discord buttons & /stage command. */
export function stageUrl(guildId: string): string {
  return `${config.publicUrl}/stage/${guildId}?t=${stageToken(guildId)}`;
}
