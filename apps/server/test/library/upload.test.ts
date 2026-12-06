import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Track, UploadResult } from '@eundem/shared';
import {
  createTestServer,
  HAS_FFMPEG,
  makeCover,
  makeTone,
  multipartPayload,
  removeDir,
  setupAdmin,
  tempDir,
  testConfig,
  type FormPart,
  type TestServer,
} from './helpers.js';

describe.skipIf(!HAS_FFMPEG)('envois', () => {
  let dir: string;
  let zoneDir: string;
  let otherDir: string;
  let fixtures: string;
  let server: TestServer;
  let admin: { profileId: string; token: string };
  let otherZoneId: string;
  const files: Record<string, Buffer> = {};

  const upload = async (parts: FormPart[], headers: Record<string, string> = {}) => {
    const { payload, headers: h } = multipartPayload(parts);
    return server.app.inject({ method: 'POST', url: '/api/upload', payload, headers: { ...h, ...headers } });
  };
  const fileParts = (...names: string[]): FormPart[] => names.map((n) => ({ name: 'file', filename: n, data: files[n]!, type: 'audio/mpeg' }));

  beforeAll(async () => {
    dir = await tempDir('upload');
    zoneDir = path.join(dir, 'zone');
    otherDir = path.join(dir, 'autre');
    fixtures = path.join(dir, 'fixtures');
    const cover = await makeCover(path.join(fixtures, 'cover.jpg'), [30, 160, 90]);
    const make = async (name: string, opts: Parameters<typeof makeTone>[1]) => {
      files[name] = await readFile(await makeTone(path.join(fixtures, name), opts));
    };
    await make('premier.mp3', { freq: 600, cover, tags: { title: 'Premier: essai?', artist: 'Artiste Test feat. Invité', album: 'Album/Test', track: 1 } });
    await make('second.mp3', { freq: 610, tags: { title: 'Second', artist: 'Artiste Test', album: 'Album/Test', track: 2 } });
    // Même titre, même dossier de destination (artiste de l'album), mais un autre artiste : ce n'est pas un doublon.
    await make('homonyme.mp3', { freq: 620, tags: { title: 'Premier: essai?', artist: 'Autre Voix', album_artist: 'Artiste Test', album: 'Album/Test', track: 1 } });
    // Autre fichier (autre encodage) du même morceau du même artiste, titre écrit un peu différemment.
    await make('redite.mp3', { freq: 650, tags: { title: 'premier essai', artist: 'ARTISTE TEST', album: 'Single', track: 1 } });
    // Même titre, même artiste, mais nettement plus long : une autre version, pas un doublon.
    await make('longue.mp3', { freq: 660, seconds: 30, tags: { title: 'Premier: essai?', artist: 'Artiste Test', album: 'Concert', track: 1 } });
    await make('libre.mp3', { freq: 630, noTags: true });
    await make('gros.wav', { format: 'wav', freq: 640, seconds: 15 });
    files['notes.txt'] = Buffer.from('pas de la musique');
    files['faux.mp3'] = Buffer.from('ceci nest pas un mp3 '.repeat(200));

    await import('node:fs/promises').then((fs) => Promise.all([fs.mkdir(zoneDir, { recursive: true }), fs.mkdir(otherDir, { recursive: true })]));
    server = await createTestServer(testConfig(dir));
    admin = await setupAdmin(server, null);
    await server.lib.zones.create({ name: 'Musique', path: zoneDir, isUploadTarget: true });
    otherZoneId = (await server.lib.zones.create({ name: 'Brut', path: otherDir, organizeUploads: false, isUploadTarget: false })).id;
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await removeDir(dir);
  });

  it('range, indexe, et refuse ce qui n’est pas de l’audio lisible', async () => {
    const res = await upload(fileParts('premier.mp3', 'notes.txt', 'faux.mp3', 'second.mp3'));
    expect(res.statusCode, res.body).toBe(200);
    const results = (res.json() as { results: UploadResult[] }).results;
    expect(results.map((r) => [r.fileName, r.status])).toEqual([
      ['premier.mp3', 'added'],
      ['notes.txt', 'rejected'],
      ['faux.mp3', 'rejected'],
      ['second.mp3', 'added'],
    ]);
    expect(results[1]!.message).toMatch(/audio/);
    const organized = path.join(zoneDir, 'Artiste Test', 'Album-Test', '01 Premier - essai.mp3');
    expect(existsSync(organized)).toBe(true);
    expect(existsSync(path.join(zoneDir, 'Artiste Test', 'Album-Test', '02 Second.mp3'))).toBe(true);
    expect(await readdir(path.join(zoneDir, '.eundem-tmp'))).toEqual([]);

    const track = (await server.app.inject({ method: 'GET', url: `/api/tracks/${results[0]!.trackId}` })).json() as Track;
    expect(track).toMatchObject({ title: 'Premier: essai?', artist: 'Artiste Test feat. Invité', album: 'Album/Test', trackNo: 1 });
    expect(track.coverId).toBeTruthy();
    expect(track.colors?.dominant).toMatch(/^#/);
    expect(server.eventsOf('library.changed').at(-1)).toMatchObject({ reason: 'upload' });
    expect(server.eventsOf('library.changed').at(-1)?.stats.tracks).toBe(2);
    // Le flux du fichier envoyé est servi immédiatement.
    const stream = await server.app.inject({ method: 'GET', url: `/api/tracks/${track.id}/stream`, headers: { range: 'bytes=0-15' } });
    expect(stream.statusCode).toBe(206);
  });

  it('détecte les doublons et évite d’écraser un fichier existant', async () => {
    const res = await upload(fileParts('premier.mp3', 'homonyme.mp3'));
    const results = (res.json() as { results: UploadResult[] }).results;
    expect(results[0]!.status).toBe('duplicate');
    expect(results[0]!.trackId).toBeTruthy();
    expect(results[0]!.message).toMatch(/déjà/);
    expect(results[1]!.status).toBe('added');
    expect(existsSync(path.join(zoneDir, 'Artiste Test', 'Album-Test', '01 Premier - essai (2).mp3'))).toBe(true);
  });

  it('refuse un autre fichier du même morceau (même titre, même artiste) et supprime le fichier reçu', async () => {
    const before = (await server.app.inject({ method: 'GET', url: '/api/tracks' })).json() as { total: number };
    const res = await upload(fileParts('redite.mp3'));
    const result = (res.json() as { results: UploadResult[] }).results[0]!;
    expect(result.status).toBe('duplicate');
    expect(result.trackId).toBeTruthy();
    expect(result.message).toMatch(/Premier: essai\?.*Artiste Test.*déjà/);
    expect(existsSync(path.join(zoneDir, 'Artiste Test', 'Single'))).toBe(false);
    expect(await readdir(path.join(zoneDir, '.eundem-tmp'))).toEqual([]);
    const after = (await server.app.inject({ method: 'GET', url: '/api/tracks' })).json() as { total: number };
    expect(after.total).toBe(before.total);
  });

  it('accepte le même titre du même artiste quand la durée est nettement différente', async () => {
    const res = await upload(fileParts('longue.mp3'));
    expect((res.json() as { results: UploadResult[] }).results[0]!.status).toBe('added');
    expect(existsSync(path.join(zoneDir, 'Artiste Test', 'Concert', '01 Premier - essai.mp3'))).toBe(true);
  });

  it('zone choisie sans rangement : Envois/AAAA-MM/<nom>', async () => {
    const res = await upload([{ name: 'zoneId', value: otherZoneId }, ...fileParts('libre.mp3')]);
    const [r] = (res.json() as { results: UploadResult[] }).results;
    expect(r!.status).toBe('added');
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    expect(existsSync(path.join(otherDir, 'Envois', month, 'libre.mp3'))).toBe(true);
    const track = (await server.app.inject({ method: 'GET', url: `/api/tracks/${r!.trackId}` })).json() as Track;
    expect(track).toMatchObject({ title: 'libre', artist: 'Artiste inconnu', album: 'Album inconnu', zoneId: otherZoneId });
  });

  it('respecte la taille maximale et uploadsRequireAdmin', async () => {
    const h = { 'x-eundem-admin': admin.token };
    await server.app.inject({ method: 'PATCH', url: '/api/settings', payload: { maxUploadMb: 1 }, headers: h });
    const big = await upload([{ name: 'file', filename: 'gros.wav', data: files['gros.wav']!, type: 'audio/wav' }]);
    const [r] = (big.json() as { results: UploadResult[] }).results;
    expect(r!.status).toBe('rejected');
    expect(r!.message).toMatch(/volumineux/);
    expect(await readdir(path.join(zoneDir, '.eundem-tmp'))).toEqual([]);

    await server.app.inject({ method: 'PATCH', url: '/api/settings', payload: { maxUploadMb: 50, uploadsRequireAdmin: true }, headers: h });
    expect((await upload(fileParts('second.mp3'))).statusCode).toBe(401);
    const ok = await upload([{ name: 'file', filename: 'gros.wav', data: files['gros.wav']!, type: 'audio/wav' }], h);
    expect((ok.json() as { results: UploadResult[] }).results[0]!.status).toBe('added');
    await server.app.inject({ method: 'PATCH', url: '/api/settings', payload: { uploadsRequireAdmin: false }, headers: h });
  });

  it('erreurs de requête : pas multipart, aucun fichier, zone inconnue', async () => {
    const json = await server.app.inject({ method: 'POST', url: '/api/upload', payload: { a: 1 } });
    expect(json.statusCode).toBe(415);
    expect((await upload([{ name: 'zoneId', value: otherZoneId }])).statusCode).toBe(400);
    expect((await upload([{ name: 'zoneId', value: 'inconnue' }, ...fileParts('second.mp3')])).statusCode).toBe(404);
  });

  it('un scan ultérieur ne duplique pas les fichiers envoyés', async () => {
    const before = server.lib.stats().tracks;
    await writeFile(path.join(zoneDir, 'Artiste Test', 'Album-Test', 'cover.jpg'), await readFile(path.join(fixtures, 'cover.jpg')));
    server.lib.scanner.request({ full: true });
    await server.lib.scanner.whenIdle();
    expect(server.lib.stats().tracks).toBe(before);
    expect(server.lib.scanner.getStatus()).toMatchObject({ added: 0, removed: 0, errors: 0 });
  });
});
