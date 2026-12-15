/************************************************************
 * DJ DIKKAT - Music Bot
 * Playlists
 * The server playlists made in the web panel (tables
 * playlists / playlist_tracks, owned by the website), read and
 * extended from Discord: /playlist and the queue view's
 * "Add to playlist". Same rules as the website: 200 songs,
 * a link is in a playlist at most once.
 * Author: Yanoee
 ************************************************************/
import type { Track } from 'shoukaku';
import * as db from './db.ts';

export const TRACKS_PER_PLAYLIST = 200;

export interface PlaylistInfo { id: number; name: string; tracks: number }

/** Up to 25 of the server's playlists (Discord's limit for choices), names containing `typed` first. */
export async function listPlaylists(guildId: string, typed = ''): Promise<PlaylistInfo[]> {
  const rows = await db.query<{ id: number; name: string; tracks: number }[]>(
    `SELECT p.id, p.name, COUNT(t.id) AS tracks FROM playlists p LEFT JOIN playlist_tracks t ON t.playlist_id = p.id
     WHERE p.guild_id = ? AND p.name LIKE ? GROUP BY p.id ORDER BY p.updated_at DESC LIMIT 25`,
    [guildId, `%${typed.replace(/[\\%_]/g, m => `\\${m}`)}%`]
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

// One statement adds the song only while the playlist has room and doesn't
// hold that link yet, so two adds at the same moment (Discord + the website,
// two people) can't both slip past a separate check. The SELECT over the
// playlist's rows always gives one row (COUNT over no rows is 0), which HAVING keeps or drops.
const APPEND_TRACK = `
  INSERT INTO playlist_tracks (playlist_id, pos, title, artist, uri, duration_ms, artwork, added_by, added_at)
  SELECT ?, COUNT(*), ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP()
  FROM playlist_tracks WHERE playlist_id = ?
  HAVING COUNT(*) < ? AND COALESCE(SUM(uri COLLATE utf8mb4_bin = ?), 0) = 0`;

/** Appends one song (the one playing) to a playlist of this server. */
export async function addToPlaylist(guildId: string, playlistId: number, userId: string, track: Track): Promise<'added' | 'duplicate' | 'full' | 'missing'> {
  const [p] = await db.query<{ id: number }[]>('SELECT id FROM playlists WHERE id = ? AND guild_id = ?', [playlistId, guildId]);
  if (!p) return 'missing';
  const uri = track.info.uri?.slice(0, 1024);
  if (!uri) return 'missing';
  const artwork = track.info.artworkUrl?.startsWith('https://') ? track.info.artworkUrl.slice(0, 1024) : null;
  const params = [
    playlistId, track.info.title.slice(0, 255), track.info.author?.slice(0, 255) || null, uri,
    track.info.isStream ? null : track.info.length, artwork, userId, playlistId, TRACKS_PER_PLAYLIST, uri
  ];
  // Two adds at the same moment can deadlock on the playlist's rows; the loser simply tries once more.
  const res = await db.query<{ affectedRows: number }>(APPEND_TRACK, params).catch(err => {
    if ((err as { code?: string }).code !== 'ER_LOCK_DEADLOCK') throw err;
    return db.query<{ affectedRows: number }>(APPEND_TRACK, params);
  });
  if (!Number(res.affectedRows)) {
    // Not added: say why (a read only; nothing changes here any more).
    const [have] = await db.query<{ n: number; dup: number | null }[]>(
      'SELECT COUNT(*) AS n, SUM(uri COLLATE utf8mb4_bin = ?) AS dup FROM playlist_tracks WHERE playlist_id = ?', [uri, playlistId]);
    return Number(have?.dup) > 0 ? 'duplicate' : 'full';
  }
  await db.query('UPDATE playlists SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [playlistId]);
  return 'added';
}
