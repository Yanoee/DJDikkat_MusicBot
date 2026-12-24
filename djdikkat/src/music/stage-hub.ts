/************************************************************
 * DJ DIKKAT - Music Bot
 * Multiplayer Karaoke & Party Stage Hub (v2)
 * - Discord-ID keyed players (impossible to duplicate avatars)
 * - Singer Spotlight & Take-the-Mic Queue + 5s Encore burst
 * - Live Lyrics Sync Offset synced across all connected viewers
 * - Crowd Hype Meter (0-100) with Disco Fever trigger
 * - Short snapshot memoization to absorb 60+ user bursts cleanly
 * Author: Yanoee
 ************************************************************/

export type StageMode = 'karaoke' | 'party';
export type StageEmoteType =
  | 'jump'
  | 'wave'
  | 'spin'
  | 'confetti'
  | 'dance'
  | 'cheers'
  | 'theme'
  | 'mode'
  | 'chat'
  | 'encore'
  | 'drink';

export interface AvatarAppearance {
  body: 'male' | 'female';
  skin: string;
  eyes: string;
  eyeColor: string;
  brows: string;
  expression: string;
  hair: string;
  hairColor: string;
  facialHair: string;
  top: string;
  topColor: string;
  bottom: string;
  bottomColor: string;
  shoes: string;
  shoeColor: string;
  cape: string;
  capeColor: string;
  headgear: string;
  headgearColor: string;
  prop: string;
  accessories: string[];
}

export interface StageEmoteEvent {
  id: number;
  at: number;
  type: StageEmoteType;
  actorId: string | null;
  actorName: string;
  color?: string;
  theme?: string;
  mode?: StageMode;
  text?: string;
  x?: number;
  y?: number;
}

export interface StagePlayer {
  id: string;
  name: string;
  motto: string;
  appearance: AvatarAppearance;
  aura: string;
  bubbleColor: string;
  isVoter: boolean;
  voteCount: number;
  isVip: boolean;
  isDonor: boolean;
  donorTier: string | null;
  isPromoter: boolean;
  hasAdWall: boolean;
  isDj: boolean;
  coins: number;
  heldDrink: string | null;
  x: number;
  y: number;
  seatId: string | null;
  flip: boolean;
  lastSeen: number;
}

export interface MicQueueItem {
  id: string;
  name: string;
  requestedAt: number;
}

interface RoomState {
  seq: number;
  hype: number;
  lastDecayAt: number;
  feverUntil: number;
  encoreUntil: number;
  theme: string;
  mode: StageMode;
  strictKaraoke: boolean;
  roomLocked: boolean;
  lyricsOffsetMs: number;
  spotlightUserId: string | null;
  micQueue: MicQueueItem[];
  events: StageEmoteEvent[];
  players: Map<string, StagePlayer>;
  peakPlayers: number;
  lastActivity: number;
}

const VALID_EMOTES = new Set<StageEmoteType>([
  'jump', 'wave', 'spin', 'confetti', 'dance', 'cheers', 'theme', 'mode', 'chat', 'encore', 'drink'
]);
const VALID_THEMES = new Set(['disco', 'rust', 'cyber', 'lofi', 'festive', 'arcade']);
const VALID_MODES = new Set<StageMode>(['karaoke', 'party']);

