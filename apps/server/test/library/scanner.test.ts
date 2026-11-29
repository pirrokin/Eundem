import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AlbumDetail, ArtistDetail, Lyrics, Paginated, Album, Track, Zone } from '@eundem/shared';
import { artistIdFor } from '../../src/library/indexer.js';
import {
  addZoneAndScan,
  copyDemoLibrary,
  createTestServer,
  HAS_FFMPEG,
  makeCover,
  makeTone,
  removeDir,
  rescan,
  tempDir,
  testConfig,
  type TestServer,
} from './helpers.js';

const HEX = /^#[0-9a-f]{6}$/;

describe.skipIf(!HAS_FFMPEG)('scanner', () => {
  let dir: string;
  let music: string;
  let server: TestServer;
  let zoneId: string;

  const get = async <T>(url: string, headers: Record<string, string> = {}) => {
    const res = await server.app.inject({ method: 'GET', url, headers });
    expect(res.statusCode, `${url} → ${res.body}`).toBe(200);
    return res.json() as T;
  };
  const allTracks = async () => (await get<Paginated<Track>>('/api/tracks?limit=500')).items;
  const trackByTitle = async (title: string) => (await allTracks()).find((t) => t.title === title);
  const albumByTitle = async (title: string) => (await get<Paginated<Album>>('/api/albums?limit=500')).items.find((a) => a.title === title);

  beforeAll(async () => {
    dir = await tempDir('scan');
    music = path.join(dir, 'music');
    await copyDemoLibrary(music);

    // Compilation sans album artist : trois artistes principaux différents dans le même dossier.
    const comp = path.join(music, 'Compilations', 'Été 2025');
    await makeTone(path.join(comp, '01 Soleil.mp3'), { freq: 300, tags: { title: 'Soleil', artist: 'Mira Sol', album: 'Été 2025', track: 1 } });
    await makeTone(path.join(comp, '02 Nuit.mp3'), {
      freq: 310,
      tags: { title: 'Nuit blanche', artist: 'Kilo Motel feat. Nova Lasalle', album: 'Été 2025', track: 2 },
    });
    await makeTone(path.join(comp, '03 Vague.mp3'), { freq: 320, tags: { title: 'Vague', artist: 'Lumen Drive', album: 'Été 2025', track: 3 } });
    // Compilation par tag.
    await makeTone(path.join(music, 'Divers', 'Hits', '01 Hit.mp3'), {
      freq: 330,
      tags: { title: 'Hit', artist: 'The Paper Comets', album_artist: 'The Paper Comets', album: 'Hits Synthétiques', compilation: 1 },
    });
    // Sans aucun tag : tout vient de l'arborescence.
    await makeTone(path.join(music, 'Inconnus', 'Sans Album', '03 - Mystère.mp3'), { freq: 340, noTags: true });
    await makeTone(path.join(music, 'bruit.mp3'), { freq: 350, noTags: true });
    // Pochette de dossier seulement (folder.png), pas d'image embarquée.
    await makeTone(path.join(music, 'Folder Art', 'Pochette dossier', '01 Carré.mp3'), {
      freq: 360,
      tags: { title: 'Carré', artist: 'Folder Art', album: 'Pochette dossier', track: 1 },
    });
    await makeCover(path.join(music, 'Folder Art', 'Pochette dossier', 'folder.png'), [200, 30, 40], [20, 40, 200]);
    // FLAC sans pochette, OGG.
    await makeTone(path.join(music, 'Sans Pochette', 'Album nu', '01 Nu.flac'), {
      format: 'flac',
      freq: 370,
      tags: { title: 'Nu', artist: 'Sans Pochette', album: 'Album nu', TRACKNUMBER: 1, DATE: '2019', GENRE: 'Ambient' },
    });
    await makeTone(path.join(music, 'Formats', 'Ogg', '01 Ogg.ogg'), {
      format: 'ogg',
      freq: 380,
      tags: { title: 'Vorbis', artist: 'Ogg Band', album: 'Formats' },
    });
    // Ignorés : dossiers cachés / système.
    await makeTone(path.join(music, '.cache', 'cache.mp3'), { freq: 390 });
    await makeTone(path.join(music, '@eaDir', 'thumb.mp3'), { freq: 400 });
    await makeTone(path.join(music, '#recycle', 'old.mp3'), { freq: 410 });
    await makeTone(path.join(music, '.eundem-tmp', 'partial.mp3'), { freq: 420 });

    server = await createTestServer(testConfig(dir));
    zoneId = await addZoneAndScan(server, music);
  }, 240_000);

  afterAll(async () => {
    await server?.close();
    await removeDir(dir);
  });

  it('indexe la bibliothèque de démo (albums, pochettes, couleurs, paroles)', async () => {
    const status = server.lib.scanner.getStatus();
    expect(status.running).toBe(false);
    expect(status.errors).toBe(0);
    const stats = server.lib.stats();
    expect(stats.tracks).toBe(36);
    expect(stats.albums).toBe(13);
    // Progression limitée (changements de phase + au plus 4 par seconde), fin signalée, puis library.changed.
    const progress = server.eventsOf('scan.progress');
    expect(progress.length).toBeLessThan(15);
    expect(progress.at(-1)).toMatchObject({ running: false, phase: 'idle', added: 36 });
    expect(server.eventsOf('library.changed')).toEqual([{ reason: 'scan', stats }]);

    const neons = await albumByTitle('Néons de minuit');
    expect(neons).toBeDefined();
    expect(neons!.artist).toBe('Lumen Drive');
    expect(neons!.year).toBe(2024);
    expect(neons!.genre).toBe('Synthwave');
    expect(neons!.trackCount).toBe(5);
    expect(neons!.isCompilation).toBe(false);
    expect(neons!.coverId).toBeTruthy();
    for (const key of ['dominant', 'vibrant', 'muted', 'dark', 'light'] as const) expect(neons!.colors?.[key]).toMatch(HEX);

    const detail = await get<AlbumDetail>(`/api/albums/${neons!.id}`);
    expect(detail.tracks.map((t) => t.trackNo)).toEqual([1, 2, 3, 4, 5]);
    expect(detail.tracks[0]!.title).toBe('Périphérique');
    expect(detail.tracks[0]!.codec).toBe('mp3');
    expect(detail.tracks[0]!.durationMs).toBeGreaterThan(20_000);
    expect(detail.tracks[0]!.bitrate).toBe(128);
    expect(detail.tracks[0]!.zoneId).toBe(zoneId);

    const cartes = await trackByTitle('Cartes postales');
    expect(cartes?.hasLyrics).toBe(true);
    const lyrics = await get<Lyrics>(`/api/tracks/${cartes!.id}/lyrics`);
    expect(lyrics.source).toBe('lrc');
    expect(lyrics.synced).toHaveLength(8);
    expect(lyrics.synced![0]!.text).toBe('On écrit des mots au dos du soleil');
    expect(lyrics.synced![0]!.timeMs).toBe(8000);
    expect((await trackByTitle('Biarritz'))?.hasLyrics).toBe(false);
  });

  it('regroupe les compilations et rattache les morceaux à l’artiste principal', async () => {
    const ete = await albumByTitle('Été 2025');
    expect(ete?.isCompilation).toBe(true);
    expect(ete?.artist).toBe('Artistes multiples');
    expect(ete?.trackCount).toBe(3);
    const hits = await albumByTitle('Hits Synthétiques');
    expect(hits?.isCompilation).toBe(true);
    expect(hits?.artist).toBe('Artistes multiples');

    const nuit = await trackByTitle('Nuit blanche');
    expect(nuit?.artist).toBe('Kilo Motel feat. Nova Lasalle');
    expect(nuit?.artistId).toBe(artistIdFor('Kilo Motel'));
    expect(nuit?.albumArtist).toBe('Artistes multiples');

    const kilo = await get<ArtistDetail>(`/api/artists/${artistIdFor('Kilo Motel')}`);
    expect(kilo.name).toBe('Kilo Motel');
    expect(kilo.albums.map((a) => a.title)).toEqual(['Basse fréquence']);
    expect(kilo.appearsOn.map((a) => a.title)).toContain('Été 2025');
    expect(kilo.topTracks.length).toBeGreaterThan(0);
    expect(kilo.coverId).toBe(kilo.albums[0]!.coverId);
  });

  it('déduit les tags manquants de l’arborescence', async () => {
    const mystere = await trackByTitle('Mystère');
    expect(mystere).toMatchObject({ artist: 'Inconnus', album: 'Sans Album', trackNo: 3, coverId: null, colors: null });
    const bruit = await trackByTitle('bruit');
    expect(bruit).toMatchObject({ artist: 'Artiste inconnu', album: 'Album inconnu', albumArtist: 'Artiste inconnu' });
  });

  it('utilise la pochette du dossier, gère FLAC/OGG et l’absence de pochette', async () => {
    const carre = await trackByTitle('Carré');
    expect(carre?.coverId).toBeTruthy();
    expect(carre?.colors?.dominant).toMatch(HEX);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(carre!.colors!.dominant.slice(i, i + 2), 16)) as [number, number, number];
    expect(r).toBeGreaterThan(g + 80);
    expect(r).toBeGreaterThan(b + 80);

    const nu = await trackByTitle('Nu');
    expect(nu).toMatchObject({ codec: 'flac', coverId: null, colors: null, year: 2019, genre: 'Ambient', trackNo: 1 });
    const vorbis = await trackByTitle('Vorbis');
    expect(vorbis?.codec).toBe('vorbis');
  });

  it('ignore les fichiers cachés et les dossiers système', async () => {
    const rows = server.ctx.db.prepare('SELECT rel_path FROM tracks').all() as Array<{ rel_path: string }>;
    expect(rows.some((r) => /(^|\/)(\.cache|@eaDir|#recycle|\.eundem-tmp)\//.test(r.rel_path))).toBe(false);
    expect(rows.every((r) => !r.rel_path.includes('\\'))).toBe(true);
  });

  it('les demandes de scan pendant un scan sont fusionnées puis exécutées', async () => {
    const first = server.lib.scanner.request({});
    expect(first.running).toBe(true);
    const second = server.lib.scanner.request({ zoneId, full: true });
    expect(second.running).toBe(true);
    await server.lib.scanner.whenIdle();
    // Le scan fusionné (complet) a relu tous les fichiers sans rien ajouter ni supprimer.
    expect(server.lib.scanner.getStatus()).toMatchObject({ running: false, added: 0, removed: 0, updated: 36, errors: 0 });
  });

  it('scan incrémental : rien ne bouge si les fichiers sont inchangés', async () => {
    const before = server.eventsOf('library.changed').length;
    await rescan(server);
    const st = server.lib.scanner.getStatus();
    expect(st).toMatchObject({ added: 0, updated: 0, removed: 0, relinked: 0, errors: 0, running: false });
    expect(server.eventsOf('library.changed').length).toBe(before);
    const progress = server.eventsOf('scan.progress');
    expect(progress.at(-1)?.running).toBe(false);
  });

  it('fichier modifié → relu, même identifiant', async () => {
    const before = await trackByTitle('Mystère');
    await makeTone(path.join(music, 'Inconnus', 'Sans Album', '03 - Mystère.mp3'), {
      freq: 341,
      seconds: 3,
      tags: { title: 'Mystère résolu', artist: 'Inconnus', album: 'Sans Album', track: 3 },
    });
    await rescan(server);
    expect(server.lib.scanner.getStatus().updated).toBe(1);
    const after = await trackByTitle('Mystère résolu');
    expect(after?.id).toBe(before!.id);
    expect(after?.durationMs).toBeGreaterThan(2500);
    expect(server.eventsOf('library.changed').at(-1)?.reason).toBe('scan');
  });

  it('relink après renommage/déplacement : même id, favoris et playlists conservés', async () => {
    const admin = await server.app.inject({ method: 'POST', url: '/api/setup', payload: { profile: { name: 'Léa' }, pin: null } });
    const profileId = (admin.json() as { profile: { id: string } }).profile.id;
    const headers = { 'x-eundem-profile': profileId };
    const vague = (await trackByTitle('Vague'))!;
    expect((await server.app.inject({ method: 'PUT', url: `/api/favorites/${vague.id}`, headers })).statusCode).toBe(200);
    const pl = await server.app.inject({ method: 'POST', url: '/api/playlists', headers, payload: { name: 'Été', trackIds: [vague.id] } });
    const playlistId = (pl.json() as { id: string }).id;

    await mkdir(path.join(music, 'Rangement'), { recursive: true });
    await rename(path.join(music, 'Compilations', 'Été 2025', '03 Vague.mp3'), path.join(music, 'Rangement', 'Vague (remaster).mp3'));
    await rescan(server);
    const st = server.lib.scanner.getStatus();
    expect(st.relinked).toBe(1);
    expect(st.removed).toBe(0);
    const moved = await get<Track>(`/api/tracks/${vague.id}`, headers);
    expect(moved.favorite).toBe(true);
    const row = server.ctx.db.prepare('SELECT rel_path FROM tracks WHERE id = ?').get(vague.id) as { rel_path: string };
    expect(row.rel_path).toBe('Rangement/Vague (remaster).mp3');
    const detail = await get<{ entries: Array<{ track: Track }> }>(`/api/playlists/${playlistId}`, headers);
    expect(detail.entries.map((e) => e.track.id)).toEqual([vague.id]);
    // Le dossier de compilation n'a plus que deux artistes : toujours une compilation.
    expect((await albumByTitle('Été 2025'))?.trackCount).toBe(2);
  });

  it('suppression : piste retirée, événement tracks.removed, orphelins nettoyés', async () => {
    const bruit = (await trackByTitle('bruit'))!;
    await rm(path.join(music, 'bruit.mp3'));
    await rescan(server);
    expect(server.lib.scanner.getStatus().removed).toBe(1);
    expect(server.eventsOf('tracks.removed').at(-1)?.trackIds).toEqual([bruit.id]);
    expect((await server.app.inject({ method: 'GET', url: `/api/tracks/${bruit.id}` })).statusCode).toBe(404);
    expect(await albumByTitle('Album inconnu')).toBeUndefined();
    expect((await server.app.inject({ method: 'GET', url: `/api/artists/${artistIdFor('Artiste inconnu')}` })).statusCode).toBe(404);
  });

  it('détecte un .lrc ajouté sans que le fichier audio change', async () => {
    await writeFile(path.join(music, 'Sans Pochette', 'Album nu', '01 NU.lrc'), '[ti:Nu]\n[00:01.00]Premier\n[00:01.50]Second\n');
    await rescan(server);
    const nu = (await trackByTitle('Nu'))!;
    expect(nu.hasLyrics).toBe(true);
    const lyrics = await get<Lyrics>(`/api/tracks/${nu.id}/lyrics`);
    expect(lyrics.synced?.map((l) => l.text)).toEqual(['Premier', 'Second']);
  });

  it('l’index FTS reste cohérent avec la table des pistes', () => {
    expect(() => server.ctx.db.exec("INSERT INTO tracks_fts(tracks_fts, rank) VALUES ('integrity-check', 1)")).not.toThrow();
    const orphans = server.ctx.db
      .prepare('SELECT COUNT(*) AS n FROM albums a WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = a.id)')
      .get() as { n: number };
    expect(orphans.n).toBe(0);
    const counts = server.ctx.db
      .prepare('SELECT COUNT(*) AS n FROM albums a WHERE a.track_count <> (SELECT COUNT(*) FROM tracks t WHERE t.album_id = a.id)')
      .get() as { n: number };
    expect(counts.n).toBe(0);
  });

  it('zone démontée (dossier vide ou absent) : ses morceaux sont conservés', async () => {
    const other = path.join(dir, 'nas');
    await makeTone(path.join(other, 'Artiste NAS', 'Album NAS', '01 Distant.mp3'), {
      freq: 500,
      tags: { title: 'Distant', artist: 'Artiste NAS', album: 'Album NAS' },
    });
    const nasId = await addZoneAndScan(server, other, 'NAS');
    expect((await trackByTitle('Distant'))?.zoneId).toBe(nasId);

    await rm(path.join(other, 'Artiste NAS'), { recursive: true });
    await rescan(server);
    expect(await trackByTitle('Distant')).toBeDefined();
    let zone = (await get<Zone[]>('/api/zones')).find((z) => z.id === nasId)!;
    expect(zone.lastScanError).toMatch(/vide/);
    expect(zone.trackCount).toBe(1);

    await rm(other, { recursive: true });
    await rescan(server);
    expect(await trackByTitle('Distant')).toBeDefined();
    zone = (await get<Zone[]>('/api/zones')).find((z) => z.id === nasId)!;
    expect(zone.status).toBe('missing');
    expect(zone.lastScanError).toMatch(/introuvable/i);
  });
});
