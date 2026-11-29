/**
 * Intégration : le vrai `createServer` de src/index.ts (modules library ET session, CORS global, multipart, gestionnaire
 * d'erreurs et repli SPA), et non l'instance réduite des autres fichiers de test.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Paginated, Track, UploadResult } from '@eundem/shared';
import { createServer } from '../../src/index.js';
import { getLibrary } from '../../src/library/core.js';
import { HAS_FFMPEG, makeTone, multipartPayload, removeDir, tempDir, testConfig } from './helpers.js';

describe.skipIf(!HAS_FFMPEG)('serveur complet (createServer)', () => {
  let dir: string;
  let server: Awaited<ReturnType<typeof createServer>>;
  let trackId: string;

  beforeAll(async () => {
    dir = await tempDir('integration');
    const web = path.join(dir, 'web');
    await mkdir(path.join(web, 'assets'), { recursive: true });
    await writeFile(path.join(web, 'index.html'), '<!doctype html><title>Eundem</title><div id="root"></div>');
    const music = path.join(dir, 'music');
    await makeTone(path.join(music, 'Groupe', 'Album', '01 Morceau.mp3'), {
      freq: 777,
      tags: { title: 'Morceau', artist: 'Groupe', album: 'Album', track: 1 },
    });
    const config = testConfig(dir, { webDir: web, bootstrapZones: [{ name: 'Musique', path: music, accessHint: null }] });
    await mkdir(config.dataDir, { recursive: true });
    await mkdir(config.updatesDir, { recursive: true });
    server = await createServer(config);
    await server.app.ready();
    await server.ctx.library.start();
    await getLibrary(server.ctx).scanner.whenIdle();
    const res = await server.app.inject({ method: 'GET', url: '/api/tracks' });
    trackId = (res.json() as Paginated<Track>).items[0]!.id;
  }, 120_000);

  afterAll(async () => {
    await server?.ctx.library.stop();
    await server?.app.close();
    server?.ctx.db.close();
    await removeDir(dir);
  });

  it('flux : CORS « * » malgré @fastify/cors (qui renverrait l’origine), plages, HEAD', async () => {
    const origin = 'http://appli.exemple:5173';
    const res = await server.app.inject({ method: 'GET', url: `/api/tracks/${trackId}/stream`, headers: { origin, range: 'bytes=0-99' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(res.rawPayload.length).toBe(100);
    const head = await server.app.inject({ method: 'HEAD', url: `/api/tracks/${trackId}/stream`, headers: { origin } });
    expect(head.statusCode).toBe(200);
    expect(head.headers['access-control-allow-origin']).toBe('*');
  });

  it('API : 404 en JSON (même demandé par un navigateur), erreurs métier traduites, CORS des autres routes', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/inconnu', headers: { accept: 'text/html' } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'not_found' } });
    const missing = await server.app.inject({ method: 'GET', url: '/api/tracks/inconnu' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: { code: 'not_found', message: 'Morceau introuvable.' } });
    // CORS restreint : le dev local est autorisé, une origine inconnue ne reçoit pas d'autorisation…
    const dev = await server.app.inject({ method: 'GET', url: '/api/info', headers: { origin: 'http://localhost:5173' } });
    expect(dev.statusCode).toBe(200);
    expect(dev.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const foreign = await server.app.inject({ method: 'GET', url: '/api/info', headers: { origin: 'http://site-hostile.example' } });
    expect(foreign.statusCode).toBe(200);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    // …et ses écritures sont refusées même sans préflight (garde anti-CSRF).
    const csrf = await server.app.inject({
      method: 'POST',
      url: '/api/playlists',
      headers: { origin: 'http://site-hostile.example', 'content-type': 'application/json' },
      payload: { name: 'Piège' },
    });
    expect(csrf.statusCode).toBe(403);
  });

  it('repli SPA pour les pages de l’appli, et cohabitation avec le module session', async () => {
    const page = await server.app.inject({ method: 'GET', url: '/salon', headers: { accept: 'text/html' } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<div id="root">');
    expect((await server.app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
    expect((await server.app.inject({ method: 'GET', url: '/api/session' })).statusCode).toBe(200);
  });

  it('envoi multipart avec les réglages du vrai serveur (plugin multipart de src/index.ts)', async () => {
    const file = await makeTone(path.join(dir, 'fixtures', 'envoi.mp3'), { freq: 787, tags: { title: 'Envoyé', artist: 'Groupe', album: 'Album', track: 2 } });
    const { payload, headers } = multipartPayload([{ name: 'file', filename: 'envoi.mp3', data: await readFile(file), type: 'audio/mpeg' }]);
    const res = await server.app.inject({ method: 'POST', url: '/api/upload', payload, headers });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { results: UploadResult[] }).results.map((r) => r.status)).toEqual(['added']);
  });
});
