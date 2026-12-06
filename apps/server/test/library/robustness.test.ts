/**
 * Robustesse face aux pannes réelles : partage CIFS démonté ou muet, erreurs d'E/S pendant le parcours, envois
 * simultanés, course envoi/scan, envoi interrompu, erreurs de droits, tags ID3v2.3, chemins à espaces multiples.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ArtistDetail, BrowseResult, Paginated, PlaylistDetail, ScanStatus, Track, UploadResult, Zone } from '@eundem/shared';
import { transaction } from '../../src/db/database.js';
import { kvGet, kvSet } from '../../src/db/kv.js';
import { isSameOrInside } from '../../src/library/fsutil.js';
import { artistIdFor, ensureSortKeys, SORT_KEY_VERSION_KEY } from '../../src/library/indexer.js';
import type { ParsedTrack } from '../../src/library/metadata.js';
import { UPLOAD_TMP_DIR } from '../../src/library/upload.js';
import { ZONE_MARKER, ZONE_MARKERS_KEY, ZoneManager } from '../../src/library/zones.js';
import {
  addZoneAndScan,
  copyDemoLibrary,
  createTestServer,
  fsError,
  fsPathOf,
  HAS_FFMPEG,
  makeTone,
  multipartPayload,
  patchFsPromises,
  removeDir,
  setupAdmin,
  tempDir,
  testConfig,
  type FormPart,
  type TestServer,
} from './helpers.js';

/** Fréquences toutes différentes : deux fichiers générés ne sont jamais identiques (pas de doublon ni de relink fortuit). */
let nextFreq = 1000;
const freq = () => (nextFreq += 7);

interface Ctx {
  dir: string;
  server: TestServer;
  admin: { profileId: string; token: string };
}

async function setup(prefix: string): Promise<Ctx> {
  const dir = await tempDir(prefix);
  const server = await createTestServer(testConfig(dir));
  const admin = await setupAdmin(server, null);
  return { dir, server, admin };
}

function helpers(c: () => Ctx) {
  const db = () => c().server.ctx.db;
  const lib = () => c().server.lib;
  return {
    upload(parts: FormPart[], headers: Record<string, string> = {}) {
      const { payload, headers: h } = multipartPayload(parts);
      return c().server.app.inject({ method: 'POST', url: '/api/upload', payload, headers: { ...h, ...headers } });
    },
    filePart(filename: string, data: Buffer): FormPart {
      return { name: 'file', filename, data, type: 'audio/mpeg' };
    },
    async tone(file: string, tags: Record<string, string | number>): Promise<Buffer> {
      return readFile(await makeTone(file, { freq: freq(), tags }));
    },
    trackCount(zoneId: string): number {
      return (db().prepare('SELECT COUNT(*) AS n FROM tracks WHERE zone_id = ?').get(zoneId) as { n: number }).n;
    },
    trackIdOf(zoneId: string, title: string): string {
      const row = db().prepare('SELECT id FROM tracks WHERE zone_id = ? AND title = ?').get(zoneId, title) as { id: string } | undefined;
      if (!row) throw new Error(`Piste « ${title} » absente`);
      return row.id;
    },
    async scanZone(zoneId: string, full = false): Promise<ScanStatus> {
      lib().scanner.request({ zoneId, full });
      await lib().scanner.whenIdle();
      return lib().scanner.getStatus();
    },
    async zoneInfo(zoneId: string): Promise<Zone> {
      const res = await c().server.app.inject({ method: 'GET', url: '/api/zones' });
      return (res.json() as Zone[]).find((z) => z.id === zoneId)!;
    },
    removedIds(): string[] {
      return c().server.eventsOf('tracks.removed').flatMap((e) => e.trackIds);
    },
  };
}

/* ======================================================= partage non monté (témoin) */

