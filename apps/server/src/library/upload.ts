/**
 * Envois (ARCHITECTURE §3.4) : écriture en flux dans `<zone>/.eundem-tmp/`, lecture des tags, doublon ? (même
 * fichier d'après l'empreinte, ou même titre du même artiste : le nouveau fichier est supprimé, rien n'est ajouté)
 * sinon rangement en `Artiste/Album/NN Titre.ext` (noms assainis Windows/SMB) ou `Envois/AAAA-MM/<nom>`,
 * indexation immédiate.
 *
 * Concurrence : le contrôle de doublon, le choix du nom, le dépôt et l'indexation se font dans une section critique
 * par zone, et le dépôt n'écrase jamais un fichier existant (lien physique, ou copie exclusive si le système de
 * fichiers ne sait pas faire de liens) : deux envois homonymes simultanés donnent « Titre » et « Titre (2) ».
 */
import { constants, createWriteStream } from 'node:fs';
import { copyFile, link, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { Multipart, MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import type { UploadResult } from '@eundem/shared';
import type { AuthService, Logger } from '../context.js';
import { transaction } from '../db/database.js';
import { badRequest, EundemError, unavailable } from '../errors.js';
import type { CoverStore } from './covers.js';
import { quickFingerprint } from './fingerprint.js';
import { errorCode, errorMessage, isSameOrInside, joinRel, type KeyedMutex, zoneWriteError } from './fsutil.js';
import { randomId } from './ids.js';
import { artistIdFor, type Indexer } from './indexer.js';
import { AUDIO_EXTENSIONS, audioMime, readTrackMetadata, type ParsedTrack } from './metadata.js';
import type { SettingsStore } from './settings.js';
import { baseNameNoExt, dirOf, normKey, sanitizeSegment, UNKNOWN_ALBUM, UNKNOWN_ARTIST, UPLOADS_DIR, VARIOUS_ARTISTS } from './text.js';
import { inspectDir } from './walker.js';
import type { ZoneManager, ZoneRow } from './zones.js';

export const UPLOAD_TMP_DIR = '.eundem-tmp';
const STALE_TMP_MS = 24 * 60 * 60 * 1000;
const MAX_NAME_ATTEMPTS = 999;
/** Écart de durée toléré entre deux fichiers du même morceau (encodages, silences de début/fin différents). */
export const SAME_SONG_DURATION_MS = 15_000;
/** Codes de link() voulant dire « pas de liens physiques ici » (CIFS, FAT, autre volume…) : repli sur une copie exclusive. */
const LINK_UNSUPPORTED = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK']);

export interface UploadDeps {
  db: DatabaseSync;
  log: Logger;
  auth: AuthService;
  zones: ZoneManager;
  indexer: Indexer;
  covers: CoverStore;
  settings: SettingsStore;
  /** Section critique par zone, partagée entre les requêtes (Library.uploadLock). */
  lock: KeyedMutex;
}

export interface UploadOutcome {
  results: UploadResult[];
  zoneIds: string[];
}

interface Target {
  zone: ZoneRow;
  root: string;
  tmpDir: string;
  /** Témoin de zone conforme (sinon : zone sans piste, le témoin est écrit après le premier fichier déposé). */
  verified: boolean;
}

/**
 * Piste déjà en bibliothèque portant le même titre chez le même artiste (casse, accents et ponctuation ignorés :
 * « Été Indien » = « ete indien! ») et de durée voisine. Un titre différent (« … (Live) », « … - Remix ») ou une durée
 * nettement différente (deux « Intro » d'albums différents, une version longue) n'est pas un doublon.
 * Sans artiste connu, pas de comparaison : « Piste 01 » d'« Artiste inconnu » ne désigne rien de précis.
 */
export function findSameSong(db: DatabaseSync, meta: Pick<ParsedTrack, 'title' | 'artist' | 'primaryArtist' | 'durationMs'>): { id: string; title: string; artist: string } | null {
  const title = normKey(meta.title);
  const names = [meta.primaryArtist, meta.artist].filter((n) => n && normKey(n) !== normKey(UNKNOWN_ARTIST));
  if (!title || names.length === 0) return null;
  // L'indexeur range la piste sous l'artiste principal ou, parfois, sous le crédit complet : on regarde les deux.
  const ids = [...new Set(names.map(artistIdFor))];
  const rows = db
    .prepare(`SELECT id, title, primary_artist AS artist, duration_ms FROM tracks WHERE artist_id IN (${ids.map(() => '?').join(', ')})`)
    .all(...ids) as Array<{ id: string; title: string; artist: string; duration_ms: number }>;
  return rows.find((r) => normKey(r.title) === title && Math.abs(r.duration_ms - meta.durationMs) <= SAME_SONG_DURATION_MS) ?? null;
}

/** Nom de fichier affichable (sans dossier, sans caractères de contrôle). */
export function uploadDisplayName(filename: string | undefined): string {
  const base = (filename ?? '').split(/[\\/]/).pop() ?? '';
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255) || 'fichier';
}

/** Chemin relatif de destination d'un envoi. */
export function uploadDestination(meta: ParsedTrack, fileName: string, ext: string, organize: boolean, now = new Date()): string {
  if (organize) {
    const artist = sanitizeSegment(meta.compilation ? VARIOUS_ARTISTS : (meta.tagAlbumArtist ?? meta.primaryArtist), UNKNOWN_ARTIST);
    const album = sanitizeSegment(meta.album, UNKNOWN_ALBUM);
    const nn = meta.trackNo ? String(meta.trackNo).padStart(2, '0') : null;
    const prefix = nn ? (meta.discNo && meta.discNo > 1 ? `${meta.discNo}-${nn} ` : `${nn} `) : '';
    return `${artist}/${album}/${sanitizeSegment(`${prefix}${meta.title}`, 'Sans titre', 150)}${ext}`;
  }
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return `${UPLOADS_DIR}/${month}/${sanitizeSegment(baseNameNoExt(fileName), 'Envoi', 150)}${ext}`;
}

/** « Titre.mp3 », n = 2 → « Titre (2).mp3 ». */
export function numberedRelPath(rel: string, n: number | string): string {
  const slash = rel.lastIndexOf('/');
  const dot = rel.lastIndexOf('.');
  const stem = dot > slash ? rel.slice(0, dot) : rel;
  const ext = dot > slash ? rel.slice(dot) : '';
  return `${stem} (${n})${ext}`;
}

/**
 * Dépose `tmp` en `rel` (ou « rel (2) », « rel (3) »… si le nom est pris) SANS jamais écraser un fichier : lien
 * physique (échoue si la destination existe), sinon copie exclusive (COPYFILE_EXCL). Renvoie le chemin relatif retenu.
 */
export async function placeWithoutOverwrite(tmp: string, root: string, rel: string): Promise<string> {
  const first = joinRel(root, rel);
  if (!isSameOrInside(first, root)) throw new Error('Destination hors de la zone.');
  await mkdir(path.dirname(first), { recursive: true });
  let useLink = true;
  for (let i = 1; i <= MAX_NAME_ATTEMPTS + 1; i++) {
    const candidate = i === 1 ? rel : i <= MAX_NAME_ATTEMPTS ? numberedRelPath(rel, i) : numberedRelPath(rel, randomId(4));
    const abs = joinRel(root, candidate);
    try {
      if (useLink) await link(tmp, abs);
      else await copyFile(tmp, abs, constants.COPYFILE_EXCL);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'EEXIST') continue;
      if (useLink && code && LINK_UNSUPPORTED.has(code)) {
        useLink = false;
        i--; // même nom, en copie
        continue;
      }
      // Copie exclusive en échec après création (disque plein…) : le fichier partiel est le nôtre.
      if (!useLink) await rm(abs, { force: true }).catch(() => {});
      throw err;
    }
    await rm(tmp, { force: true }).catch(() => {});
    return candidate;
  }
  throw new Error('Impossible de trouver un nom de fichier libre.');
}

