/**
 * Outils de test du module library : dossiers temporaires, fixtures audio (ffmpeg) et images (sharp),
 * bibliothèque de démo mise en cache, instance Fastify avec seulement les services/routes du module.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { createBus, type BusEvents } from '../../src/bus.js';
import type { AppConfig } from '../../src/config.js';
import type { AppContext } from '../../src/context.js';
import { openDatabase } from '../../src/db/database.js';
import { isEundemError } from '../../src/errors.js';
import { getLibrary, type Library } from '../../src/library/core.js';
import {
  createAuthService,
  createLibraryService,
  createProfileService,
  registerLibraryRoutes,
  registerWebRoutes,
} from '../../src/library/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..', '..', '..', '..');

export const HAS_FFMPEG = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

export async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `eundem-${prefix}-`));
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}

export function testConfig(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    version: '0.0.0-test',
    port: 0,
    host: '127.0.0.1',
    dataDir: path.join(dir, 'data'),
    publicUrl: 'http://127.0.0.1:4747',
    webDir: null,
    updatesDir: path.join(dir, 'updates'),
    bootstrapZones: [],
    browseRoots: [dir],
    logLevel: 'silent',
    isDev: true,
    allowedOrigins: [],
    ...overrides,
  };
}

export type RecordedEvent = { [K in keyof BusEvents]: { name: K; payload: BusEvents[K] } }[keyof BusEvents];

export interface TestServer {
  app: FastifyInstance;
  ctx: AppContext;
  lib: Library;
  events: RecordedEvent[];
  eventsOf<K extends keyof BusEvents>(name: K): Array<BusEvents[K]>;
  close(): Promise<void>;
}

const BUS_EVENTS: Array<keyof BusEvents> = [
  'library.changed',
  'scan.progress',
  'playlists.changed',
  'favorites.changed',
  'profiles.changed',
  'tracks.removed',
];

/** Instance Fastify avec seulement les services du module library + registerLibraryRoutes (+ web si demandé). */
export async function createTestServer(config: AppConfig, opts: { web?: boolean } = {}): Promise<TestServer> {
  await mkdir(config.dataDir, { recursive: true });
  await mkdir(config.updatesDir, { recursive: true });
  const app = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 });
  const db = openDatabase(config.dataDir, ':memory:');
  const bus = createBus();
  const events: RecordedEvent[] = [];
  for (const name of BUS_EVENTS) bus.on(name, (payload) => events.push({ name, payload } as RecordedEvent));
  const ctx = { config, db, bus, log: app.log } as AppContext;
  ctx.profiles = createProfileService(ctx);
  ctx.auth = createAuthService(ctx);
  ctx.library = createLibraryService(ctx);
  await app.register(multipart, { limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 500 } });
  // Même gestionnaire d'erreurs que src/index.ts.
  app.setErrorHandler((err: unknown, _req, reply) => {
    if (isEundemError(err)) return reply.status(err.status).send(err.toJSON());
    const e = err as { statusCode?: number; message?: string };
    const status = e.statusCode ?? 500;
    return reply.status(status).send({
      error: {
        code: status === 404 ? 'not_found' : status === 413 ? 'too_large' : status < 500 ? 'bad_request' : 'internal',
        message: status >= 500 ? `Erreur interne : ${e.message}` : (e.message ?? 'Requête invalide.'),
      },
    });
  });
  await registerLibraryRoutes(app, ctx);
  if (opts.web) await registerWebRoutes(app, ctx);
  await app.ready();
  return {
    app,
    ctx,
    lib: getLibrary(ctx),
    events,
    eventsOf: <K extends keyof BusEvents>(name: K) =>
      events.filter((e): e is Extract<RecordedEvent, { name: K }> => e.name === name).map((e) => e.payload as BusEvents[K]),
    async close() {
      await ctx.library.stop();
      await app.close();
      db.close();
    },
  };
}

