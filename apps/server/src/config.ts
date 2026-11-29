import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { networkInterfaces, platform } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT } from '@eundem/shared';

declare const __EUNDEM_VERSION__: string | undefined;

export interface BootstrapZone {
  name: string;
  path: string;
  accessHint: string | null;
}

export interface AppConfig {
  version: string;
  port: number;
  host: string;
  /** Données persistantes : base SQLite, cache des pochettes, mises à jour, etc. */
  dataDir: string;
  /** URL publique (enceintes Cast, QR code). */
  publicUrl: string;
  /** Build web du renderer servi sur « / » (null = pas d'interface web). */
  webDir: string | null;
  /** Fichiers de mise à jour de l'appli Windows (latest.yml + installeur), servis sur /updates/. */
  updatesDir: string;
  /** Zones créées au premier démarrage si la base n'en contient aucune. */
  bootstrapZones: BootstrapZone[];
  /** Racines autorisées pour l'explorateur de dossiers admin. */
  browseRoots: string[];
  logLevel: string;
  isDev: boolean;
  /** Origines web supplémentaires autorisées (EUNDEM_ALLOWED_ORIGINS, séparées par des virgules). */
  allowedOrigins: string[];
}

const here = path.dirname(fileURLToPath(import.meta.url));

function readVersion(): string {
  if (typeof __EUNDEM_VERSION__ !== 'undefined' && __EUNDEM_VERSION__) return __EUNDEM_VERSION__;
  for (const candidate of [path.join(here, '..', 'package.json'), path.join(here, 'package.json')]) {
    try {
      return JSON.parse(readFileSync(candidate, 'utf8')).version ?? '0.0.0';
    } catch {
      /* essai suivant */
    }
  }
  return '0.0.0';
}

function firstLanIPv4(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const addr of list ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) return addr.address;
    }
  }
  return '127.0.0.1';
}

/** « Musique=/srv/musique|\\\\192.168.1.67\\kinam\\Musique;Démo=/srv/demo » */
function parseZones(raw: string | undefined): BootstrapZone[] {
  if (!raw) return [];
  return raw
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf('=');
      const name = eq > 0 ? part.slice(0, eq).trim() : path.basename(part);
      const rest = eq > 0 ? part.slice(eq + 1) : part;
      const [p, hint] = rest.split('|');
      return { name, path: path.resolve(p!.trim()), accessHint: hint?.trim() || null };
    });
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const isDev = env.NODE_ENV !== 'production';
  const port = Number(env.EUNDEM_PORT ?? DEFAULT_PORT);
  const dataDir = path.resolve(env.EUNDEM_DATA_DIR ?? path.join(process.cwd(), '.data'));
  mkdirSync(dataDir, { recursive: true });

  const webCandidates = [
    env.EUNDEM_WEB_DIR,
    path.join(here, 'web'),
    path.join(here, '..', 'web'),
    path.resolve(here, '..', '..', 'desktop', 'dist-web'),
  ].filter((p): p is string => !!p);
  const webDir = webCandidates.find((p) => existsSync(path.join(p, 'index.html'))) ?? null;

  const updatesDir = path.resolve(env.EUNDEM_UPDATES_DIR ?? path.join(dataDir, 'updates'));
  mkdirSync(updatesDir, { recursive: true });

  const defaultRoots =
    platform() === 'win32'
      ? [process.env.USERPROFILE ?? 'C:\\Users', process.cwd()]
      : ['/srv', '/mnt', '/media', '/home'];
  const browseRoots = (env.EUNDEM_BROWSE_ROOTS ? env.EUNDEM_BROWSE_ROOTS.split(path.delimiter) : defaultRoots)
    .filter(Boolean)
    .map((p) => path.resolve(p));

  return {
    version: readVersion(),
    port,
    host: env.EUNDEM_HOST ?? '0.0.0.0',
    dataDir,
    publicUrl: (env.EUNDEM_PUBLIC_URL ?? `http://${firstLanIPv4()}:${port}`).replace(/\/+$/, ''),
    webDir,
    updatesDir,
    bootstrapZones: parseZones(env.EUNDEM_ZONES),
    browseRoots,
    logLevel: env.EUNDEM_LOG_LEVEL ?? (isDev ? 'debug' : 'info'),
    isDev,
    allowedOrigins: (env.EUNDEM_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}