async function drain(stream: Readable): Promise<void> {
  await pipeline(
    stream,
    new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    }),
  ).catch(() => {});
}

async function cleanStaleTmp(tmpDir: string): Promise<void> {
  const now = Date.now();
  for (const name of await readdir(tmpDir).catch(() => [] as string[])) {
    const p = path.join(tmpDir, name);
    const st = await stat(p).catch(() => null);
    if (st?.isFile() && now - st.mtimeMs > STALE_TMP_MS) await rm(p, { force: true }).catch(() => {});
  }
}

/** Erreur levée par le flux multipart lui-même (corps coupé, limites…) → erreur métier en français. */
function multipartError(err: unknown): EundemError {
  if (err instanceof EundemError) return err;
  switch (errorCode(err)) {
    case 'FST_FILES_LIMIT':
      return new EundemError('too_large', 'Trop de fichiers dans un même envoi (500 au maximum).');
    case 'FST_PARTS_LIMIT':
    case 'FST_FIELDS_LIMIT':
      return new EundemError('too_large', 'Envoi trop chargé (trop de champs de formulaire).');
    case 'FST_REQ_FILE_TOO_LARGE':
      return new EundemError('too_large', 'Fichier trop volumineux.');
    case 'FST_INVALID_MULTIPART_CONTENT_TYPE':
      return new EundemError('unsupported_media', 'Envoi attendu au format multipart/form-data.');
    case 'FST_PROTO_VIOLATION':
    case 'FST_INVALID_JSON_FIELD_ERROR':
      return badRequest('Envoi invalide (champ de formulaire incorrect).');
    default:
      return badRequest(
        'Envoi interrompu : la connexion a été coupée avant la fin. Les fichiers reçus en entier ont été enregistrés, réessaie pour les autres.',
      );
  }
}