const VALID_BODIES = new Set(['male', 'female']);
const VALID_EYES = new Set(['round', 'sharp', 'cute', 'sleepy', 'wink']);
const VALID_BROWS = new Set(['natural', 'thick', 'arched', 'angry', 'raised']);
const VALID_EXPRESSIONS = new Set(['smile', 'grin', 'cool', 'surprised', 'sing', 'smirk']);
const VALID_HAIRS = new Set([
  'none',
  'w_long', 'w_bob', 'w_ponytail', 'w_buns', 'w_wavy', 'w_bangs',
  'm_spiky', 'm_fade', 'm_slick', 'm_curly', 'm_messy', 'm_beanie',
  'm_mohawk', 'm_mullet', 'm_afro', 'w_braids', 'w_wolfcut'
]);
const VALID_FACIAL_HAIR = new Set(['none', 'stubble', 'mustache', 'beard', 'goatee', 'chin']);
const VALID_TOPS = new Set([
  'underwear',
  'tshirt', 'hoodie', 'jacket', 'tank', 'blazer', 'crop',
  'donor_royal', 'donor_cyber', 'donor_gold', 'donor_varsity'
]);
const VALID_BOTTOMS = new Set(['underwear', 'jeans', 'shorts', 'skirt', 'joggers', 'cargo']);
const VALID_SHOES = new Set(['barefoot', 'sneakers', 'boots', 'heels', 'slides', 'hightops', 'gold_kicks', 'combat_boots', 'neon_highs', 'loafers']);
const VALID_CAPES = new Set(['none', 'cape_royal', 'cape_shadow', 'cape_cyber', 'cape_gold']);
const VALID_HEADGEAR = new Set(['none', 'crown_king', 'crown_diamond', 'balaclava', 'halo', 'devil_horns', 'cowboy_hat', 'street_cap', 'bucket_hat']);
const VALID_PROPS = new Set(['none', 'prop_mic_gold', 'prop_blaster', 'prop_gold_pistol', 'prop_champagne', 'prop_bottle', 'prop_cocktail', 'prop_guitar', 'prop_glowstick', 'prop_cash', 'prop_rose']);
const VALID_ACCESSORIES = new Set([
  'watch_silver', 'watch_gold', 'glasses_3d', 'sunglasses', 'headphones', 'gold_chain', 'backpack_penguin',
  'donor_crown', 'donor_wings', 'donor_visor'
]);
const VALID_AURAS = new Set(['none', 'sparkle', 'crown', 'visor', 'flame', 'donor_rainbow']);
const VALID_DONOR_TIERS = new Set(['supporter', 'vip', 'legend']);

const HYPE_GAIN: Record<StageEmoteType, number> = {
  jump: 9,
  wave: 8,
  spin: 12,
  confetti: 16,
  dance: 10,
  cheers: 9,
  theme: 4,
  mode: 4,
  chat: 4,
  encore: 18, drink: 5
};
const FEVER_MS = 20_000;
const ENCORE_MS = 5_500;
const DECAY_PER_SEC = 2.2;
const MAX_EVENTS = 48;
const MAX_PLAYERS = 60;
const PLAYER_TTL_MS = 45_000;
const ROOM_IDLE_MS = 20 * 60 * 1000;

const rooms = new Map<string, RoomState>();

const DEFAULT_APPEARANCE: AvatarAppearance = {
  body: 'male',
  skin: '#ffe1c6',
  eyes: 'round',
  eyeColor: '#2c7be5',
  brows: 'natural',
  expression: 'smile',
  hair: 'm_fade',
  hairColor: '#573927',
  facialHair: 'none',
  top: 'tshirt',
  topColor: '#3b82c4',
  bottom: 'jeans',
  bottomColor: '#2d3342',
  shoes: 'sneakers',
  shoeColor: '#f2f4f8',
  cape: 'none',
  capeColor: '#b51d2e',
  headgear: 'none',
  headgearColor: '#232734',
  prop: 'none',
  accessories: []
};

function safeHex(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback;
}

export interface StageEntitlements {
  isVoter: boolean;
  voteCount: number;
  isVip: boolean;
  isDonor: boolean;
  isPromoter: boolean;
  hasAdWall: boolean;
}

const ITEM_TIER: Record<string, 'free' | 'voter' | 'voter3' | 'vip' | 'donor' | 'promoter' | 'ad_wall'> = {
  // Tops
  donor_royal: 'donor', donor_cyber: 'donor', donor_gold: 'donor', donor_varsity: 'vip',
  // Shoes
  gold_kicks: 'donor', neon_highs: 'voter', combat_boots: 'ad_wall', loafers: 'free',
  // Capes
  cape_shadow: 'voter', cape_cyber: 'ad_wall', cape_royal: 'vip', cape_gold: 'donor',
  // Headgear
  street_cap: 'free', bucket_hat: 'free', cowboy_hat: 'voter', balaclava: 'ad_wall',
  devil_horns: 'voter3', halo: 'vip', crown_king: 'donor', crown_diamond: 'promoter',
  // Props
  prop_glowstick: 'free', prop_rose: 'free', prop_bottle: 'voter', prop_cocktail: 'ad_wall',
  prop_blaster: 'voter3', prop_guitar: 'vip', prop_champagne: 'vip', prop_mic_gold: 'promoter',
  prop_cash: 'donor', prop_gold_pistol: 'donor',
  // Accessories
  donor_crown: 'donor', donor_wings: 'donor', donor_visor: 'vip'
};

