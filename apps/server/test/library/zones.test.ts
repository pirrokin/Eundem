import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowseResult, ServerInfo, Zone } from '@eundem/shared';
import { createTestServer, HAS_FFMPEG, makeTone, removeDir, setupAdmin, tempDir, testConfig, type TestServer } from './helpers.js';

describe.skipIf(!HAS_FFMPEG)('zones de stockage et explorateur', () => {
  let dir: string;
  let server: TestServer;
  let admin: { profileId: string; token: string };
  let h: Record<string, string>;

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers = h) =>
    server.app.inject({ method, url, payload: payload as Record<string, unknown> | undefined, headers });

  beforeAll(async () => {
    dir = await tempDir('zones');
    await makeTone(path.join(dir, 'a', 'Artiste A', 'Album A', '01 Un.mp3'), { freq: 700, tags: { title: 'Un', artist: 'Artiste A', album: 'Album A' } });
    await makeTone(path.join(dir, 'a', 'Artiste A', 'Album A', '02 Deux.mp3'), { freq: 710, tags: { title: 'Deux', artist: 'Artiste A', album: 'Album A' } });
    await makeTone(path.join(dir, 'c', 'Artiste C', 'Album C', '01 Trois.mp3'), { freq: 720, tags: { title: 'Trois', artist: 'Artiste C', album: 'Album C' } });
    await writeFile(path.join(dir, 'fichier.txt'), 'x');
    server = await createTestServer(testConfig(dir, { browseRoots: [path.join(dir, 'a'), path.join(dir, 'c')] }));
    admin = await setupAdmin(server, null);
    h = { 'x-eundem-admin': admin.token };
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await removeDir(dir);
  });

  it('valide les chemins : absolu, existant, dossier, pas d’imbrication', async () => {
    expect((await call('POST', '/api/zones', { name: 'A', path: path.join(dir, 'a') }, {})).statusCode).toBe(401);
    const cases: Array<[unknown, number, RegExp]> = [
      [{ name: 'X', path: 'relatif/musique' }, 400, /absolu/],
      [{ name: 'X', path: path.join(dir, 'nexistepas') }, 400, /existe pas/],
      [{ name: 'X', path: path.join(dir, 'fichier.txt') }, 400, /pas un dossier/],
      [{ name: 'X', path: path.parse(dir).root }, 400, /racine/],
      [{ name: '', path: path.join(dir, 'a') }, 400, /vide/],
      [{ path: path.join(dir, 'a') }, 400, /requis/],
    ];
    for (const [payload, status, message] of cases) {
      const res = await call('POST', '/api/zones', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(status);
      expect((res.json() as { error: { message: string } }).error.message).toMatch(message);
    }

    const created = await call('POST', '/api/zones', { name: 'Zone A', path: path.join(dir, 'a') + path.sep, accessHint: '\\\\nas\\musique' });
    expect(created.statusCode, created.body).toBe(200);
    const zoneA = created.json() as Zone;
    expect(zoneA).toMatchObject({ name: 'Zone A', path: path.join(dir, 'a'), enabled: true, isUploadTarget: true, organizeUploads: true });
    expect(['ok', 'scanning']).toContain(zoneA.status);
    await server.lib.scanner.whenIdle();

    for (const p of [path.join(dir, 'a'), path.join(dir, 'a', 'Artiste A'), dir]) {
      const res = await call('POST', '/api/zones', { name: 'Doublon', path: p });
      expect(res.statusCode, p).toBe(409);
    }
    if (process.platform === 'win32') {
      expect((await call('POST', '/api/zones', { name: 'Casse', path: path.join(dir, 'A').toUpperCase() })).statusCode).toBe(409);
    }
  });

  it('liste, modifie, désactive, et n’a qu’une seule zone d’envoi', async () => {
    const zoneC = (await call('POST', '/api/zones', { name: 'Zone C', path: path.join(dir, 'c'), isUploadTarget: true })).json() as Zone;
    await server.lib.scanner.whenIdle();
    let zones = (await call('GET', '/api/zones', undefined, {})).json() as Zone[];
    expect(zones.map((z) => [z.name, z.isUploadTarget, z.trackCount])).toEqual([
      ['Zone A', false, 2],
      ['Zone C', true, 1],
    ]);
    expect(zones[0]!.status).toBe('ok');
    expect(zones[0]!.totalBytes).toBeGreaterThan(0);
    expect(zones[0]!.freeBytes).toBeGreaterThan(0);
    expect(zones[0]!.sizeBytes).toBeGreaterThan(0);
    expect(zones[0]!.lastScanAt).toBeGreaterThan(0);

    const patched = await call('PATCH', `/api/zones/${zoneC.id}`, { name: 'Zone C bis', accessHint: 'smb://nas/c', organizeUploads: false });
    expect(patched.json()).toMatchObject({ name: 'Zone C bis', accessHint: 'smb://nas/c', organizeUploads: false });
    const info = (await call('GET', '/api/info', undefined, {})).json() as ServerInfo;
    expect(info.accessHints).toEqual(['\\\\nas\\musique', 'smb://nas/c']);

    const disabled = (await call('PATCH', `/api/zones/${zoneC.id}`, { enabled: false })).json() as Zone;
    expect(disabled.status).toBe('disabled');
    expect((await call('POST', `/api/zones/${zoneC.id}/scan`, {}, {})).statusCode).toBe(409);
    expect(server.lib.stats().tracks).toBe(3); // désactivée : l'index est conservé
    await call('PATCH', `/api/zones/${zoneC.id}`, { enabled: true });
    await server.lib.scanner.whenIdle();
    const scan = await call('POST', `/api/zones/${zoneC.id}/scan`, { full: true }, {});
    expect(scan.statusCode).toBe(200);
    expect(scan.json()).toMatchObject({ running: true });
    await server.lib.scanner.whenIdle();
    expect((await call('GET', '/api/library/scan', undefined, {})).json()).toMatchObject({ running: false, updated: 1 });
    zones = (await call('GET', '/api/zones', undefined, {})).json() as Zone[];
    expect(zones.find((z) => z.id === zoneC.id)?.status).toBe('ok');
  });

  it('suppression : retire les pistes de l’index sans toucher aux fichiers', async () => {
    const zones = (await call('GET', '/api/zones', undefined, {})).json() as Zone[];
    const zoneA = zones.find((z) => z.name === 'Zone A')!;
    const ids = (server.ctx.db.prepare('SELECT id FROM tracks WHERE zone_id = ?').all(zoneA.id) as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toHaveLength(2);
    expect((await call('DELETE', `/api/zones/${zoneA.id}`, undefined, {})).statusCode).toBe(401);
    expect((await call('DELETE', `/api/zones/${zoneA.id}`)).statusCode).toBe(200);
    expect(server.eventsOf('tracks.removed').at(-1)?.trackIds.sort()).toEqual([...ids].sort());
    expect(server.eventsOf('library.changed').at(-1)).toMatchObject({ reason: 'zones' });
    expect(server.lib.stats()).toMatchObject({ tracks: 1, albums: 1, artists: 1 });
    expect(existsSync(path.join(dir, 'a', 'Artiste A', 'Album A', '01 Un.mp3'))).toBe(true);
    expect((await call('DELETE', `/api/zones/${zoneA.id}`)).statusCode).toBe(404);
  });

  it('explorateur borné aux racines autorisées et aux zones', async () => {
    expect((await call('GET', '/api/fs/browse', undefined, {})).statusCode).toBe(401);
    const roots = (await call('GET', '/api/fs/browse')).json() as BrowseResult;
    expect(roots.path).toBe('');
    expect(roots.entries.map((e) => e.path)).toEqual([path.join(dir, 'a'), path.join(dir, 'c')]);

    const inA = (await call('GET', `/api/fs/browse?path=${encodeURIComponent(path.join(dir, 'a', 'Artiste A'))}`)).json() as BrowseResult;
    expect(inA.parent).toBe(path.join(dir, 'a'));
    expect(inA.entries).toEqual([{ name: 'Album A', path: path.join(dir, 'a', 'Artiste A', 'Album A'), isDir: true }]);
    const album = (await call('GET', `/api/fs/browse?path=${encodeURIComponent(path.join(dir, 'a', 'Artiste A', 'Album A'))}`)).json() as BrowseResult;
    expect(album.entries.map((e) => [e.name, e.isDir])).toEqual([
      ['01 Un.mp3', false],
      ['02 Deux.mp3', false],
    ]);
    const atRoot = (await call('GET', `/api/fs/browse?path=${encodeURIComponent(path.join(dir, 'a'))}`)).json() as BrowseResult;
    expect(atRoot.parent).toBeNull();

    expect((await call('GET', `/api/fs/browse?path=${encodeURIComponent(dir)}`)).statusCode).toBe(403);
    expect((await call('GET', `/api/fs/browse?path=${encodeURIComponent(path.join(dir, 'a', '..', '..'))}`)).statusCode).toBe(403);
    expect((await call('GET', '/api/fs/browse?path=relatif')).statusCode).toBe(400);
    expect((await call('GET', `/api/fs/browse?path=${encodeURIComponent(path.join(dir, 'a', 'nope'))}`)).statusCode).toBe(404);
  });

  it('zones initiales de la configuration, même absentes au démarrage', async () => {
    const boot = await tempDir('boot');
    const present = path.join(boot, 'present');
    await makeTone(path.join(present, 'X', 'Y', '01 Z.mp3'), { freq: 730, tags: { title: 'Z', artist: 'X', album: 'Y' } });
    const s2 = await createTestServer(
      testConfig(boot, {
        bootstrapZones: [
          { name: 'Présente', path: present, accessHint: '\\\\192.168.1.67\\kinam\\Musique' },
          { name: 'Absente', path: path.join(boot, 'absente'), accessHint: null },
        ],
      }),
    );
    try {
      await s2.ctx.library.start();
      await s2.lib.scanner.whenIdle();
      const zones = await s2.lib.zones.list();
      expect(zones.map((z) => [z.name, z.status, z.isUploadTarget])).toEqual([
        ['Présente', 'ok', true],
        ['Absente', 'missing', false],
      ]);
      expect(zones[1]!.lastScanError).toMatch(/introuvable/i);
      expect(s2.lib.stats().tracks).toBe(1);
      await mkdir(path.join(boot, 'absente'));
      await s2.ctx.library.stop();
    } finally {
      await s2.close();
      await removeDir(boot);
    }
  });
});
