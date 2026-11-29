/**
 * Zones de stockage (ARCHITECTURE §3.3) : CRUD, validation des chemins, statut et espace disque.
 *
 * Partage non monté : un point de montage CIFS vide (montage en échec avec `nofail`) est un dossier parfaitement
 * lisible. Pour ne pas le prendre pour la zone :
 *  - un fichier témoin caché `.eundem-zone` (jeton aléatoire, également gardé dans kv) est écrit dans la zone dès
 *    qu'elle a du contenu (création, scan non vide et cohérent, chemin réenregistré par un admin) — jamais dans un
 *    dossier vide, pour ne pas « valider » un point de montage nu ;
 *  - zone ayant des pistes indexées dont le témoin a disparu, ou dont le témoin porte un autre jeton (témoin resté dans
 *    le point de montage local) → « missing » : pas de nettoyage au scan, envois refusés ;
 *  - zone sans témoin connu (indexée avant l'arrivée des témoins, partage en lecture seule) → repli : dossier sans
 *    entrée visible = « missing ». Une telle zone est « disponible mais non vérifiée » : scans plafonnés, envois refusés
 *    tant qu'elle a des pistes.
 *
 * Délais : sur un partage CIFS qui ne répond plus, un appel fs reste bloqué dans le pool de threads de libuv même après
 * notre délai. On ne lance donc qu'UNE sonde à la fois par zone, et une zone qui a dépassé le délai est mise en
 * quarantaine (« missing » sans toucher au disque) pendant quelques dizaines de secondes.
 */
import { opendir, readFile, realpath, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Zone, ZoneStatus } from '@eundem/shared';
import type { BootstrapZone } from '../config.js';
import type { Logger } from '../context.js';
import { transaction } from '../db/database.js';
import { kvGet, kvSet } from '../db/kv.js';
import { badRequest, conflict, notFound } from '../errors.js';
import {
  errorCode,
  errorMessage,
  isNotFoundError,
  isSameOrInside,
  KeyedMutex,
  probeDir,
  TimeoutError,
  withTimeout,
  writeFileAtomic,
} from './fsutil.js';
import { hashId, randomId } from './ids.js';
import { bodyObject, optionalBoolean, optionalNullableString, optionalPath, optionalString, requiredPath, requiredString } from './validate.js';
import { isIgnoredName } from './walker.js';

const FS_TIMEOUT_MS = 5000;
const QUARANTINE_MS = 45_000;

/** Fichier témoin (caché : ignoré par le scanner et l'explorateur). */
export const ZONE_MARKER = '.eundem-zone';
/** kv : jeton attendu dans le témoin de chaque zone (id de zone → jeton). */
export const ZONE_MARKERS_KEY = 'library.zoneMarkers';

export interface ZoneRow {
  id: string;
  name: string;
  path: string;
  enabled: number;
  is_upload_target: number;
  organize_uploads: number;
  access_hint: string | null;
  last_scan_at: number | null;
  last_scan_error: string | null;
  created_at: number;
}

/**
 * `verified` : le témoin de la zone est présent et correspond (le dossier est bien celui de la zone). Une zone
 * disponible mais non vérifiée n'a aucun témoin connu (zone neuve, ancienne zone, partage en lecture seule).
 */
export type Availability =
  | { ok: true; real: string; verified: boolean }
  | { ok: false; status: 'missing' | 'unreadable'; error: string };

export interface ZoneManagerDeps {
  db: DatabaseSync;
  log: Logger;
  isScanning: (zoneId: string) => boolean;
  /** Délai des opérations de vérification (défaut 5 s). */
  fsTimeoutMs?: number;
  /** Durée de la quarantaine après un dépassement de délai (défaut 45 s). */
  quarantineMs?: number;
}

type MarkerState = 'valid' | 'foreign' | 'absent' | 'unknown';

const MSG_TIMEOUT = 'Le dossier ne répond pas (NAS injoignable ?).';
const MSG_MARKER_ABSENT =
  'Témoin de zone (.eundem-zone) introuvable : partage non monté ? Les morceaux sont conservés. ' +
  'Si le dossier est bien le bon, réenregistre le chemin de la zone pour le revalider.';
