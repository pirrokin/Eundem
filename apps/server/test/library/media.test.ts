import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Paginated, Track } from '@eundem/shared';
import { addZoneAndScan, createTestServer, ensureDemoLibrary, HAS_FFMPEG, removeDir, tempDir, testConfig, type TestServer } from './helpers.js';

describe.skipIf(!HAS_FFMPEG)('flux audio et pochettes', () => {
  let dir: string;
  let music: string;
  let server: TestServer;
  let track: Track;
  let fileBytes: Buffer;

  beforeAll(async () => {
    dir = await tempDir('media');
    music = await ensureDemoLibrary(); // lecture seule
    server = await createTestServer(testConfig(dir));
    await addZoneAndScan(server, music);
    const res = await server.app.inject({ method: 'GET', url: '/api/tracks?q=orbit' });
    track = (res.json() as Paginated<Track>).items.find((t) => t.title === 'Orbit')!;
    fileBytes = await readFile(path.join(music, 'The Paper Comets', 'Satellite Hearts', '03 Orbit.mp3'));
  }, 240_000);

  afterAll(async () => {
    await server?.close();
    await removeDir(dir);
  });

  const stream = (headers: Record<string, string> = {}, method: 'GET' | 'HEAD' = 'GET', id = track.id) =>
    server.app.inject({ method, url: `/api/tracks/${id}/stream`, headers });

  it('sert le fichier complet avec les bons en-têtes', async () => {
    const res = await stream();
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(Number(res.headers['content-length'])).toBe(fileBytes.length);
    expect(res.rawPayload.equals(fileBytes)).toBe(true);
    expect(res.headers.etag).toMatch(/^W\/"/);
  });

  it('répond aux plages (206), aux suffixes et refuse les plages hors fichier (416)', async () => {
    const part = await stream({ range: 'bytes=100-1123' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 100-1123/${fileBytes.length}`);
    expect(Number(part.headers['content-length'])).toBe(1024);
    expect(part.rawPayload.equals(fileBytes.subarray(100, 1124))).toBe(true);

    const open = await stream({ range: `bytes=${fileBytes.length - 10}-` });
    expect(open.statusCode).toBe(206);
    expect(open.rawPayload.equals(fileBytes.subarray(fileBytes.length - 10))).toBe(true);

    const suffix = await stream({ range: 'bytes=-500' });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.rawPayload.length).toBe(500);

    const bad = await stream({ range: `bytes=${fileBytes.length}-` });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers['content-range']).toBe(`bytes */${fileBytes.length}`);

    const multi = await stream({ range: 'bytes=0-1,5-6' });
    expect(multi.statusCode).toBe(200);
  });

  it('HEAD, If-None-Match et If-Range', async () => {
    const head = await stream({}, 'HEAD');
    expect(head.statusCode).toBe(200);
    expect(Number(head.headers['content-length'])).toBe(fileBytes.length);
    expect(head.rawPayload.length).toBe(0);
    const headRange = await stream({ range: 'bytes=0-9' }, 'HEAD');
    expect(headRange.statusCode).toBe(206);
    expect(headRange.headers['content-length']).toBe('10');

    const etag = String(head.headers.etag);
    expect((await stream({ 'if-none-match': etag })).statusCode).toBe(304);
    const stale = await stream({ range: 'bytes=0-9', 'if-range': 'W/"autre"' });
    expect(stale.statusCode).toBe(200);
    const fresh = await stream({ range: 'bytes=0-9', 'if-range': etag });
    expect(fresh.statusCode).toBe(206);
  });

  it('404 pour une piste inconnue ou un identifiant suspect', async () => {
    expect((await stream({}, 'GET', 'inconnu')).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'GET', url: '/api/tracks/..%2F..%2Fetc/stream' })).statusCode).toBe(404);
  });

  it('pochettes : WebP ou JPEG selon Accept, tailles, cache immuable, CORS', async () => {
    const coverId = track.coverId!;
    expect(coverId).toBeTruthy();
    const webp = await server.app.inject({ method: 'GET', url: `/api/covers/${coverId}?size=96`, headers: { accept: 'image/avif,image/webp,*/*' } });
    expect(webp.statusCode).toBe(200);
    expect(webp.headers['content-type']).toBe('image/webp');
    expect(webp.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(webp.headers['access-control-allow-origin']).toBe('*');
    expect(webp.headers.vary).toBe('Accept');
    const meta = await sharp(webp.rawPayload).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 96, height: 96 });

    const jpeg = await server.app.inject({ method: 'GET', url: `/api/covers/${coverId}?size=300`, headers: { accept: '*/*' } });
    expect(jpeg.headers['content-type']).toBe('image/jpeg');
    expect(await sharp(jpeg.rawPayload).metadata()).toMatchObject({ format: 'jpeg', width: 300, height: 300 });

    // Pas d'agrandissement : la pochette de démo fait 600 px.
    const big = await server.app.inject({ method: 'GET', url: `/api/covers/${coverId}?size=1200` });
    expect((await sharp(big.rawPayload).metadata()).width).toBe(600);
    // Taille par défaut, puis cache disque (deuxième appel identique).
    const def1 = await server.app.inject({ method: 'GET', url: `/api/covers/${coverId}` });
    const def2 = await server.app.inject({ method: 'GET', url: `/api/covers/${coverId}` });
    expect(def1.rawPayload.equals(def2.rawPayload)).toBe(true);
    expect((await server.app.inject({ method: 'GET', url: `/api/covers/${coverId}`, headers: { 'if-none-match': String(def1.headers.etag) } })).statusCode).toBe(304);
    const head = await server.app.inject({ method: 'HEAD', url: `/api/covers/${coverId}?size=96`, headers: { accept: 'image/webp' } });
    expect(head.statusCode).toBe(200);
    expect(Number(head.headers['content-length'])).toBe(webp.rawPayload.length);

    expect((await server.app.inject({ method: 'GET', url: '/api/covers/inexistant00000' })).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'GET', url: '/api/covers/..%2F..%2Fsecret' })).statusCode).toBe(404);
  });
});
