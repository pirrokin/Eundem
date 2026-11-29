import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Album,
  Artist,
  Genre,
  HomeFeed,
  LibraryStats,
  Paginated,
  Playlist,
  PlaylistDetail,
  Profile,
  SearchResults,
  Track,
} from '@eundem/shared';
import {
  addZoneAndScan,
  copyDemoLibrary,
  createTestServer,
  HAS_FFMPEG,
  removeDir,
  setupAdmin,
  tempDir,
  testConfig,
  type TestServer,
} from './helpers.js';

describe.skipIf(!HAS_FFMPEG)('catalogue, recherche, accueil, playlists, favoris', () => {
  let dir: string;
  let music: string;
  let server: TestServer;
  let admin: { profileId: string; token: string };
  let lea: Profile;
  let tracks: Track[];

  const req = async <T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, opts: { payload?: unknown; headers?: Record<string, string>; status?: number } = {}) => {
    const res = await server.app.inject({ method, url, payload: opts.payload as Record<string, unknown> | undefined, headers: opts.headers ?? {} });
    expect(res.statusCode, `${method} ${url} → ${res.body}`).toBe(opts.status ?? 200);
    return res.json() as T;
  };
  const as = (p: { id: string } | string) => ({ 'x-eundem-profile': typeof p === 'string' ? p : p.id });
  const byTitle = (title: string) => tracks.find((t) => t.title === title)!;

  beforeAll(async () => {
    dir = await tempDir('catalog');
    music = await copyDemoLibrary(path.join(dir, 'music'));
    server = await createTestServer(testConfig(dir));
    await addZoneAndScan(server, music);
    admin = await setupAdmin(server, null);
    lea = await req<Profile>('POST', '/api/profiles', { payload: { name: 'Léa' } });
    tracks = (await req<Paginated<Track>>('GET', '/api/tracks?limit=500')).items;
  }, 240_000);

  afterAll(async () => {
    await server?.close();
    await removeDir(dir);
  });

  it('statistiques et genres', async () => {
    const stats = await req<LibraryStats>('GET', '/api/library/stats');
    expect(stats).toMatchObject({ tracks: 27, albums: 6, artists: 6, genres: 6, playlists: 0 });
    expect(stats.durationMs).toBeGreaterThan(27 * 20_000);
    expect(stats.sizeBytes).toBeGreaterThan(1_000_000);
    const genres = await req<Genre[]>('GET', '/api/genres');
    expect(genres.map((g) => g.name)).toEqual(['Chanson', 'Électro', 'Indie', 'Pop', 'R&B', 'Synthwave']);
    for (const g of genres) {
      expect(g.albumCount).toBe(1);
      expect(g.coverIds.length).toBe(1);
    }
  });

  it('pistes : pagination, tris, filtres', async () => {
    const page = await req<Paginated<Track>>('GET', '/api/tracks?limit=10&offset=5&sort=title');
    expect(page).toMatchObject({ total: 27, offset: 5, limit: 10 });
    expect(page.items).toHaveLength(10);
    const all = await req<Paginated<Track>>('GET', '/api/tracks?limit=1000');
    expect(all.limit).toBe(500);
    expect((await req<Paginated<Track>>('GET', '/api/tracks')).limit).toBe(100);
    // Tri par clé (sans accents, article initial ignoré seulement s'il est un mot entier) : « L'été d'après » est
    // rangé à « été », mais « Late Call » reste à L (l'ancienne clé le rangeait à « te call »).
    expect((await req<Paginated<Track>>('GET', '/api/tracks?limit=500&sort=title')).items.map((t) => t.title)).toEqual([
      'Ambre',
      'Basse fréquence',
      'Biarritz',
      'Cartes postales',
      'Chrome & velours',
      "L'été d'après",
      'Hors ligne',
      'Kilowatt',
      'Late Call',
      'Minuit pile',
      'Motel 404',
      'Néon bleu',
      'Northern Lights',
      'Orage',
      'Orbit',
      'Paper Planes',
      'Parapluie jaune',
      'Périphérique',
      'Petit matin',
      "Pluie d'été",
      'Retour au port',
      'Satellite Hearts',
      'Signal Lost',
      'Slow Motion',
      'Soleil de 17 h',
      'Strobe',
      'Velours',
    ]);

    const neons = byTitle('Minuit pile').albumId;
    const album = await req<Paginated<Track>>('GET', `/api/tracks?albumId=${neons}`);
    expect(album.items.map((t) => t.trackNo)).toEqual([1, 2, 3, 4, 5]);
    const byArtist = await req<Paginated<Track>>('GET', `/api/tracks?artistId=${byTitle('Velours').artistId}`);
    expect(byArtist.total).toBe(4);
    expect((await req<Paginated<Track>>('GET', '/api/tracks?genre=synthwave')).total).toBe(5);
    const q = await req<Paginated<Track>>('GET', '/api/tracks?q=minuit');
    expect(q.total).toBe(5); // l'album « Néons de minuit »
    expect((await req<Paginated<Track>>('GET', '/api/tracks?q=minuit%20pile')).items.map((t) => t.title)).toEqual(['Minuit pile']);
    const longest = await req<Paginated<Track>>('GET', '/api/tracks?sort=duration&order=desc&limit=3');
    expect(longest.items[0]!.durationMs).toBeGreaterThanOrEqual(longest.items[2]!.durationMs);
    expect((await req<Paginated<Track>>('GET', '/api/tracks?favorites=true')).total).toBe(0);
  });

  it('albums et artistes : tris et filtres', async () => {
    const byYear = await req<Paginated<Album>>('GET', '/api/albums?sort=year');
    expect(byYear.items.map((a) => a.year)).toEqual([2025, 2024, 2024, 2023, 2022, 2021]);
    const asc = await req<Paginated<Album>>('GET', '/api/albums?sort=year&order=asc&limit=2');
    expect(asc.items.map((a) => a.year)).toEqual([2021, 2022]);
    expect(asc.total).toBe(6);
    const pop = await req<Paginated<Album>>('GET', '/api/albums?genre=Pop');
    expect(pop.items.map((a) => a.title)).toEqual(['Cartes postales']);
    const mira = pop.items[0]!.artistId;
    expect((await req<Paginated<Album>>('GET', `/api/albums?artistId=${mira}`)).items).toHaveLength(1);
    const artists = await req<Paginated<Artist>>('GET', '/api/artists?sort=tracks');
    expect(artists.items[0]!.trackCount).toBe(5);
    const names = (await req<Paginated<Artist>>('GET', '/api/artists')).items.map((a) => a.name);
    // « The Paper Comets » est rangé à « Paper ».
    expect(names).toEqual(['Clémence Arcade', 'Kilo Motel', 'Lumen Drive', 'Mira Sol', 'Nova Lasalle', 'The Paper Comets']);
    expect((await server.app.inject({ method: 'GET', url: '/api/albums/inconnu' })).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'GET', url: '/api/artists/..%2F..' })).statusCode).toBe(404);
  });

  it('recherche : FTS insensible aux accents, « contient », caractères spéciaux', async () => {
    const nuit = await req<SearchResults>('GET', '/api/search?q=nuit');
    expect(nuit.query).toBe('nuit');
    expect(nuit.albums.map((a) => a.title)).toContain('Néons de minuit');
    expect(nuit.tracks.map((t) => t.title)).toContain('Minuit pile');
    expect(nuit.tracks[0]!.title).toBe('Minuit pile'); // correspondance dans le titre d'abord
    const ete = await req<SearchResults>('GET', '/api/search?q=ete');
    expect(ete.tracks.map((t) => t.title)).toEqual(expect.arrayContaining(["Pluie d'été", "L'été d'après"]));
    expect(ete.albums.map((a) => a.title)).toContain("Pluie d'été");
    const neons = await req<SearchResults>('GET', `/api/search?q=${encodeURIComponent('NÉONS')}`);
    expect(neons.albums.map((a) => a.title)).toEqual(['Néons de minuit']);
    expect(neons.tracks.length).toBe(5);
    const artist = await req<SearchResults>('GET', '/api/search?q=clemence');
    expect(artist.artists.map((a) => a.name)).toEqual(['Clémence Arcade']);
    expect(artist.tracks.length).toBe(4);
    const ranked = await req<SearchResults>('GET', '/api/search?q=orbit');
    expect(ranked.tracks[0]!.title).toBe('Orbit');
    for (const weird of ['"', '*', 'AND OR NOT', 'NEAR(', "'; DROP TABLE tracks; --", '%_\\']) {
      const r = await req<SearchResults>('GET', `/api/search?q=${encodeURIComponent(weird)}`);
      expect(Array.isArray(r.tracks)).toBe(true);
    }
    expect((await req<SearchResults>('GET', '/api/search?q=')).tracks).toEqual([]);
    expect((await req<SearchResults>('GET', '/api/search?q=a&limit=3')).tracks.length).toBeLessThanOrEqual(3);
    expect(server.lib.stats().tracks).toBe(27);
  });

  it('favoris : profil requis, ordre récent, événements', async () => {
    const velours = byTitle('Velours');
    const orage = byTitle('Orage');
    expect((await server.app.inject({ method: 'PUT', url: `/api/favorites/${velours.id}` })).statusCode).toBe(400);
    expect((await server.app.inject({ method: 'PUT', url: '/api/favorites/inconnu', headers: as(lea) })).statusCode).toBe(404);
    await req('PUT', `/api/favorites/${velours.id}`, { headers: as(lea) });
    await new Promise((r) => setTimeout(r, 5));
    await req('PUT', `/api/favorites/${orage.id}`, { headers: as(lea) });
    await req('PUT', `/api/favorites/${orage.id}`, { headers: as(lea) }); // idempotent
    const favs = await req<Track[]>('GET', '/api/favorites', { headers: as(lea) });
    expect(favs.map((t) => t.title)).toEqual(['Orage', 'Velours']);
    expect(favs.every((t) => t.favorite)).toBe(true);
    expect(await req<Track[]>('GET', '/api/favorites')).toEqual([]);
    expect((await req<Track>('GET', `/api/tracks/${velours.id}`, { headers: as(lea) })).favorite).toBe(true);
    expect((await req<Track>('GET', `/api/tracks/${velours.id}`, { headers: as(admin.profileId) })).favorite).toBe(false);
    expect((await req<Paginated<Track>>('GET', '/api/tracks?favorites=1', { headers: as(lea) })).total).toBe(2);
    await req('DELETE', `/api/favorites/${velours.id}`, { headers: as(lea) });
    expect((await req<Track[]>('GET', '/api/favorites', { headers: as(lea) })).map((t) => t.title)).toEqual(['Orage']);
    const events = server.eventsOf('favorites.changed');
    expect(events).toHaveLength(3);
    expect(events.at(-1)).toEqual({ profileId: lea.id, trackId: velours.id, favorite: false });
  });

  it('écoutes et accueil', async () => {
    expect((await server.app.inject({ method: 'POST', url: '/api/plays', payload: { trackId: 'inconnu' } })).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'POST', url: '/api/plays', payload: {} })).statusCode).toBe(400);
    const orbit = byTitle('Orbit');
    for (let i = 0; i < 3; i++) {
      await req('POST', '/api/plays', { payload: { trackId: orbit.id, context: { type: 'album', id: orbit.albumId, name: 'Satellite Hearts' } }, headers: as(lea) });
    }
    await req('POST', '/api/plays', { payload: { trackId: byTitle('Strobe').id }, headers: as(lea) });
    server.ctx.library.recordPlay({ trackId: byTitle('Ambre').id, profileId: 'profil-inconnu', source: 'session' });
    expect((await req<Track>('GET', `/api/tracks/${orbit.id}`)).playCount).toBe(3);

    const home = await req<HomeFeed>('GET', '/api/home', { headers: as(lea) });
    expect(home.recentlyPlayed.map((a) => a.title)).toEqual(['Basse fréquence', 'Satellite Hearts']);
    expect(home.mostPlayed[0]!.title).toBe('Orbit');
    expect(home.favorites.map((t) => t.title)).toEqual(['Orage']);
    expect(home.topArtists[0]!.name).toBe('The Paper Comets');
    expect(home.recentlyAdded.length).toBe(6);
    expect(home.randomAlbums.length).toBe(6);
    // Jamais écoutés par Léa : les 4 autres albums.
    expect(home.rediscover.map((a) => a.title).sort()).toEqual(["Cartes postales", 'Néons de minuit', "Pluie d'été", 'Velours'].sort());

    const anonymous = await req<HomeFeed>('GET', '/api/home');
    expect(anonymous.favorites).toEqual([]);
    expect(anonymous.recentlyPlayed.map((a) => a.title)[0]).toBe('Velours'); // écoute « session » anonyme la plus récente
    const plays = server.ctx.db.prepare('SELECT profile_id, source, context_json FROM plays ORDER BY id').all() as Array<{
      profile_id: string | null;
      source: string;
      context_json: string | null;
    }>;
    expect(plays[0]).toEqual({ profile_id: lea.id, source: 'local', context_json: JSON.stringify({ type: 'album', id: orbit.albumId, name: 'Satellite Hearts' }) });
    expect(plays.at(-1)).toMatchObject({ profile_id: null, source: 'session' });
  });

  it('playlists : création, ajout, retrait, déplacement, permissions', async () => {
    const [a, b, c, d] = ['Velours', 'Orbit', 'Strobe', 'Biarritz'].map((t) => byTitle(t).id) as [string, string, string, string];
    const created = await req<PlaylistDetail>('POST', '/api/playlists', {
      payload: { name: 'Soirée', description: 'Pour danser', trackIds: [a, b, 'inconnu'] },
      headers: as(lea),
    });
    expect(created).toMatchObject({ name: 'Soirée', description: 'Pour danser', isCollaborative: false, trackCount: 2 });
    expect(created.owner?.id).toBe(lea.id);
    expect(created.entries.map((e) => e.track.id)).toEqual([a, b]);
    expect(created.entries[0]!.addedBy?.name).toBe('Léa');
    expect(created.coverIds.length).toBe(2);
    expect(created.colors?.dominant).toBeTruthy();
    const id = created.id;

    let detail = await req<PlaylistDetail>('POST', `/api/playlists/${id}/entries`, { payload: { trackIds: [c, a], position: 1 }, headers: as(lea) });
    expect(detail.entries.map((e) => e.track.id)).toEqual([a, c, a, b]);
    expect(detail.entries.map((e) => e.position)).toEqual([0, 1, 2, 3]);
    detail = await req<PlaylistDetail>('POST', `/api/playlists/${id}/entries`, { payload: { trackIds: [d] }, headers: as(lea) });
    expect(detail.entries.map((e) => e.track.id)).toEqual([a, c, a, b, d]);

    const lastEntry = detail.entries[4]!.entryId;
    detail = await req<PlaylistDetail>('POST', `/api/playlists/${id}/entries/move`, { payload: { entryId: lastEntry, toIndex: 0 }, headers: as(lea) });
    expect(detail.entries.map((e) => e.track.id)).toEqual([d, a, c, a, b]);
    detail = await req<PlaylistDetail>('POST', `/api/playlists/${id}/entries/move`, { payload: { entryId: lastEntry, toIndex: 99 }, headers: as(lea) });
    expect(detail.entries.map((e) => e.track.id)).toEqual([a, c, a, b, d]);

    const dupA = detail.entries[2]!.entryId;
    detail = await req<PlaylistDetail>('DELETE', `/api/playlists/${id}/entries`, { payload: { entryIds: [dupA, 'inconnu'] }, headers: as(lea) });
    expect(detail.entries.map((e) => e.track.id)).toEqual([a, c, b, d]);
    expect(detail.trackCount).toBe(4);
    expect(detail.durationMs).toBe([a, c, b, d].reduce((s, tid) => s + tracks.find((t) => t.id === tid)!.durationMs, 0));

    // Un autre profil ne peut pas modifier une playlist non collaborative…
    const kinam = as(admin.profileId);
    expect((await server.app.inject({ method: 'POST', url: `/api/playlists/${id}/entries`, payload: { trackIds: [a] }, headers: kinam })).statusCode).toBe(403);
    expect((await server.app.inject({ method: 'PATCH', url: `/api/playlists/${id}`, payload: { name: 'X' }, headers: kinam })).statusCode).toBe(403);
    // … sauf si elle devient collaborative (le contenu, pas le nom).
    await req('PATCH', `/api/playlists/${id}`, { payload: { isCollaborative: true }, headers: as(lea) });
    await req('POST', `/api/playlists/${id}/entries`, { payload: { trackIds: [a] }, headers: kinam });
    expect((await server.app.inject({ method: 'DELETE', url: `/api/playlists/${id}`, headers: kinam })).statusCode).toBe(403);
    // L'admin (jeton) peut tout faire.
    const renamed = await req<Playlist>('PATCH', `/api/playlists/${id}`, { payload: { name: 'Soirée 2' }, headers: { ...kinam, 'x-eundem-admin': admin.token } });
    expect(renamed.name).toBe('Soirée 2');
    expect(renamed.trackCount).toBe(5);

    const list = await req<Playlist[]>('GET', '/api/playlists');
    expect(list.map((p) => p.name)).toEqual(['Soirée 2']);
    expect((await req<SearchResults>('GET', '/api/search?q=soiree')).playlists.map((p) => p.id)).toEqual([id]);
    expect((await server.app.inject({ method: 'POST', url: '/api/playlists', payload: { name: '' } })).statusCode).toBe(400);
    expect((await server.app.inject({ method: 'POST', url: `/api/playlists/${id}/entries/move`, payload: { entryId: 'zzz', toIndex: 0 }, headers: as(lea) })).statusCode).toBe(404);

    await req('DELETE', `/api/playlists/${id}`, { headers: as(lea) });
    expect((await server.app.inject({ method: 'GET', url: `/api/playlists/${id}` })).statusCode).toBe(404);
    const events = server.eventsOf('playlists.changed');
    expect(events.at(-1)).toEqual({ playlistId: id, deleted: true });
    expect(events.length).toBeGreaterThanOrEqual(8);
  });

  it('LibraryService : getTracks, pickAutoplay', () => {
    const lib = server.ctx.library;
    const ids = [byTitle('Orbit').id, 'inconnu', byTitle('Velours').id, byTitle('Orbit').id];
    expect(lib.getTracks(ids).map((t) => t.title)).toEqual(['Orbit', 'Velours', 'Orbit']);
    expect(lib.getTrack('inconnu')).toBeNull();

    const seed = byTitle('Kilowatt');
    const exclude = tracks.filter((t) => t.album === 'Basse fréquence' && t.title !== 'Strobe').map((t) => t.id);
    const picks = lib.pickAutoplay({ seedTrackIds: [seed.id], excludeIds: exclude, count: 3 });
    expect(picks).toHaveLength(3);
    expect(picks.some((t) => exclude.includes(t.id) || t.id === seed.id)).toBe(false);
    expect(new Set(picks.map((t) => t.id)).size).toBe(3);
    // Strobe (même artiste, même genre) est le seul morceau très proche restant : toujours choisi.
    expect(picks.map((t) => t.title)).toContain('Strobe');
    const everything = lib.pickAutoplay({ seedTrackIds: [], excludeIds: tracks.slice(0, 25).map((t) => t.id), count: 5 });
    expect(everything.map((t) => t.id).sort()).toEqual(tracks.slice(25).map((t) => t.id).sort());
    expect(lib.pickAutoplay({ seedTrackIds: [seed.id], excludeIds: [], count: 0 })).toEqual([]);
  });

  it('suppression d’une piste (admin) : fichier effacé, événements', async () => {
    const target = byTitle('Hors ligne');
    const file = path.join(music, 'Kilo Motel', 'Basse fréquence', '05 Hors ligne.mp3');
    expect(existsSync(file)).toBe(true);
    expect((await server.app.inject({ method: 'DELETE', url: `/api/tracks/${target.id}` })).statusCode).toBe(401);
    await req('DELETE', `/api/tracks/${target.id}`, { headers: { 'x-eundem-admin': admin.token } });
    expect(existsSync(file)).toBe(false);
    expect(server.eventsOf('tracks.removed').at(-1)).toEqual({ trackIds: [target.id] });
    expect(server.eventsOf('library.changed').at(-1)?.reason).toBe('delete');
    expect(server.eventsOf('library.changed').at(-1)?.stats.tracks).toBe(26);
    expect((await server.app.inject({ method: 'GET', url: `/api/tracks/${target.id}` })).statusCode).toBe(404);
    const album = await req<{ trackCount: number }>('GET', `/api/albums/${target.albumId}`);
    expect(album.trackCount).toBe(4);
  });
});