describe.skipIf(!HAS_FFMPEG)('zone démontée : témoin .eundem-zone et plafond de suppression', () => {
  let c: Ctx;
  const h = helpers(() => c);
  const adminHeaders = () => ({ 'x-eundem-admin': c.admin.token });

  beforeAll(async () => {
    c = await setup('unmount');
  }, 60_000);
  afterAll(async () => {
    await c?.server.close();
    await removeDir(c?.dir);
  });

  async function nasZone(name: string, titles: string[]): Promise<{ root: string; zoneId: string }> {
    const root = path.join(c.dir, name);
    for (const [i, title] of titles.entries()) {
      await makeTone(path.join(root, 'Artiste NAS', 'Album NAS', `0${i + 1} ${title}.mp3`), {
        freq: freq(),
        tags: { title, artist: 'Artiste NAS', album: 'Album NAS', track: i + 1 },
      });
    }
    return { root, zoneId: await addZoneAndScan(c.server, root, name) };
  }

  it('point de montage vide : zone « missing », envoi refusé (503), aucun nettoyage — même avec un fichier resté', async () => {
    const { root, zoneId } = await nasZone('nas1', ['Un', 'Deux', 'Trois']);
    const zones = c.server.lib.zones;
    const zone = zones.require(zoneId);
    const marker = JSON.parse(await readFile(path.join(root, ZONE_MARKER), 'utf8')) as { token: string; zoneId: string };
    expect(marker.zoneId).toBe(zoneId);
    expect(kvGet<Record<string, string>>(c.server.ctx.db, ZONE_MARKERS_KEY)?.[zoneId]).toBe(marker.token);
    expect(await zones.checkAvailable(zone)).toMatchObject({ ok: true, verified: true });

    // Le partage n'est plus monté : le point de montage local, vide, réapparaît (le témoin est resté sur le NAS).
    await rename(root, `${root}-nas`);
    await mkdir(root);
    expect(await zones.checkAvailable(zone)).toMatchObject({ ok: false, status: 'missing', error: expect.stringMatching(/Témoin de zone/) });
    const data = await h.tone(path.join(c.dir, 'fixtures', 'envoi1.mp3'), { title: 'Envoi', artist: 'Quelqu’un', album: 'Envois' });
    const refused = await h.upload([{ name: 'zoneId', value: zoneId }, h.filePart('envoi1.mp3', data)]);
    expect(refused.statusCode).toBe(503);
    expect((refused.json() as { error: { message: string } }).error.message).toMatch(/indisponible/);
    expect(await readdir(root)).toEqual([]); // rien n'a été écrit dans le point de montage (pas même .eundem-tmp)

    let st = await h.scanZone(zoneId);
    expect(st.removed).toBe(0);
    expect(h.trackCount(zoneId)).toBe(3);
    let info = await h.zoneInfo(zoneId);
    expect(info.status).toBe('missing');
    expect(info.lastScanError).toMatch(/Témoin de zone/);

    // Un fichier audio resté dans le point de montage ne neutralise plus le garde-fou.
    await makeTone(path.join(root, 'Artiste inconnu', 'Album inconnu', 'reste.mp3'), { freq: freq() });
    expect(await zones.checkAvailable(zone)).toMatchObject({ ok: false, status: 'missing' });
    expect((await h.upload([{ name: 'zoneId', value: zoneId }, h.filePart('envoi1.mp3', data)])).statusCode).toBe(503);
    st = await h.scanZone(zoneId);
    expect(st.removed).toBe(0);
    expect(h.trackCount(zoneId)).toBe(3);

    // Retour du partage : la zone redevient normale, sans rien avoir perdu.
    await rm(root, { recursive: true, force: true });
    await rename(`${root}-nas`, root);
    expect(await zones.checkAvailable(zone)).toMatchObject({ ok: true, verified: true });
    st = await h.scanZone(zoneId);
    expect(st).toMatchObject({ removed: 0, added: 0 });
    info = await h.zoneInfo(zoneId);
    expect(info).toMatchObject({ status: 'ok', lastScanError: null, trackCount: 3 });
    const accepted = await h.upload([{ name: 'zoneId', value: zoneId }, h.filePart('envoi1.mp3', data)]);
    expect((accepted.json() as { results: UploadResult[] }).results[0]!.status).toBe('added');
  });

  it('zone indexée avant les témoins : envois refusés tant qu’elle n’est pas vérifiée, témoin posé au premier scan cohérent', async () => {
    const { root, zoneId } = await nasZone('nas2', ['Quatre', 'Cinq']);
    await rm(path.join(root, ZONE_MARKER));
    const tokens = kvGet<Record<string, string>>(c.server.ctx.db, ZONE_MARKERS_KEY)!;
    delete tokens[zoneId];
    kvSet(c.server.ctx.db, ZONE_MARKERS_KEY, tokens);

    const zone = c.server.lib.zones.require(zoneId);
    expect(await c.server.lib.zones.checkAvailable(zone)).toMatchObject({ ok: true, verified: false });
    const data = await h.tone(path.join(c.dir, 'fixtures', 'envoi2.mp3'), { title: 'Envoi 2', artist: 'Quelqu’un', album: 'Envois' });
    const refused = await h.upload([{ name: 'zoneId', value: zoneId }, h.filePart('envoi2.mp3', data)]);
    expect(refused.statusCode).toBe(503);
    expect((refused.json() as { error: { message: string } }).error.message).toMatch(/vérifiée/);

    // Sans témoin, un dossier vide reste un montage absent (repli).
    await rename(root, `${root}-nas`);
    await mkdir(root);
    expect(await c.server.lib.zones.checkAvailable(zone)).toMatchObject({ ok: false, status: 'missing', error: expect.stringMatching(/vide/) });
    await rm(root, { recursive: true, force: true });
    await rename(`${root}-nas`, root);

    const st = await h.scanZone(zoneId);
    expect(st.removed).toBe(0);
    expect(existsSync(path.join(root, ZONE_MARKER))).toBe(true);
    expect(await c.server.lib.zones.checkAvailable(zone)).toMatchObject({ ok: true, verified: true });
    const accepted = await h.upload([{ name: 'zoneId', value: zoneId }, h.filePart('envoi2.mp3', data)]);
    expect((accepted.json() as { results: UploadResult[] }).results[0]!.status).toBe('added');
  });

  it('témoin d’un autre dossier (resté dans le point de montage) → « missing » ; réenregistrer le chemin revalide', async () => {
    const { root, zoneId } = await nasZone('nas3', ['Six']);
    await writeFile(path.join(root, ZONE_MARKER), JSON.stringify({ app: 'eundem', zoneId, token: 'jeton-perime' }));
    const zone = c.server.lib.zones.require(zoneId);
    expect(await c.server.lib.zones.checkAvailable(zone)).toMatchObject({
      ok: false,
      status: 'missing',
      error: expect.stringMatching(/ne correspond pas/),
    });
    expect((await h.scanZone(zoneId)).removed).toBe(0);

    const res = await c.server.app.inject({ method: 'PATCH', url: `/api/zones/${zoneId}`, payload: { path: root }, headers: adminHeaders() });
    expect(res.statusCode, res.body).toBe(200);
    await c.server.lib.scanner.whenIdle();
    expect(await c.server.lib.zones.checkAvailable(zone)).toMatchObject({ ok: true, verified: true });
    expect((await h.zoneInfo(zoneId)).lastScanError).toBeNull();
  });

  it('plafond : un scan automatique ne supprime pas plus de la moitié d’une zone ; un scan demandé explicitement confirme', async () => {
    const root = await copyDemoLibrary(path.join(c.dir, 'demo'));
    const zoneId = await addZoneAndScan(c.server, root, 'Démo');
    expect(h.trackCount(zoneId)).toBe(27);
    const mp3 = (await readdir(root, { recursive: true }))
      .filter((p) => p.endsWith('.mp3'))
      .sort()
      .slice(0, 22);
    for (const rel of mp3) await rm(path.join(root, rel));

    const auto = await h.scanZone(zoneId);
    expect(auto.removed).toBe(0);
    expect(h.trackCount(zoneId)).toBe(27);
    expect((await h.zoneInfo(zoneId)).lastScanError).toMatch(/22 morceaux sur 27/);

    const explicit = await c.server.app.inject({ method: 'POST', url: `/api/zones/${zoneId}/scan`, payload: {} });
    expect(explicit.statusCode).toBe(200);
    await c.server.lib.scanner.whenIdle();
    expect(c.server.lib.scanner.getStatus().removed).toBe(22);
    expect(h.trackCount(zoneId)).toBe(5);
    expect((await h.zoneInfo(zoneId)).lastScanError).toBeNull();

    // Tout supprimé (le témoin, lui, est toujours là) : même règle, confirmée par un scan explicite.
    for (const rel of (await readdir(root, { recursive: true })).filter((p) => p.endsWith('.mp3'))) await rm(path.join(root, rel));
    expect((await h.scanZone(zoneId)).removed).toBe(0);
    expect(h.trackCount(zoneId)).toBe(5);
    expect((await h.zoneInfo(zoneId)).lastScanError).toMatch(/plus aucun morceau/);
    await c.server.app.inject({ method: 'POST', url: `/api/zones/${zoneId}/scan`, payload: {} });
    await c.server.lib.scanner.whenIdle();
    expect(h.trackCount(zoneId)).toBe(0);
  });
});

