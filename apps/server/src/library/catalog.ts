/**
 * Lectures du catalogue : pistes, albums, artistes, genres, statistiques (pagination, tris, favoris par profil).
 */
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type {
  Album,
  AlbumDetail,
  AlbumQuery,
  Artist,
  ArtistDetail,
  ArtistQuery,
  Genre,
  LibraryStats,
  Paginated,
  Track,
  TrackQuery,
  TrackSort,
} from '@eundem/shared';
import { parseColors } from './covers.js';
import { asciiLower, likeContains, searchTokens } from './text.js';

export const DEFAULT_PAGE = 100;
export const MAX_PAGE = 500;

/* ------------------------------------------------------------------ lignes */

export interface TrackRow {
  id: string;
  title: string;
  artist: string;
  artist_id: string;
  album_artist: string;
  album: string;
  album_id: string;
  track_no: number | null;
  disc_no: number | null;
  year: number | null;
  genre: string | null;
  duration_ms: number;
  codec: string;
  bitrate: number | null;
  sample_rate: number | null;
  size: number;
  cover_id: string | null;
  has_lyrics: number;
  added_at: number;
  play_count: number;
  zone_id: string;
  colors_json: string | null;
  favorite: number;
}

export interface AlbumRow {
  id: string;
  title: string;
  artist_id: string;
  artist_name: string;
  year: number | null;
  genre: string | null;
  track_count: number;
  disc_count: number;
  duration_ms: number;
  cover_id: string | null;
  added_at: number;
  is_compilation: number;
  colors_json: string | null;
}

export interface ArtistRow {
  id: string;
  name: string;
  album_count: number;
  track_count: number;
  cover_id: string | null;
  colors_json: string | null;
}

/** Colonnes d'une piste ; le premier paramètre lié est l'identifiant du profil (favori). */
export const TRACK_COLUMNS = `t.id, t.title, t.artist, t.artist_id, t.album_artist, t.album, t.album_id, t.track_no, t.disc_no,
  t.year, t.genre, t.duration_ms, t.codec, t.bitrate, t.sample_rate, t.size, t.cover_id, t.has_lyrics, t.added_at,
  t.play_count, t.zone_id, c.colors_json AS colors_json,
  EXISTS (SELECT 1 FROM favorites fv WHERE fv.profile_id = ? AND fv.track_id = t.id) AS favorite`;
export const TRACK_FROM = 'FROM tracks t LEFT JOIN covers c ON c.id = t.cover_id';
export const ALBUM_COLUMNS = `a.id, a.title, a.artist_id, a.artist_name, a.year, a.genre, a.track_count, a.disc_count,
  a.duration_ms, a.cover_id, a.added_at, a.is_compilation, c.colors_json AS colors_json`;
export const ALBUM_FROM = 'FROM albums a LEFT JOIN covers c ON c.id = a.cover_id';
export const ARTIST_COLUMNS = 'ar.id, ar.name, ar.album_count, ar.track_count, ar.cover_id, c.colors_json AS colors_json';
export const ARTIST_FROM = 'FROM artists ar LEFT JOIN covers c ON c.id = ar.cover_id';

export function toTrack(r: TrackRow): Track {
  return {
    id: r.id,
    title: r.title,
    artist: r.artist,
    artistId: r.artist_id,
    albumArtist: r.album_artist,
    album: r.album,
    albumId: r.album_id,
    trackNo: r.track_no,
    discNo: r.disc_no,
    year: r.year,
    genre: r.genre,
    durationMs: r.duration_ms,
    codec: r.codec,
    bitrate: r.bitrate,
    sampleRate: r.sample_rate,
    sizeBytes: r.size,
    coverId: r.cover_id,
    colors: parseColors(r.colors_json),
    hasLyrics: r.has_lyrics === 1,
    addedAt: r.added_at,
    playCount: r.play_count,
    zoneId: r.zone_id,
    favorite: r.favorite === 1,
  };
}

export function toAlbum(r: AlbumRow): Album {
  return {
    id: r.id,
    title: r.title,
    artist: r.artist_name,
    artistId: r.artist_id,
    year: r.year,
    genre: r.genre,
    trackCount: r.track_count,
    discCount: r.disc_count,
    durationMs: r.duration_ms,
    coverId: r.cover_id,
    colors: parseColors(r.colors_json),
    addedAt: r.added_at,
    isCompilation: r.is_compilation === 1,
  };
}