/** Crée une zone directement (sans passer par l'API) et attend la fin de son scan. */
export async function addZoneAndScan(server: TestServer, dir: string, name = 'Musique'): Promise<string> {
  const row = await server.lib.zones.create({ name, path: dir });
  server.lib.scanner.request({ zoneId: row.id });
  await server.lib.scanner.whenIdle();
  return row.id;
}

export async function rescan(server: TestServer, full = false): Promise<void> {
  server.lib.scanner.request({ full });
  await server.lib.scanner.whenIdle();
}

/* ------------------------------------------------------------- admin / profils */

export async function setupAdmin(server: TestServer, pin: string | null = '1234'): Promise<{ profileId: string; token: string }> {
  const res = await server.app.inject({ method: 'POST', url: '/api/setup', payload: { profile: { name: 'Kinam' }, pin } });
  if (res.statusCode !== 200) throw new Error(`setup: ${res.statusCode} ${res.body}`);
  const body = res.json() as { profile: { id: string }; admin: { token: string } };
  return { profileId: body.profile.id, token: body.admin.token };
}

/* ------------------------------------------------------------------ ffmpeg */

export function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err}`))));
  });
}

export interface ToneOptions {
  seconds?: number;
  freq?: number;
  format?: 'mp3' | 'flac' | 'ogg' | 'm4a' | 'wav';
  tags?: Record<string, string | number>;
  /** Image à embarquer comme pochette (mp3/flac/m4a). */
  cover?: string;
  /** Aucun tag (ni ID3v2 ni ID3v1). */
  noTags?: boolean;
}

/** Génère un court morceau (sinusoïde) avec tags/pochette au choix. */
export async function makeTone(file: string, opts: ToneOptions = {}): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  const seconds = opts.seconds ?? 2;
  const freq = opts.freq ?? 440;
  const format = opts.format ?? 'mp3';
  const args = ['-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}:sample_rate=44100`];
  const withCover = !!opts.cover && format !== 'ogg' && format !== 'wav';
  if (withCover) args.push('-i', opts.cover!);
  args.push('-map', '0:a');
  if (withCover) args.push('-map', '1:v', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic');
  switch (format) {
    case 'mp3':
      args.push('-c:a', 'libmp3lame', '-b:a', '64k', '-id3v2_version', opts.noTags ? '0' : '3', '-write_id3v1', '0');
      break;
    case 'flac':
      args.push('-c:a', 'flac');
      break;
    case 'ogg':
      args.push('-c:a', 'libvorbis', '-q:a', '1');
      break;
    case 'm4a':
      args.push('-c:a', 'aac', '-b:a', '64k');
      break;
    case 'wav':
      args.push('-c:a', 'pcm_s16le');
      break;
  }
  if (opts.noTags) args.push('-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact');
  for (const [k, v] of Object.entries(opts.tags ?? {})) args.push('-metadata', `${k}=${v}`);
  args.push(file);
  await ffmpeg(args);
  return file;
}

/** Image de pochette : fond uni (+ bloc d'une seconde couleur). */
export async function makeCover(
  file: string,
  color: [number, number, number],
  accent?: [number, number, number],
  size = 300,
): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  let img = sharp({ create: { width: size, height: size, channels: 3, background: { r: color[0], g: color[1], b: color[2] } } });
  if (accent) {
    const block = await sharp({
      create: { width: Math.round(size / 3), height: Math.round(size / 3), channels: 3, background: { r: accent[0], g: accent[1], b: accent[2] } },
    })
      .png()
      .toBuffer();
    img = img.composite([{ input: block, top: Math.round(size / 3), left: Math.round(size / 3) }]);
  }
  const ext = path.extname(file).toLowerCase();
  const out = ext === '.png' ? img.png() : img.jpeg({ quality: 90 });
  await writeFile(file, await out.toBuffer());
  return file;
}

/* ------------------------------------------------------ bibliothèque de démo */

const DEMO_CACHE = path.join(os.tmpdir(), 'eundem-test-cache', 'demo-short');
const DEMO_DONE = path.join(DEMO_CACHE, '.complete');

