/**
 * Cœur du module « library » : assemble réglages, zones, pochettes, indexeur, scanner et requêtes,
 * et implémente LibraryService (contrat utilisé par le module session).
 */
import { realpath, rm, stat } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { LibraryStats, Lyrics, QueueContext, Track } from '@eundem/shared';
import type { EventBus } from '../bus.js';
import type { AppContext, LibraryService, Logger } from '../context.js';
import { transaction } from '../db/database.js';
import { notFound, unavailable } from '../errors.js';
import { ActivityService } from './activity.js';
import { pickAutoplay } from './autoplay.js';
import { Catalog } from './catalog.js';
import { CoverStore } from './covers.js';
import { errorCode, isNotFoundError, isSameOrInside, joinRel, KeyedMutex, TimeoutError, withTimeout, zoneWriteError } from './fsutil.js';
import { ensureSortKeys, Indexer } from './indexer.js';
import { loadLyrics } from './lyrics.js';
import { PlaylistService } from './playlists.js';
import { Scanner } from './scanner.js';
import { createSettingsStore, type SettingsStore } from './settings.js';
import { ZoneManager, type ZoneRow } from './zones.js';

const UPLOAD_SCAN_DELAY_MS = 15_000;

export interface TrackFile {
  trackId: string;
  zone: ZoneRow;
  relPath: string;
  /** Chemin réel vérifié (dans la zone). */
  absPath: string;
  mime: string;
}

export class Library implements LibraryService {
  readonly db: DatabaseSync;
  readonly bus: EventBus;
  readonly log: Logger;
  readonly settings: SettingsStore;
  readonly zones: ZoneManager;
  readonly covers: CoverStore;
  readonly indexer: Indexer;
  readonly catalog: Catalog;
  readonly scanner: Scanner;
  readonly playlists: PlaylistService;
  readonly activity: ActivityService;
  /** Section critique des envois, par zone (choix du nom de fichier, dépôt, indexation). */
  readonly uploadLock = new KeyedMutex();
  private periodicTimer: NodeJS.Timeout | null = null;
  private readonly zoneScanTimers = new Map<string, NodeJS.Timeout>();
  private started = false;
  private stopped = false;

  constructor(readonly ctx: AppContext) {
    this.db = ctx.db;
    this.bus = ctx.bus;
    this.log = ctx.log;
    this.settings = createSettingsStore(ctx);
    // Clés de tri recalculées une fois si leur algorithme a changé (drapeau dans kv).
    const resorted = ensureSortKeys(ctx.db);
    if (resorted > 0) ctx.log.info(`Clés de tri recalculées (${resorted} lignes).`);
    this.catalog = new Catalog(ctx.db);
    this.covers = new CoverStore(ctx.db, ctx.config.dataDir, ctx.log);
    this.indexer = new Indexer(ctx.db);
    this.zones = new ZoneManager({ db: ctx.db, log: ctx.log, isScanning: (id) => this.scanner.isScanningZone(id) });
    this.scanner = new Scanner({
      db: ctx.db,
      bus: ctx.bus,
      log: ctx.log,
      zones: this.zones,
      covers: this.covers,
      indexer: this.indexer,
      stats: () => this.stats(),
      onIdle: () => this.schedulePeriodicScan(),
    });
    this.playlists = new PlaylistService(ctx.db, ctx.bus, ctx.profiles);
    this.activity = new ActivityService(ctx.db, ctx.bus, this.catalog, ctx.profiles);
    this.settings.onChange((next, prev) => {
      if (next.scanIntervalMinutes !== prev.scanIntervalMinutes && !this.scanner.isRunning()) this.schedulePeriodicScan();
    });
  }

  /* ------------------------------------------------------- LibraryService */

  stats(): LibraryStats {
    return this.catalog.stats();
  }

  getTrack(id: string, profileId?: string | null): Track | null {
    if (typeof id !== 'string') return null;
    return this.catalog.getTrack(id, profileId ?? null);
  }

  getTracks(ids: string[], profileId?: string | null): Track[] {
    if (!Array.isArray(ids)) return [];
    return this.catalog.getTracks(
      ids.filter((id) => typeof id === 'string'),
      profileId ?? null,
    );
  }

  pickAutoplay(opts: { seedTrackIds: string[]; excludeIds: string[]; count: number }): Track[] {
    return pickAutoplay(this.catalog, opts);
  }

