/**
 * Identifiant stable de l'appareil : généré une fois puis conservé dans
 *  - Linux/macOS : $XDG_CONFIG_HOME/eundem-speaker/device-id (défaut ~/.config/eundem-speaker/device-id) ;
 *  - Windows     : %APPDATA%\eundem-speaker\device-id.
 * Il donne l'id de sortie « agent:<deviceId> » : le garder permet au serveur de reconnaître l'enceinte
 * après un redémarrage (reprise automatique, sortie mémorisée).
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { errorMessage } from './util.js';

export const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
export const DEVICE_ID_FILE = 'device-id';

export function defaultConfigDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.win32.join(home, 'AppData', 'Roaming');
    return path.win32.join(appData, 'eundem-speaker');
  }
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && path.posix.isAbsolute(xdg) ? xdg : path.posix.join(home, '.config');
  return path.posix.join(base, 'eundem-speaker');
}

export interface DeviceIdResult {
  deviceId: string;
  /** file : relu ; created : généré et enregistré ; ephemeral : généré mais impossible à enregistrer. */
  source: 'file' | 'created' | 'ephemeral';
  file: string;
  error?: string;
}

export async function loadOrCreateDeviceId(dir: string): Promise<DeviceIdResult> {
  const file = path.join(dir, DEVICE_ID_FILE);
  try {
    const existing = (await readFile(file, 'utf8')).trim();
    if (DEVICE_ID_PATTERN.test(existing)) return { deviceId: existing, source: 'file', file };
  } catch {
    // absent ou illisible : on en génère un nouveau
  }
  const deviceId = randomUUID();
  try {
    await mkdir(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, `${deviceId}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, file);
    return { deviceId, source: 'created', file };
  } catch (err) {
    return { deviceId, source: 'ephemeral', file, error: errorMessage(err) };
  }
}
