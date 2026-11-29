/**
 * Explorateur de dossiers (admin) borné aux racines autorisées (config.browseRoots) et aux zones existantes.
 */
import type { Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { BrowseResult } from '@eundem/shared';
import { badRequest, forbidden, notFound } from '../errors.js';
import { isSameOrInside, withTimeout } from './fsutil.js';
import { isAudioFile } from './metadata.js';
import { isIgnoredName } from './walker.js';

const MAX_ENTRIES = 2000;
const TIMEOUT_MS = 5000;

async function realOrSelf(p: string): Promise<string> {
  return withTimeout(realpath(p), TIMEOUT_MS).catch(() => path.resolve(p));
}

export async function browse(requested: string | undefined, roots: readonly string[]): Promise<BrowseResult> {
  const uniqueRoots = [...new Set(roots.map((r) => path.resolve(r)))];
  if (!requested) {
    const entries: BrowseResult['entries'] = [];
    for (const root of uniqueRoots) {
      const ok = await withTimeout(stat(root), TIMEOUT_MS)
        .then((s) => s.isDirectory())
        .catch(() => false);
      if (ok) entries.push({ name: root, path: root, isDir: true });
    }
    return { path: '', parent: null, entries };
  }
  if (!path.isAbsolute(requested)) throw badRequest('Le chemin doit être absolu.');
  const target = path.resolve(requested);
  const realTarget = await withTimeout(realpath(target), TIMEOUT_MS).catch(() => null);
  if (!realTarget) throw notFound('Dossier introuvable.');

  // Autorisé si le chemin (demandé ET réel : pas d'évasion par lien symbolique) est sous une racine.
  let matchedRoot: string | null = null;
  for (const root of uniqueRoots) {
    const realRoot = await realOrSelf(root);
    if (isSameOrInside(target, root) && isSameOrInside(realTarget, realRoot)) {
      matchedRoot = root;
      break;
    }
  }
  if (!matchedRoot) throw forbidden('Ce dossier est hors des emplacements autorisés.');

  const st = await withTimeout(stat(realTarget), TIMEOUT_MS).catch(() => null);
  if (!st?.isDirectory()) throw badRequest("Ce chemin n'est pas un dossier.");
  let dirents: Dirent[];
  try {
    dirents = await withTimeout(readdir(target, { withFileTypes: true }), TIMEOUT_MS);
  } catch {
    throw forbidden("Ce dossier n'est pas lisible par le serveur.");
  }
  const entries: BrowseResult['entries'] = [];
  for (const d of dirents) {
    if (isIgnoredName(d.name)) continue;
    let isDir = d.isDirectory();
    if (d.isSymbolicLink()) {
      isDir = await withTimeout(stat(path.join(target, d.name)), TIMEOUT_MS)
        .then((s) => s.isDirectory())
        .catch(() => false);
    }
    if (!isDir && !isAudioFile(d.name)) continue;
    entries.push({ name: d.name, path: path.join(target, d.name), isDir });
    if (entries.length >= MAX_ENTRIES) break;
  }
  entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }) : a.isDir ? -1 : 1));
  const parent = path.dirname(target);
  const canGoUp = parent !== target && uniqueRoots.some((root) => isSameOrInside(parent, root));
  return { path: target, parent: canGoUp ? parent : null, entries };
}
