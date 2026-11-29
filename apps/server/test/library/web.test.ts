import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerInfo } from '@eundem/shared';
import { createTestServer, removeDir, tempDir, testConfig, type TestServer } from './helpers.js';

describe('interface web et mises à jour', () => {
  let dir: string;
  let server: TestServer;
  const installer = Buffer.alloc(4096, 7);

  beforeAll(async () => {
    dir = await tempDir('web');
    const web = path.join(dir, 'web');
    const updates = path.join(dir, 'updates');
    await mkdir(path.join(web, 'assets'), { recursive: true });
    await mkdir(updates, { recursive: true });
    await writeFile(path.join(web, 'index.html'), '<!doctype html><title>Eundem</title><div id="root"></div>');
    await writeFile(path.join(web, 'assets', 'app-1234.js'), 'console.log("eundem")');
    await writeFile(path.join(web, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await writeFile(
      path.join(updates, 'latest.yml'),
      "version: 0.4.2\nfiles:\n  - url: Eundem-Setup-0.4.2.exe\n    sha512: abc\n    size: 4096\npath: Eundem-Setup-0.4.2.exe\nsha512: abc\nreleaseDate: '2026-11-29T10:00:00.000Z'\n",
    );
    await writeFile(path.join(updates, 'Eundem-Setup-0.4.2.exe'), installer);
    await writeFile(path.join(updates, 'Eundem-Setup-0.4.2.exe.blockmap'), Buffer.from([1, 2, 3]));
    server = await createTestServer(testConfig(dir, { webDir: web, updatesDir: updates }), { web: true });
  });

  afterAll(async () => {
    await server?.close();
    await removeDir(dir);
  });

  const get = (url: string, headers: Record<string, string> = {}) => server.app.inject({ method: 'GET', url, headers });

  it('sert index.html, les fichiers statiques et le repli des routes de l’appli', async () => {
    const root = await get('/');
    expect(root.statusCode).toBe(200);
    expect(root.headers['content-type']).toMatch(/text\/html/);
    expect(root.body).toContain('<div id="root">');

    const asset = await get('/assets/app-1234.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toMatch(/javascript/);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    for (const url of ['/salon', '/albums/abc123', '/reglages/zones?x=1']) {
      const res = await get(url, { accept: 'text/html' });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('<div id="root">');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
    expect((await get('/assets/absent.js')).statusCode).toBe(404);
    expect((await get('/favicon.svg')).statusCode).toBe(200);
  });

  it('les routes /api inconnues restent des erreurs JSON', async () => {
    const res = await get('/api/inconnu', { accept: 'text/html' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'not_found' } });
    expect((await server.app.inject({ method: 'POST', url: '/salon' })).statusCode).toBe(404);
  });

  it('sert les mises à jour avec les bons types et les plages', async () => {
    const yml = await get('/updates/latest.yml');
    expect(yml.statusCode).toBe(200);
    expect(yml.headers['content-type']).toBe('text/yaml; charset=utf-8');
    expect(yml.headers['cache-control']).toBe('no-cache');
    const exe = await get('/updates/Eundem-Setup-0.4.2.exe', { range: 'bytes=0-99' });
    expect(exe.statusCode).toBe(206);
    expect(exe.headers['content-type']).toBe('application/vnd.microsoft.portable-executable');
    expect(exe.rawPayload.length).toBe(100);
    const map = await get('/updates/Eundem-Setup-0.4.2.exe.blockmap');
    expect(map.headers['content-type']).toBe('application/octet-stream');
    expect((await get('/updates/absent.exe')).statusCode).toBe(404);
    expect((await get('/updates/../web/index.html')).statusCode).not.toBe(200);

    const info = (await get('/api/info')).json() as ServerInfo;
    expect(info.desktop).toEqual({ latestVersion: '0.4.2', downloadUrl: '/updates/Eundem-Setup-0.4.2.exe' });
  });

  it('sans interface web : page d’information sur « / »', async () => {
    const other = await tempDir('noweb');
    const s = await createTestServer(testConfig(other), { web: true });
    try {
      const res = await s.app.inject({ method: 'GET', url: '/' });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('Eundem est en marche');
      expect((await s.app.inject({ method: 'GET', url: '/salon' })).statusCode).toBe(404);
    } finally {
      await s.close();
      await removeDir(other);
    }
  });
});
