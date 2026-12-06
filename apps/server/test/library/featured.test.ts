/** Indexeur : les morceaux « avec invité » rejoignent l'album de l'artiste principal (un seul album, pas un par invité). */
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/database.js';
import { albumIdFor, artistIdFor, Indexer } from '../../src/library/indexer.js';
import type { ParsedTrack } from '../../src/library/metadata.js';

function setup() {
  const db = openDatabase(tmpdir(), ':memory:');
  db.prepare('INSERT INTO zones (id, name, path, created_at) VALUES (?, ?, ?, ?)').run('z', 'Zone', '/zone', 1);
  const indexer = new Indexer(db);
  let n = 0;
  const add = (title: string, artist: string, album: string, albumArtist: string | null, primary = artist, year = 2026) => {
    const meta: ParsedTrack = {
      title,
      artist,
      primaryArtist: primary,
      tagAlbumArtist: albumArtist,
      album,
      albumKnown: true,
      compilation: false,
      trackNo: null,
      discNo: null,
      year,
      genre: null,
      durationMs: 180_000,
      codec: 'mp3',
      container: null,
      bitrate: 320,
      sampleRate: 44100,
      picture: null,
      embeddedLyrics: false,
    };
    n++;
    return indexer.upsert({ zoneId: 'z', relPath: `Envois/${n} ${title}.mp3`, size: 1000 + n, mtime: n, fingerprint: `f${n}`, mime: 'audio/mpeg', meta, coverId: null, coverSource: null, lyricsPath: null }).id;
  };
  const albums = () => db.prepare('SELECT title, artist_name AS artist, track_count AS n FROM albums ORDER BY title, artist_name').all() as Array<{ title: string; artist: string; n: number }>;
  const track = (id: string) => db.prepare('SELECT artist, primary_artist, artist_id, album_artist, album_id FROM tracks WHERE id = ?').get(id) as Record<string, string>;
  const artists = () => (db.prepare('SELECT name FROM artists ORDER BY name').all() as Array<{ name: string }>).map((a) => a.name);
  return { indexer, add, albums, track, artists };
}

describe('morceaux avec invité', () => {
  it('rejoignent l’album de l’artiste principal, quel que soit l’ordre d’arrivée', () => {
    for (const featuredFirst of [false, true]) {
      const h = setup();
      const solo = () => [h.add('Seul', 'Astre', 'Fusion', 'Astre'), h.add('Encore seul', 'Astre', 'Fusion', 'Astre')];
      const feat = () => [h.add('À deux', 'Astre, Comète', 'Fusion', 'Astre, Comète', 'Astre, Comète'), h.add('À trois', 'Astre, Nova', 'FUSION', 'Astre, Nova', 'Astre, Nova')];
      let featIds: string[];
      if (featuredFirst) {
        featIds = feat();
        h.indexer.flush();
        expect(h.albums()).toHaveLength(2);
        solo();
      } else {
        solo();
        h.indexer.flush();
        featIds = feat();
      }
      h.indexer.flush();
      expect(h.albums()).toEqual([{ title: 'Fusion', artist: 'Astre', n: 4 }]);
      const t = h.track(featIds[0]!);
      expect(t.artist).toBe('Astre, Comète');
      expect(t.primary_artist).toBe('Astre');
      expect(t.artist_id).toBe(artistIdFor('Astre'));
      expect(t.album_id).toBe(albumIdFor('Astre', 'Fusion'));
      expect(h.artists()).toEqual(['Astre']);
    }
  });

  it('reste regroupé après une réindexation du morceau', () => {
    const h = setup();
    h.add('Seul', 'Astre', 'Fusion', 'Astre');
    h.add('À deux', 'Astre, Comète', 'Fusion', 'Astre, Comète', 'Astre, Comète');
    h.indexer.flush();
    h.add('Nouveau', 'Astre, Nova', 'Fusion', 'Astre, Nova', 'Astre, Nova');
    h.indexer.flush();
    expect(h.albums()).toEqual([{ title: 'Fusion', artist: 'Astre', n: 3 }]);
  });

  it('si l’album de l’artiste principal disparaît, les invités reprennent leur rangement d’origine', () => {
    const h = setup();
    const solo = h.add('Seul', 'Astre', 'Fusion', 'Astre');
    h.add('À deux', 'Astre, Comète', 'Fusion', 'Astre, Comète', 'Astre, Comète');
    h.indexer.flush();
    expect(h.albums()).toEqual([{ title: 'Fusion', artist: 'Astre', n: 2 }]);
    h.indexer.remove([solo]);
    h.indexer.flush();
    expect(h.albums()).toEqual([{ title: 'Fusion', artist: 'Astre, Comète', n: 1 }]);
    expect(h.artists()).toEqual(['Astre, Comète']);
  });

  it('ne regroupe pas deux albums du même titre mais d’années différentes', () => {
    const h = setup();
    h.add('Tube', 'Astre', 'Best of', 'Astre', 'Astre', 2010);
    h.add('Duo', 'Astre & Comète', 'Best of', 'Astre & Comète', 'Astre & Comète', 2021);
    h.indexer.flush();
    expect(h.albums()).toHaveLength(2);
  });

  it('ne touche ni un vrai duo, ni un album du même titre chez un autre artiste', () => {
    const h = setup();
    h.add('Pont', 'Pile & Face', 'Rivière', 'Pile & Face', 'Pile & Face');
    h.add('Gué', 'Pile & Face', 'Rivière', 'Pile & Face', 'Pile & Face');
    h.add('Source', 'Autre', 'Rivière', 'Autre');
    h.indexer.flush();
    expect(h.albums()).toEqual([
      { title: 'Rivière', artist: 'Autre', n: 1 },
      { title: 'Rivière', artist: 'Pile & Face', n: 2 },
    ]);
  });
});
