/**
 * Scanner des zones (ARCHITECTURE §3.2) :
 *  1. listing de chaque zone (taille, mtime) et comparaison avec l'index ;
 *  2. relink : une piste disparue dont l'empreinte correspond à un « nouveau » fichier reprend son id ;
 *  3. lecture des tags des fichiers nouveaux/modifiés (4 en parallèle), écritures par lots en transaction ;
 *  4. nettoyage : pistes disparues supprimées (zones disponibles seulement), pochettes orphelines.
 * Une zone indisponible (NAS éteint, dossier vide car démonté, témoin .eundem-zone absent) ne perd JAMAIS ses pistes.
 * Garde-fous supplémentaires du nettoyage :
 *  - l'index est lu AVANT le parcours (une piste ajoutée pendant le parcours, par un envoi, n'est pas « disparue ») et
 *    seules les pistes non modifiées depuis le début du scan sont supprimées ;
 *  - un fichier impossible à examiner (EIO…) n'est pas « disparu » ;
 *  - plafond : si plus de la moitié des pistes d'une zone (et plus de 20) disparaissent d'un coup, rien n'est supprimé
 *    (lastScanError l'explique). Un scan demandé explicitement sur une zone vérifiée (témoin conforme) confirme.
 */
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { LibraryStats, ScanStatus } from '@eundem/shared';
import type { EventBus } from '../bus.js';
import type { Logger } from '../context.js';
import { transaction } from '../db/database.js';
import type { CoverStore } from './covers.js';
import { quickFingerprint } from './fingerprint.js';
import { errorMessage, isAbortError, runPool, throwIfAborted } from './fsutil.js';
import type { Indexer, TrackInput } from './indexer.js';
import { audioMime, readTrackMetadata } from './metadata.js';
import { findLyricsFile, listZone, type ListedAudio, type ZoneListing } from './walker.js';
import type { ZoneManager, ZoneRow } from './zones.js';

const BATCH_SIZE = 50;
const PARSE_CONCURRENCY = 4;
const PROGRESS_INTERVAL_MS = 250;
/** Plafond de suppression par zone et par scan (voir l'en-tête). */
export const DEFAULT_REMOVAL_CAP = { minTracks: 20, ratio: 0.5 } as const;

export function idleScanStatus(): ScanStatus {
  return {
    running: false,
    zoneId: null,
    phase: 'idle',
    processed: 0,
    total: 0,
    added: 0,
    updated: 0,
    removed: 0,
    relinked: 0,
    errors: 0,
    startedAt: null,
    finishedAt: null,
    currentFile: null,
  };
}

interface ExistingTrack {
  id: string;
  rel_path: string;
  size: number;
  mtime: number;
  fingerprint: string | null;
  cover_source: string | null;
  lyrics_path: string | null;
}

interface ReadJob {
  zone: ZoneRow;
  listing: ZoneListing;
  file: ListedAudio;
  id: string | null;
  kind: 'new' | 'changed' | 'relinked';
  fingerprint: string | null;
  addedAt: number;
}

interface QuickJob {
  id: string;
  zone: ZoneRow;
  lyricsPath?: string | null;
  cover?: { absPath: string; signature: string } | null;
}

interface ZoneWork {
  zone: ZoneRow;
  /** Témoin de zone conforme au début du scan. */
  verified: boolean;
  /** Pistes de la zone dans l'index au début du scan. */
  indexed: number;
  /** Fichiers audio trouvés par le parcours. */
  listed: number;
  toRead: ReadJob[];
  quick: QuickJob[];
  missing: ExistingTrack[];
}

export interface ScannerDeps {
  db: DatabaseSync;
  bus: EventBus;
  log: Logger;
  zones: ZoneManager;
  covers: CoverStore;
  indexer: Indexer;
  stats: () => LibraryStats;
  /** Appelé quand plus aucun scan n'est en cours ni en attente (planification du suivant). */
  onIdle?: () => void;
  /** Plafond de suppression (défaut : plus de 20 pistes ET plus de 50 % de la zone). */
  removalCap?: { minTracks: number; ratio: number };
}

export interface ScanRequest {
  zoneId?: string | null;
  full?: boolean;
  /**
   * Demande explicite (bouton « Rescanner ») : sur une zone vérifiée, les suppressions au-delà du plafond sont
   * appliquées. Les scans automatiques (démarrage, périodique, après envoi) s'arrêtent au plafond.
   */
  confirm?: boolean;
}

