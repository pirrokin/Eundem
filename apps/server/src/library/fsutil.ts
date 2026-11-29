/**
 * Petits utilitaires de système de fichiers et d'asynchronisme.
 */
import { randomBytes } from 'node:crypto';
import type { Dir } from 'node:fs';
import { opendir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { conflict, EundemError, forbidden, unavailable } from '../errors.js';

/** `child` est-il `parent` lui-même ou situé dessous ? (insensible à la casse sous Windows, via path.relative). */
export function isSameOrInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  const first = rel.split(/[\\/]/)[0];
  return first !== '..';
}

/** Chemin absolu d'un chemin relatif POSIX stocké en base. */
export function joinRel(root: string, relPath: string): string {
  return relPath ? path.join(root, ...relPath.split('/')) : root;
}

/** Convertit un chemin relatif natif en POSIX (séparateur « / »). */
export function toPosix(rel: string): string {
  return rel.split(path.sep).join('/');
}

export class TimeoutError extends Error {
  constructor(message = 'Délai dépassé.') {
    super(message);
    this.name = 'TimeoutError';
  }
}

/** Rejette si `p` ne se résout pas en `ms` (un partage CIFS mort peut bloquer longtemps). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError()), ms);
    timer.unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Ouvre puis referme un dossier (droit de lecture), avec délai ; une ouverture tardive est refermée proprement. */
export async function probeDir(dirPath: string, ms: number): Promise<void> {
  const pending = opendir(dirPath);
  let dir: Dir;
  try {
    dir = await withTimeout(pending, ms);
  } catch (err) {
    pending.then((d) => d.close()).catch(() => {});
    throw err;
  }
  await dir.close().catch(() => {});
}

/** Écrit un fichier de façon atomique (fichier temporaire + renommage). */
export async function writeFileAtomic(target: string, data: Uint8Array): Promise<void> {
  const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function errorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : undefined;
}

/**
 * Le fichier n'existe (vraiment) pas. Toute autre erreur (EIO, EHOSTDOWN, ETIMEDOUT, EACCES… sur un partage CIFS)
 * veut dire « état inconnu » : ne jamais en conclure qu'un fichier a disparu.
 */
export function isNotFoundError(err: unknown): boolean {
  const code = errorCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Traduit une erreur d'écriture/suppression dans une zone en erreur métier (message en français). */
export function zoneWriteError(err: unknown): EundemError {
  if (err instanceof EundemError) return err;
  if (err instanceof TimeoutError) return unavailable('La zone de stockage ne répond pas (NAS injoignable ?) : réessaie plus tard.');
  const code = errorCode(err);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return forbidden("Le serveur n'a pas le droit d'écrire ou de supprimer dans cette zone (droits du partage ?).");
  }
  if (code === 'EBUSY') return conflict('Ce fichier est en cours d’utilisation : réessaie dans un instant.');
  if (code === 'ENOSPC' || code === 'EDQUOT') return unavailable('Plus de place sur le disque de cette zone.');
  return unavailable(`La zone de stockage ne répond pas correctement (${code ?? errorMessage(err)}) : réessaie plus tard.`);
}

/**
 * Sections critiques par clé (ex. une zone) : les fonctions passées pour une même clé s'exécutent l'une après l'autre.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = previous.then(() => mine);
    this.tails.set(key, tail);
    try {
      await previous;
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    const err = new Error('Opération annulée.');
    err.name = 'AbortError';
    throw err;
  }
}

/**
 * Exécute `fn` sur chaque élément avec au plus `limit` tâches simultanées.
 * À la première erreur, plus aucune tâche n'est lancée ; on attend la fin des tâches en cours puis on rejette.
 */
export async function runPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { err: unknown } | null = null;
  const worker = async () => {
    while (failure === null) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i]!, i);
      } catch (err) {
        failure ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (failure !== null) throw (failure as { err: unknown }).err;
  return results;
}
