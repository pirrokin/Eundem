import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transaction } from '../../src/db/database.js';
import { homeFeed } from '../../src/library/home.js';
import type { TrackInput } from '../../src/library/indexer.js';
import type { ParsedTrack } from '../../src/library/metadata.js';
import { search } from '../../src/library/search.js';
import { createTestServer, removeDir, tempDir, testConfig, type TestServer } from './helpers.js';

const N = 10_000;
const words = ['nuit', 'soleil', 'pluie', 'néon', 'velours', 'orbite', 'été', 'motel', 'chrome', 'vague', 'ambre', 'signal'];

function fakeTrack(i: number, zoneId: string): TrackInput {
  const albumNo = Math.floor(i / 10);
  const artistNo = albumNo % 400;
  const meta: ParsedTrack = {
    title: `${words[i % words.length]} ${words[(i * 7) % words.length]} ${i}`,
    artist: artistNo % 13 === 0 ? `Artiste ${artistNo} feat. Invité ${i % 5}` : `Artiste ${artistNo}`,
    primaryArtist: `Artiste ${artistNo}`,
    tagAlbumArtist: `Artiste ${artistNo}`,
    album: `Album ${albumNo} ${words[albumNo % words.length]}`,
    albumKnown: true,
    compilation: false,
    trackNo: (i % 10) + 1,
    discNo: 1,
    year: 1970 + (albumNo % 55),
    genre: `Genre ${albumNo % 25}`,
    durationMs: 120_000 + (i % 180) * 1000,
    codec: 'mp3',
    container: 'MPEG',
    bitrate: 192,
    sampleRate: 44100,
    picture: null,
    embeddedLyrics: false,
  };
  return {
    zoneId,
    relPath: `Artiste ${artistNo}/Album ${albumNo}/${String((i % 10) + 1).padStart(2, '0')} Titre ${i}.mp3`,
    size: 4_000_000 + i,
    mtime: 1_700_000_000_000 + i * 1000,
    fingerprint: `fp${i}`,
    mime: 'audio/mpeg',
    meta,
    coverId: null,
    coverSource: null,
    lyricsPath: null,
    addedAt: 1_700_000_000_000 + i * 1000,
  };
}

function timed<T>(label: string, fn: () => T, timings: Record<string, number>): T {
  const t0 = performance.now();
  const out = fn();
  timings[label] = Math.round((performance.now() - t0) * 10) / 10;
  return out;
}