function canUseItem(itemId: string, ent: StageEntitlements): boolean {
  const tier = ITEM_TIER[itemId] ?? 'free';
  if (tier === 'free') return true;
  if (ent.isDonor) return true; // Donors unlock all cosmetics
  if (tier === 'voter') return ent.isVoter || ent.voteCount >= 1 || ent.isVip || ent.isPromoter || ent.hasAdWall;
  if (tier === 'voter3') return ent.voteCount >= 3 || ent.isVip || ent.isPromoter;
  if (tier === 'ad_wall') return ent.hasAdWall || ent.isVoter || ent.isVip || ent.isPromoter;
  if (tier === 'vip') return ent.isVip || ent.voteCount >= 5;
  if (tier === 'promoter') return ent.isPromoter;
  return false;
}

function sanitizeAppearance(raw: unknown, existing: AvatarAppearance | undefined, ent: StageEntitlements): AvatarAppearance {
  const base = existing ?? DEFAULT_APPEARANCE;
  if (!raw || typeof raw !== 'object') return { ...base, accessories: [...base.accessories] };
  const r = raw as Record<string, unknown>;

  const body = typeof r.body === 'string' && VALID_BODIES.has(r.body) ? (r.body as 'male' | 'female') : base.body;
  const skin = safeHex(r.skin, base.skin);
  const eyes = typeof r.eyes === 'string' && VALID_EYES.has(r.eyes) ? r.eyes : base.eyes;
  const eyeColor = safeHex(r.eyeColor, base.eyeColor);
  const brows = typeof r.brows === 'string' && VALID_BROWS.has(r.brows) ? r.brows : base.brows;
  const expression = typeof r.expression === 'string' && VALID_EXPRESSIONS.has(r.expression) ? r.expression : base.expression;
  const hair = typeof r.hair === 'string' && VALID_HAIRS.has(r.hair) ? r.hair : base.hair;
  const hairColor = safeHex(r.hairColor, base.hairColor);
  const facialHair = typeof r.facialHair === 'string' && VALID_FACIAL_HAIR.has(r.facialHair) ? r.facialHair : base.facialHair;

  let top = typeof r.top === 'string' && VALID_TOPS.has(r.top) ? r.top : base.top;
  if (!canUseItem(top, ent)) top = 'tshirt';
  const topColor = safeHex(r.topColor, base.topColor);

  const bottom = typeof r.bottom === 'string' && VALID_BOTTOMS.has(r.bottom) ? r.bottom : base.bottom;
  const bottomColor = safeHex(r.bottomColor, base.bottomColor);

  let shoes = typeof r.shoes === 'string' && VALID_SHOES.has(r.shoes) ? r.shoes : base.shoes;
  if (!canUseItem(shoes, ent)) shoes = 'sneakers';
  const shoeColor = safeHex(r.shoeColor, base.shoeColor);
  let cape = typeof r.cape === 'string' && VALID_CAPES.has(r.cape) ? r.cape : (base.cape ?? 'none');
  if (cape !== 'none' && !canUseItem(cape, ent)) cape = 'none';
  const capeColor = safeHex(r.capeColor, base.capeColor ?? '#b51d2e');
  let headgear = typeof r.headgear === 'string' && VALID_HEADGEAR.has(r.headgear) ? r.headgear : (base.headgear ?? 'none');
  if (headgear !== 'none' && !canUseItem(headgear, ent)) headgear = 'none';
  const headgearColor = safeHex(r.headgearColor, base.headgearColor ?? '#232734');
  let prop = typeof r.prop === 'string' && VALID_PROPS.has(r.prop) ? r.prop : (base.prop ?? 'none');
  if (prop !== 'none' && !canUseItem(prop, ent)) prop = 'none';

  let accessories: string[] = base.accessories;
  if (Array.isArray(r.accessories)) {
    const seen = new Set<string>();
    accessories = [];
    for (const item of r.accessories) {
      if (typeof item !== 'string' || !VALID_ACCESSORIES.has(item) || seen.has(item)) continue;
      if (!canUseItem(item, ent)) continue;
      seen.add(item);
      accessories.push(item);
      if (accessories.length >= 4) break;
    }
  } else {
    accessories = accessories.filter(a => canUseItem(a, ent));
  }

  return {
    body, skin, eyes, eyeColor, brows, expression, hair, hairColor, facialHair,
    top, topColor, bottom, bottomColor, shoes, shoeColor, cape, capeColor, headgear, headgearColor, prop, accessories
  };
}

function pruneRooms(now: number): void {
  if (rooms.size < 100) return;
  for (const [id, r] of rooms) {
    if (now - r.lastActivity > ROOM_IDLE_MS) rooms.delete(id);
  }
}