/**
 * Bibliothèque de démo (27 morceaux, 6 albums, 2 .lrc) générée UNE fois par le script officiel
 * (`scripts/demo/generate-demo-library.mjs --short`) dans un cache temporaire partagé entre les fichiers de test.
 */
export async function ensureDemoLibrary(): Promise<string> {
  if (existsSync(DEMO_DONE)) return DEMO_CACHE;
  await mkdir(path.dirname(DEMO_CACHE), { recursive: true });
  const lock = `${DEMO_CACHE}.lock`;
  const deadline = Date.now() + 180_000;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch {
      if (existsSync(DEMO_DONE)) return DEMO_CACHE;
      if (Date.now() > deadline) throw new Error('Bibliothèque de démo : verrou expiré.');
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  try {
    if (!existsSync(DEMO_DONE)) {
      const script = path.join(REPO_ROOT, 'scripts', 'demo', 'generate-demo-library.mjs');
      await new Promise<void>((resolve, reject) => {
        const p = spawn(process.execPath, [script, DEMO_CACHE, '--short'], { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        p.stderr.on('data', (d: Buffer) => (err += d.toString()));
        p.on('error', reject);
        p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`générateur de démo : ${code} ${err}`))));
      });
      await writeFile(DEMO_DONE, new Date().toISOString());
    }
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
  return DEMO_CACHE;
}

/**
 * Copie la bibliothèque de démo dans `dest` (les tests qui modifient des fichiers travaillent sur une copie).
 * Le témoin de zone éventuel (écrit par un test qui a indexé le cache partagé) n'est pas copié.
 */
export async function copyDemoLibrary(dest: string): Promise<string> {
  const src = await ensureDemoLibrary();
  await cp(src, dest, {
    recursive: true,
    filter: (s) => {
      const name = path.basename(s);
      return name !== '.complete' && !name.startsWith('.eundem-zone');
    },
  });
  return dest;
}

/* ------------------------------------------------------------- multipart */

export type FormPart = { name: string; value: string } | { name: string; filename: string; data: Buffer; type?: string };

export function multipartPayload(parts: FormPart[]): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----eundem${randomBytes(8).toString('hex')}`;
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if ('filename' in p) {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.type ?? 'application/octet-stream'}\r\n\r\n`,
        ),
      );
      chunks.push(p.data, Buffer.from('\r\n'));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value}\r\n`));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/* ------------------------------------------------- pannes de système de fichiers */

type FsPromises = typeof import('node:fs/promises');
const requireCjs = createRequire(import.meta.url);

/**
 * Remplace une fonction de `node:fs/promises`, y compris pour les imports ESM du code testé (syncBuiltinESMExports).
 * Renvoie la fonction de restauration (à appeler dans un `finally`).
 */
export function patchFsPromises<K extends keyof FsPromises>(name: K, make: (original: FsPromises[K]) => FsPromises[K]): () => void {
  const fsp = requireCjs('node:fs/promises') as FsPromises;
  const original = fsp[name];
  (fsp as unknown as Record<string, unknown>)[name] = make(original);
  syncBuiltinESMExports();
  return () => {
    (fsp as unknown as Record<string, unknown>)[name] = original;
    syncBuiltinESMExports();
  };
}

/** Erreur système simulée (EIO, EACCES, EROFS…). */
export function fsError(code: string, syscall: string, target: string): NodeJS.ErrnoException {
  const err = new Error(`${code}: erreur simulée, ${syscall} '${target}'`) as NodeJS.ErrnoException;
  err.code = code;
  err.syscall = syscall;
  err.path = target;
  return err;
}

/** Chemin d'appel fs (string, Buffer ou URL) → chaîne comparable. */
export function fsPathOf(p: unknown): string {
  if (typeof p === 'string') return p;
  if (p instanceof URL) return fileURLToPath(p);
  if (Buffer.isBuffer(p)) return p.toString();
  return String(p);
}