/* =========================================================== parcours et envois */

describe.skipIf(!HAS_FFMPEG)('parcours : erreurs d’E/S, fichiers illisibles, course avec un envoi', () => {
  let c: Ctx;
  const h = helpers(() => c);

  beforeAll(async () => {
    c = await setup('io');
  }, 60_000);
  afterAll(async () => {
    await c?.server.close();
    await removeDir(c?.dir);
  });

  it('EIO sur un fichier pendant le parcours : la piste est conservée avec ses favoris et playlists', async () => {
    const root = path.join(c.dir, 'eio');
    await h.tone(path.join(root, 'Groupe', 'Disque', '01 Fragile.mp3'), { title: 'Fragile', artist: 'Groupe', album: 'Disque', track: 1 });
    await h.tone(path.join(root, 'Groupe', 'Disque', '02 Solide.mp3'), { title: 'Solide', artist: 'Groupe', album: 'Disque', track: 2 });
    const zoneId = await addZoneAndScan(c.server, root, 'EIO');
    const id = h.trackIdOf(zoneId, 'Fragile');
    const profile = { 'x-eundem-profile': c.admin.profileId };
    expect((await c.server.app.inject({ method: 'PUT', url: `/api/favorites/${id}`, headers: profile })).statusCode).toBe(200);
    const pl = await c.server.app.inject({ method: 'POST', url: '/api/playlists', headers: profile, payload: { name: 'Fragile', trackIds: [id] } });
    const playlistId = (pl.json() as { id: string }).id;

    const restore = patchFsPromises('stat', (original) =>
      (async (p: unknown, ...rest: unknown[]) => {
        if (fsPathOf(p).endsWith('01 Fragile.mp3')) throw fsError('EIO', 'stat', fsPathOf(p));
        return (original as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      }) as unknown as typeof original,
    );
    let st: ScanStatus;
    try {
      st = await h.scanZone(zoneId);
    } finally {
      restore();
    }
    expect(st.removed).toBe(0);
    expect(h.removedIds()).not.toContain(id);

    // Le NAS répond de nouveau : rien n'a été perdu.
    expect((await h.scanZone(zoneId)).removed).toBe(0);
    const track = (await c.server.app.inject({ method: 'GET', url: `/api/tracks/${id}`, headers: profile })).json() as Track;
    expect(track.favorite).toBe(true);
    const detail = (await c.server.app.inject({ method: 'GET', url: `/api/playlists/${playlistId}`, headers: profile })).json() as PlaylistDetail;
    expect(detail.entries.map((e) => e.track.id)).toEqual([id]);
  });

  it('fichier indexé modifié puis illisible : signalé une fois, pas relu à chaque scan (sauf scan complet)', async () => {
    const root = path.join(c.dir, 'abime');
    const file = path.join(root, 'Groupe', 'Disque', '01 Abîmé.mp3');
    await h.tone(file, { title: 'Abîmé', artist: 'Groupe', album: 'Disque', track: 1 });
    const zoneId = await addZoneAndScan(c.server, root, 'Abîmé');
    await writeFile(file, Buffer.from('ceci nest pas un mp3 '.repeat(300)));

    expect(await h.scanZone(zoneId)).toMatchObject({ errors: 1, updated: 0, removed: 0 });
    expect(await h.scanZone(zoneId)).toMatchObject({ errors: 0, updated: 0, removed: 0 });
    expect(await h.scanZone(zoneId, true)).toMatchObject({ errors: 1, removed: 0 });
    expect(h.trackCount(zoneId)).toBe(1);
  });

  it('un envoi qui se termine pendant le parcours n’est pas supprimé par ce scan', async () => {
    const root = path.join(c.dir, 'course');
    await h.tone(path.join(root, 'Artiste A', 'Album A', '01 Avant.mp3'), { title: 'Avant', artist: 'Artiste A', album: 'Album A', track: 1 });
    const zoneId = await addZoneAndScan(c.server, root, 'Course');
    const data = await h.tone(path.join(c.dir, 'fixtures', 'course.mp3'), { title: 'Pendant', artist: 'Nouvel Artiste', album: 'Course' });

    // Dès que le parcours entre dans un sous-dossier (la racine est déjà lue), un envoi crée un nouveau dossier à la
    // racine : le parcours ne le verra pas, mais la piste est indexée avant la fin du scan.
    let uploaded: UploadResult | null = null;
    let fired = false;
    const restore = patchFsPromises('readdir', (original) =>
      (async (p: unknown, ...rest: unknown[]) => {
        const target = fsPathOf(p);
        if (!fired && target !== root && isSameOrInside(target, root) && !target.includes(UPLOAD_TMP_DIR)) {
          fired = true;
          const res = await h.upload([{ name: 'zoneId', value: zoneId }, h.filePart('course.mp3', data)]);
          uploaded = (res.json() as { results: UploadResult[] }).results[0]!;
        }
        return (original as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      }) as unknown as typeof original,
    );
    let st: ScanStatus;
    try {
      st = await h.scanZone(zoneId);
    } finally {
      restore();
    }
    expect(fired).toBe(true);
    const result = uploaded as UploadResult | null;
    expect(result?.status).toBe('added');
    expect(existsSync(path.join(root, 'Nouvel Artiste', 'Course', 'Pendant.mp3'))).toBe(true);
    expect(st.removed).toBe(0);
    expect(h.removedIds()).not.toContain(result!.trackId);
    expect((await c.server.app.inject({ method: 'GET', url: `/api/tracks/${result!.trackId}` })).statusCode).toBe(200);
    // Le scan suivant voit le fichier : même piste, rien d'ajouté ni de supprimé.
    expect(await h.scanZone(zoneId)).toMatchObject({ added: 0, removed: 0 });
    expect(h.trackIdOf(zoneId, 'Pendant')).toBe(result!.trackId);
  });
});

describe.skipIf(!HAS_FFMPEG)('envois : simultanés, interrompus, refusés par le partage', () => {
  let c: Ctx;
  const h = helpers(() => c);
  let zoneDir: string;
  let zoneId: string;

  beforeAll(async () => {
    c = await setup('uploads');
    zoneDir = path.join(c.dir, 'zone');
    await mkdir(zoneDir, { recursive: true });
    zoneId = (await c.server.lib.zones.create({ name: 'Envois', path: zoneDir })).id;
  }, 60_000);
  afterAll(async () => {
    await c?.server.close();
    await removeDir(c?.dir);
  });

  it('deux envois homonymes simultanés : deux fichiers distincts, deux pistes, rien d’écrasé', async () => {
    // Même dossier et même nom de fichier (artiste de l'album, album, n°, titre), mais deux artistes : pas des doublons.
    const tags = { title: 'Jumeau', album_artist: 'Duo', album: 'Miroir', track: 1 };
    const a = await h.tone(path.join(c.dir, 'fixtures', 'a.mp3'), { ...tags, artist: 'Duo' });
    const b = await h.tone(path.join(c.dir, 'fixtures', 'b.mp3'), { ...tags, artist: 'Sosie' });
    const [ra, rb] = await Promise.all([h.upload([h.filePart('a.mp3', a)]), h.upload([h.filePart('b.mp3', b)])]);
    const results = [ra, rb].map((r) => (r.json() as { results: UploadResult[] }).results[0]!);
    expect(results.map((r) => r.status)).toEqual(['added', 'added']);
    expect(results[0]!.trackId).not.toBe(results[1]!.trackId);
    const albumDir = path.join(zoneDir, 'Duo', 'Miroir');
    expect((await readdir(albumDir)).sort()).toEqual(['01 Jumeau (2).mp3', '01 Jumeau.mp3']);
    const contents = await Promise.all((await readdir(albumDir)).map((n) => readFile(path.join(albumDir, n))));
    expect(contents.some((x) => x.equals(a))).toBe(true);
    expect(contents.some((x) => x.equals(b))).toBe(true);
    expect(h.trackCount(zoneId)).toBe(2);
    expect(await readdir(path.join(zoneDir, UPLOAD_TMP_DIR))).toEqual([]);
  });

  it('deux fichiers différents du même morceau envoyés en même temps : un seul est gardé', async () => {
    const tags = { title: 'Reflet', artist: 'Duo', album: 'Miroir', track: 2 };
    const a = await h.tone(path.join(c.dir, 'fixtures', 'r1.mp3'), tags);
    const b = await h.tone(path.join(c.dir, 'fixtures', 'r2.mp3'), { ...tags, title: 'REFLET' });
    const [ra, rb] = await Promise.all([h.upload([h.filePart('r1.mp3', a)]), h.upload([h.filePart('r2.mp3', b)])]);
    const statuses = [ra, rb].map((r) => (r.json() as { results: UploadResult[] }).results[0]!.status).sort();
    expect(statuses).toEqual(['added', 'duplicate']);
    expect((await readdir(path.join(zoneDir, 'Duo', 'Miroir'))).filter((n) => /reflet/i.test(n))).toHaveLength(1);
    expect(await readdir(path.join(zoneDir, UPLOAD_TMP_DIR))).toEqual([]);
  });

  it('le même fichier envoyé deux fois en même temps n’est gardé qu’une fois', async () => {
    const data = await h.tone(path.join(c.dir, 'fixtures', 'unique.mp3'), { title: 'Unique', artist: 'Solo', album: 'Seul', track: 1 });
    const responses = await Promise.all([h.upload([h.filePart('u1.mp3', data)]), h.upload([h.filePart('u2.mp3', data)])]);
    const results = responses.map((r) => (r.json() as { results: UploadResult[] }).results[0]!);
    expect(results.map((r) => r.status).sort()).toEqual(['added', 'duplicate']);
    expect(results[0]!.trackId).toBe(results[1]!.trackId);
    expect(await readdir(path.join(zoneDir, 'Solo', 'Seul'))).toEqual(['01 Unique.mp3']);
  });

  it('envoi interrompu : les fichiers déjà rangés sont indexés, notifiés et rescannés ; réponse 400 en français', async () => {
    const first = await h.tone(path.join(c.dir, 'fixtures', 'complet.mp3'), { title: 'Complet', artist: 'Coupé', album: 'Net', track: 1 });
    const second = await h.tone(path.join(c.dir, 'fixtures', 'coupe.mp3'), { title: 'Coupé', artist: 'Coupé', album: 'Net', track: 2 });
    const { payload, headers } = multipartPayload([h.filePart('complet.mp3', first), h.filePart('coupe.mp3', second)]);
    const truncated = payload.subarray(0, payload.length - Math.floor(second.length / 2));
    const before = c.server.eventsOf('library.changed').length;
    const tracksBefore = h.trackCount(zoneId);
    const scheduled = vi.spyOn(c.server.lib, 'scheduleZoneScan');
    try {
      const res = await c.server.app.inject({ method: 'POST', url: '/api/upload', payload: truncated, headers });
      expect(res.statusCode, res.body).toBe(400);
      expect((res.json() as { error: { code: string; message: string } }).error).toMatchObject({
        code: 'bad_request',
        message: expect.stringMatching(/interrompu/),
      });
      expect(h.trackCount(zoneId)).toBe(tracksBefore + 1);
      expect(h.trackIdOf(zoneId, 'Complet')).toBeTruthy();
      expect(c.server.eventsOf('library.changed').slice(before).map((e) => e.reason)).toEqual(['upload']);
      expect(scheduled).toHaveBeenCalledWith(zoneId);
      expect(await readdir(path.join(zoneDir, UPLOAD_TMP_DIR))).toEqual([]);
    } finally {
      scheduled.mockRestore();
    }
  });

  it('dossier temporaire impossible à créer (partage en lecture seule) : 403 en français', async () => {
    const roDir = path.join(c.dir, 'lecture-seule');
    await mkdir(roDir, { recursive: true });
    const roZone = (await c.server.lib.zones.create({ name: 'Lecture seule', path: roDir })).id;
    const data = await h.tone(path.join(c.dir, 'fixtures', 'ro.mp3'), { title: 'RO', artist: 'RO', album: 'RO' });
    const restore = patchFsPromises('mkdir', (original) =>
      (async (p: unknown, ...rest: unknown[]) => {
        if (fsPathOf(p).endsWith(UPLOAD_TMP_DIR)) throw fsError('EROFS', 'mkdir', fsPathOf(p));
        return (original as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      }) as unknown as typeof original,
    );
    try {
      const res = await h.upload([{ name: 'zoneId', value: roZone }, h.filePart('ro.mp3', data)]);
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { message: string } }).error.message).toMatch(/droit d'écrire/);
    } finally {
      restore();
    }
  });

  it('suppression refusée par le partage (EACCES) : 403 en français, piste et fichier conservés', async () => {
    const id = h.trackIdOf(zoneId, 'Unique');
    const file = path.join(zoneDir, 'Solo', 'Seul', '01 Unique.mp3');
    const restore = patchFsPromises('rm', (original) =>
      (async (p: unknown, ...rest: unknown[]) => {
        if (fsPathOf(p).endsWith('01 Unique.mp3')) throw fsError('EACCES', 'unlink', fsPathOf(p));
        return (original as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      }) as unknown as typeof original,
    );
    try {
      const res = await c.server.app.inject({ method: 'DELETE', url: `/api/tracks/${id}`, headers: { 'x-eundem-admin': c.admin.token } });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { message: string } }).error.message).toMatch(/droit d'écrire ou de supprimer/);
    } finally {
      restore();
    }
    expect(existsSync(file)).toBe(true);
    expect((await c.server.app.inject({ method: 'GET', url: `/api/tracks/${id}` })).statusCode).toBe(200);
  });
});

