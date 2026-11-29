/**
 * Parcours récursif d'une zone : fichiers audio (taille, mtime), .lrc et images de dossier (cover/folder/front/album).
 */
import type { Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isNotFoundError, isSameOrInside, runPool, throwIfAborted } from './fsutil.js';
import { AUDIO_EXTENSIONS } from './metadata.js';

const IGNORED_NAMES = new Set(['@eadir', '#recycle', '$recycle.bin', 'system volume information', 'lost+found']);

/** Fichiers/dossiers cachés (« . » initial, dont .eundem-tmp et .recycle) et dossiers système de NAS/Windows. */
export function isIgnoredName(name: string): boolean {
  return name.startsWith('.') || IGNORED_NAMES.has(name.toLowerCase());
}

const COVER_NAMES = ['cover', 'folder', 'front', 'album'];
const COVER_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

export interface ListedAudio {
  /** Chemin relatif POSIX. */
  relPath: string;
  absPath: string;
  /** Dossier relatif POSIX ('' = racine de la zone). */
  dir: string;
  size: number;
  /** mtime en ms entières. */
  mtime: number;
}

export interface FolderCover {
  relPath: string;
  absPath: string;
  /** « folder:<chemin>:<taille>:<mtime> » — change si l'image change. */
  signature: string;
}

export interface ZoneListing {
  files: ListedAudio[];
  /** dossier relatif → (nom de base en minuscules → chemin relatif du .lrc). */
  lyrics: Map<string, Map<string, string>>;
  /** dossier relatif → image de dossier retenue. */
  covers: Map<string, FolderCover>;
  /**
   * Dossiers illisibles (ou entrées de type inconnu impossibles à examiner) : leurs pistes ne doivent pas être
   * considérées comme disparues.
   */
  failedDirs: string[];
  /** Fichiers vus dans leur dossier mais impossibles à examiner (EIO, délai CIFS…) : état inconnu, pas « disparus ». */
  failedFiles: Set<string>;
  /** Dossiers dont l'image de pochette n'a pas pu être examinée : ne pas en conclure qu'elle a disparu. */
  uncertainCovers: Set<string>;
}

export interface ListOptions {
  signal?: AbortSignal;
  onProgress?: (found: number) => void;
}

function lowerBase(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
}

/** .lrc de même nom que le fichier audio (insensible à la casse), ou null. */
export function findLyricsFile(listing: ZoneListing, file: { dir: string; relPath: string }): string | null {
  const name = file.relPath.slice(file.relPath.lastIndexOf('/') + 1);
  return listing.lyrics.get(file.dir)?.get(lowerBase(name)) ?? null;
}

/** Image de dossier et .lrc d'un seul dossier (utilisé après un envoi). */
export async function inspectDir(
  root: string,
  relDir: string,
): Promise<{ cover: FolderCover | null; lyrics: Map<string, string> }> {
  const absDir = relDir ? path.join(root, ...relDir.split('/')) : root;
  const lyrics = new Map<string, string>();
  let best: { rel: string; abs: string; rank: number } | null = null;
  let names: string[] = [];
  try {
    names = await readdir(absDir);
  } catch {
    return { cover: null, lyrics };
  }
  for (const name of names) {
    if (isIgnoredName(name)) continue;
    const ext = path.extname(name).toLowerCase();
    const rel = relDir ? `${relDir}/${name}` : name;
    if (ext === '.lrc') lyrics.set(lowerBase(name), rel);
    else if (COVER_EXTS.includes(ext)) {
      const r = COVER_NAMES.indexOf(lowerBase(name));
      const rank = r * 10 + COVER_EXTS.indexOf(ext);
      if (r >= 0 && (!best || rank < best.rank)) best = { rel, abs: path.join(absDir, name), rank };
    }
  }
  if (!best) return { cover: null, lyrics };
  try {
    const st = await stat(best.abs);
    if (!st.isFile()) return { cover: null, lyrics };
    return { cover: { relPath: best.rel, absPath: best.abs, signature: `folder:${best.rel}:${st.size}:${Math.floor(st.mtimeMs)}` }, lyrics };
  } catch {
    return { cover: null, lyrics };
  }
}

