/**
 * Essai manuel du module library sur la bibliothèque de démo, en vrai HTTP (pas d'injection) :
 *   npx tsx test/library/manual-demo.ts [dossier-de-musique]
 * Démarre les services + routes du module (sans le module session), scanne, interroge quelques routes, puis s'arrête.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { createBus } from '../../src/bus.js';
import type { AppConfig } from '../../src/config.js';
import type { AppContext } from '../../src/context.js';
import { openDatabase } from '../../src/db/database.js';
import { isEundemError } from '../../src/errors.js';
import { getLibrary } from '../../src/library/core.js';
import {
  createAuthService,
  createLibraryService,
  createProfileService,
  registerLibraryRoutes,
  registerWebRoutes,
} from '../../src/library/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const music = path.resolve(process.argv[2] ?? path.join(here, '..', '..', '..', '..', '.demo', 'library-short'));

async function main() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eundem-manual-'));
  const config: AppConfig = {
    version: 'manuel',
    port: 0,
    host: '127.0.0.1',
    dataDir: tmp,
    publicUrl: 'http://127.0.0.1:4747',
    webDir: null,
    updatesDir: path.join(tmp, 'updates'),
    bootstrapZones: [{ name: 'Démo', path: music, accessHint: '\\\\192.168.1.67\\kinam\\Musique' }],
    browseRoots: [music],
    logLevel: 'warn',
    isDev: true,
    allowedOrigins: [],
  };
  const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 4 * 1024 * 1024 });
  const db = openDatabase(tmp, ':memory:');
  const ctx = { config, db, bus: createBus(), log: app.log } as AppContext;
  ctx.profiles = createProfileService(ctx);
  ctx.auth = createAuthService(ctx);
  ctx.library = createLibraryService(ctx);
  await app.register(cors, { origin: true, credentials: false, exposedHeaders: ['Content-Range', 'Accept-Ranges'] });
  await app.register(multipart, { limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 500 } });
  app.setErrorHandler((err: unknown, _req, reply) => {
    if (isEundemError(err)) return reply.status(err.status).send(err.toJSON());
    const e = err as { statusCode?: number; message?: string };
    return reply.status(e.statusCode ?? 500).send({ error: { code: 'internal', message: e.message ?? 'Erreur' } });
  });
  await registerLibraryRoutes(app, ctx);
  await registerWebRoutes(app, ctx);

  const t0 = performance.now();
  await ctx.library.start();
  await getLibrary(ctx).scanner.whenIdle();
  const scan = getLibrary(ctx).scanner.getStatus();
  console.log(`Scan de ${music} : ${scan.added} ajoutés, ${scan.errors} erreurs, ${Math.round(performance.now() - t0)} ms`);

  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  console.log(`Écoute sur ${address}`);
  try {
    const info = (await (await fetch(`${address}/api/info`)).json()) as Record<string, unknown>;
    console.log('\nGET /api/info →', JSON.stringify(info));

    const albums = (await (await fetch(`${address}/api/albums?sort=year`)).json()) as {
      total: number;
      items: Array<{ title: string; artist: string; year: number; trackCount: number; coverId: string; colors: { vibrant: string } }>;
    };
    console.log(`\nGET /api/albums?sort=year → ${albums.total} albums`);
    for (const a of albums.items) console.log(`  ${a.year}  ${a.title} — ${a.artist} (${a.trackCount} titres, accent ${a.colors?.vibrant})`);

    const search = (await (await fetch(`${address}/api/search?q=nuit`)).json()) as {
      tracks: Array<{ id: string; title: string; artist: string; album: string }>;
      albums: Array<{ title: string }>;
      artists: unknown[];
      playlists: unknown[];
    };
    console.log(
      `\nGET /api/search?q=nuit → ${search.tracks.length} morceau(x) [${search.tracks.map((t) => `${t.title} (${t.album})`).join(', ')}],` +
        ` ${search.albums.length} album(s) [${search.albums.map((a) => a.title).join(', ')}]`,
    );

    const track = search.tracks[0]!;
    const res = await fetch(`${address}/api/tracks/${track.id}/stream`, { headers: { Range: 'bytes=0-1023', Origin: 'http://exemple.local' } });
    const body = new Uint8Array(await res.arrayBuffer());
    console.log(`\nGET /api/tracks/${track.id}/stream (Range: bytes=0-1023) → ${res.status}`);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'access-control-allow-origin']) {
      console.log(`  ${h}: ${res.headers.get(h)}`);
    }
    console.log(`  octets reçus : ${body.length}, début : ${Buffer.from(body.subarray(0, 3)).toString('latin1')} (en-tête ID3)`);

    const head = await fetch(`${address}/api/tracks/${track.id}/stream`, { method: 'HEAD' });
    console.log(`HEAD … → ${head.status}, content-length ${head.headers.get('content-length')}`);
    const cover = await fetch(`${address}/api/covers/${albums.items[0]!.coverId}?size=300`, { headers: { Accept: 'image/webp,*/*' } });
    console.log(`GET /api/covers/…?size=300 → ${cover.status} ${cover.headers.get('content-type')} ${cover.headers.get('cache-control')}`);
    const lyrics = (await (await fetch(`${address}/api/search?q=cartes`)).json()) as { tracks: Array<{ id: string; hasLyrics: boolean }> };
    const withLyrics = lyrics.tracks.find((t) => t.hasLyrics)!;
    const lrc = (await (await fetch(`${address}/api/tracks/${withLyrics.id}/lyrics`)).json()) as { source: string; synced: unknown[] };
    console.log(`GET /api/tracks/…/lyrics → source ${lrc.source}, ${lrc.synced.length} lignes synchronisées`);
    const web = await fetch(`${address}/`);
    console.log(`GET / → ${web.status} ${web.headers.get('content-type')}`);
  } finally {
    await ctx.library.stop();
    await app.close();
    db.close();
    await rm(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