const MSG_MARKER_FOREIGN =
  'Ce dossier ne correspond pas à la zone (témoin .eundem-zone différent) : partage non monté ? Les morceaux sont conservés. ' +
  'Si le dossier est bien le bon, réenregistre le chemin de la zone pour le revalider.';
const MSG_EMPTY_ROOT = 'Le dossier est vide : partage non monté ? Les morceaux de la zone sont conservés.';
const MARKER_NOTE = 'Témoin Eundem : permet de reconnaître cette zone et de détecter un partage non monté. Ne pas supprimer.';

function availabilityError(err: unknown): Availability {
  const code = errorCode(err);
  if (err instanceof TimeoutError) return { ok: false, status: 'missing', error: MSG_TIMEOUT };
  if (code === 'EACCES' || code === 'EPERM') {
    return { ok: false, status: 'unreadable', error: 'Dossier illisible par le serveur (droits ?).' };
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return { ok: false, status: 'missing', error: 'Dossier introuvable (NAS éteint ou partage non monté ?).' };
  }
  return { ok: false, status: 'unreadable', error: `Dossier inaccessible : ${errorMessage(err)}` };
}

/** Le dossier contient-il au moins une entrée visible (hors fichiers cachés, corbeilles, .eundem-tmp…) ? */
async function dirHasVisibleEntry(dirPath: string, ms: number): Promise<boolean> {
  const work = (async () => {
    const dir = await opendir(dirPath);
    try {
      for (;;) {
        const entry = await dir.read();
        if (entry === null) return false;
        if (!isIgnoredName(entry.name)) return true;
      }
    } finally {
      await dir.close().catch(() => {});
    }
  })();
  return withTimeout(work, ms);
}

export class ZoneManager {
  private readonly realCache = new Map<string, { path: string; real: string }>();
  /** Sonde en cours par zone (réutilisée : jamais deux sondes simultanées sur un même partage). */
  private readonly probes = new Map<string, Promise<Availability>>();
  /** Zones en quarantaine après un dépassement de délai : id → fin (ms epoch). */
  private readonly quarantine = new Map<string, number>();
  private readonly markerLock = new KeyedMutex();
  readonly fsTimeoutMs: number;
  private readonly quarantineMs: number;

  constructor(private readonly deps: ZoneManagerDeps) {
    this.fsTimeoutMs = deps.fsTimeoutMs ?? FS_TIMEOUT_MS;
    this.quarantineMs = deps.quarantineMs ?? QUARANTINE_MS;
  }

  rows(): ZoneRow[] {
    return this.deps.db.prepare('SELECT * FROM zones ORDER BY created_at, rowid').all() as unknown as ZoneRow[];
  }

  get(id: string): ZoneRow | null {
    return (this.deps.db.prepare('SELECT * FROM zones WHERE id = ?').get(id) as unknown as ZoneRow | undefined) ?? null;
  }

  require(id: string): ZoneRow {
    const z = this.get(id);
    if (!z) throw notFound('Zone introuvable.');
    return z;
  }

  /** Zones actives à scanner (toutes, ou celles demandées). */
  scanTargets(ids: Set<string> | null): ZoneRow[] {
    return this.rows().filter((z) => z.enabled === 1 && (ids === null || ids.has(z.id)));
  }

  /** Zone de destination des envois : la zone demandée, sinon la zone d'envoi, sinon la première zone active. */
  uploadZone(zoneId?: string | null): ZoneRow | null {
    if (zoneId) {
      const z = this.get(zoneId);
      return z && z.enabled === 1 ? z : null;
    }
    const rows = this.rows().filter((z) => z.enabled === 1);
    return rows.find((z) => z.is_upload_target === 1) ?? rows[0] ?? null;
  }

  hasTracks(zoneId: string): boolean {
    return !!this.deps.db.prepare('SELECT 1 AS x FROM tracks WHERE zone_id = ? LIMIT 1').get(zoneId);
  }

  /* ------------------------------------------------------------ délais */