export async function listZone(root: string, opts: ListOptions = {}): Promise<ZoneListing> {
  const realRoot = await realpath(root);
  const out: ZoneListing = {
    files: [],
    lyrics: new Map(),
    covers: new Map(),
    failedDirs: [],
    failedFiles: new Set(),
    uncertainCovers: new Set(),
  };
  const stack: string[] = [''];

  while (stack.length > 0) {
    throwIfAborted(opts.signal);
    const relDir = stack.pop()!;
    const absDir = relDir ? path.join(root, ...relDir.split('/')) : root;
    let entries: Dirent[];
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      out.failedDirs.push(relDir);
      continue;
    }

    const audio: Array<{ rel: string; abs: string }> = [];
    const coverCandidates: Array<{ rel: string; abs: string; rank: number }> = [];
    for (const entry of entries) {
      const name = entry.name;
      if (isIgnoredName(name)) continue;
      const abs = path.join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        // Liens symboliques : fichiers seulement, et seulement s'ils restent dans la zone (pas de dossiers : boucles).
        try {
          const real = await realpath(abs);
          if (!isSameOrInside(real, realRoot)) continue;
          isFile = (await stat(real)).isFile();
          isDir = false;
        } catch (err) {
          // Lien cassé : absent. Autre erreur : état inconnu, la piste éventuelle est conservée.
          if (!isNotFoundError(err)) out.failedFiles.add(rel);
          continue;
        }
      } else if (!isDir && !isFile) {
        // Certains systèmes (CIFS…) ne donnent pas le type : on le demande.
        try {
          const st = await stat(abs);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch (err) {
          // Fichier ou dossier ? Inconnu : on protège l'entrée et tout ce qu'elle pourrait contenir.
          if (!isNotFoundError(err)) out.failedDirs.push(rel);
          continue;
        }
      }
      if (isDir) {
        stack.push(rel);
        continue;
      }
      if (!isFile) continue;
      const ext = path.extname(name).toLowerCase();
      if (AUDIO_EXTENSIONS.has(ext)) {
        audio.push({ rel, abs });
      } else if (ext === '.lrc') {
        let map = out.lyrics.get(relDir);
        if (!map) out.lyrics.set(relDir, (map = new Map()));
        map.set(lowerBase(name), rel);
      } else if (COVER_EXTS.includes(ext)) {
        const rank = COVER_NAMES.indexOf(lowerBase(name));
        if (rank >= 0) coverCandidates.push({ rel, abs, rank: rank * 10 + COVER_EXTS.indexOf(ext) });
      }
    }

    const stats = await runPool(audio, 16, async (a) => {
      try {
        const st = await stat(a.abs);
        return st.isFile() ? { ...a, size: st.size, mtime: Math.floor(st.mtimeMs) } : null;
      } catch (err) {
        // ENOENT : supprimé entre readdir et stat. Toute autre erreur (EIO sur un montage CIFS « soft »…) : inconnu.
        if (!isNotFoundError(err)) out.failedFiles.add(a.rel);
        return null;
      }
    });
    for (const s of stats) {
      if (s) out.files.push({ relPath: s.rel, absPath: s.abs, dir: relDir, size: s.size, mtime: s.mtime });
    }

    if (coverCandidates.length > 0) {
      coverCandidates.sort((a, b) => a.rank - b.rank);
      const best = coverCandidates[0]!;
      try {
        const st = await stat(best.abs);
        out.covers.set(relDir, {
          relPath: best.rel,
          absPath: best.abs,
          signature: `folder:${best.rel}:${st.size}:${Math.floor(st.mtimeMs)}`,
        });
      } catch (err) {
        // Image disparue entre-temps : plus de pochette de dossier. Autre erreur : on garde ce qui est indexé.
        if (!isNotFoundError(err)) out.uncertainCovers.add(relDir);
      }
    }
    opts.onProgress?.(out.files.length);
  }

  out.files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return out;
}