export function toArtist(r: ArtistRow): Artist {
  return {
    id: r.id,
    name: r.name,
    albumCount: r.album_count,
    trackCount: r.track_count,
    coverId: r.cover_id,
    colors: parseColors(r.colors_json),
  };
}

const ALBUM_ORDER = 'COALESCE(t.disc_no, 1), COALESCE(t.track_no, 100000), t.sort_key, t.id';

const TRACK_SORTS: Record<TrackSort, { sql: (dir: string) => string; defaultDir: 'asc' | 'desc' }> = {
  title: { sql: (d) => `t.sort_key ${d}, t.artist_sort, t.id`, defaultDir: 'asc' },
  artist: { sql: (d) => `t.artist_sort ${d}, t.album_sort ${d}, ${ALBUM_ORDER}`, defaultDir: 'asc' },
  album: { sql: (d) => `t.album_sort ${d}, t.album_id, ${ALBUM_ORDER}`, defaultDir: 'asc' },
  added: { sql: (d) => `t.added_at ${d}, t.album_id, ${ALBUM_ORDER}`, defaultDir: 'desc' },
  duration: { sql: (d) => `t.duration_ms ${d}, t.sort_key, t.id`, defaultDir: 'asc' },
  plays: { sql: (d) => `t.play_count ${d}, COALESCE(t.last_played_at, 0) ${d}, t.sort_key, t.id`, defaultDir: 'desc' },
  year: { sql: (d) => `COALESCE(t.year, 0) ${d}, t.album_sort, t.album_id, ${ALBUM_ORDER}`, defaultDir: 'desc' },
};

export interface TrackListOptions extends TrackQuery {
  profileId: string | null;
}

/* ---------------------------------------------------------------- catalogue */

export class Catalog {
  private readonly cache = new Map<string, StatementSync>();

  constructor(readonly db: DatabaseSync) {}

  /** Requête préparée mise en cache (le texte SQL ne dépend jamais des valeurs, toujours liées en paramètres). */
  sql(text: string): StatementSync {
    let s = this.cache.get(text);
    if (!s) {
      s = this.db.prepare(text);
      if (this.cache.size > 300) this.cache.clear();
      this.cache.set(text, s);
    }
    return s;
  }

  all<T>(text: string, ...params: SQLInputValue[]): T[] {
    return this.sql(text).all(...params) as unknown as T[];
  }

  get<T>(text: string, ...params: SQLInputValue[]): T | undefined {
    return this.sql(text).get(...params) as unknown as T | undefined;
  }

  /* ------------------------------------------------------------ pistes */

  tracksWhere(where: string, tail: string, profileId: string | null, ...params: SQLInputValue[]): Track[] {
    return this.all<TrackRow>(`SELECT ${TRACK_COLUMNS} ${TRACK_FROM} ${where} ${tail}`, profileId ?? '', ...params).map(toTrack);
  }

  getTrack(id: string, profileId: string | null = null): Track | null {
    return this.tracksWhere('WHERE t.id = ?', '', profileId, id)[0] ?? null;
  }

  /** Conserve l'ordre (et les doublons) demandés, ignore les identifiants inconnus. */
  getTracks(ids: readonly string[], profileId: string | null = null): Track[] {
    if (ids.length === 0) return [];
    const unique = [...new Set(ids)];
    const byId = new Map<string, Track>();
    for (let i = 0; i < unique.length; i += 900) {
      const chunk = unique.slice(i, i + 900);
      for (const t of this.tracksWhere('WHERE t.id IN (SELECT value FROM json_each(?))', '', profileId, JSON.stringify(chunk))) {
        byId.set(t.id, t);
      }
    }
    return ids.map((id) => byId.get(id)).filter((t): t is Track => t !== undefined);
  }