/**
 * Traite un envoi multipart. `touchedZones` reçoit au fil de l'eau les zones où un fichier a été ajouté, y compris
 * si l'envoi est interrompu ensuite (la route notifie et planifie le scan dans un `finally`).
 */
export async function handleUpload(
  req: FastifyRequest,
  deps: UploadDeps,
  touchedZones: Set<string> = new Set(),
): Promise<UploadOutcome> {
  if (!req.isMultipart()) throw new EundemError('unsupported_media', 'Envoi attendu au format multipart/form-data.');
  const settings = deps.settings.get();
  if (settings.uploadsRequireAdmin) deps.auth.requireAdmin(req);
  const maxBytes = settings.maxUploadMb * 1024 * 1024;
  const results: UploadResult[] = [];
  let zoneIdField: string | null = null;
  let target: Target | null = null;
  let sawFile = false;

  const resolveTarget = async (): Promise<Target> => {
    const zone = deps.zones.uploadZone(zoneIdField);
    if (!zone) {
      throw zoneIdField
        ? new EundemError('not_found', "Zone d'envoi introuvable ou désactivée.")
        : new EundemError('unavailable', "Aucune zone de stockage active pour recevoir les envois.");
    }
    const available = await deps.zones.checkAvailable(zone);
    if (!available.ok) throw unavailable(`La zone « ${zone.name} » est indisponible : ${available.error}`);
    // Sans témoin, un dossier qui a déjà des pistes peut être un point de montage local (partage non monté) :
    // y déposer un fichier ferait passer les pistes du NAS pour supprimées au scan suivant.
    if (!available.verified && deps.zones.hasTracks(zone.id)) {
      throw unavailable(
        `La zone « ${zone.name} » n'a pas pu être vérifiée (témoin .eundem-zone absent : partage non monté, ou dossier en lecture seule ?). ` +
          'Envoi refusé par prudence : relance un scan de la zone, puis réessaie.',
      );
    }
    const tmpDir = path.join(zone.path, UPLOAD_TMP_DIR);
    try {
      await mkdir(tmpDir, { recursive: true });
    } catch (err) {
      throw zoneWriteError(err);
    }
    await cleanStaleTmp(tmpDir);
    return { zone, root: zone.path, tmpDir, verified: available.verified };
  };

  const options = {
    limits: { fileSize: maxBytes, files: 500, fields: 20, fieldSize: 1024 },
    throwFileSizeLimit: false,
  } as unknown as Parameters<FastifyRequest['parts']>[0];

  const parts = req.parts(options);
  try {
    for (;;) {
      let step: IteratorResult<Multipart>;
      try {
        step = await parts.next();
      } catch (err) {
        throw multipartError(err);
      }
      if (step.done) break;
      const part = step.value;
      if (part.type === 'field') {
        if (part.fieldname === 'zoneId' && typeof part.value === 'string' && !target) zoneIdField = part.value.trim() || null;
        continue;
      }
      sawFile = true;
      const fileName = uploadDisplayName(part.filename);
      const ext = path.extname(fileName).toLowerCase();
      if (!AUDIO_EXTENSIONS.has(ext)) {
        await drain(part.file);
        results.push({ fileName, status: 'rejected', trackId: null, message: "Ce fichier n'est pas un format audio pris en charge." });
        continue;
      }
      target ??= await resolveTarget();
      const result = await storeOne(part, fileName, ext, target, deps, settings.maxUploadMb);
      if (result.status === 'added') {
        touchedZones.add(target.zone.id);
        // Zone neuve (aucune piste, aucun témoin) : elle a maintenant du contenu, le témoin peut être posé
        // (sinon l'envoi suivant serait refusé jusqu'au scan de rattrapage).
        if (!target.verified) target.verified = await deps.zones.writeMarker(target.zone);
      }
      results.push(result);
    }
  } finally {
    // Sortie anticipée (zone indisponible…) : on libère l'itérateur comme le ferait for await.
    await parts.return?.(undefined).catch(() => undefined);
  }
  if (!sawFile) throw badRequest("Aucun fichier dans l'envoi (champ « file »).");
  return { results, zoneIds: [...touchedZones] };
}