  recordPlay(input: { trackId: string; profileId: string | null; source: 'local' | 'session'; context?: QueueContext | null }): void {
    this.activity.recordPlay(input);
  }

  /** Crée les zones initiales au besoin et lance le premier scan (sans l'attendre : le serveur écoute tout de suite). */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    const created = await this.zones.bootstrap(this.ctx.config.bootstrapZones);
    if (created > 0) this.log.info(`${created} zone(s) de stockage créée(s) depuis la configuration.`);
    this.scanner.request({});
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.periodicTimer) clearTimeout(this.periodicTimer);
    this.periodicTimer = null;
    for (const t of this.zoneScanTimers.values()) clearTimeout(t);
    this.zoneScanTimers.clear();
    await this.scanner.stop();
  }

  /* ------------------------------------------------------------ planification */

  private schedulePeriodicScan(): void {
    if (this.periodicTimer) clearTimeout(this.periodicTimer);
    this.periodicTimer = null;
    if (!this.started || this.stopped) return;
    const minutes = this.settings.get().scanIntervalMinutes;
    if (minutes <= 0) return;
    this.periodicTimer = setTimeout(() => this.scanner.request({}), minutes * 60_000);
    this.periodicTimer.unref?.();
  }

  /** Scan de la zone peu après un envoi (regroupe les envois successifs). */
  scheduleZoneScan(zoneId: string, delayMs = UPLOAD_SCAN_DELAY_MS): void {
    if (this.stopped) return;
    const existing = this.zoneScanTimers.get(zoneId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.zoneScanTimers.delete(zoneId);
      this.scanner.request({ zoneId });
    }, delayMs);
    timer.unref?.();
    this.zoneScanTimers.set(zoneId, timer);
  }

  emitLibraryChanged(reason: 'scan' | 'upload' | 'delete' | 'zones'): void {
    this.bus.emit('library.changed', { reason, stats: this.stats() });
  }

  /* ------------------------------------------------------------ fichiers */

  /**
   * Fichier d'une piste, chemin réel vérifié : il doit rester dans la zone (pas de traversée via « .. » ni lien symbolique).
   * Lève not_found (piste inconnue) ou unavailable (fichier/zone inaccessible).
   */
  async trackFile(trackId: string): Promise<TrackFile> {
    const row = this.catalog.get<{ zone_id: string; rel_path: string; mime: string }>(
      'SELECT zone_id, rel_path, mime FROM tracks WHERE id = ?',
      trackId,
    );
    if (!row) throw notFound('Morceau introuvable.');
    const zone = this.zones.get(row.zone_id);
    if (!zone) throw notFound('Morceau introuvable.');
    return { trackId, zone, relPath: row.rel_path, absPath: await this.resolveInZone(zone, row.rel_path), mime: row.mime };
  }

  /**
   * Résout un chemin relatif de zone en chemin réel, en refusant toute sortie de la zone.
   * Zone en quarantaine (partage qui ne répond plus) : 503 immédiat, sans nouvel appel au système de fichiers.
   */
  async resolveInZone(zone: ZoneRow, relPath: string): Promise<string> {
    if (relPath.split('/').some((seg) => seg === '..' || seg === '')) throw notFound('Fichier introuvable.');
    const offline = this.zones.quarantined(zone.id);
    if (offline && !offline.ok) throw unavailable(`Le fichier de ce morceau est inaccessible : ${offline.error}`);
    let root: string;
    let real: string;
    try {
      root = await this.zones.realRoot(zone);
      real = await withTimeout(realpath(joinRel(zone.path, relPath)), this.zones.fsTimeoutMs);
    } catch (err) {
      if (err instanceof TimeoutError) this.zones.noteTimeout(zone);
      const code = errorCode(err);
      throw unavailable(
        code === 'ENOENT' ? 'Le fichier de ce morceau est introuvable sur le disque.' : 'Le fichier de ce morceau est inaccessible (zone hors ligne ?).',
      );
    }
    if (!isSameOrInside(real, root)) throw notFound('Fichier introuvable.');
    return real;
  }

  async lyrics(trackId: string): Promise<Lyrics> {
    const row = this.catalog.get<{ zone_id: string; rel_path: string; lyrics_path: string | null; lyrics_embedded: number }>(
      'SELECT zone_id, rel_path, lyrics_path, lyrics_embedded FROM tracks WHERE id = ?',
      trackId,
    );
    if (!row) throw notFound('Morceau introuvable.');
    const zone = this.zones.get(row.zone_id);
    if (!zone) throw notFound('Morceau introuvable.');
    const safe = async (rel: string | null) => (rel ? this.resolveInZone(zone, rel).catch(() => null) : null);
    return loadLyrics({
      trackId,
      lrcPath: await safe(row.lyrics_path),
      audioPath: row.lyrics_embedded === 1 ? await safe(row.rel_path) : null,
      embedded: row.lyrics_embedded === 1,
    });
  }

  /** Supprime une piste : fichier audio (et son .lrc) du disque, puis de l'index. */
  async deleteTrack(trackId: string): Promise<void> {
    const row = this.catalog.get<{ zone_id: string; rel_path: string; lyrics_path: string | null }>(
      'SELECT zone_id, rel_path, lyrics_path FROM tracks WHERE id = ?',
      trackId,
    );
    if (!row) throw notFound('Morceau introuvable.');
    const zone = this.zones.get(row.zone_id);
    if (zone) {
      const available = await this.zones.checkAvailable(zone);
      if (!available.ok) throw unavailable(`Impossible de supprimer le fichier : ${available.error}`);
      // Fichier déjà absent du disque : on retire simplement la piste de l'index. État inconnu (EIO…) : on s'arrête.
      const present = await withTimeout(stat(joinRel(zone.path, row.rel_path)), this.zones.fsTimeoutMs).then(
        () => true,
        (err: unknown) => {
          if (isNotFoundError(err)) return false;
          if (err instanceof TimeoutError) this.zones.noteTimeout(zone);
          throw zoneWriteError(err);
        },
      );
      if (present) {
        const audio = await this.resolveInZone(zone, row.rel_path);
        try {
          if ((await stat(audio)).isFile()) await rm(audio);
        } catch (err) {
          if (!isNotFoundError(err)) throw zoneWriteError(err);
        }
      }
      if (row.lyrics_path) {
        const lrc = await this.resolveInZone(zone, row.lyrics_path).catch(() => null);
        if (lrc) await rm(lrc, { force: true }).catch(() => {});
      }
    }
    let touched = 0;
    transaction(this.db, () => {
      touched = this.indexer.remove([trackId]).entries;
      this.indexer.flush();
    });
    this.bus.emit('tracks.removed', { trackIds: [trackId] });
    if (touched > 0) this.bus.emit('playlists.changed', {});
    this.emitLibraryChanged('delete');
    await this.covers.cleanupOrphans().catch(() => 0);
  }

  /** Retire une zone de la bibliothèque (aucun fichier supprimé). */
  async removeZone(id: string): Promise<void> {
    this.zones.require(id);
    const timer = this.zoneScanTimers.get(id);
    if (timer) clearTimeout(timer);
    this.zoneScanTimers.delete(id);
    const interrupted = this.scanner.isRunning();
    if (interrupted) await this.scanner.cancel();
    const ids = this.catalog.all<{ id: string }>('SELECT id FROM tracks WHERE zone_id = ?', id).map((r) => r.id);
    let touched = 0;
    transaction(this.db, () => {
      touched = this.indexer.remove(ids).entries;
      this.indexer.flush();
      this.db.prepare('DELETE FROM zones WHERE id = ?').run(id);
    });
    this.zones.forget(id);
    if (ids.length > 0) this.bus.emit('tracks.removed', { trackIds: ids });
    if (touched > 0) this.bus.emit('playlists.changed', {});
    this.emitLibraryChanged('zones');
    await this.covers.cleanupOrphans().catch(() => 0);
    // Le scan interrompu est relancé pour les autres zones.
    if (interrupted && this.started && !this.stopped && this.zones.rows().length > 0) this.scanner.request({});
  }
}

/* --------------------------------------------------------------- registre */

const libraries = new WeakMap<AppContext, Library>();

export function createLibrary(ctx: AppContext): Library {
  const lib = new Library(ctx);
  libraries.set(ctx, lib);
  return lib;
}

/** Implémentation interne associée au contexte (créée par createLibraryService). */
export function getLibrary(ctx: AppContext): Library {
  const lib = libraries.get(ctx) ?? (ctx.library instanceof Library ? ctx.library : undefined);
  if (!lib) throw new Error('Module library : createLibraryService(ctx) doit être appelé avant registerLibraryRoutes.');
  return lib;
}