  listTracks(q: TrackListOptions): Paginated<Track> {
    const offset = clampInt(q.offset, 0, 0, 1_000_000);
    const limit = clampInt(q.limit, DEFAULT_PAGE, 1, MAX_PAGE);
    const joins: string[] = [];
    const joinParams: SQLInputValue[] = [];
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (q.favorites) {
      if (!q.profileId) return { items: [], total: 0, offset, limit };
      joins.push('JOIN favorites ff ON ff.track_id = t.id AND ff.profile_id = ?');
      joinParams.push(q.profileId);
    }
    if (q.albumId) {
      where.push('t.album_id = ?');
      params.push(q.albumId);
    }
    if (q.artistId) {
      where.push('(t.artist_id = ? OR t.album_artist_id = ?)');
      params.push(q.artistId, q.artistId);
    }
    if (q.genre) {
      where.push('t.genre = ? COLLATE NOCASE');
      params.push(q.genre);
    }
    for (const token of q.q ? searchTokens(q.q) : []) {
      where.push("t.search_norm LIKE ? ESCAPE '\\'");
      params.push(likeContains(token));
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const joinSql = joins.join(' ');
    let order: string;
    if (q.sort && TRACK_SORTS[q.sort]) {
      const s = TRACK_SORTS[q.sort];
      order = s.sql((q.order ?? s.defaultDir) === 'desc' ? 'DESC' : 'ASC');
    } else if (q.albumId) {
      order = ALBUM_ORDER;
    } else if (q.artistId) {
      order = `COALESCE(t.year, 0) DESC, t.album_sort, t.album_id, ${ALBUM_ORDER}`;
    } else {
      order = TRACK_SORTS.title.sql(q.order === 'desc' ? 'DESC' : 'ASC');
    }
    const total = this.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tracks t ${joinSql} ${whereSql}`, ...joinParams, ...params)!.n;
    const items = this.all<TrackRow>(
      `SELECT ${TRACK_COLUMNS} ${TRACK_FROM} ${joinSql} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      q.profileId ?? '',
      ...joinParams,
      ...params,
      limit,
      offset,
    ).map(toTrack);
    return { items, total, offset, limit };
  }

  /* ------------------------------------------------------------ albums */

  getAlbum(id: string): Album | null {
    const row = this.get<AlbumRow>(`SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM} WHERE a.id = ?`, id);
    return row ? toAlbum(row) : null;
  }

  getAlbumDetail(id: string, profileId: string | null): AlbumDetail | null {
    const album = this.getAlbum(id);
    if (!album) return null;
    return { ...album, tracks: this.tracksWhere('WHERE t.album_id = ?', `ORDER BY ${ALBUM_ORDER}`, profileId, id) };
  }

  /** Albums dans l'ordre demandé (inconnus ignorés). */
  albumsByIds(ids: readonly string[]): Album[] {
    if (ids.length === 0) return [];
    const rows = this.all<AlbumRow>(
      `SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM} WHERE a.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...new Set(ids)]),
    );
    const byId = new Map(rows.map((r) => [r.id, toAlbum(r)]));
    return ids.map((id) => byId.get(id)).filter((a): a is Album => a !== undefined);
  }

  listAlbums(q: AlbumQuery): Paginated<Album> {
    const offset = clampInt(q.offset, 0, 0, 1_000_000);
    const limit = clampInt(q.limit, DEFAULT_PAGE, 1, MAX_PAGE);
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (q.artistId) {
      where.push('a.artist_id = ?');
      params.push(q.artistId);
    }
    if (q.genre) {
      where.push('a.id IN (SELECT tg.album_id FROM tracks tg WHERE tg.genre = ? COLLATE NOCASE)');
      params.push(q.genre);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sort = q.sort ?? 'title';
    const dir = (q.order ?? (sort === 'added' || sort === 'year' ? 'desc' : 'asc')) === 'desc' ? 'DESC' : 'ASC';
    const order = {
      added: `a.added_at ${dir}, a.sort_key, a.id`,
      title: `a.sort_key ${dir}, a.artist_sort, a.id`,
      artist: `a.artist_sort ${dir}, COALESCE(a.year, 0), a.sort_key, a.id`,
      year: `COALESCE(a.year, 0) ${dir}, a.artist_sort, a.sort_key, a.id`,
    }[sort];
    const total = this.get<{ n: number }>(`SELECT COUNT(*) AS n FROM albums a ${whereSql}`, ...params)!.n;
    const items = this.all<AlbumRow>(
      `SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ).map(toAlbum);
    return { items, total, offset, limit };
  }

  /* ----------------------------------------------------------- artistes */

  getArtist(id: string): Artist | null {
    const row = this.get<ArtistRow>(`SELECT ${ARTIST_COLUMNS} ${ARTIST_FROM} WHERE ar.id = ?`, id);
    return row ? toArtist(row) : null;
  }