export class Scanner {
  private status: ScanStatus = idleScanStatus();
  private current: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private pending: { zoneIds: Set<string> | null; full: boolean; confirm: boolean } | null = null;
  private stopped = false;
  private lastEmit = 0;
  private emitTimer: NodeJS.Timeout | null = null;
  /** Fichiers illisibles déjà vus (zone/chemin → taille:mtime) : inutile de les relire à chaque scan. */
  private readonly failed = new Map<string, string>();

  private readonly removalCap: { minTracks: number; ratio: number };

  constructor(private readonly deps: ScannerDeps) {
    this.removalCap = deps.removalCap ?? DEFAULT_REMOVAL_CAP;
  }

  getStatus(): ScanStatus {
    return { ...this.status };
  }

  isRunning(): boolean {
    return this.current !== null;
  }

  /** Zone en cours de traitement (statut « scanning »). */
  isScanningZone(zoneId: string): boolean {
    return this.current !== null && this.status.zoneId === zoneId;
  }

  /** Demande un scan ; s'il y en a déjà un, la demande est fusionnée et lancée juste après. */
  request(req: ScanRequest = {}): ScanStatus {
    if (this.stopped) return this.getStatus();
    const zoneIds = req.zoneId ? new Set([req.zoneId]) : null;
    if (this.current) {
      if (!this.pending) {
        this.pending = { zoneIds, full: !!req.full, confirm: !!req.confirm };
      } else {
        this.pending.full ||= !!req.full;
        this.pending.confirm ||= !!req.confirm;
        if (this.pending.zoneIds === null || zoneIds === null) this.pending.zoneIds = null;
        else for (const z of zoneIds) this.pending.zoneIds.add(z);
      }
      return this.getStatus();
    }
    this.launch(zoneIds, !!req.full, !!req.confirm);
    return this.getStatus();
  }

  /** Attend la fin du scan en cours et des scans en attente. */
  async whenIdle(): Promise<void> {
    while (this.current) await this.current;
  }

  /** Annule le scan en cours (et ceux en attente) puis attend qu'il s'arrête. */
  async cancel(): Promise<void> {
    this.pending = null;
    this.controller?.abort();
    while (this.current) await this.current;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    await this.cancel();
  }

  private launch(zoneIds: Set<string> | null, full: boolean, confirm: boolean): void {
    const controller = new AbortController();
    this.controller = controller;
    this.status = { ...idleScanStatus(), running: true, phase: 'listing', startedAt: Date.now() };
    this.emit(true);
    this.current = this.run(zoneIds, full, confirm, controller.signal)
      .catch((err: unknown) => {
        if (!isAbortError(err)) this.deps.log.error({ err }, 'Scan de la bibliothèque en échec');
      })
      .finally(() => {
        Object.assign(this.status, { running: false, phase: 'idle', zoneId: null, currentFile: null, finishedAt: Date.now() });
        this.emit(true);
        this.current = null;
        this.controller = null;
        const next = this.pending;
        this.pending = null;
        if (next && !this.stopped) this.launch(next.zoneIds, next.full, next.confirm);
        else if (!this.stopped) this.deps.onIdle?.();
      });
  }

  private emit(force = false): void {
    const now = Date.now();
    const send = () => {
      this.emitTimer = null;
      this.lastEmit = Date.now();
      this.deps.bus.emit('scan.progress', this.getStatus());
    };
    if (force || now - this.lastEmit >= PROGRESS_INTERVAL_MS) {
      if (this.emitTimer) clearTimeout(this.emitTimer);
      send();
    } else if (!this.emitTimer) {
      this.emitTimer = setTimeout(send, PROGRESS_INTERVAL_MS - (now - this.lastEmit));
      this.emitTimer.unref?.();
    }
  }