function prunePlayers(r: RoomState, now: number): void {
  for (const [pid, p] of r.players) {
    if (now - p.lastSeen > PLAYER_TTL_MS) {
      r.players.delete(pid);
      if (r.spotlightUserId === pid) r.spotlightUserId = null;
      r.micQueue = r.micQueue.filter(m => m.id !== pid);
    }
  }
}

function getRoom(guildId: string, now = Date.now()): RoomState {
  pruneRooms(now);
  let r = rooms.get(guildId);
  if (!r) {
    r = {
      seq: 0,
      hype: 0,
      lastDecayAt: now,
      feverUntil: 0,
      encoreUntil: 0,
      theme: 'disco',
      mode: 'karaoke',
      strictKaraoke: false,
      roomLocked: false,
      lyricsOffsetMs: 0,
      spotlightUserId: null,
      micQueue: [],
      events: [],
      players: new Map(),
      peakPlayers: 0,
      lastActivity: now
    };
    rooms.set(guildId, r);
  }
  const dt = Math.max(0, (now - r.lastDecayAt) / 1000);
  if (dt > 0) {
    r.hype = Math.max(0, r.hype - dt * DECAY_PER_SEC);
    r.lastDecayAt = now;
  }
  prunePlayers(r, now);
  return r;
}

export function isStageEmote(v: unknown): v is StageEmoteType {
  return typeof v === 'string' && VALID_EMOTES.has(v as StageEmoteType);
}

export function syncRoomEventConfig(guildId: string, cfg: {
  mode?: StageMode;
  theme?: string;
  strictKaraoke?: boolean;
  roomLocked?: boolean;
  lyricsOffsetMs?: number;
}): void {
  const r = getRoom(guildId);
  if (cfg.mode && VALID_MODES.has(cfg.mode)) r.mode = cfg.mode;
  if (cfg.theme && VALID_THEMES.has(cfg.theme)) r.theme = cfg.theme;
  if (typeof cfg.strictKaraoke === 'boolean') r.strictKaraoke = cfg.strictKaraoke;
  if (typeof cfg.roomLocked === 'boolean') r.roomLocked = cfg.roomLocked;
  if (typeof cfg.lyricsOffsetMs === 'number' && Number.isFinite(cfg.lyricsOffsetMs)) {
    r.lyricsOffsetMs = Math.max(-5000, Math.min(5000, Math.round(cfg.lyricsOffsetMs)));
  }
  r.lastActivity = Date.now();
}

export function clearStageRoom(guildId: string): void {
  rooms.delete(guildId);
}

export function getRoomStrictKaraoke(guildId: string): boolean {
  const r = rooms.get(guildId);
  return !!r && r.mode === 'karaoke' && r.strictKaraoke;
}

export function getRoomPlayerCount(guildId: string): number {
  const r = rooms.get(guildId);
  if (!r) return 0;
  prunePlayers(r, Date.now());
  return r.players.size;
}

export function setRoomLyricsOffset(guildId: string, offsetMs: number): number {
  const r = getRoom(guildId);
  r.lyricsOffsetMs = Math.max(-5000, Math.min(5000, Math.round(offsetMs)));
  r.lastActivity = Date.now();
  return r.lyricsOffsetMs;
}

export function requestStageMic(guildId: string, userId: string, name: string): { spotlightUserId: string | null; micQueue: MicQueueItem[] } {
  const r = getRoom(guildId);
  r.lastActivity = Date.now();
  // If nobody is currently on the spotlight mic, promote immediately!
  if (!r.spotlightUserId) {
    r.spotlightUserId = userId;
    r.micQueue = r.micQueue.filter(m => m.id !== userId);
    const p = r.players.get(userId);
    if (p) {
      p.x = 635;
      p.y = 312;
      p.seatId = 'stage-spot';
      p.flip = false;
    }
  } else if (r.spotlightUserId !== userId && !r.micQueue.some(m => m.id === userId)) {
    if (r.micQueue.length < 15) {
      r.micQueue.push({ id: userId, name: name.slice(0, 24), requestedAt: Date.now() });
    }
  }
  return { spotlightUserId: r.spotlightUserId, micQueue: r.micQueue.slice() };
}

