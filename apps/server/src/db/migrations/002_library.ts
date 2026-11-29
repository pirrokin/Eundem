import type { Migration } from '../database.js';

/**
 * Bibliothèque (zones, pistes, albums, artistes, pochettes, playlists, favoris, écoutes, recherche FTS5). Module « library ».
 *
 * Notes de conception :
 *  - `tracks.seq` (INTEGER PRIMARY KEY) donne un rowid stable à l'index FTS5 à contenu externe ; l'identifiant public reste `id`.
 *  - Les agrégats d'albums/artistes (nombre de pistes, durée, pochette…) sont dénormalisés et recalculés par l'indexeur
 *    pour les seuls albums/artistes touchés (lectures rapides à 10 000 pistes).
 *  - `search_norm` = texte minuscule sans accents, pour les recherches LIKE « contient ».
 */
export const m002Library: Migration = {
  version: 2,
  name: 'library',
  up(db) {
    db.exec(`
      CREATE TABLE zones (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        enabled INTEGER NOT NULL DEFAULT 1,
        is_upload_target INTEGER NOT NULL DEFAULT 0,
        organize_uploads INTEGER NOT NULL DEFAULT 1,
        access_hint TEXT,
        last_scan_at INTEGER,
        last_scan_error TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE covers (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        mime TEXT NOT NULL,
        width INTEGER,
        height INTEGER,
        colors_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE artists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_key TEXT NOT NULL,
        album_count INTEGER NOT NULL DEFAULT 0,
        track_count INTEGER NOT NULL DEFAULT 0,
        cover_id TEXT,
        added_at INTEGER NOT NULL,
        search_norm TEXT NOT NULL
      );
      CREATE INDEX artists_sort ON artists(sort_key);
      CREATE INDEX artists_tracks ON artists(track_count);
      CREATE INDEX artists_added ON artists(added_at);

      CREATE TABLE albums (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        sort_key TEXT NOT NULL,
        artist_id TEXT NOT NULL,
        artist_name TEXT NOT NULL,
        artist_sort TEXT NOT NULL,
        year INTEGER,
        genre TEXT,
        cover_id TEXT,
        is_compilation INTEGER NOT NULL DEFAULT 0,
        track_count INTEGER NOT NULL DEFAULT 0,
        disc_count INTEGER NOT NULL DEFAULT 1,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        added_at INTEGER NOT NULL,
        search_norm TEXT NOT NULL
      );
      CREATE INDEX albums_artist ON albums(artist_id);
      CREATE INDEX albums_sort ON albums(sort_key);
      CREATE INDEX albums_artist_sort ON albums(artist_sort);
      CREATE INDEX albums_added ON albums(added_at);
      CREATE INDEX albums_year ON albums(year);

      CREATE TABLE tracks (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        zone_id TEXT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        dir TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime INTEGER NOT NULL,
        fingerprint TEXT,
        mime TEXT NOT NULL,
        title TEXT NOT NULL,
        sort_key TEXT NOT NULL,
        artist TEXT NOT NULL,
        artist_sort TEXT NOT NULL,
        primary_artist TEXT NOT NULL,
        artist_id TEXT NOT NULL,
        album_artist TEXT NOT NULL,
        album_artist_id TEXT NOT NULL,
        album TEXT NOT NULL,
        album_sort TEXT NOT NULL,
        album_id TEXT NOT NULL,
        tag_album_artist TEXT,
        compilation_tag INTEGER NOT NULL DEFAULT 0,
        is_compilation INTEGER NOT NULL DEFAULT 0,
        group_key TEXT,
        track_no INTEGER,
        disc_no INTEGER,
        year INTEGER,
        genre TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        codec TEXT NOT NULL,
        bitrate INTEGER,
        sample_rate INTEGER,
        cover_id TEXT,
        cover_source TEXT,
        has_lyrics INTEGER NOT NULL DEFAULT 0,
        lyrics_path TEXT,
        lyrics_embedded INTEGER NOT NULL DEFAULT 0,
        search_norm TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        play_count INTEGER NOT NULL DEFAULT 0,
        last_played_at INTEGER,
        UNIQUE (zone_id, rel_path)
      );
      CREATE INDEX tracks_album ON tracks(album_id, disc_no, track_no);
      CREATE INDEX tracks_artist ON tracks(artist_id);
      CREATE INDEX tracks_album_artist ON tracks(album_artist_id);
      CREATE INDEX tracks_added ON tracks(added_at);
      CREATE INDEX tracks_sort ON tracks(sort_key);
      CREATE INDEX tracks_artist_sort ON tracks(artist_sort);
      CREATE INDEX tracks_album_sort ON tracks(album_sort);
      CREATE INDEX tracks_genre ON tracks(genre COLLATE NOCASE);
      CREATE INDEX tracks_fingerprint ON tracks(fingerprint);
      CREATE INDEX tracks_plays ON tracks(play_count);
      CREATE INDEX tracks_year ON tracks(year);
      CREATE INDEX tracks_duration ON tracks(duration_ms);
      CREATE INDEX tracks_cover ON tracks(cover_id);
      CREATE INDEX tracks_group ON tracks(group_key) WHERE group_key IS NOT NULL;

      CREATE VIRTUAL TABLE tracks_fts USING fts5(
        title, artist, album, album_artist, genre,
        content='tracks', content_rowid='seq',
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER tracks_fts_ai AFTER INSERT ON tracks BEGIN
        INSERT INTO tracks_fts(rowid, title, artist, album, album_artist, genre)
        VALUES (new.seq, new.title, new.artist, new.album, new.album_artist, new.genre);
      END;
      CREATE TRIGGER tracks_fts_ad AFTER DELETE ON tracks BEGIN
        INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, album_artist, genre)
        VALUES ('delete', old.seq, old.title, old.artist, old.album, old.album_artist, old.genre);
      END;
      CREATE TRIGGER tracks_fts_au AFTER UPDATE OF title, artist, album, album_artist, genre ON tracks BEGIN
        INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, album_artist, genre)
        VALUES ('delete', old.seq, old.title, old.artist, old.album, old.album_artist, old.genre);
        INSERT INTO tracks_fts(rowid, title, artist, album, album_artist, genre)
        VALUES (new.seq, new.title, new.artist, new.album, new.album_artist, new.genre);
      END;

      CREATE TABLE playlists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        owner_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        is_collaborative INTEGER NOT NULL DEFAULT 0,
        search_norm TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX playlists_owner ON playlists(owner_id);
      CREATE INDEX playlists_updated ON playlists(updated_at);

      CREATE TABLE playlist_entries (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        added_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        added_at INTEGER NOT NULL
      );
      CREATE INDEX playlist_entries_order ON playlist_entries(playlist_id, position);
      CREATE INDEX playlist_entries_track ON playlist_entries(track_id);
      CREATE INDEX playlist_entries_added_by ON playlist_entries(added_by);

      CREATE TABLE favorites (
        profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (profile_id, track_id)
      ) WITHOUT ROWID;
      CREATE INDEX favorites_track ON favorites(track_id);
      CREATE INDEX favorites_recent ON favorites(profile_id, created_at);

      CREATE TABLE plays (
        id INTEGER PRIMARY KEY,
        profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        context_json TEXT,
        played_at INTEGER NOT NULL
      );
      CREATE INDEX plays_profile ON plays(profile_id, played_at);
      CREATE INDEX plays_track ON plays(track_id);
      CREATE INDEX plays_time ON plays(played_at);
    `);
  },
};
