/**
 * Écritures de l'index : pistes (insertion / mise à jour / relink / suppression), résolution des compilations,
 * recalcul des albums et artistes touchés. Toutes les méthodes sont SYNCHRONES : l'appelant les regroupe dans une
 * transaction (`transaction(db, () => { …; indexer.flush(); })`).
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { transaction } from '../db/database.js';
import { kvGet, kvSet } from '../db/kv.js';
import { hashId } from './ids.js';
import type { ParsedTrack } from './metadata.js';
import { dirOf, normalizeText, normKey, primaryArtist, sortKeyFr as sortKey, UNKNOWN_ALBUM, VARIOUS_ARTISTS } from './text.js';

export const artistIdFor = (name: string): string => hashId(`artist:${normKey(name)}`);
export const albumIdFor = (albumArtist: string, title: string): string =>
  hashId(`album:${normKey(albumArtist)}\u0000${normKey(title)}`);
export const trackIdFor = (zoneId: string, relPath: string, salt = 0): string =>
  hashId(`track:${zoneId}/${relPath}${salt > 0 ? `#${salt}` : ''}`);

export interface TrackInput {
  zoneId: string;
  relPath: string;
  size: number;
  mtime: number;
  fingerprint: string | null;
  mime: string;
  meta: ParsedTrack;
  coverId: string | null;
  /** 'embedded' | signature de l'image de dossier | null */
  coverSource: string | null;
  /** Chemin relatif POSIX du .lrc, ou null. */
  lyricsPath: string | null;
  /** Date d'ajout (nouvelles pistes seulement). */
  addedAt?: number;
}

interface ExistingRow {
  id: string;
  album_id: string;
  artist_id: string;
  album_artist_id: string;
  group_key: string | null;
  album_sort: string;
}

interface GroupRow {
  id: string;
  title: string;
  artist: string;
  album: string;
  album_id: string;
  album_artist_id: string;
  is_compilation: number;
  artist_id: string;
  primary_artist: string;
}

export class Indexer {
  private readonly dirtyAlbums = new Set<string>();
  private readonly dirtyArtists = new Set<string>();
  private readonly dirtyGroups = new Set<string>();
  /** Clés de tri des titres d'albums touchés : candidats au regroupement des morceaux « avec invité ». */
  private readonly dirtyTitles = new Set<string>();
  private readonly s: Record<string, StatementSync>;