export function leaveStageMic(guildId: string, userId: string): { spotlightUserId: string | null; micQueue: MicQueueItem[] } {
  const r = getRoom(guildId);
  r.micQueue = r.micQueue.filter(m => m.id !== userId);
  if (r.spotlightUserId === userId) {
    const next = r.micQueue.shift() ?? null;
    r.spotlightUserId = next ? next.id : null;
    if (next) {
      const np = r.players.get(next.id);
      if (np) { np.x = 635; np.y = 312; np.seatId = 'stage-spot'; np.flip = false; }
    }
  }
  return { spotlightUserId: r.spotlightUserId, micQueue: r.micQueue.slice() };
}

export function assignStageSpotlight(guildId: string, userId: string | null): { spotlightUserId: string | null; micQueue: MicQueueItem[] } {
  const r = getRoom(guildId);
  r.lastActivity = Date.now();
  const prev = r.spotlightUserId;
  if (prev && prev !== userId) {
    const oldP = r.players.get(prev);
    if (oldP && oldP.seatId === 'stage-spot') {
      oldP.seatId = null;
      oldP.x = 500;
      oldP.y = 535;
    }
  }
  r.spotlightUserId = userId;
  if (userId) {
    r.micQueue = r.micQueue.filter(m => m.id !== userId);
    const np = r.players.get(userId);
    if (np) {
      np.x = 635;
      np.y = 312;
      np.seatId = 'stage-spot';
      np.flip = false;
    }
  }
  return { spotlightUserId: r.spotlightUserId, micQueue: r.micQueue.slice() };
}

/** Called when a karaoke song finishes: 5s Encore applause burst & rotate to next singer in queue! */
export function onStageTrackEnded(guildId: string): void {
  const r = rooms.get(guildId);
  if (!r || r.players.size === 0) return;
  const now = Date.now();
  const finishedSinger = r.spotlightUserId ? r.players.get(r.spotlightUserId) : null;
  if (finishedSinger) {
    r.encoreUntil = now + ENCORE_MS;
    r.events.push({
      id: ++r.seq,
      at: now,
      type: 'encore',
      actorId: finishedSinger.id,
      actorName: finishedSinger.name,
      text: `Encore for ${finishedSinger.name}!`,
      color: '#f5c542',
      x: 635,
      y: 312
    });
    if (r.events.length > MAX_EVENTS) r.events.splice(0, r.events.length - MAX_EVENTS);

    // Rotate to next queued singer if someone is waiting!
    if (r.micQueue.length > 0) {
      const next = r.micQueue.shift()!;
      if (finishedSinger.seatId === 'stage-spot') {
        finishedSinger.seatId = null;
        finishedSinger.x = 490;
        finishedSinger.y = 540;
      }
      r.spotlightUserId = next.id;
      const np = r.players.get(next.id);
      if (np) {
        np.x = 635;
        np.y = 312;
        np.seatId = 'stage-spot';
        np.flip = false;
      }
    }
  }
}

export interface StagePlayerInput {
  id: string;
  name?: string;
  motto?: string;
  appearance?: unknown;
  aura?: string;
  bubbleColor?: string;
  isVoter?: boolean;
  voteCount?: number;
  isVip?: boolean;
  isDonor?: boolean;
  donorTier?: string | null;
  isPromoter?: boolean;
  hasAdWall?: boolean;
  isDj?: boolean;
  x?: number;
  y?: number;
  seatId?: string | null;
  flip?: boolean;
}