async function storeOne(part: MultipartFile, fileName: string, ext: string, target: Target, deps: UploadDeps, maxMb: number): Promise<UploadResult> {
  const tmp = path.join(target.tmpDir, `${randomId()}${ext}`);
  const reject = (message: string): UploadResult => ({ fileName, status: 'rejected', trackId: null, message });
  const duplicate = (trackId: string): UploadResult => ({
    fileName,
    status: 'duplicate',
    trackId,
    message: 'Ce morceau est déjà dans la bibliothèque.',
  });
  const findDuplicate = (fingerprint: string) =>
    deps.db.prepare('SELECT id FROM tracks WHERE fingerprint = ? LIMIT 1').get(fingerprint) as { id: string } | undefined;
  /** Fichier déposé dans la zone mais pas encore indexé (retiré si l'indexation échoue). */
  let placed: string | null = null;
  try {
    await pipeline(part.file, createWriteStream(tmp, { flags: 'wx' }));
    if (part.file.truncated) {
      await rm(tmp, { force: true });
      return reject(`Fichier trop volumineux (maximum ${maxMb} Mo).`);
    }
    let meta: ParsedTrack;
    try {
      meta = await readTrackMetadata(tmp, fileName);
    } catch {
      await rm(tmp, { force: true });
      return reject('Fichier audio illisible ou format non pris en charge.');
    }
    if (meta.durationMs <= 0) {
      await rm(tmp, { force: true });
      return reject('Fichier audio illisible (durée nulle).');
    }
    const tmpStat = await stat(tmp);
    const fingerprint = await quickFingerprint(tmp, tmpStat.size);
    const known = findDuplicate(fingerprint);
    if (known) {
      await rm(tmp, { force: true });
      return duplicate(known.id);
    }
    const sameSongResult = (song: { id: string; title: string; artist: string }): UploadResult => ({
      fileName,
      status: 'duplicate',
      trackId: song.id,
      message: `« ${song.title} » de ${song.artist} est déjà dans la bibliothèque (même artiste, même durée) : ce fichier n'a pas été ajouté.`,
    });
    const sameSong = findSameSong(deps.db, meta);
    if (sameSong) {
      await rm(tmp, { force: true });
      return sameSongResult(sameSong);
    }
    let coverId: string | null = null;
    let coverSource: string | null = null;
    if (meta.picture) {
      coverId = await deps.covers.save(meta.picture.data);
      if (coverId) coverSource = 'embedded';
    }
    meta.picture = null;
    const wanted = uploadDestination(meta, fileName, ext, target.zone.organize_uploads === 1);

    return await deps.lock.run(target.zone.id, async (): Promise<UploadResult> => {
      // Contrôle définitif dans la section critique : le même fichier envoyé deux fois en même temps n'est gardé qu'une fois.
      const dup = findDuplicate(fingerprint);
      if (dup) {
        await rm(tmp, { force: true });
        return duplicate(dup.id);
      }
      // Idem pour deux fichiers différents du même morceau envoyés en même temps.
      const twin = findSameSong(deps.db, meta);
      if (twin) {
        await rm(tmp, { force: true });
        return sameSongResult(twin);
      }
      const relPath = await placeWithoutOverwrite(tmp, target.root, wanted);
      const abs = joinRel(target.root, relPath);
      placed = abs;
      const st = await stat(abs);
      const dir = await inspectDir(target.root, dirOf(relPath));
      if (!coverId && dir.cover) {
        coverId = await deps.covers.saveFile(dir.cover.absPath);
        coverSource = dir.cover.signature;
      }
      const lyricsPath = dir.lyrics.get(baseNameNoExt(relPath).toLowerCase()) ?? null;
      let trackId = '';
      transaction(deps.db, () => {
        trackId = deps.indexer.upsert({
          zoneId: target.zone.id,
          relPath,
          size: st.size,
          mtime: Math.floor(st.mtimeMs),
          fingerprint,
          mime: audioMime(ext, meta.container),
          meta,
          coverId,
          coverSource,
          lyricsPath,
          addedAt: Date.now(),
        }).id;
        deps.indexer.flush();
      });
      placed = null;
      deps.log.info(`Envoi ajouté : ${relPath}`);
      return { fileName, status: 'added', trackId, message: null };
    });
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    if (placed) await rm(placed, { force: true }).catch(() => {});
    deps.log.warn(`Envoi en échec (${fileName}) : ${errorMessage(err)}`);
    const code = errorCode(err);
    const message =
      code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
        ? "Le serveur n'a pas le droit d'écrire dans cette zone (droits du partage ?)."
        : code === 'ENOSPC' || code === 'EDQUOT'
          ? 'Plus de place sur le disque de cette zone.'
          : "Échec de l'enregistrement du fichier sur le serveur.";
    return { fileName, status: 'error', trackId: null, message };
  }
}
