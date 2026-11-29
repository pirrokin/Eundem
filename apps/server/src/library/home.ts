/**
 * Accueil (HomeFeed) : sections calculées pour le profil de la requête, avec replis globaux.
 */
import type { Artist, HomeFeed, Track } from '@eundem/shared';
import { ALBUM_COLUMNS, ALBUM_FROM, ARTIST_COLUMNS, ARTIST_FROM, type AlbumRow, type ArtistRow, type Catalog, toAlbum, toArtist } from './catalog.js';
import type { ActivityService } from './activity.js';

export const HOME_SECTION_SIZE = 12;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function homeFeed(catalog: Catalog, activity: ActivityService, profileId: string | null, now = Date.now()): HomeFeed {
  const n = HOME_SECTION_SIZE;
  // Filtre « écoutes de ce profil » (toutes les écoutes si aucun profil).
  const mine = profileId ? 'p.profile_id = ?' : '1 = 1';
  const mineParams = profileId ? [profileId] : [];

  const recentAlbumIds = catalog
    .all<{ album_id: string }>(
      `SELECT t.album_id AS album_id, MAX(p.played_at) AS last, MAX(p.id) AS last_id
       FROM plays p JOIN tracks t ON t.id = p.track_id
       WHERE ${mine} GROUP BY t.album_id ORDER BY last DESC, last_id DESC LIMIT ?`,
      ...mineParams,
      n,
    )
    .map((r) => r.album_id);
  const recentlyPlayed = catalog.albumsByIds(recentAlbumIds);

  const recentlyAdded = catalog
    .all<AlbumRow>(`SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM} ORDER BY a.added_at DESC, a.sort_key LIMIT ?`, n)
    .map(toAlbum);

  let mostPlayed: Track[] = [];
  if (profileId) {
    const ids = catalog
      .all<{ track_id: string }>(
        `SELECT p.track_id AS track_id, COUNT(*) AS c, MAX(p.id) AS last_id FROM plays p
         WHERE p.profile_id = ? GROUP BY p.track_id ORDER BY c DESC, last_id DESC LIMIT ?`,
        profileId,
        n,
      )
      .map((r) => r.track_id);
    mostPlayed = catalog.getTracks(ids, profileId);
  }
  if (mostPlayed.length === 0) {
    mostPlayed = catalog.tracksWhere('WHERE t.play_count > 0', 'ORDER BY t.play_count DESC, t.last_played_at DESC LIMIT ?', profileId, n);
  }

  const favorites = activity.favorites(profileId, n);

  // Albums écoutés autrefois mais pas depuis 30 jours d'abord, puis jamais écoutés ; au hasard dans chaque groupe.
  const rediscover = catalog
    .all<AlbumRow & { last: number | null }>(
      `SELECT ${ALBUM_COLUMNS}, lp.last AS last ${ALBUM_FROM}
       LEFT JOIN (
         SELECT t.album_id AS album_id, MAX(p.played_at) AS last
         FROM plays p JOIN tracks t ON t.id = p.track_id WHERE ${mine} GROUP BY t.album_id
       ) lp ON lp.album_id = a.id
       WHERE lp.last IS NULL OR lp.last < ?
       ORDER BY (lp.last IS NULL) ASC, random() LIMIT ?`,
      ...mineParams,
      now - THIRTY_DAYS_MS,
      n,
    )
    .map(toAlbum);

  const randomAlbums = catalog.all<AlbumRow>(`SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM} ORDER BY random() LIMIT ?`, n).map(toAlbum);

  const topArtistIds = catalog
    .all<{ artist_id: string }>(
      `SELECT t.artist_id AS artist_id, COUNT(*) AS c FROM plays p JOIN tracks t ON t.id = p.track_id
       WHERE ${mine} GROUP BY t.artist_id ORDER BY c DESC LIMIT ?`,
      ...mineParams,
      n,
    )
    .map((r) => r.artist_id);
  let topArtists: Artist[] = artistsByIds(catalog, topArtistIds);
  if (topArtists.length === 0) {
    topArtists = catalog
      .all<ArtistRow>(`SELECT ${ARTIST_COLUMNS} ${ARTIST_FROM} ORDER BY ar.track_count DESC, ar.sort_key LIMIT ?`, n)
      .map(toArtist);
  }

  return { recentlyPlayed, recentlyAdded, mostPlayed, favorites, rediscover, randomAlbums, topArtists };
}

function artistsByIds(catalog: Catalog, ids: readonly string[]): Artist[] {
  if (ids.length === 0) return [];
  const rows = catalog.all<ArtistRow>(
    `SELECT ${ARTIST_COLUMNS} ${ARTIST_FROM} WHERE ar.id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(ids),
  );
  const byId = new Map(rows.map((r) => [r.id, toArtist(r)]));
  return ids.map((id) => byId.get(id)).filter((a): a is Artist => a !== undefined);
}