export function upsertStagePlayer(guildId: string, input: StagePlayerInput): StagePlayer {
  const now = Date.now();
  const r = getRoom(guildId, now);
  r.lastActivity = now;

  const existing = r.players.get(input.id);
  const isDonor = !!input.isDonor;
  const voteCount = typeof input.voteCount === 'number' && Number.isFinite(input.voteCount) ? Math.max(0, Math.floor(input.voteCount)) : (existing?.voteCount ?? 0);
  const isVip = !!input.isVip || isDonor || voteCount >= 5;
  const isPromoter = !!input.isPromoter || isDonor;
  const hasAdWall = !!input.hasAdWall || isDonor;
  const isVoter = !!input.isVoter || voteCount >= 1 || isVip || isDonor || isPromoter;
  const donorTier = isDonor && typeof input.donorTier === 'string' && VALID_DONOR_TIERS.has(input.donorTier)
    ? input.donorTier
    : (isDonor ? 'supporter' : null);

  const appearance = sanitizeAppearance(input.appearance, existing?.appearance, {
    isVoter, voteCount, isVip, isDonor, isPromoter, hasAdWall
  });

  let aura = typeof input.aura === 'string' && VALID_AURAS.has(input.aura)
    ? input.aura
    : (existing?.aura ?? 'none');
  if (aura === 'donor_rainbow' && !isDonor) aura = 'none';
  if ((aura === 'crown' || aura === 'visor' || aura === 'flame') && !isVoter) aura = 'none';

  const bubbleColor = safeHex(input.bubbleColor, existing?.bubbleColor ?? '#3b82c4');

  const cleanName = typeof input.name === 'string'
    ? input.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 18)
    : '';
  const name = cleanName || existing?.name || 'Singer';

  const cleanMotto = typeof input.motto === 'string'
    ? input.motto.replace(/[\r\n]+/g, ' ').trim().slice(0, 36)
    : (existing?.motto ?? '');

  // If this player holds the active Spotlight Mic, keep them anchored on stage-spot unless they explicitly step off!
  const isDj = input.isDj === true || (input.isDj === undefined && !!existing?.isDj);
  const onSpotlight = r.spotlightUserId === input.id;
  const rawX = typeof input.x === 'number' && Number.isFinite(input.x) ? input.x : (existing?.x ?? (onSpotlight ? 635 : 490));
  const rawY = typeof input.y === 'number' && Number.isFinite(input.y) ? input.y : (existing?.y ?? (onSpotlight ? 312 : 545));
  let x = Math.max(40, Math.min(1304, Math.round(rawX)));
  let y = Math.max(220, Math.min(740, Math.round(rawY)));

  let seatId = input.seatId === null
    ? null
    : (typeof input.seatId === 'string' && /^[a-z0-9-]{2,20}$/.test(input.seatId) ? input.seatId : (existing?.seatId ?? (onSpotlight ? 'stage-spot' : null)));

  // Bartender-only area: nobody can walk behind the bar counter
  if (isPointBehindBar(x, y, seatId)) {
    x = 256;
    y = 400;
    seatId = null;
  }
  // DJ Booth: strictly restricted to Server Admins & DJ roles (spotlight singer keeps stage-spot only)
  if (!isDj && isPointInDjBooth(x, y, seatId) && !(onSpotlight && seatId === 'stage-spot')) {
    x = 510;
    y = 460;
    seatId = null;
  }

  const flip = typeof input.flip === 'boolean' ? input.flip : (existing?.flip ?? false);
  const coins = existing ? existing.coins : SESSION_START_COINS;
  const heldDrink = existing ? existing.heldDrink : null;

  const player: StagePlayer = {
    id: input.id,
    name,
    motto: cleanMotto,
    appearance,
    aura,
    bubbleColor,
    isVoter,
    voteCount,
    isVip,
    isDonor,
    donorTier,
    isPromoter,
    hasAdWall,
    isDj,
    coins,
    heldDrink,
    x,
    y,
    seatId,
    flip,
    lastSeen: now
  };

  if (!existing && r.players.size >= MAX_PLAYERS) {
    // Do not evict the active spotlight singer
    for (const key of r.players.keys()) {
      if (key !== r.spotlightUserId) {
        r.players.delete(key);
        break;
      }
    }
  }
  r.players.set(player.id, player);
  if (r.players.size > r.peakPlayers) r.peakPlayers = r.players.size;
  return player;
}

export function removeStagePlayer(guildId: string, playerId: string): void {
  const r = rooms.get(guildId);
  if (!r) return;
  r.players.delete(playerId);
  r.micQueue = r.micQueue.filter(m => m.id !== playerId);
  if (r.spotlightUserId === playerId) {
    const next = r.micQueue.shift() ?? null;
    r.spotlightUserId = next ? next.id : null;
  }
}