  /** Zone en quarantaine (délai dépassé récemment) : indisponibilité à renvoyer sans toucher au disque, sinon null. */
  quarantined(zoneId: string): Availability | null {
    const until = this.quarantine.get(zoneId);
    if (until === undefined) return null;
    if (Date.now() >= until) {
      this.quarantine.delete(zoneId);
      return null;
    }
    return { ok: false, status: 'missing', error: MSG_TIMEOUT };
  }

  /** Un accès à la zone a dépassé le délai : quarantaine (les appels suivants n'occupent plus le pool de threads). */
  noteTimeout(zone: ZoneRow): void {
    if (!this.quarantined(zone.id)) {
      this.deps.log.warn(
        `Zone « ${zone.name} » : le dossier ne répond plus, accès suspendus pendant ${Math.round(this.quarantineMs / 1000)} s.`,
      );
    }
    this.quarantine.set(zone.id, Date.now() + this.quarantineMs);
  }

  /* ------------------------------------------------------- disponibilité */

  /**
   * Le dossier de la zone est-il accessible, et est-ce bien la zone ? (délais, sonde unique par zone, quarantaine).
   */
  async checkAvailable(zone: ZoneRow): Promise<Availability> {
    const q = this.quarantined(zone.id);
    if (q) return q;
    const key = `${zone.id}\u0000${zone.path}`;
    const inflight = this.probes.get(key);
    if (inflight) return inflight;
    const probe = this.probe(zone).finally(() => this.probes.delete(key));
    this.probes.set(key, probe);
    return probe;
  }

  private async probe(zone: ZoneRow): Promise<Availability> {
    const ms = this.fsTimeoutMs;
    try {
      const st = await withTimeout(stat(zone.path), ms);
      if (!st.isDirectory()) return { ok: false, status: 'missing', error: "Le chemin de la zone n'est plus un dossier." };
      await probeDir(zone.path, ms);
      const real = await withTimeout(realpath(zone.path), ms);
      this.realCache.set(zone.id, { path: zone.path, real });
      const marker = await this.markerState(zone);
      if (marker === 'valid') return { ok: true, real, verified: true };
      // Rien d'indexé : rien à protéger.
      if (!this.hasTracks(zone.id)) return { ok: true, real, verified: false };
      if (marker === 'absent') return { ok: false, status: 'missing', error: MSG_MARKER_ABSENT };
      if (marker === 'foreign') return { ok: false, status: 'missing', error: MSG_MARKER_FOREIGN };
      // Aucun témoin connu (ancienne zone, partage en lecture seule) : un dossier vide est un montage absent.
      if (!(await dirHasVisibleEntry(zone.path, ms))) return { ok: false, status: 'missing', error: MSG_EMPTY_ROOT };
      return { ok: true, real, verified: false };
    } catch (err) {
      if (err instanceof TimeoutError) this.noteTimeout(zone);
      return availabilityError(err);
    }
  }

  /** Chemin réel (symlinks résolus) de la racine d'une zone, mis en cache. */
  async realRoot(zone: ZoneRow): Promise<string> {
    const cached = this.realCache.get(zone.id);
    if (cached && cached.path === zone.path) return cached.real;
    try {
      const real = await withTimeout(realpath(zone.path), this.fsTimeoutMs);
      this.realCache.set(zone.id, { path: zone.path, real });
      return real;
    } catch (err) {
      if (err instanceof TimeoutError) this.noteTimeout(zone);
      throw err;
    }
  }

  async status(zone: ZoneRow): Promise<ZoneStatus> {
    if (zone.enabled !== 1) return 'disabled';
    if (this.deps.isScanning(zone.id)) return 'scanning';
    const a = await this.checkAvailable(zone);
    return a.ok ? 'ok' : a.status;
  }

  /* ------------------------------------------------------------- témoin */