describe('tenue à 10 000 pistes', () => {
  let dir: string;
  let server: TestServer;
  const timings: Record<string, number> = {};

  beforeAll(async () => {
    dir = await tempDir('perf');
    server = await createTestServer(testConfig(dir));
    const zone = await server.lib.zones.create({ name: 'Perf', path: dir });
    const { indexer } = server.lib;
    timed(
      'indexation 10 000 pistes (lots de 50)',
      () => {
        for (let start = 0; start < N; start += 50) {
          transaction(server.ctx.db, () => {
            for (let i = start; i < Math.min(N, start + 50); i++) indexer.upsert(fakeTrack(i, zone.id));
            indexer.flush();
          });
        }
      },
      timings,
    );
    // Un peu d'activité pour l'accueil.
    const profile = server.ctx.profiles.create({ name: 'Perf', isAdmin: true });
    const ids = (server.ctx.db.prepare('SELECT id FROM tracks ORDER BY random() LIMIT 300').all() as Array<{ id: string }>).map((r) => r.id);
    transaction(server.ctx.db, () => {
      for (const id of ids) server.ctx.library.recordPlay({ trackId: id, profileId: profile.id, source: 'local' });
      for (const id of ids.slice(0, 50)) server.lib.activity.setFavorite(profile.id, id, true);
    });
  }, 120_000);

  afterAll(async () => {
    // eslint-disable-next-line no-console
    console.log('Temps (ms) :', timings);
    await server?.close();
    await removeDir(dir);
  });

  it('indexe vite et garde des agrégats cohérents', () => {
    const stats = server.lib.stats();
    expect(stats).toMatchObject({ tracks: N, albums: 1000, artists: 400, genres: 25 });
    expect(timings['indexation 10 000 pistes (lots de 50)']).toBeLessThan(60_000);
    const album = server.lib.catalog.listAlbums({ sort: 'title', limit: 1 }).items[0]!;
    expect(album.trackCount).toBe(10);
  });

  it('les requêtes courantes restent rapides', () => {
    const { catalog, activity, playlists } = server.lib;
    const pid = server.ctx.profiles.list()[0]!.id;
    const checks: Array<[string, () => unknown]> = [
      ['pistes tri titre page 50', () => catalog.listTracks({ sort: 'title', offset: 5000, limit: 100, profileId: pid })],
      ['pistes tri artiste', () => catalog.listTracks({ sort: 'artist', limit: 500, profileId: pid })],
      ['pistes tri ajout', () => catalog.listTracks({ sort: 'added', limit: 100, profileId: pid })],
      ['pistes tri écoutes', () => catalog.listTracks({ sort: 'plays', limit: 100, profileId: pid })],
      ['pistes filtre texte', () => catalog.listTracks({ q: 'velours ambre', limit: 100, profileId: pid })],
      ['pistes genre', () => catalog.listTracks({ genre: 'genre 7', limit: 100, profileId: pid })],
      ['pistes favoris', () => catalog.listTracks({ favorites: true, limit: 100, profileId: pid })],
      ['albums tri année', () => catalog.listAlbums({ sort: 'year', limit: 100 })],
      ['albums genre', () => catalog.listAlbums({ genre: 'Genre 3', limit: 100 })],
      ['artistes tri pistes', () => catalog.listArtists({ sort: 'tracks', limit: 100 })],
      ['détail artiste', () => catalog.getArtistDetail(server.lib.catalog.listArtists({ limit: 1 }).items[0]!.id, pid)],
      ['genres', () => catalog.genres()],
      ['statistiques', () => catalog.stats()],
      ['recherche « nuit »', () => search(catalog, playlists, 'nuit', 20, pid)],
      ['recherche « soleil 42 »', () => search(catalog, playlists, 'soleil 42', 20, pid)],
      ['accueil', () => homeFeed(catalog, activity, pid)],
      ['lecture automatique', () => server.ctx.library.pickAutoplay({ seedTrackIds: [catalog.listTracks({ limit: 1, profileId: null }).items[0]!.id], excludeIds: [], count: 3 })],
    ];
    for (const [label, fn] of checks) {
      fn(); // préchauffage (requêtes préparées)
      timed(label, fn, timings);
      expect(timings[label], label).toBeLessThan(250);
    }
    const page = catalog.listTracks({ sort: 'title', offset: 5000, limit: 100, profileId: pid });
    expect(page.total).toBe(N);
    expect(page.items).toHaveLength(100);
    expect(search(catalog, playlists, 'velours', 20, pid).tracks).toHaveLength(20);
  });

  it('un lot de 500 pistes modifiées se réindexe rapidement', () => {
    const zoneId = server.lib.zones.rows()[0]!.id;
    timed(
      'réindexation 500 pistes',
      () =>
        transaction(server.ctx.db, () => {
          for (let i = 0; i < 500; i++) {
            const t = fakeTrack(i, zoneId);
            t.meta.title = `${t.meta.title} (remaster)`;
            server.lib.indexer.upsert(t);
          }
          server.lib.indexer.flush();
        }),
      timings,
    );
    expect(timings['réindexation 500 pistes']).toBeLessThan(5_000);
    expect(() => server.ctx.db.exec("INSERT INTO tracks_fts(tracks_fts, rank) VALUES ('integrity-check', 1)")).not.toThrow();
    expect(server.lib.stats().tracks).toBe(N);
    expect(search(server.lib.catalog, server.lib.playlists, 'remaster', 100, null).tracks.length).toBe(100);
  });
});