/* ======================================================= métadonnées et tri */

describe.skipIf(!HAS_FFMPEG)('ID3v2.3 et clés de tri', () => {
  let c: Ctx;
  const h = helpers(() => c);
  let zoneId: string;

  beforeAll(async () => {
    c = await setup('tags');
    const root = path.join(c.dir, 'music');
    // makeTone écrit de l'ID3v2.3 (comme l'Explorateur Windows et Mp3tag par défaut).
    await h.tone(path.join(root, 'AC-DC', 'Live', '01 Thunderstruck.mp3'), {
      title: 'Thunderstruck',
      artist: 'AC/DC',
      album_artist: 'AC/DC',
      album: 'Live',
      track: 1,
    });
    await h.tone(path.join(root, 'Daft Punk', 'RAM', '01 Lose Yourself.mp3'), {
      title: 'Lose Yourself to Dance',
      artist: 'Daft Punk/Pharrell Williams',
      album_artist: 'Daft Punk',
      album: 'RAM',
      track: 1,
    });
    for (const [i, name] of ['Lady Blue', 'Laurent V', 'Léo F', 'Les Rita', 'Theo L', 'The Zebras'].entries()) {
      await h.tone(path.join(root, name, 'Album', '01 Titre.mp3'), { title: `Titre ${i}`, artist: name, album_artist: name, album: `Album ${i}` });
    }
    zoneId = await addZoneAndScan(c.server, root, 'Tags');
  }, 120_000);
  afterAll(async () => {
    await c?.server.close();
    await removeDir(c?.dir);
  });

  const get = async <T>(url: string): Promise<T> => (await c.server.app.inject({ method: 'GET', url })).json() as T;

  it('« AC/DC » reste un seul artiste (music-metadata le découpait en « AC » et « DC »)', async () => {
    const track = await get<Track>(`/api/tracks/${h.trackIdOf(zoneId, 'Thunderstruck')}`);
    expect(track).toMatchObject({ artist: 'AC/DC', albumArtist: 'AC/DC', artistId: artistIdFor('AC/DC') });
    const artist = await get<ArtistDetail>(`/api/artists/${artistIdFor('AC/DC')}`);
    expect(artist.name).toBe('AC/DC');
    expect(artist.albums.map((a) => a.title)).toEqual(['Live']);
    expect(c.server.ctx.db.prepare("SELECT COUNT(*) AS n FROM artists WHERE name = 'AC'").get()).toEqual({ n: 0 });
  });

  it('liste ID3v2.3 « A/B » dont les noms ont des espaces : artiste principal = le premier', async () => {
    const track = await get<Track>(`/api/tracks/${h.trackIdOf(zoneId, 'Lose Yourself to Dance')}`);
    expect(track).toMatchObject({ artist: 'Daft Punk / Pharrell Williams', artistId: artistIdFor('Daft Punk'), albumArtist: 'Daft Punk' });
  });

  it('tri des artistes : un article n’est retiré que s’il est un mot entier', async () => {
    const names = (await get<Paginated<{ name: string }>>('/api/artists?limit=100')).items.map((a) => a.name);
    expect(names).toEqual(['AC/DC', 'Daft Punk', 'Lady Blue', 'Laurent V', 'Léo F', 'Les Rita', 'Theo L', 'The Zebras']);
  });

  it('anciennes clés de tri recalculées une seule fois au démarrage', () => {
    const db = c.server.ctx.db;
    db.prepare("UPDATE artists SET sort_key = 'dy blue' WHERE name = 'Lady Blue'").run();
    db.prepare("UPDATE tracks SET artist_sort = 'urent v' WHERE artist = 'Laurent V'").run();
    db.prepare("UPDATE albums SET artist_sort = 'o f' WHERE artist_name = 'Léo F'").run();
    kvSet(db, SORT_KEY_VERSION_KEY, 1);
    expect(ensureSortKeys(db)).toBe(3);
    expect(db.prepare("SELECT sort_key FROM artists WHERE name = 'Lady Blue'").get()).toEqual({ sort_key: 'lady blue' });
    expect(db.prepare("SELECT artist_sort FROM tracks WHERE artist = 'Laurent V'").get()).toEqual({ artist_sort: 'laurent v' });
    expect(db.prepare("SELECT artist_sort FROM albums WHERE artist_name = 'Léo F'").get()).toEqual({ artist_sort: 'leo f' });
    expect(ensureSortKeys(db)).toBe(0);
  });
});

