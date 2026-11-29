/**
 * Recherche : pistes via FTS5 (jetons → "jeton"* reliés par AND, insensible aux accents), complétées par une
 * recherche « contient » ; albums / artistes / playlists par LIKE sur un texte normalisé.
 */
import type { SQLInputValue } from 'node:sqlite';
import type { Album, Artist, Playlist, SearchResults, Track } from '@eundem/shared';
import {
  ALBUM_COLUMNS,
  ALBUM_FROM,
  ARTIST_COLUMNS,
  ARTIST_FROM,
  type AlbumRow,
  type ArtistRow,
  type Catalog,
  toAlbum,
  toArtist,
} from './catalog.js';
import type { PlaylistService } from './playlists.js';
import { likeContains, normalizeText, searchTokens } from './text.js';

export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 100;

/** Expression MATCH sûre : chaque jeton (lettres/chiffres seulement) entre guillemets, en préfixe. */
export function ftsQuery(tokens: readonly string[]): string {
  return tokens.map((t) => `"${t.replace(/"/g, '')}"*`).join(' AND ');
}

function likeClauses(column: string, tokens: readonly string[]): { sql: string; params: SQLInputValue[] } {
  return {
    sql: tokens.map(() => `${column} LIKE ? ESCAPE '\\'`).join(' AND '),
    params: tokens.map(likeContains),
  };
}

export function search(catalog: Catalog, playlists: PlaylistService, query: string, limit: number, profileId: string | null): SearchResults {
  const q = query.trim();
  const empty: SearchResults = { query: q, tracks: [], albums: [], artists: [], playlists: [] };
  const tokens = searchTokens(q);
  if (tokens.length === 0) return empty;
  const prefix = `${normalizeText(q)}%`;

  // Pistes : FTS5 classé (titre pondéré), puis « contient » pour compléter (« nuit » trouve « Minuit pile »).
  let tracks: Track[] = [];
  try {
    tracks = catalog.tracksWhere(
      'JOIN tracks_fts ON tracks_fts.rowid = t.seq WHERE tracks_fts MATCH ?',
      'ORDER BY bm25(tracks_fts, 10.0, 5.0, 3.0, 2.0, 1.0), t.play_count DESC LIMIT ?',
      profileId,
      ftsQuery(tokens),
      limit,
    );
  } catch {
    tracks = [];
  }
  if (tracks.length < limit) {
    const like = likeClauses('t.search_norm', tokens);
    const seen = new Set(tracks.map((t) => t.id));
    // search_norm commence par le titre : une occurrence précoce = correspondance dans le titre, classée d'abord.
    const extra = catalog.tracksWhere(
      `WHERE ${like.sql}`,
      'ORDER BY instr(t.search_norm, ?) ASC, t.play_count DESC, t.sort_key LIMIT ?',
      profileId,
      ...like.params,
      tokens[0]!,
      limit + tracks.length,
    );
    for (const t of extra) {
      if (tracks.length >= limit) break;
      if (!seen.has(t.id)) tracks.push(t);
    }
  }

  const albumsLike = likeClauses('a.search_norm', tokens);
  const albums: Album[] = catalog
    .all<AlbumRow>(
      `SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM} WHERE ${albumsLike.sql}
       ORDER BY (a.search_norm LIKE ? ESCAPE '\\') DESC, a.sort_key LIMIT ?`,
      ...albumsLike.params,
      prefix,
      limit,
    )
    .map(toAlbum);

  const artistsLike = likeClauses('ar.search_norm', tokens);
  const artists: Artist[] = catalog
    .all<ArtistRow>(
      `SELECT ${ARTIST_COLUMNS} ${ARTIST_FROM} WHERE ${artistsLike.sql}
       ORDER BY (ar.search_norm LIKE ? ESCAPE '\\') DESC, ar.track_count DESC, ar.sort_key LIMIT ?`,
      ...artistsLike.params,
      prefix,
      limit,
    )
    .map(toArtist);

  const plLike = likeClauses('p.search_norm', tokens);
  const playlistIds = catalog
    .all<{ id: string }>(`SELECT p.id FROM playlists p WHERE ${plLike.sql} ORDER BY p.updated_at DESC LIMIT ?`, ...plLike.params, limit)
    .map((r) => r.id);
  const found: Playlist[] = playlists.summaries(playlistIds);

  return { query: q, tracks, albums, artists, playlists: found };
}