export function recordStageEmote(
  guildId: string,
  type: StageEmoteType,
  actorName: string,
  actorId: string | null = null,
  theme?: string,
  text?: string,
  color?: string,
  mode?: string,
  x?: number,
  y?: number
): { event: StageEmoteEvent; hype: number; feverUntil: number; feverActive: boolean; theme: string; mode: StageMode } {
  const now = Date.now();
  const r = getRoom(guildId, now);
  r.lastActivity = now;

  let actorX = typeof x === 'number' && Number.isFinite(x) ? Math.max(40, Math.min(1304, Math.round(x))) : undefined;
  let actorY = typeof y === 'number' && Number.isFinite(y) ? Math.max(220, Math.min(740, Math.round(y))) : undefined;
  if (actorId && r.players.has(actorId)) {
    const pl = r.players.get(actorId)!;
    pl.lastSeen = now;
    if (actorX === undefined) actorX = pl.x;
    if (actorY === undefined) actorY = pl.y;
  }

  if (type === 'theme' && theme && VALID_THEMES.has(theme)) {
    r.theme = theme;
  }
  if (type === 'mode' && mode && VALID_MODES.has(mode as StageMode)) {
    r.mode = mode as StageMode;
  }

  r.hype = Math.min(100, r.hype + HYPE_GAIN[type]);
  if (r.hype >= 100 && now >= r.feverUntil) {
    r.feverUntil = now + FEVER_MS;
    r.hype = 100;
  }

  const safeColor = typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : undefined;
  const event: StageEmoteEvent = {
    id: ++r.seq,
    at: now,
    type,
    actorId,
    actorName: actorName.slice(0, 24) || 'Singer',
    ...(safeColor ? { color: safeColor } : {}),
    ...(type === 'theme' && theme && VALID_THEMES.has(theme) ? { theme } : {}),
    ...(type === 'mode' && mode && VALID_MODES.has(mode as StageMode) ? { mode: mode as StageMode } : {}),
    ...(type === 'chat' && text ? { text: text.replace(/[\r\n]+/g, ' ').trim().slice(0, 64) } : {}),
    ...(actorX !== undefined ? { x: actorX } : {}),
    ...(actorY !== undefined ? { y: actorY } : {})
  };
  r.events.push(event);
  if (r.events.length > MAX_EVENTS) r.events.splice(0, r.events.length - MAX_EVENTS);

  return {
    event,
    hype: Math.round(r.hype),
    feverUntil: r.feverUntil,
    feverActive: now < r.feverUntil,
    theme: r.theme,
    mode: r.mode
  };
}

export function getStageRoomSnapshot(guildId: string, sinceId = 0): {
  hype: number;
  feverUntil: number;
  feverActive: boolean;
  encoreUntil: number;
  theme: string;
  mode: StageMode;
  strictKaraoke: boolean;
  roomLocked: boolean;
  lyricsOffsetMs: number;
  spotlight: { id: string; name: string } | null;
  micQueue: MicQueueItem[];
  peakPlayers: number;
  seq: number;
  events: StageEmoteEvent[];
  players: StagePlayer[];
} {
  const now = Date.now();
  const r = getRoom(guildId, now);
  const cutoff = now - 20_000;
  const events = r.events.filter(e => e.id > sinceId && e.at >= cutoff);
  const spotPlayer = r.spotlightUserId ? r.players.get(r.spotlightUserId) : null;
  return {
    hype: Math.round(r.hype),
    feverUntil: r.feverUntil,
    feverActive: now < r.feverUntil,
    encoreUntil: r.encoreUntil,
    theme: r.theme,
    mode: r.mode,
    strictKaraoke: r.strictKaraoke,
    roomLocked: r.roomLocked,
    lyricsOffsetMs: r.lyricsOffsetMs,
    spotlight: spotPlayer ? { id: spotPlayer.id, name: spotPlayer.name } : null,
    micQueue: r.micQueue.slice(),
    peakPlayers: r.peakPlayers,
    seq: r.seq,
    events,
    players: [...r.players.values()]
  };
}

export interface BarDrinkDef {
  id: string;
  name: string;
  nameTr: string;
  cost: number;
  prop: 'prop_cocktail' | 'prop_champagne' | 'prop_bottle';
  emoji: string;
  hype: number;
  desc: string;
  descTr: string;
}

export const SESSION_START_COINS = 10;