/* ======================================================= délais, quarantaine, chemins */

describe('partage qui ne répond plus : sonde unique et quarantaine', () => {
  let c: Ctx;

  beforeAll(async () => {
    c = await setup('slow');
  });
  afterAll(async () => {
    await c?.server.close();
    await removeDir(c?.dir);
  });

  it('une seule sonde à la fois par zone, puis quarantaine sans nouvel appel au disque', async () => {
    const root = path.join(c.dir, 'lent');
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'notes.txt'), 'x');
    const row = await c.server.lib.zones.create({ name: 'Lente', path: root });
    const zones = new ZoneManager({ db: c.server.ctx.db, log: c.server.ctx.log, isScanning: () => false, fsTimeoutMs: 80, quarantineMs: 60_000 });
    let statCalls = 0;
    let statfsCalls = 0;
    const restoreStat = patchFsPromises('stat', (original) =>
      ((p: unknown, ...rest: unknown[]) => {
        if (isSameOrInside(fsPathOf(p), root)) {
          statCalls++;
          return new Promise(() => {}); // partage muet : ne répond jamais
        }
        return (original as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      }) as unknown as typeof original,
    );
    const restoreStatfs = patchFsPromises('statfs', (original) =>
      ((p: unknown, ...rest: unknown[]) => {
        if (isSameOrInside(fsPathOf(p), root)) statfsCalls++;
        return (original as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      }) as unknown as typeof original,
    );
    try {
      const results = await Promise.all(Array.from({ length: 5 }, () => zones.checkAvailable(row)));
      expect(statCalls).toBe(1);
      for (const r of results) expect(r).toMatchObject({ ok: false, status: 'missing', error: expect.stringMatching(/ne répond pas/) });
      const t0 = Date.now();
      expect(await zones.checkAvailable(row)).toMatchObject({ ok: false, status: 'missing' });
      const zone = await zones.toZone(row);
      expect(Date.now() - t0).toBeLessThan(60);
      expect(zone).toMatchObject({ status: 'missing', freeBytes: null, totalBytes: null });
      expect(statCalls).toBe(1);
      expect(statfsCalls).toBe(0);
    } finally {
      restoreStat();
      restoreStatfs();
    }
  });

  it('flux d’un morceau d’une zone en quarantaine : 503 immédiat, sans appel au disque', async () => {
    const root = path.join(c.dir, 'muet');
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'a.mp3'), Buffer.alloc(2048, 1));
    const row = await c.server.lib.zones.create({ name: 'Muette', path: root });
    const meta: ParsedTrack = {
      title: 'Silence',
      artist: 'Personne',
      primaryArtist: 'Personne',
      tagAlbumArtist: null,
      album: 'Rien',
      albumKnown: true,
      compilation: false,
      trackNo: 1,
      discNo: null,
      year: null,
      genre: null,
      durationMs: 1000,
      codec: 'mp3',
      container: 'MPEG',
      bitrate: 128,
      sampleRate: 44100,
      picture: null,
      embeddedLyrics: false,
    };
    let trackId = '';
    transaction(c.server.ctx.db, () => {
      trackId = c.server.lib.indexer.upsert({
        zoneId: row.id,
        relPath: 'a.mp3',
        size: 2048,
        mtime: Date.now(),
        fingerprint: 'fp-muet',
        mime: 'audio/mpeg',
        meta,
        coverId: null,
        coverSource: null,
        lyricsPath: null,
      }).id;
      c.server.lib.indexer.flush();
    });
    c.server.lib.zones.noteTimeout(row);
    let realpathCalls = 0;
    const restore = patchFsPromises('realpath', (original) =>
      ((p: unknown, ...rest: unknown[]) => {
        if (isSameOrInside(fsPathOf(p), root)) realpathCalls++;
        return (original as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      }) as unknown as typeof original,
    );
    try {
      const res = await c.server.app.inject({ method: 'GET', url: `/api/tracks/${trackId}/stream` });
      expect(res.statusCode).toBe(503);
      expect((res.json() as { error: { message: string } }).error.message).toMatch(/ne répond pas/);
      expect(realpathCalls).toBe(0);
      expect((await c.server.lib.zones.toZone(row)).status).toBe('missing');
    } finally {
      restore();
    }
  });

  it('chemins à espaces multiples : explorateur et création de zone gardent le chemin exact', async () => {
    const odd = path.join(c.dir, 'Musique  (NAS)');
    await mkdir(path.join(odd, 'Artiste   Double'), { recursive: true });
    const headers = { 'x-eundem-admin': c.admin.token };
    const res = await c.server.app.inject({ method: 'GET', url: `/api/fs/browse?path=${encodeURIComponent(odd)}`, headers });
    expect(res.statusCode, res.body).toBe(200);
    const listing = res.json() as BrowseResult;
    expect(listing.path).toBe(odd);
    expect(listing.entries).toEqual([{ name: 'Artiste   Double', path: path.join(odd, 'Artiste   Double'), isDir: true }]);
    const child = await c.server.app.inject({ method: 'GET', url: `/api/fs/browse?path=${encodeURIComponent(listing.entries[0]!.path)}`, headers });
    expect(child.statusCode, child.body).toBe(200);
    const created = await c.server.app.inject({ method: 'POST', url: '/api/zones', payload: { name: 'Espaces', path: odd }, headers });
    expect(created.statusCode, created.body).toBe(200);
    expect((created.json() as Zone).path).toBe(odd);
    const bad = await c.server.app.inject({ method: 'GET', url: `/api/fs/browse?path=${encodeURIComponent(`${odd}\n`)}`, headers });
    expect(bad.statusCode).toBe(400);
    await c.server.lib.scanner.whenIdle();
  });
});