  listArtists(q: ArtistQuery): Paginated<Artist> {
    const offset = clampInt(q.offset, 0, 0, 1_000_000);
    const limit = clampInt(q.limit, DEFAULT_PAGE, 1, MAX_PAGE);
    const order = {
      name: 'ar.sort_key ASC, ar.id',
      tracks: 'ar.track_count DESC, ar.sort_key, ar.id',
      added: 'ar.added_at DESC, ar.sort_key, ar.id',
    }[q.sort ?? 'name'];
    const total = this.get<{ n: number }>('SELECT COUNT(*) AS n FROM artists')!.n;
    const items = this.all<ArtistRow>(`SELECT ${ARTIST_COLUMNS} ${ARTIST_FROM} ORDER BY ${order} LIMIT ? OFFSET ?`, limit, offset).map(
      toArtist,
    );
    return { items, total, offset, limit };
  }

  getArtistDetail(id: string, profileId: string | null): ArtistDetail | null {
    const artist = this.getArtist(id);
    if (!artist) return null;
    const albums = this.all<AlbumRow>(
      `SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM} WHERE a.artist_id = ? ORDER BY COALESCE(a.year, 0) DESC, a.added_at DESC, a.sort_key`,
      id,
    ).map(toAlbum);
    const appearsOn = this.all<AlbumRow>(
      `SELECT ${ALBUM_COLUMNS} ${ALBUM_FROM}
       WHERE a.artist_id <> ? AND EXISTS (SELECT 1 FROM tracks ta WHERE ta.album_id = a.id AND ta.artist_id = ?)
       ORDER BY COALESCE(a.year, 0) DESC, a.added_at DESC, a.sort_key`,
      id,
      id,
    ).map(toAlbum);
    const topTracks = this.tracksWhere(
      'WHERE (t.artist_id = ? OR t.album_artist_id = ?)',
      'ORDER BY t.play_count DESC, t.added_at DESC, t.sort_key LIMIT 10',
      profileId,
      id,
      id,
    );
    return { ...artist, albums, appearsOn, topTracks };
  }

  /* ------------------------------------------------------------- genres */

  genres(): Genre[] {
    const rows = this.all<{ name: string; tracks: number; albums: number }>(
      `SELECT MIN(genre) AS name, COUNT(*) AS tracks, COUNT(DISTINCT album_id) AS albums
       FROM tracks WHERE genre IS NOT NULL AND genre <> '' GROUP BY genre COLLATE NOCASE`,
    );
    const covers = this.all<{ g: string; cover_id: string }>(
      `SELECT g, cover_id FROM (
         SELECT lower(t.genre) AS g, a.cover_id AS cover_id,
                ROW_NUMBER() OVER (PARTITION BY lower(t.genre) ORDER BY COUNT(*) DESC, MAX(a.added_at) DESC) AS rn
         FROM tracks t JOIN albums a ON a.id = t.album_id
         WHERE t.genre IS NOT NULL AND a.cover_id IS NOT NULL
         GROUP BY lower(t.genre), a.cover_id
       ) WHERE rn <= 4`,
    );
    const byGenre = new Map<string, string[]>();
    for (const c of covers) {
      const list = byGenre.get(c.g) ?? [];
      list.push(c.cover_id);
      byGenre.set(c.g, list);
    }
    return rows
      .map((r) => ({
        name: r.name,
        trackCount: r.tracks,
        albumCount: r.albums,
        coverIds: byGenre.get(asciiLower(r.name)) ?? [],
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  }

  /* -------------------------------------------------------------- stats */

  stats(): LibraryStats {
    const t = this.get<{ n: number; dur: number; size: number }>(
      'SELECT COUNT(*) AS n, COALESCE(SUM(duration_ms), 0) AS dur, COALESCE(SUM(size), 0) AS size FROM tracks',
    )!;
    const count = (sql: string) => this.get<{ n: number }>(sql)!.n;
    return {
      tracks: t.n,
      albums: count('SELECT COUNT(*) AS n FROM albums'),
      artists: count('SELECT COUNT(*) AS n FROM artists'),
      genres: count("SELECT COUNT(DISTINCT lower(genre)) AS n FROM tracks WHERE genre IS NOT NULL AND genre <> ''"),
      playlists: count('SELECT COUNT(*) AS n FROM playlists'),
      durationMs: t.dur,
      sizeBytes: t.size,
    };
  }
}

export function clampInt(v: number | undefined, def: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return def;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}
