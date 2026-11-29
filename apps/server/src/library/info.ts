/**
 * Dernière version de l'appli Windows publiée dans `updatesDir/latest.yml` (format electron-builder).
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export interface LatestRelease {
  version: string;
  path: string;
}

let cache: { file: string; mtimeMs: number; value: LatestRelease | null } | null = null;

function topLevelValue(yaml: string, key: string): string | null {
  const m = new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm').exec(yaml);
  if (!m) return null;
  let v = m[1]!.trim();
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1);
  return v || null;
}

export function parseLatestYml(yaml: string): LatestRelease | null {
  const version = topLevelValue(yaml, 'version');
  const file = topLevelValue(yaml, 'path') ?? /^\s+-\s+url:[ \t]*(.+?)[ \t]*$/m.exec(yaml)?.[1]?.replace(/^['"]|['"]$/g, '') ?? null;
  if (!version || !file) return null;
  return { version, path: file };
}

/** Lit latest.yml (mis en cache selon sa date de modification) ; null s'il est absent ou invalide. */
export function readLatestRelease(updatesDir: string): LatestRelease | null {
  const file = path.join(updatesDir, 'latest.yml');
  try {
    const st = statSync(file);
    if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs) return cache.value;
    const value = parseLatestYml(readFileSync(file, 'utf8'));
    cache = { file, mtimeMs: st.mtimeMs, value };
    return value;
  } catch {
    return null;
  }
}

/** URL relative de téléchargement de l'installeur (/updates/<fichier>). */
export function downloadUrlFor(release: LatestRelease): string {
  return `/updates/${release.path.split(/[\\/]/).filter((s) => s && s !== '..' && s !== '.').map(encodeURIComponent).join('/')}`;
}
