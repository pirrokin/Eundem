/**
 * Arguments de lancement reconnus :
 *   --hidden                 lancé au démarrage de Windows : rester dans la zone de notification
 *   --screenshot-tour        visite pour captures (fenêtre 1440×900, profil séparé, screenshots.capture actif)
 *   --screenshot-dir=<dir>   dossier des captures (défaut : docs/screenshots en dev, Images/Eundem une fois installé)
 *   --screenshot-selftest    capture de diagnostic faite par le processus principal après le chargement
 *   --server=<url>           force l'adresse du serveur (transmise au renderer via launch.serverUrl)
 *   --devtools               autorise les outils de développement dans l'appli installée (F12)
 *   --profile=<nom>          profil séparé (%APPDATA%/Eundem-<nom>) : permet une 2e instance sur le même PC,
 *                            par exemple une « enceinte » et une « télécommande » pour tester le Salon
 * Les formes « --clé=valeur » et « --clé valeur » sont acceptées pour --server, --screenshot-dir et --profile.
 */
import { resolve } from 'node:path';

export interface ParsedArgs {
  hidden: boolean;
  screenshotTour: boolean;
  screenshotDir: string | null;
  screenshotSelftest: boolean;
  serverUrl: string | null;
  devtools: boolean;
  /** Nom de profil assaini ([a-z0-9-], 1 à 32 caractères) ou null. */
  profile: string | null;
}

const VALUE_OPTIONS = new Set(['server', 'screenshot-dir', 'profile']);

/** Garde http(s) uniquement, sans barre finale : « http://192.168.1.67:4747 ». */
export function normalizeServerUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 2) {
      values.set(arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }
    const name = arg.slice(2);
    const next = argv[i + 1];
    if (VALUE_OPTIONS.has(name) && next !== undefined && !next.startsWith('--')) {
      values.set(name, next);
      i++;
    } else {
      flags.add(name);
    }
  }
  const dir = values.get('screenshot-dir')?.trim();
  const profile = values.get('profile')?.trim().toLowerCase() ?? '';
  return {
    hidden: flags.has('hidden'),
    screenshotTour: flags.has('screenshot-tour'),
    screenshotDir: dir ? resolve(dir) : null,
    screenshotSelftest: flags.has('screenshot-selftest'),
    serverUrl: normalizeServerUrl(values.get('server')),
    devtools: flags.has('devtools'),
    profile: /^[a-z0-9][a-z0-9-]{0,31}$/.test(profile) ? profile : null,
  };
}