export const BAR_MENU: readonly BarDrinkDef[] = [
  { id: 'water',          name: 'Club Water',       nameTr: 'Kulup Suyu',         cost: 0, prop: 'prop_cocktail',  emoji: '💧', hype: 2,  desc: 'Ice-cold hydration (Free)',            descTr: 'Buz gibi su (Ucretsiz)' },
  { id: 'lager',          name: 'Club Lager',       nameTr: 'Kulup Birasi',       cost: 1, prop: 'prop_bottle',    emoji: '🍺', hype: 4,  desc: 'Crisp golden draft',                   descTr: 'Soguk altin fici' },
  { id: 'martini',        name: 'Neon Martini',     nameTr: 'Neon Martini',       cost: 1, prop: 'prop_cocktail',  emoji: '🍸', hype: 5,  desc: 'Signature glowing house martini',      descTr: 'Kulubun imza parlayan martinisi' },
  { id: 'espresso',       name: 'Midnight Espresso',nameTr: 'Gece Espressosu',    cost: 1, prop: 'prop_cocktail',  emoji: '☕', hype: 5,  desc: 'Late-night vocal energy shot',         descTr: 'Gece yarisi sahne enerjisi' },
  { id: 'sunset',         name: 'Tropical Sunset',  nameTr: 'Tropik Gunbatimi',   cost: 2, prop: 'prop_cocktail',  emoji: '🍹', hype: 6,  desc: 'Sweet citrus party cocktail',          descTr: 'Tatli narenciye parti kokteyli' },
  { id: 'whiskey',        name: 'Smoky Whiskey',    nameTr: 'Isli Viski',         cost: 2, prop: 'prop_bottle',    emoji: '🥃', hype: 6,  desc: 'Aged oak lounge classic',              descTr: 'Mese fici lounge klasigi' },
  { id: 'champagne',      name: 'VIP Champagne',    nameTr: 'VIP Sampanya',       cost: 2, prop: 'prop_champagne', emoji: '🥂', hype: 8,  desc: 'Sparkling flute with gold fizz',       descTr: 'Altin kopuklu kadeh' },
  { id: 'bottle_service', name: 'Bottle Service',   nameTr: 'Sise Servisi',       cost: 4, prop: 'prop_champagne', emoji: '🍾', hype: 14, desc: 'Big cheers & +14% Crowd Hype!',        descTr: 'Buyuk serefe & +%14 Cosku!' }
];

const BAR_MENU_BY_ID = new Map(BAR_MENU.map(d => [d.id, d]));

const DJ_BOOTH_POLY: readonly [number, number][] = [
  [540, 185], [935, 185], [935, 365], [540, 365]
];
const BAR_BEHIND_POLY: readonly [number, number][] = [
  [0, 190], [415, 190], [415, 295], [140, 395], [0, 395]
];

function pointInPoly2D(px: number, py: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]![0], yi = poly[i]![1];
    const xj = poly[j]![0], yj = poly[j]![1];
    if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-6) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

export function isPointBehindBar(x: number, y: number, seatId?: string | null): boolean {
  return seatId === 'bar-spot' || pointInPoly2D(x, y, BAR_BEHIND_POLY);
}

export function isPointInDjBooth(x: number, y: number, seatId?: string | null): boolean {
  if (seatId === 'dj-spot') return true;
  if (seatId === 'stage-spot') return false;
  return pointInPoly2D(x, y, DJ_BOOTH_POLY);
}

export function orderStageDrink(
  guildId: string,
  userId: string,
  actorName: string,
  drinkId: string
): { ok: boolean; error?: string; coins: number; heldDrink: string | null; drink?: BarDrinkDef; hype: number; seq: number } {
  const now = Date.now();
  const r = getRoom(guildId, now);
  r.lastActivity = now;

  let player = r.players.get(userId);
  if (!player) {
    player = upsertStagePlayer(guildId, { id: userId, name: actorName });
  }

  if (drinkId === 'none' || drinkId === 'clear') {
    player.heldDrink = null;
    player.lastSeen = now;
    return { ok: true, coins: player.coins, heldDrink: null, hype: Math.round(r.hype), seq: r.seq };
  }

  const drink = BAR_MENU_BY_ID.get(drinkId);
  if (!drink) {
    return { ok: false, error: 'unknown_drink', coins: player.coins, heldDrink: player.heldDrink, hype: Math.round(r.hype), seq: r.seq };
  }
  if (player.coins < drink.cost) {
    return { ok: false, error: 'not_enough_coins', coins: player.coins, heldDrink: player.heldDrink, hype: Math.round(r.hype), seq: r.seq };
  }

  player.coins = Math.max(0, player.coins - drink.cost);
  player.heldDrink = drink.id;
  player.lastSeen = now;
  r.hype = Math.min(100, r.hype + drink.hype);
  if (r.hype >= 100 && r.feverUntil < now) {
    r.feverUntil = now + FEVER_MS;
    r.hype = 100;
  }

  const cleanActor = (player.name || actorName || 'Guest').slice(0, 24);
  r.events.push({
    id: ++r.seq,
    at: now,
    type: 'drink',
    actorId: userId,
    actorName: cleanActor,
    text: `${drink.emoji} ${drink.name}`,
    color: drink.cost >= 4 ? '#f5c542' : '#00e5ff',
    x: player.x,
    y: player.y
  });
  if (r.events.length > MAX_EVENTS) r.events.splice(0, r.events.length - MAX_EVENTS);

  return {
    ok: true,
    coins: player.coins,
    heldDrink: player.heldDrink,
    drink,
    hype: Math.round(r.hype),
    seq: r.seq
  };
}