  /** Jetons attendus (lus dans kv à chaque fois : petite valeur, et jamais périmée). */
  private markerTokens(): Record<string, string> {
    const stored = kvGet<unknown>(this.deps.db, ZONE_MARKERS_KEY);
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...(stored as Record<string, string>) } : {};
  }

  private setMarkerToken(zoneId: string, token: string | null): void {
    const tokens = this.markerTokens();
    if (token === null) {
      if (!(zoneId in tokens)) return;
      delete tokens[zoneId];
    } else {
      tokens[zoneId] = token;
    }
    kvSet(this.deps.db, ZONE_MARKERS_KEY, tokens);
  }

  /** Jeton lu dans le témoin d'un dossier : undefined = pas de témoin ; null = témoin illisible ou invalide. */
  private async readMarkerToken(dir: string): Promise<string | null | undefined> {
    let raw: string;
    try {
      raw = await withTimeout(readFile(path.join(dir, ZONE_MARKER), 'utf8'), this.fsTimeoutMs);
    } catch (err) {
      if (isNotFoundError(err)) return undefined;
      if (errorCode(err) === 'EISDIR') return null;
      throw err;
    }
    try {
      const parsed = JSON.parse(raw) as { token?: unknown } | null;
      return typeof parsed?.token === 'string' ? parsed.token : null;
    } catch {
      return null;
    }
  }

  private async markerState(zone: ZoneRow): Promise<MarkerState> {
    const expected = this.markerTokens()[zone.id];
    if (!expected) return 'unknown';
    const token = await this.readMarkerToken(zone.path);
    if (token === undefined) return 'absent';
    return token === expected ? 'valid' : 'foreign';
  }

  /** Le témoin de la zone est-il présent et conforme ? */
  async isVerified(zone: ZoneRow): Promise<boolean> {
    try {
      return (await this.markerState(zone)) === 'valid';
    } catch {
      return false;
    }
  }

  /**
   * Écrit un nouveau témoin (jeton neuf) dans la zone, seulement si le dossier a du contenu visible : un point de
   * montage vide ne doit jamais être « validé ». Renvoie false si rien n'a été écrit (dossier vide, lecture seule…).
   */
  async writeMarker(zone: ZoneRow): Promise<boolean> {
    // Écritures sérialisées par zone : le fichier et le jeton gardé dans kv restent cohérents.
    return this.markerLock.run(zone.id, async () => {
      try {
        if (!(await dirHasVisibleEntry(zone.path, this.fsTimeoutMs))) return false;
        const token = randomId(16);
        const body = JSON.stringify({ app: 'eundem', zoneId: zone.id, token, createdAt: new Date().toISOString(), note: MARKER_NOTE }, null, 2);
        await writeFileAtomic(path.join(zone.path, ZONE_MARKER), Buffer.from(`${body}\n`, 'utf8'));
        this.setMarkerToken(zone.id, token);
        return true;
      } catch (err) {
        this.deps.log.debug(`Témoin non écrit pour la zone « ${zone.name} » : ${errorMessage(err)}`);
        return false;
      }
    });
  }

  /** Oublie le témoin attendu : la zone redevient « non vérifiée ». */
  private dropMarker(zoneId: string): void {
    this.setMarkerToken(zoneId, null);
  }

  /* -------------------------------------------------------------- lecture */

  setScanResult(id: string, error: string | null, at: number = Date.now()): void {
    if (error === null) this.deps.db.prepare('UPDATE zones SET last_scan_at = ?, last_scan_error = NULL WHERE id = ?').run(at, id);
    else this.deps.db.prepare('UPDATE zones SET last_scan_at = ?, last_scan_error = ? WHERE id = ?').run(at, error, id);
  }

  async toZone(row: ZoneRow, counts?: { n: number; size: number }): Promise<Zone> {
    const c =
      counts ??
      (this.deps.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size FROM tracks WHERE zone_id = ?').get(row.id) as {
        n: number;
        size: number;
      });
    const status = await this.status(row);
    let freeBytes: number | null = null;
    let totalBytes: number | null = null;
    if ((status === 'ok' || status === 'scanning') && !this.quarantined(row.id)) {
      try {
        const fs = await withTimeout(statfs(row.path), this.fsTimeoutMs);
        freeBytes = Number(fs.bavail) * Number(fs.bsize);
        totalBytes = Number(fs.blocks) * Number(fs.bsize);
      } catch (err) {
        if (err instanceof TimeoutError) this.noteTimeout(row);
        /* espace inconnu */
      }
    }
    return {
      id: row.id,
      name: row.name,
      path: row.path,
      enabled: row.enabled === 1,
      isUploadTarget: row.is_upload_target === 1,
      organizeUploads: row.organize_uploads === 1,
      accessHint: row.access_hint,
      status,
      trackCount: c.n,
      sizeBytes: c.size,
      freeBytes,
      totalBytes,
      lastScanAt: row.last_scan_at,
      lastScanError: row.last_scan_error,
    };
  }

  async list(): Promise<Zone[]> {
    const counts = new Map(
      (
        this.deps.db.prepare('SELECT zone_id, COUNT(*) AS n, COALESCE(SUM(size), 0) AS size FROM tracks GROUP BY zone_id').all() as Array<{
          zone_id: string;
          n: number;
          size: number;
        }>
      ).map((r) => [r.zone_id, { n: r.n, size: r.size }]),
    );
    return Promise.all(this.rows().map((z) => this.toZone(z, counts.get(z.id) ?? { n: 0, size: 0 })));
  }

  /* ---------------------------------------------------------------- CRUD */

  /**
   * Valide un chemin de zone : absolu, dossier existant et lisible (sauf `allowMissing`), pas la racine du disque,
   * pas d'imbrication avec une autre zone. Renvoie le chemin normalisé à enregistrer.
   */
  async validatePath(raw: string, opts: { excludeId?: string; allowMissing?: boolean } = {}): Promise<string> {
    if (!path.isAbsolute(raw)) throw badRequest('Le chemin doit être absolu (ex. /srv/musique).');
    const resolved = path.resolve(raw);
    if (path.parse(resolved).root === resolved) throw badRequest('Choisis un dossier plus précis que la racine du disque.');
    const ms = this.fsTimeoutMs;
    let real = resolved;
    const st = await withTimeout(stat(resolved), ms).catch(() => null);
    if (!st) {
      if (!opts.allowMissing) throw badRequest("Ce dossier n'existe pas sur le serveur.");
    } else {
      if (!st.isDirectory()) throw badRequest("Ce chemin n'est pas un dossier.");
      const readable = await probeDir(resolved, ms).then(
        () => true,
        () => false,
      );
      if (!readable && !opts.allowMissing) throw badRequest("Ce dossier n'est pas lisible par le serveur (droits ?).");
      real = await withTimeout(realpath(resolved), ms).catch(() => resolved);
    }
    for (const other of this.rows()) {
      if (other.id === opts.excludeId) continue;
      const candidates = new Set([path.resolve(other.path)]);
      const cached = this.realCache.get(other.id);
      if (cached) candidates.add(cached.real);
      for (const otherPath of candidates) {
        for (const mine of new Set([resolved, real])) {
          const same = isSameOrInside(mine, otherPath) && isSameOrInside(otherPath, mine);
          if (same) throw conflict(`Ce dossier est déjà la zone « ${other.name} ».`);
          if (isSameOrInside(mine, otherPath) || isSameOrInside(otherPath, mine)) {
            throw conflict(`Ce dossier est imbriqué avec la zone « ${other.name} » : choisis un dossier séparé.`);
          }
        }
      }
    }
    return resolved;
  }

  async create(body: unknown, opts: { allowMissing?: boolean } = {}): Promise<ZoneRow> {
    const o = bodyObject(body);
    const name = requiredString(o, 'name', { max: 60 });
    const rawPath = requiredPath(o, 'path', { max: 1024 });
    const organize = optionalBoolean(o, 'organizeUploads') ?? true;
    const accessHint = optionalNullableString(o, 'accessHint', { max: 300 }) ?? null;
    const resolved = await this.validatePath(rawPath, { allowMissing: opts.allowMissing });
    const rows = this.rows();
    const uploadTarget = optionalBoolean(o, 'isUploadTarget') ?? !rows.some((z) => z.is_upload_target === 1);
    let id = hashId(`zone:${resolved}`);
    for (let salt = 1; this.get(id); salt++) id = hashId(`zone:${resolved}#${salt}`);
    transaction(this.deps.db, () => {
      if (uploadTarget) this.deps.db.prepare('UPDATE zones SET is_upload_target = 0').run();
      this.deps.db
        .prepare(
          `INSERT INTO zones (id, name, path, enabled, is_upload_target, organize_uploads, access_hint, created_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(id, name, resolved, uploadTarget ? 1 : 0, organize ? 1 : 0, accessHint, Date.now());
    });
    const row = this.require(id);
    // Témoin écrit tout de suite si le dossier a du contenu (sinon : au premier scan non vide).
    await this.writeMarker(row);
    return row;
  }

  /**
   * Renvoie la zone modifiée, si son chemin ou son activation ont changé, et si son témoin vient d'être (ré)écrit.
   * Enregistrer le chemin (même inchangé) vaut confirmation par l'admin que le dossier est bien la zone : le témoin est
   * réécrit s'il manquait ou ne correspondait plus.
   */
  async update(
    id: string,
    body: unknown,
  ): Promise<{ row: ZoneRow; pathChanged: boolean; enabledChanged: boolean; markerRewritten: boolean }> {
    const current = this.require(id);
    const o = bodyObject(body);
    const name = optionalString(o, 'name', { max: 60 });
    const rawPath = optionalPath(o, 'path', { max: 1024 });
    const organize = optionalBoolean(o, 'organizeUploads');
    const accessHint = optionalNullableString(o, 'accessHint', { max: 300 });
    const uploadTarget = optionalBoolean(o, 'isUploadTarget');
    const enabled = optionalBoolean(o, 'enabled');
    let newPath = current.path;
    if (rawPath !== undefined && path.resolve(rawPath) !== current.path) {
      if (this.deps.isScanning(id)) throw conflict('Un scan est en cours sur cette zone : réessaie dans un instant.');
      newPath = await this.validatePath(rawPath, { excludeId: id });
    }
    transaction(this.deps.db, () => {
      if (uploadTarget === true) this.deps.db.prepare('UPDATE zones SET is_upload_target = 0 WHERE id <> ?').run(id);
      this.deps.db
        .prepare(
          `UPDATE zones SET name = ?, path = ?, organize_uploads = ?, access_hint = ?, is_upload_target = ?, enabled = ?
           WHERE id = ?`,
        )
        .run(
          name ?? current.name,
          newPath,
          organize === undefined ? current.organize_uploads : organize ? 1 : 0,
          accessHint === undefined ? current.access_hint : accessHint,
          uploadTarget === undefined ? current.is_upload_target : uploadTarget ? 1 : 0,
          enabled === undefined ? current.enabled : enabled ? 1 : 0,
          id,
        );
    });
    this.realCache.delete(id);
    const row = this.require(id);
    const pathChanged = newPath !== current.path;
    let markerRewritten = false;
    if (rawPath !== undefined) {
      // L'admin a (ré)enregistré le chemin : on réessaie tout de suite, et le dossier devient la référence de la zone.
      this.quarantine.delete(id);
      if (pathChanged) this.dropMarker(id);
      if (!(await this.isVerified(row))) markerRewritten = await this.writeMarker(row);
    }
    return { row, pathChanged, enabledChanged: row.enabled !== current.enabled, markerRewritten };
  }

  /** La zone est retirée : caches, quarantaine et témoin attendu oubliés (le fichier témoin reste sur le disque). */
  forget(id: string): void {
    this.realCache.delete(id);
    this.quarantine.delete(id);
    this.dropMarker(id);
  }

  /** Au premier démarrage sans zone : crée celles de la configuration (même si le dossier n'est pas encore monté). */
  async bootstrap(zones: BootstrapZone[]): Promise<number> {
    if (this.rows().length > 0 || zones.length === 0) return 0;
    let created = 0;
    for (const [i, z] of zones.entries()) {
      try {
        await this.create({ name: z.name, path: z.path, accessHint: z.accessHint, isUploadTarget: i === 0 }, { allowMissing: true });
        created++;
      } catch (err) {
        this.deps.log.warn(`Zone initiale « ${z.name} » (${z.path}) ignorée : ${errorMessage(err)}`);
      }
    }
    return created;
  }
}