  constructor(db: DatabaseSync) {
    const p = (sql: string) => db.prepare(sql);
    this.s = {
      byId: p('SELECT id, album_id, artist_id, album_artist_id, group_key, album_sort FROM tracks WHERE id = ?'),
      byPath: p('SELECT id, album_id, artist_id, album_artist_id, group_key, album_sort FROM tracks WHERE zone_id = ? AND rel_path = ?'),
      idExists: p('SELECT 1 AS x FROM tracks WHERE id = ?'),
      artistHasAlbums: p('SELECT 1 AS x FROM albums WHERE artist_id = ? LIMIT 1'),
      insert: p(`INSERT INTO tracks (
          id, zone_id, rel_path, dir, size, mtime, fingerprint, mime, title, sort_key, artist, artist_sort, primary_artist,
          artist_id, album_artist, album_artist_id, album, album_sort, album_id, tag_album_artist, compilation_tag,
          is_compilation, group_key, track_no, disc_no, year, genre, duration_ms, codec, bitrate, sample_rate, cover_id,
          cover_source, has_lyrics, lyrics_path, lyrics_embedded, search_norm, added_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      update: p(`UPDATE tracks SET
          zone_id = ?, rel_path = ?, dir = ?, size = ?, mtime = ?, fingerprint = ?, mime = ?, title = ?, sort_key = ?,
          artist = ?, artist_sort = ?, primary_artist = ?, artist_id = ?, album_artist = ?, album_artist_id = ?, album = ?,
          album_sort = ?, album_id = ?, tag_album_artist = ?, compilation_tag = ?, is_compilation = ?, group_key = ?,
          track_no = ?, disc_no = ?, year = ?, genre = ?, duration_ms = ?, codec = ?, bitrate = ?, sample_rate = ?,
          cover_id = ?, cover_source = ?, has_lyrics = ?, lyrics_path = ?, lyrics_embedded = ?, search_norm = ?, updated_at = ?
        WHERE id = ?`),
      relink: p('UPDATE tracks SET zone_id = ?, rel_path = ?, dir = ?, updated_at = ? WHERE id = ?'),
      setLyrics: p('UPDATE tracks SET lyrics_path = ?, has_lyrics = CASE WHEN ? IS NOT NULL OR lyrics_embedded = 1 THEN 1 ELSE 0 END, updated_at = ? WHERE id = ?'),
      setCover: p('UPDATE tracks SET cover_id = ?, cover_source = ?, updated_at = ? WHERE id = ?'),
      remove: p('DELETE FROM tracks WHERE id = ?'),
      removeOlder: p('DELETE FROM tracks WHERE id = ? AND updated_at < ?'),
      entriesForTrack: p('SELECT COUNT(*) AS n FROM playlist_entries WHERE track_id = ?'),
      group: p(`SELECT id, title, artist, album, album_id, album_artist_id, is_compilation, artist_id, primary_artist
                FROM tracks WHERE group_key = ? ORDER BY rel_path`),
      updateGroupTrack: p(`UPDATE tracks SET album_artist = ?, album_artist_id = ?, album_id = ?, is_compilation = ?,
                           search_norm = ?, updated_at = ? WHERE id = ?`),
      titleVariants: p(`SELECT id, title, artist, album, album_id, album_artist, album_artist_id, artist_id, primary_artist,
                               tag_album_artist, year
                        FROM tracks WHERE album_sort = ? AND is_compilation = 0 ORDER BY rel_path`),
      updateFeatured: p(`UPDATE tracks SET album_artist = ?, album_artist_id = ?, album_id = ?, primary_artist = ?, artist_id = ?,
                         search_norm = ?, updated_at = ? WHERE id = ?`),
      albumAgg: p(`SELECT COUNT(*) AS n, COUNT(DISTINCT COALESCE(disc_no, 1)) AS discs, COALESCE(SUM(duration_ms), 0) AS dur,
                          MIN(added_at) AS added, MAX(year) AS year, MAX(is_compilation) AS comp
                   FROM tracks WHERE album_id = ?`),
      albumFirst: p(`SELECT album, album_artist, album_artist_id FROM tracks WHERE album_id = ?
                     ORDER BY COALESCE(disc_no, 1), COALESCE(track_no, 100000), sort_key LIMIT 1`),
      albumCover: p(`SELECT cover_id FROM tracks WHERE album_id = ? AND cover_id IS NOT NULL
                     ORDER BY COALESCE(disc_no, 1), COALESCE(track_no, 100000), sort_key LIMIT 1`),
      albumGenre: p(`SELECT genre FROM tracks WHERE album_id = ? AND genre IS NOT NULL
                     GROUP BY genre COLLATE NOCASE ORDER BY COUNT(*) DESC, genre LIMIT 1`),
      albumUpsert: p(`INSERT INTO albums (id, title, sort_key, artist_id, artist_name, artist_sort, year, genre, cover_id,
                        is_compilation, track_count, disc_count, duration_ms, added_at, search_norm)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                      ON CONFLICT(id) DO UPDATE SET title = excluded.title, sort_key = excluded.sort_key,
                        artist_id = excluded.artist_id, artist_name = excluded.artist_name, artist_sort = excluded.artist_sort,
                        year = excluded.year, genre = excluded.genre, cover_id = excluded.cover_id,
                        is_compilation = excluded.is_compilation, track_count = excluded.track_count,
                        disc_count = excluded.disc_count, duration_ms = excluded.duration_ms, added_at = excluded.added_at,
                        search_norm = excluded.search_norm`),
      albumDelete: p('DELETE FROM albums WHERE id = ?'),
      artistAlbumName: p('SELECT artist_name AS name FROM albums WHERE artist_id = ? ORDER BY track_count DESC LIMIT 1'),
      artistTrackName: p('SELECT primary_artist AS name FROM tracks WHERE artist_id = ? LIMIT 1'),
      artistAlbumArtistName: p('SELECT album_artist AS name FROM tracks WHERE album_artist_id = ? LIMIT 1'),
      artistAlbumCount: p('SELECT COUNT(*) AS n FROM albums WHERE artist_id = ?'),
      artistTracks: p('SELECT COUNT(*) AS n, MIN(added_at) AS added FROM tracks WHERE artist_id = ? OR album_artist_id = ?'),
      artistAlbumCover: p(`SELECT cover_id FROM albums WHERE artist_id = ? AND cover_id IS NOT NULL
                           ORDER BY COALESCE(year, 0) DESC, added_at DESC LIMIT 1`),
      artistTrackCover: p(`SELECT cover_id FROM tracks WHERE artist_id = ? AND cover_id IS NOT NULL
                           ORDER BY COALESCE(year, 0) DESC, added_at DESC LIMIT 1`),
      artistUpsert: p(`INSERT INTO artists (id, name, sort_key, album_count, track_count, cover_id, added_at, search_norm)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(id) DO UPDATE SET name = excluded.name, sort_key = excluded.sort_key,
                         album_count = excluded.album_count, track_count = excluded.track_count,
                         cover_id = excluded.cover_id, added_at = excluded.added_at, search_norm = excluded.search_norm`),
      artistDelete: p('DELETE FROM artists WHERE id = ?'),
    };
  }

  private markRow(row: ExistingRow): void {
    this.dirtyAlbums.add(row.album_id);
    this.dirtyArtists.add(row.artist_id);
    this.dirtyArtists.add(row.album_artist_id);
    if (row.group_key) this.dirtyGroups.add(row.group_key);
    this.dirtyTitles.add(row.album_sort);
  }

  /** Crée ou met à jour une piste. `existingId` : piste connue (fichier modifié / relinké). */
  upsert(input: TrackInput, existingId?: string | null): { id: string; created: boolean } {
    const m = input.meta;
    const now = Date.now();
    const dir = dirOf(input.relPath);

    // Crédit complet gardé entier quand il désigne visiblement un seul artiste (« Simon & Garfunkel », « Earth, Wind & Fire »).
    let primary = m.primaryArtist;
    if (normKey(primary) !== normKey(m.artist)) {
      const full = normKey(m.artist);
      const sameAsAlbumArtist = m.tagAlbumArtist !== null && normKey(m.tagAlbumArtist) === full;
      if (sameAsAlbumArtist || this.s.artistHasAlbums.get(artistIdFor(m.artist))) primary = m.artist;
    }
    const artistId = artistIdFor(primary);

    let albumArtist: string;
    let compilation = false;
    let groupKey: string | null = null;
    if (m.compilation) {
      albumArtist = VARIOUS_ARTISTS;
      compilation = true;
    } else if (m.tagAlbumArtist) {
      albumArtist = m.tagAlbumArtist;
    } else if (!m.albumKnown) {
      albumArtist = primary;
    } else {
      // Sans album artist : résolu par flush() selon les artistes du même dossier/album (compilation ou non).
      groupKey = `${input.zoneId}|${dir}|${normKey(m.album)}`;
      albumArtist = primary;
    }
    const albumArtistId = artistIdFor(albumArtist);
    const albumId = albumIdFor(albumArtist, m.album);
    const hasLyrics = input.lyricsPath !== null || m.embeddedLyrics;
    const searchNorm = normalizeText(`${m.title} ${m.artist} ${m.album} ${albumArtist}`);

    const values = [
      input.zoneId,
      input.relPath,
      dir,
      input.size,
      input.mtime,
      input.fingerprint,
      input.mime,
      m.title,
      sortKey(m.title),
      m.artist,
      sortKey(m.artist),
      primary,
      artistId,
      albumArtist,
      albumArtistId,
      m.album,
      sortKey(m.album),
      albumId,
      m.tagAlbumArtist,
      m.compilation ? 1 : 0,
      compilation ? 1 : 0,
      groupKey,
      m.trackNo,
      m.discNo,
      m.year,
      m.genre,
      m.durationMs,
      m.codec,
      m.bitrate,
      m.sampleRate,
      input.coverId,
      input.coverSource,
      hasLyrics ? 1 : 0,
      input.lyricsPath,
      m.embeddedLyrics ? 1 : 0,
      searchNorm,
    ] as const;

    const existing =
      (existingId ? (this.s.byId.get(existingId) as unknown as ExistingRow | undefined) : undefined) ??
      (this.s.byPath.get(input.zoneId, input.relPath) as unknown as ExistingRow | undefined);

    let id: string;
    let created: boolean;
    if (existing) {
      this.markRow(existing);
      this.s.update.run(...values, now, existing.id);
      id = existing.id;
      created = false;
    } else {
      let salt = 0;
      id = trackIdFor(input.zoneId, input.relPath);
      while (this.s.idExists.get(id)) id = trackIdFor(input.zoneId, input.relPath, ++salt);
      this.s.insert.run(id, ...values, input.addedAt ?? now, now);
      created = true;
    }
    this.dirtyAlbums.add(albumId);
    this.dirtyArtists.add(artistId);
    this.dirtyArtists.add(albumArtistId);
    if (groupKey) this.dirtyGroups.add(groupKey);
    this.dirtyTitles.add(sortKey(m.album));
    return { id, created };
  }

  /** Fichier déplacé/renommé : la piste garde son id (playlists, favoris, historique). */
  relink(id: string, zoneId: string, relPath: string): void {
    const row = this.s.byId.get(id) as unknown as ExistingRow | undefined;
    if (!row) return;
    this.markRow(row);
    this.s.relink.run(zoneId, relPath, dirOf(relPath), Date.now(), id);
  }

  setLyrics(id: string, lyricsPath: string | null): void {
    this.s.setLyrics.run(lyricsPath, lyricsPath, Date.now(), id);
  }

  setCover(id: string, coverId: string | null, coverSource: string | null): void {
    const row = this.s.byId.get(id) as unknown as ExistingRow | undefined;
    if (!row) return;
    this.markRow(row);
    this.s.setCover.run(coverId, coverSource, Date.now(), id);
  }

  /**
   * Supprime des pistes ; renvoie celles réellement supprimées et le nombre d'entrées de playlists emportées.
   * `olderThan` : ne supprime que les pistes non modifiées depuis (une piste créée ou réindexée pendant un scan,
   * par un envoi par exemple, n'est jamais supprimée par ce scan).
   */
  remove(ids: readonly string[], opts: { olderThan?: number } = {}): { removed: string[]; entries: number } {
    let entries = 0;
    const removed: string[] = [];
    for (const id of ids) {
      const row = this.s.byId.get(id) as unknown as ExistingRow | undefined;
      if (!row) continue;
      const n = (this.s.entriesForTrack.get(id) as { n: number }).n;
      const changes =
        opts.olderThan === undefined ? this.s.remove.run(id).changes : this.s.removeOlder.run(id, opts.olderThan).changes;
      if (Number(changes) === 0) continue;
      this.markRow(row);
      entries += n;
      removed.push(id);
    }
    return { removed, entries };
  }

  /** Résout les groupes sans album artist puis recalcule albums et artistes touchés. */
  flush(): void {
    for (const key of this.dirtyGroups) this.resolveGroup(key);
    this.dirtyGroups.clear();
    for (const title of this.dirtyTitles) this.mergeFeatured(title);
    this.dirtyTitles.clear();
    for (const id of this.dirtyAlbums) this.refreshAlbum(id);
    this.dirtyAlbums.clear();
    for (const id of this.dirtyArtists) this.refreshArtist(id);
    this.dirtyArtists.clear();
  }

  /** Pistes d'un même dossier/album sans album artist : plusieurs artistes principaux → compilation. */
  private resolveGroup(key: string): void {
    const rows = this.s.group.all(key) as unknown as GroupRow[];
    if (rows.length === 0) return;
    const artistIds = new Set(rows.map((r) => r.artist_id));
    const compilation = artistIds.size > 1;
    let albumArtist = VARIOUS_ARTISTS;
    if (!compilation) {
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(r.primary_artist, (counts.get(r.primary_artist) ?? 0) + 1);
      albumArtist = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    }
    const albumArtistId = artistIdFor(albumArtist);
    const now = Date.now();
    for (const r of rows) {
      const albumId = albumIdFor(albumArtist, r.album);
      if (r.album_id === albumId && r.album_artist_id === albumArtistId && r.is_compilation === (compilation ? 1 : 0)) continue;
      this.dirtyAlbums.add(r.album_id);
      this.dirtyArtists.add(r.album_artist_id);
      this.s.updateGroupTrack.run(
        albumArtist,
        albumArtistId,
        albumId,
        compilation ? 1 : 0,
        normalizeText(`${r.title} ${r.artist} ${r.album} ${albumArtist}`),
        now,
        r.id,
      );
      this.dirtyAlbums.add(albumId);
      this.dirtyArtists.add(albumArtistId);
    }
  }

  /**
   * Morceaux « avec invité » d'un album dont le tag « album artist » reprend le crédit complet de la piste
   * (« Laylow, TH » au lieu de « Laylow ») : chaque invité donnait un album du même nom à lui seul. S'il existe un
   * album de même titre (et de même année, quand elle est connue des deux côtés) chez l'artiste principal du crédit,
   * ces morceaux le rejoignent et sont rangés sous cet artiste ; le crédit complet reste affiché sur la piste.
   * Un vrai duo (« Simon & Garfunkel ») n'est pas touché : pas d'album du même titre signé « Simon » seul.
   * Tout est recalculé depuis les tags bruts à chaque passage : si l'album de l'artiste principal disparaît, les
   * morceaux reprennent leur rangement d'origine (le résultat ne dépend pas de l'ordre des scans).
   */
  private mergeFeatured(albumSort: string): void {
    interface Row {
      id: string;
      title: string;
      artist: string;
      album: string;
      album_id: string;
      album_artist: string;
      album_artist_id: string;
      artist_id: string;
      primary_artist: string;
      tag_album_artist: string | null;
      year: number | null;
    }
    if (albumSort === sortKey(UNKNOWN_ALBUM)) return;
    const rows = this.s.titleVariants.all(albumSort) as unknown as Row[];
    /** Crédit composé posé en « album artist » par le tag de la piste (null sinon). */
    const credit = (r: Row): string | null =>
      r.tag_album_artist !== null && normKey(primaryArtist(r.tag_album_artist)) !== normKey(r.tag_album_artist) ? r.tag_album_artist : null;
    const slot = (album: string, artist: string) => `${normKey(album)}\u0000${normKey(artist)}`;
    /** Albums « à soi » : pistes dont l'artiste d'album n'est pas un crédit composé. → nom affiché et années vues. */
    const owners = new Map<string, { name: string; years: Set<number> }>();
    for (const r of rows) {
      if (credit(r) !== null) continue;
      const k = slot(r.album, r.album_artist);
      const o = owners.get(k) ?? { name: r.album_artist, years: new Set<number>() };
      if (r.year !== null) o.years.add(r.year);
      owners.set(k, o);
    }
    const now = Date.now();
    for (const r of rows) {
      const full = credit(r);
      if (full === null) continue;
      const found = owners.get(slot(r.album, primaryArtist(full)));
      const owner = found && (r.year === null || found.years.size === 0 || found.years.has(r.year)) ? found.name : null;
      // Rangement voulu : chez l'artiste principal s'il a cet album, sinon celui des tags bruts.
      const albumArtist = owner ?? full;
      const albumArtistId = artistIdFor(albumArtist);
      const albumId = albumIdFor(albumArtist, r.album);
      // Piste rangée sous son crédit complet (identique à l'« album artist » du tag) : elle suit l'album.
      const follows = normKey(full) === normKey(r.artist);
      const primary = follows ? (owner ?? r.artist) : r.primary_artist;
      const artistId = follows ? artistIdFor(primary) : r.artist_id;
      if (r.album_id === albumId && r.album_artist_id === albumArtistId && r.artist_id === artistId) continue;
      for (const id of [r.album_id, albumId]) this.dirtyAlbums.add(id);
      for (const id of [r.album_artist_id, r.artist_id, albumArtistId, artistId]) this.dirtyArtists.add(id);
      this.s.updateFeatured.run(albumArtist, albumArtistId, albumId, primary, artistId, normalizeText(`${r.title} ${r.artist} ${r.album} ${albumArtist}`), now, r.id);
    }
  }

  private refreshAlbum(id: string): void {
    const agg = this.s.albumAgg.get(id) as {
      n: number;
      discs: number;
      dur: number;
      added: number | null;
      year: number | null;
      comp: number | null;
    };
    if (!agg || agg.n === 0) {
      this.s.albumDelete.run(id);
      return;
    }
    const first = this.s.albumFirst.get(id) as { album: string; album_artist: string; album_artist_id: string };
    const cover = this.s.albumCover.get(id) as { cover_id: string } | undefined;
    const genre = this.s.albumGenre.get(id) as { genre: string } | undefined;
    this.s.albumUpsert.run(
      id,
      first.album,
      sortKey(first.album),
      first.album_artist_id,
      first.album_artist,
      sortKey(first.album_artist),
      agg.year,
      genre?.genre ?? null,
      cover?.cover_id ?? null,
      agg.comp ? 1 : 0,
      agg.n,
      Math.max(1, agg.discs),
      agg.dur,
      agg.added ?? Date.now(),
      normalizeText(`${first.album} ${first.album_artist}`),
    );
    this.dirtyArtists.add(first.album_artist_id);
  }

  private refreshArtist(id: string): void {
    const albumCount = (this.s.artistAlbumCount.get(id) as { n: number }).n;
    const tracks = this.s.artistTracks.get(id, id) as { n: number; added: number | null };
    if (albumCount === 0 && tracks.n === 0) {
      this.s.artistDelete.run(id);
      return;
    }
    const nameRow = (this.s.artistAlbumName.get(id) ??
      this.s.artistTrackName.get(id) ??
      this.s.artistAlbumArtistName.get(id)) as { name: string } | undefined;
    const name = nameRow?.name ?? '?';
    const cover = (this.s.artistAlbumCover.get(id) ?? this.s.artistTrackCover.get(id)) as { cover_id: string } | undefined;
    this.s.artistUpsert.run(
      id,
      name,
      sortKey(name),
      albumCount,
      tracks.n,
      cover?.cover_id ?? null,
      tracks.added ?? Date.now(),
      normalizeText(name),
    );
  }
}

/* ------------------------------------------------------------ clés de tri */

/** Version de l'algorithme des clés de tri (kv) : 2 = `sortKeyFr` (articles retirés seulement s'ils sont des mots entiers). */
export const SORT_KEY_VERSION = 2;
export const SORT_KEY_VERSION_KEY = 'library.sortKeyVersion';

/** Recalcule toutes les clés de tri (pistes, albums, artistes). Renvoie le nombre de lignes modifiées. */
export function recomputeSortKeys(db: DatabaseSync): number {
  let changed = 0;
  transaction(db, () => {
    const tracks = db.prepare('SELECT id, title, artist, album, sort_key, artist_sort, album_sort FROM tracks').all() as Array<{
      id: string;
      title: string;
      artist: string;
      album: string;
      sort_key: string;
      artist_sort: string;
      album_sort: string;
    }>;
    const setTrack = db.prepare('UPDATE tracks SET sort_key = ?, artist_sort = ?, album_sort = ? WHERE id = ?');
    for (const t of tracks) {
      const keys = [sortKey(t.title), sortKey(t.artist), sortKey(t.album)] as const;
      if (keys[0] === t.sort_key && keys[1] === t.artist_sort && keys[2] === t.album_sort) continue;
      setTrack.run(...keys, t.id);
      changed++;
    }
    const albums = db.prepare('SELECT id, title, artist_name, sort_key, artist_sort FROM albums').all() as Array<{
      id: string;
      title: string;
      artist_name: string;
      sort_key: string;
      artist_sort: string;
    }>;
    const setAlbum = db.prepare('UPDATE albums SET sort_key = ?, artist_sort = ? WHERE id = ?');
    for (const a of albums) {
      const keys = [sortKey(a.title), sortKey(a.artist_name)] as const;
      if (keys[0] === a.sort_key && keys[1] === a.artist_sort) continue;
      setAlbum.run(...keys, a.id);
      changed++;
    }
    const artists = db.prepare('SELECT id, name, sort_key FROM artists').all() as Array<{ id: string; name: string; sort_key: string }>;
    const setArtist = db.prepare('UPDATE artists SET sort_key = ? WHERE id = ?');
    for (const a of artists) {
      const key = sortKey(a.name);
      if (key === a.sort_key) continue;
      setArtist.run(key, a.id);
      changed++;
    }
  });
  return changed;
}

/** Recalcul unique des clés de tri après un changement d'algorithme (drapeau dans kv). */
export function ensureSortKeys(db: DatabaseSync): number {
  if ((kvGet<number>(db, SORT_KEY_VERSION_KEY) ?? 0) >= SORT_KEY_VERSION) return 0;
  const changed = recomputeSortKeys(db);
  kvSet(db, SORT_KEY_VERSION_KEY, SORT_KEY_VERSION);
  return changed;
}
