import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Lyrics, Paginated, SearchResults, Track } from '@eundem/shared';
import { addZoneAndScan, createTestServer, HAS_FFMPEG, makeTone, removeDir, tempDir, testConfig, type TestServer } from './helpers.js';

describe.skipIf(!HAS_FFMPEG)('paroles embarquées et .lrc', () => {
  let dir: string;
  let server: TestServer;
  let tracks: Track[];

  beforeAll(async () => {
    dir = await tempDir('lyrics');
    const music = path.join(dir, 'music');
    // USLT (non synchronisées) dans un MP3.
    await makeTone(path.join(music, 'A', 'B', '01 Uslt.mp3'), {
      freq: 800,
      tags: { title: 'Uslt', artist: 'A', album: 'B', lyrics: 'Première ligne\nDeuxième ligne' },
    });
    // LYRICS au format LRC dans un FLAC : synchronisées.
    await makeTone(path.join(music, 'A', 'B', '02 Flac.flac'), {
      format: 'flac',
      freq: 810,
      tags: { title: 'Flac', artist: 'A', album: 'B', LYRICS: '[00:01.00]Ligne A\n[00:02.50]Ligne B' },
    });
    // Le .lrc (nom en casse différente, encodage Windows-1252) l'emporte sur les paroles embarquées.
    await makeTone(path.join(music, 'A', 'B', '03 Les Deux.mp3'), {
      freq: 820,
      tags: { title: 'Les deux', artist: 'A', album: 'B', lyrics: 'embarquées' },
    });
    await writeFile(path.join(music, 'A', 'B', '03 les deux.LRC'), Buffer.from('[00:03.00]Fichier séparé\n', 'latin1'));
    await makeTone(path.join(music, 'A', 'B', '04 Rien.mp3'), { freq: 830, tags: { title: 'Rien', artist: 'A', album: 'B' } });
    server = await createTestServer(testConfig(dir));
    await addZoneAndScan(server, music);
    tracks = ((await server.app.inject({ method: 'GET', url: '/api/tracks' })).json() as Paginated<Track>).items;
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await removeDir(dir);
  });

  const lyricsOf = async (title: string) => {
    const t = tracks.find((x) => x.title === title)!;
    const res = await server.app.inject({ method: 'GET', url: `/api/tracks/${t.id}/lyrics` });
    expect(res.statusCode).toBe(200);
    return { track: t, lyrics: res.json() as Lyrics };
  };

  it('USLT : paroles brutes', async () => {
    const { track, lyrics } = await lyricsOf('Uslt');
    expect(track.hasLyrics).toBe(true);
    expect(lyrics).toEqual({ trackId: track.id, synced: null, plain: 'Première ligne\nDeuxième ligne', source: 'embedded' });
  });

  it('LYRICS synchronisées (FLAC)', async () => {
    const { lyrics } = await lyricsOf('Flac');
    expect(lyrics.source).toBe('embedded');
    expect(lyrics.synced).toEqual([
      { timeMs: 1000, text: 'Ligne A' },
      { timeMs: 2500, text: 'Ligne B' },
    ]);
  });

  it('.lrc prioritaire, insensible à la casse, encodage Windows-1252 accepté', async () => {
    const { lyrics } = await lyricsOf('Les deux');
    expect(lyrics.source).toBe('lrc');
    expect(lyrics.synced).toEqual([{ timeMs: 3000, text: 'Fichier séparé' }]);
  });

  it('sans paroles', async () => {
    const { track, lyrics } = await lyricsOf('Rien');
    expect(track.hasLyrics).toBe(false);
    expect(lyrics).toEqual({ trackId: track.id, synced: null, plain: null, source: null });
    expect((await server.app.inject({ method: 'GET', url: '/api/tracks/inconnu/lyrics' })).statusCode).toBe(404);
  });

  it('la recherche classe d’abord les correspondances dans le titre', async () => {
    const res = (await server.app.inject({ method: 'GET', url: '/api/search?q=deux' })).json() as SearchResults;
    expect(res.tracks[0]!.title).toBe('Les deux');
  });
});
