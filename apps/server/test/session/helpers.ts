/**
 * Outils de test du module session : pistes, bibliothèque / profils / auth factices, contexte applicatif.
 */
import { DatabaseSync } from 'node:sqlite';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { LibraryStats, Profile, ProfileRef, QueueContext, Track } from '@eundem/shared';
import { HEADER_ADMIN, HEADER_PROFILE } from '@eundem/shared';
import type { AppConfig } from '../../src/config.js';
import type { Actor, AppContext, AuthService, LibraryService, ProfileService } from '../../src/context.js';
import { createBus } from '../../src/bus.js';
import { migrate } from '../../src/db/database.js';
import { m001Core } from '../../src/db/migrations/001_core.js';
import { m003Session } from '../../src/db/migrations/003_session.js';
import { adminRequired } from '../../src/errors.js';

export function makeTrack(id: string, over: Partial<Track> = {}): Track {
  return {
    id,
    title: `Titre ${id}`,
    artist: 'Artiste',
    artistId: 'ar1',
    albumArtist: 'Artiste',
    album: 'Album',
    albumId: 'al1',
    trackNo: 1,
    discNo: 1,
    year: 2020,
    genre: 'Pop',
    durationMs: 200_000,
    codec: 'mp3',
    bitrate: 320,
    sampleRate: 44100,
    sizeBytes: 5_000_000,
    coverId: null,
    colors: null,
    hasLyrics: false,
    addedAt: 0,
    playCount: 0,
    zoneId: 'z1',
    favorite: false,
    ...over,
  };
}

export function profile(id: string, name: string, isAdmin = false): Profile {
  return { id, name, color: '#336699', emoji: null, avatarId: null, tagline: null, isAdmin, createdAt: 0 };
}

export function ref(p: Profile): ProfileRef {
  return { id: p.id, name: p.name, color: p.color, emoji: p.emoji, avatarId: p.avatarId };
}

export function actor(p: Profile | null, opts: { admin?: boolean; clientId?: string | null } = {}): Actor {
  return { profile: p ? ref(p) : null, isAdmin: opts.admin ?? false, clientId: opts.clientId ?? null };
}

export interface RecordedPlay {
  trackId: string;
  profileId: string | null;
  source: 'local' | 'session';
  context?: QueueContext | null;
}

export class FakeLibrary implements LibraryService {
  readonly tracks = new Map<string, Track>();
  readonly plays: RecordedPlay[] = [];
  readonly autoplayCalls: Array<{ seedTrackIds: string[]; excludeIds: string[]; count: number }> = [];
  /** Pistes proposées par la lecture automatique, dans l'ordre. */
  autoplayPool: string[] = [];

  constructor(tracks: Track[] = []) {
    for (const t of tracks) this.tracks.set(t.id, t);
  }

  add(...tracks: Track[]): void {
    for (const t of tracks) this.tracks.set(t.id, t);
  }

  stats(): LibraryStats {
    return { tracks: this.tracks.size, albums: 1, artists: 1, genres: 1, playlists: 0, durationMs: 0, sizeBytes: 0 };
  }

  getTrack(id: string): Track | null {
    return this.tracks.get(id) ?? null;
  }

  getTracks(ids: string[]): Track[] {
    return ids.map((id) => this.tracks.get(id)).filter((t): t is Track => !!t);
  }

  pickAutoplay(opts: { seedTrackIds: string[]; excludeIds: string[]; count: number }): Track[] {
    this.autoplayCalls.push(opts);
    const excluded = new Set(opts.excludeIds);
    return this.autoplayPool
      .filter((id) => !excluded.has(id))
      .slice(0, opts.count)
      .map((id) => this.tracks.get(id)!)
      .filter(Boolean);
  }

  recordPlay(input: RecordedPlay): void {
    this.plays.push(input);
  }

  async start(): Promise<void> {}
  async stop(): Promise<void> {}
}

export class FakeProfiles implements ProfileService {
  readonly profiles = new Map<string, Profile>();

  constructor(list: Profile[]) {
    for (const p of list) this.profiles.set(p.id, p);
  }

  list(): Profile[] {
    return [...this.profiles.values()];
  }

  get(id: string | null | undefined): Profile | null {
    return id ? (this.profiles.get(id) ?? null) : null;
  }

  ref(id: string | null | undefined): ProfileRef | null {
    const p = this.get(id);
    return p ? ref(p) : null;
  }

  count(): number {
    return this.profiles.size;
  }

  create(): Profile {
    throw new Error('non utilisé');
  }

  update(): Profile {
    throw new Error('non utilisé');
  }

  setAvatar(): Profile {
    throw new Error('non utilisé');
  }

  remove(id: string): void {
    this.profiles.delete(id);
  }
}

export const ADMIN_TOKEN = 'jeton-admin-de-test';

export class FakeAuth implements AuthService {
  constructor(private readonly profiles: FakeProfiles) {}

  profileFrom(req: FastifyRequest): Profile | null {
    const h = req.headers[HEADER_PROFILE];
    return this.profiles.get(typeof h === 'string' ? h : null);
  }

  isAdminToken(token: string | null | undefined): boolean {
    return token === ADMIN_TOKEN;
  }

  actorFrom(req: FastifyRequest): Actor {
    const p = this.profileFrom(req);
    const token = req.headers[HEADER_ADMIN];
    return { profile: p ? ref(p) : null, isAdmin: this.isAdminToken(typeof token === 'string' ? token : null), clientId: null };
  }

  requireAdmin(req: FastifyRequest): void {
    const token = req.headers[HEADER_ADMIN];
    if (!this.isAdminToken(typeof token === 'string' ? token : null)) throw adminRequired();
  }

  unlock(): never {
    throw new Error('non utilisé');
  }

  setPin(): void {}

  hasPin(): boolean {
    return false;
  }
}

export const silentLogger: FastifyBaseLogger = (() => {
  const noop = () => undefined;
  const logger = {
    level: 'silent',
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    child: () => logger,
  };
  return logger as unknown as FastifyBaseLogger;
})();

export function testConfig(over: Partial<AppConfig> = {}): AppConfig {
  return {
    version: '0.0.0-test',
    port: 0,
    host: '127.0.0.1',
    dataDir: '.',
    publicUrl: 'http://192.168.1.67:4747',
    webDir: null,
    updatesDir: '.',
    bootstrapZones: [],
    browseRoots: [],
    logLevel: 'silent',
    isDev: false,
    allowedOrigins: [],
    ...over,
  };
}

/** Base SQLite en mémoire avec seulement les migrations utiles au module session (kv). */
export function memoryDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  migrate(db, [m001Core, m003Session]);
  return db;
}

export function testContext(opts: { library?: FakeLibrary; profiles?: Profile[]; db?: DatabaseSync; config?: Partial<AppConfig> } = {}): AppContext & {
  library: FakeLibrary;
  profiles: FakeProfiles;
} {
  const profiles = new FakeProfiles(opts.profiles ?? []);
  const ctx = {
    config: testConfig(opts.config),
    db: opts.db ?? memoryDb(),
    bus: createBus(),
    log: silentLogger,
    profiles,
    auth: new FakeAuth(profiles),
    library: opts.library ?? new FakeLibrary(),
  } as unknown as AppContext & { library: FakeLibrary; profiles: FakeProfiles };
  return ctx;
}

/** Attend qu'une condition devienne vraie (sondage). */
export async function waitUntil(cond: () => boolean, timeoutMs = 3000, what = 'condition'): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Délai dépassé : ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