  private async run(zoneIds: Set<string> | null, full: boolean, confirm: boolean, signal: AbortSignal): Promise<void> {
    const { db, zones, indexer, covers, bus, log } = this.deps;
    const st = this.status;
    const startedAt = Date.now();
    const work: ZoneWork[] = [];

    /* ---------------------------------------------------------------- 1. listing */
    for (const zone of zones.scanTargets(zoneIds)) {
      throwIfAborted(signal);
      st.zoneId = zone.id;
      st.phase = 'listing';
      st.currentFile = null;
      this.emit(true);
      const available = await zones.checkAvailable(zone);
      if (!available.ok) {
        zones.setScanResult(zone.id, available.error);
        log.warn(`Zone « ${zone.name} » indisponible : ${available.error}`);
        continue;
      }
      // Instantané de l'index AVANT le parcours : une piste créée pendant le parcours (envoi qui se termine) n'en fait
      // pas partie et ne peut donc pas être déclarée disparue par ce scan.
      const existing = db
        .prepare('SELECT id, rel_path, size, mtime, fingerprint, cover_source, lyrics_path FROM tracks WHERE zone_id = ?')
        .all(zone.id) as unknown as ExistingTrack[];
      let listing: ZoneListing;
      try {
        listing = await listZone(zone.path, {
          signal,
          onProgress: (found) => {
            st.processed = found;
            this.emit();
          },
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        zones.setScanResult(zone.id, `Lecture du dossier impossible : ${errorMessage(err)}`);
        continue;
      }
      // Plus aucun fichier audio : zone démontée, ou tout a été supprimé. Seul un scan demandé explicitement sur une zone
      // vérifiée (témoin conforme : c'est bien le bon dossier) peut confirmer la seconde hypothèse.
      if (listing.files.length === 0 && existing.length > 0 && !(confirm && available.verified)) {
        zones.setScanResult(
          zone.id,
          available.verified
            ? "Le dossier est vide (plus aucun morceau) : rien n'a été supprimé par prudence. Si c'est voulu, relance un scan de la zone pour confirmer."
            : 'Le dossier est vide : la zone semble démontée, ses morceaux sont conservés.',
        );
        log.warn(`Zone « ${zone.name} » vide alors que ${existing.length} morceaux sont indexés : rien n'est supprimé.`);
        continue;
      }
      work.push(this.diff(zone, listing, existing, full, available.verified));
    }

    /* ----------------------------------------------------------------- 2. relink */
    await this.relink(work, signal);

    /* --------------------------------------------------------------- 3. lecture */
    const jobs = work.flatMap((w) => w.toRead);
    st.phase = 'reading';
    st.processed = 0;
    st.total = jobs.length;
    this.emit(true);
    const folderCovers = new Map<string, Promise<string | null>>();
    const folderCover = (fc: { absPath: string; signature: string }) => {
      let p = folderCovers.get(fc.signature);
      if (!p) folderCovers.set(fc.signature, (p = covers.saveFile(fc.absPath)));
      return p;
    };

    let batch: Array<{ job: ReadJob; input: TrackInput }> = [];
    const flushBatch = () => {
      if (batch.length === 0) return;
      const items = batch;
      batch = [];
      transaction(db, () => {
        for (const { job, input } of items) {
          const { created } = indexer.upsert(input, job.id);
          if (job.kind === 'relinked') st.relinked++;
          else if (created) st.added++;
          else st.updated++;
        }
        indexer.flush();
      });
    };

    try {
      await runPool(jobs, PARSE_CONCURRENCY, async (job) => {
        throwIfAborted(signal);
        st.zoneId = job.zone.id;
        st.currentFile = job.file.relPath;
        const failKey = `${job.zone.id}/${job.file.relPath}`;
        try {
          const input = await this.prepare(job, folderCover);
          batch.push({ job, input });
          this.failed.delete(failKey);
        } catch (err) {
          if (isAbortError(err)) throw err;
          st.errors++;
          this.failed.set(failKey, `${job.file.size}:${job.file.mtime}`);
          log.warn(`Fichier ignoré (${job.file.relPath}) : ${errorMessage(err)}`);
        }
        st.processed++;
        if (batch.length >= BATCH_SIZE) flushBatch();
        this.emit();
      });
    } finally {
      // Même en cas d'annulation, ce qui a été lu est valide : on l'enregistre.
      flushBatch();
    }

    // Paroles / image de dossier apparues ou modifiées sans toucher au fichier audio.
    const quick = work.flatMap((w) => w.quick);
    let quickChanges = 0;
    if (quick.length > 0) {
      const resolved: Array<{ job: QuickJob; coverId?: string | null }> = [];
      for (const job of quick) {
        throwIfAborted(signal);
        if (job.cover === undefined) resolved.push({ job });
        else resolved.push({ job, coverId: job.cover ? await folderCover(job.cover) : null });
      }
      transaction(db, () => {
        for (const { job, coverId } of resolved) {
          if (job.lyricsPath !== undefined) indexer.setLyrics(job.id, job.lyricsPath);
          // La signature est gardée même si l'image est illisible : on ne la relira qu'une fois modifiée.
          if (job.cover !== undefined) indexer.setCover(job.id, coverId ?? null, job.cover?.signature ?? null);
          quickChanges++;
        }
        indexer.flush();
      });
    }

    /* ------------------------------------------------------------- 4. nettoyage */
    throwIfAborted(signal);
    st.phase = 'cleaning';
    st.currentFile = null;
    this.emit(true);
    const zoneErrors = new Map<string, string>();
    const candidates: string[] = [];
    for (const w of work) {
      if (w.missing.length === 0) continue;
      if (zones.quarantined(w.zone.id)) {
        zoneErrors.set(w.zone.id, "Le dossier a cessé de répondre pendant le scan : rien n'a été supprimé.");
        continue;
      }
      const { minTracks, ratio } = this.removalCap;
      const overCap = w.missing.length > minTracks && w.missing.length > w.indexed * ratio;
      if (overCap && !(confirm && w.verified)) {
        const message =
          `${w.missing.length} morceaux sur ${w.indexed} semblent avoir disparu : rien n'a été supprimé par prudence. ` +
          (w.verified
            ? "Si c'est voulu, relance un scan de la zone pour confirmer."
            : 'Vérifie que le partage est bien monté (zone non vérifiée : témoin .eundem-zone absent). ' +
              "Si c'est voulu, réenregistre le chemin de la zone pour la valider, puis relance un scan.");
        zoneErrors.set(w.zone.id, message);
        log.warn(`Zone « ${w.zone.name} » : ${message}`);
        continue;
      }
      for (const m of w.missing) candidates.push(m.id);
    }
    if (candidates.length > 0) {
      let result: { removed: string[]; entries: number } = { removed: [], entries: 0 };
      transaction(db, () => {
        // Une piste réindexée depuis le début du scan (envoi, relink concurrent…) n'est pas supprimée.
        result = indexer.remove(candidates, { olderThan: startedAt });
        indexer.flush();
      });
      st.removed = result.removed.length;
      if (result.removed.length > 0) bus.emit('tracks.removed', { trackIds: result.removed });
      if (result.entries > 0) bus.emit('playlists.changed', {});
    }
    await covers.cleanupOrphans().catch((err: unknown) => log.warn({ err }, 'Nettoyage des pochettes impossible'));
    // Zone sans témoin dont le parcours est cohérent (non vide, sous le plafond) : le dossier est bien la zone.
    for (const w of work) {
      if (w.verified || w.listed === 0 || zoneErrors.has(w.zone.id) || zones.quarantined(w.zone.id)) continue;
      const now = zones.get(w.zone.id);
      if (now && now.path === w.zone.path && now.enabled === 1) await zones.writeMarker(now);
    }
    const finishedAt = Date.now();
    for (const w of work) zones.setScanResult(w.zone.id, zoneErrors.get(w.zone.id) ?? null, finishedAt);

    const changes = st.added + st.updated + st.removed + st.relinked + quickChanges;
    log.info(
      `Scan terminé en ${((finishedAt - startedAt) / 1000).toFixed(1)} s : ${st.added} ajoutés, ${st.updated} mis à jour, ` +
        `${st.relinked} déplacés, ${st.removed} supprimés, ${st.errors} erreurs.`,
    );
    if (changes > 0) bus.emit('library.changed', { reason: 'scan', stats: this.deps.stats() });
  }

  private diff(zone: ZoneRow, listing: ZoneListing, existing: ExistingTrack[], full: boolean, verified: boolean): ZoneWork {
    const byPath = new Map(existing.map((r) => [r.rel_path, r]));
    const seen = new Set<string>();
    const now = Date.now();
    // Premier import d'une zone : la date d'ajout suit la date du fichier (« Ajoutés récemment » utile d'emblée).
    const initialImport = existing.length === 0;
    const work: ZoneWork = {
      zone,
      verified,
      indexed: existing.length,
      listed: listing.files.length,
      toRead: [],
      quick: [],
      missing: [],
    };
    for (const file of listing.files) {
      const row = byPath.get(file.relPath);
      const addedAt = initialImport ? Math.min(file.mtime || now, now) : now;
      // Illisible au scan précédent avec la même taille et la même date : inutile de le relire (hors scan complet).
      const knownBad = !full && this.failed.get(`${zone.id}/${file.relPath}`) === `${file.size}:${file.mtime}`;
      if (row) {
        seen.add(file.relPath);
        if (full || row.size !== file.size || row.mtime !== file.mtime) {
          if (!knownBad) work.toRead.push({ zone, listing, file, id: row.id, kind: 'changed', fingerprint: null, addedAt });
          continue;
        }
        const lrc = findLyricsFile(listing, file);
        const job: QuickJob = { id: row.id, zone };
        if ((row.lyrics_path ?? null) !== lrc) job.lyricsPath = lrc;
        if (!listing.uncertainCovers.has(file.dir)) {
          const folder = listing.covers.get(file.dir) ?? null;
          if (row.cover_source !== 'embedded' && (row.cover_source ?? null) !== (folder?.signature ?? null)) job.cover = folder;
        }
        if (job.lyricsPath !== undefined || job.cover !== undefined) work.quick.push(job);
        continue;
      }
      if (knownBad) continue;
      work.toRead.push({ zone, listing, file, id: null, kind: 'new', fingerprint: null, addedAt });
    }
    const failedDirs = listing.failedDirs;
    work.missing = existing.filter(
      (r) =>
        !seen.has(r.rel_path) &&
        !listing.failedFiles.has(r.rel_path) &&
        !failedDirs.some((d) => d === '' || r.rel_path === d || r.rel_path.startsWith(`${d}/`)),
    );
    return work;
  }

  /** Associe les fichiers nouveaux aux pistes disparues de même empreinte (toutes zones du scan confondues). */
  private async relink(work: ZoneWork[], signal: AbortSignal): Promise<void> {
    const missing = work.flatMap((w) => w.missing.map((m) => ({ m, w })));
    if (missing.length === 0) return;
    const bySize = new Map<number, Array<{ m: ExistingTrack; w: ZoneWork }>>();
    for (const x of missing) {
      const list = bySize.get(x.m.size) ?? [];
      list.push(x);
      bySize.set(x.m.size, list);
    }
    const candidates = work.flatMap((w) => w.toRead).filter((j) => j.kind === 'new' && bySize.has(j.file.size));
    if (candidates.length === 0) return;
    const fingerprints = await runPool(candidates, PARSE_CONCURRENCY, async (j) => {
      throwIfAborted(signal);
      try {
        return await quickFingerprint(j.file.absPath, j.file.size);
      } catch {
        return null;
      }
    });
    const relinks: Array<{ id: string; zoneId: string; relPath: string }> = [];
    candidates.forEach((job, i) => {
      const fp = fingerprints[i];
      if (!fp) return;
      job.fingerprint = fp;
      const list = bySize.get(job.file.size) ?? [];
      const matches = list.filter((x) => x.m.fingerprint === fp);
      if (matches.length === 0) return;
      const base = path.posix.basename(job.file.relPath).toLowerCase();
      const chosen = matches.find((x) => path.posix.basename(x.m.rel_path).toLowerCase() === base) ?? matches[0]!;
      list.splice(list.indexOf(chosen), 1);
      chosen.w.missing.splice(chosen.w.missing.indexOf(chosen.m), 1);
      job.id = chosen.m.id;
      job.kind = 'relinked';
      relinks.push({ id: chosen.m.id, zoneId: job.zone.id, relPath: job.file.relPath });
    });
    if (relinks.length === 0) return;
    transaction(this.deps.db, () => {
      for (const r of relinks) this.deps.indexer.relink(r.id, r.zoneId, r.relPath);
      this.deps.indexer.flush();
    });
    this.deps.log.info(`${relinks.length} morceau(x) déplacé(s) ou renommé(s) retrouvé(s).`);
  }

  private async prepare(
    job: ReadJob,
    folderCover: (fc: { absPath: string; signature: string }) => Promise<string | null>,
  ): Promise<TrackInput> {
    const { file, listing } = job;
    const meta = await readTrackMetadata(file.absPath, file.relPath);
    const fingerprint = job.fingerprint ?? (await quickFingerprint(file.absPath, file.size));
    let coverId: string | null = null;
    let coverSource: string | null = null;
    if (meta.picture) {
      coverId = await this.deps.covers.save(meta.picture.data);
      if (coverId) coverSource = 'embedded';
    }
    meta.picture = null; // libère la mémoire avant l'écriture du lot
    if (!coverId) {
      const fc = listing.covers.get(file.dir);
      if (fc) {
        coverId = await folderCover(fc);
        if (coverId) coverSource = fc.signature;
      }
    }
    return {
      zoneId: job.zone.id,
      relPath: file.relPath,
      size: file.size,
      mtime: file.mtime,
      fingerprint,
      mime: audioMime(path.extname(file.relPath), meta.container),
      meta,
      coverId,
      coverSource,
      lyricsPath: findLyricsFile(listing, file),
      addedAt: job.addedAt,
    };
  }
}
