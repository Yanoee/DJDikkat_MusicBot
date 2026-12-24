/************************************************************
 * DJ DIKKAT - Music Bot
 * Playlists
 * The server playlists made in the web panel (tables
 * playlists / playlist_tracks, owned by the website), read and
 * extended from Discord: /playlist, the queue view's
 * "Add to playlist", and the one-click Like button ("Liked Songs").
 * Author: Yanoee
 ************************************************************/
import type { Track } from 'shoukaku';
import * as db from './db.ts';

export const TRACKS_PER_PLAYLIST = 200;
export const LIKED_PLAYLIST_NAME = 'Liked Songs';
export const LIKED_PLAYLIST_COLOR = '#cd412b';

export interface PlaylistInfo { id: number; name: string; tracks: number }

// Fast per-guild cache of liked URIs so player-card redraws never hit MariaDB every 25s.
const likedCache = new Map<string, { at: number; uris: Set<string> }>();
const LIKED_CACHE_TTL_MS = 60_000;

export function invalidateLikedCache(guildId: string): void {
  likedCache.delete(guildId);
}

/** Up to 25 of the server's playlists (Discord's limit for choices), Liked Songs + matching names first. */
export async function listPlaylists(guildId: string, typed = ''): Promise<PlaylistInfo[]> {
  const rows = await db.query<{ id: number; name: string; tracks: number }[]>(
    `SELECT p.id, p.name, COUNT(t.id) AS tracks FROM playlists p LEFT JOIN playlist_tracks t ON t.playlist_id = p.id
     WHERE p.guild_id = ? AND p.name LIKE ? GROUP BY p.id
     ORDER BY (p.name = ?) DESC, p.updated_at DESC LIMIT 25`,
    [guildId, `%${typed.replace(/[\\%_]/g, m => `\\${m}`)}%`, LIKED_PLAYLIST_NAME]
  );
  return rows.map(r => ({ id: Number(r.id), name: r.name, tracks: Number(r.tracks) }));
}

/** A playlist by id or exact name (autocomplete sends the id), with its song links in order. */
export async function findPlaylist(guildId: string, idOrName: string): Promise<{ id: number; name: string; uris: string[] } | null> {
  const [p] = await db.query<{ id: number; name: string }[]>(
    'SELECT id, name FROM playlists WHERE guild_id = ? AND (id = ? OR name = ?) LIMIT 1',
    [guildId, /^\d+$/.test(idOrName) ? Number(idOrName) : -1, idOrName]
  );
  if (!p) return null;
  const rows = await db.query<{ uri: string }[]>('SELECT uri FROM playlist_tracks WHERE playlist_id = ? ORDER BY pos', [p.id]);
  return { id: Number(p.id), name: p.name, uris: rows.map(r => r.uri) };
}

const APPEND_TRACK = `
  INSERT INTO playlist_tracks (playlist_id, pos, title, artist, uri, duration_ms, artwork, added_by, added_at)
  SELECT ?, COUNT(*), ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP()
  FROM playlist_tracks WHERE playlist_id = ?
  HAVING COUNT(*) < ? AND COALESCE(SUM(uri COLLATE utf8mb4_bin = ?), 0) = 0`;

/** Appends one song (the one playing) to a playlist of this server. */
export async function addToPlaylist(guildId: string, playlistId: number, userId: string, track: Track): Promise<'added' | 'duplicate' | 'full' | 'missing'> {
  const [p] = await db.query<{ id: number; name: string }[]>('SELECT id, name FROM playlists WHERE id = ? AND guild_id = ?', [playlistId, guildId]);
  if (!p) return 'missing';
  const uri = track.info.uri?.slice(0, 1024);
  if (!uri) return 'missing';
  const artwork = track.info.artworkUrl?.startsWith('https://') ? track.info.artworkUrl.slice(0, 1024) : null;
  const params = [
    playlistId, track.info.title.slice(0, 255), track.info.author?.slice(0, 255) || null, uri,
    track.info.isStream ? null : track.info.length, artwork, userId, playlistId, TRACKS_PER_PLAYLIST, uri
  ];
  const res = await db.query<{ affectedRows: number }>(APPEND_TRACK, params).catch(err => {
    if ((err as { code?: string }).code !== 'ER_LOCK_DEADLOCK') throw err;
    return db.query<{ affectedRows: number }>(APPEND_TRACK, params);
  });
  if (!Number(res.affectedRows)) {
    const [have] = await db.query<{ n: number; dup: number | null }[]>(
      'SELECT COUNT(*) AS n, SUM(uri COLLATE utf8mb4_bin = ?) AS dup FROM playlist_tracks WHERE playlist_id = ?', [uri, playlistId]);
    return Number(have?.dup) > 0 ? 'duplicate' : 'full';
  }
  await db.query('UPDATE playlists SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [playlistId]);
  if (p.name === LIKED_PLAYLIST_NAME) {
    const cached = likedCache.get(guildId);
    if (cached) cached.uris.add(uri);
  }
  return 'added';
}

/** Finds or creates this server's default "Liked Songs" playlist. */
export async function ensureLikedPlaylist(guildId: string, userId: string): Promise<number> {
  const [existing] = await db.query<{ id: number }[]>(
    'SELECT id FROM playlists WHERE guild_id = ? AND name = ? LIMIT 1',
    [guildId, LIKED_PLAYLIST_NAME]
  );
  if (existing) return Number(existing.id);

  try {
    const res = await db.query<{ insertId: number }>(
      'INSERT INTO playlists (guild_id, name, cover_color, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())',
      [guildId, LIKED_PLAYLIST_NAME, LIKED_PLAYLIST_COLOR, userId]
    );
    return Number(res.insertId);
  } catch (err) {
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
      const [row] = await db.query<{ id: number }[]>(
        'SELECT id FROM playlists WHERE guild_id = ? AND name = ? LIMIT 1',
        [guildId, LIKED_PLAYLIST_NAME]
      );
      if (row) return Number(row.id);
    }
    throw err;
  }
}

/** One-click save to this server's default "Liked Songs" playlist. */
export async function addLikedSong(guildId: string, userId: string, track: Track): Promise<{ result: 'added' | 'duplicate' | 'full' | 'missing'; playlistId: number }> {
  const playlistId = await ensureLikedPlaylist(guildId, userId);
  const result = await addToPlaylist(guildId, playlistId, userId, track);
  if (result === 'added' || result === 'duplicate') {
    const uri = track.info.uri?.slice(0, 1024);
    if (uri) {
      const cached = likedCache.get(guildId);
      if (cached) cached.uris.add(uri);
    }
  }
  return { result, playlistId };
}

/** Synchronous cache check for player-card rendering (falls back to false while warming). */
export function isTrackLikedCached(guildId: string, uri: string | null | undefined): boolean {
  if (!uri) return false;
  const cached = likedCache.get(guildId);
  return !!cached && cached.uris.has(uri);
}

/** Loads (or refreshes) the server's Liked Songs URI set in cache. */
export async function warmLikedCache(guildId: string): Promise<Set<string>> {
  const now = Date.now();
  const cached = likedCache.get(guildId);
  if (cached && now - cached.at < LIKED_CACHE_TTL_MS) return cached.uris;
  const rows = await db.query<{ uri: string }[]>(
    `SELECT t.uri FROM playlist_tracks t INNER JOIN playlists p ON p.id = t.playlist_id
     WHERE p.guild_id = ? AND p.name = ?`,
    [guildId, LIKED_PLAYLIST_NAME]
  ).catch(() => []);
  const uris = new Set(rows.map(r => r.uri));
  likedCache.set(guildId, { at: now, uris });
  return uris;
}
