/**
 * Archives .zip de mods : contrôle préalable du répertoire central (chemins dangereux, taille, chiffrement)
 * puis extraction par PowerShell (Expand-Archive), les chemins passant par l'environnement (aucune injection),
 * erreurs renvoyées en français lisible.
 */
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_ZIP_BYTES = 100 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;

export interface ZipSummary {
  entries: number;
  uncompressedBytes: number;
  names: string[];
}

/** Refuse les noms absolus, avec lecteur, flux NTFS (« : »), octet nul ou remontée « .. ». */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.includes('\0') || name.includes(':')) return false;
  if (/^[\\/]/.test(name)) return false;
  return !name.split(/[\\/]+/).some((segment) => segment === '..');
}

export async function inspectZip(file: string): Promise<ZipSummary> {
  const info = await stat(file);
  if (info.size > MAX_ZIP_BYTES) throw new Error('Archive trop volumineuse (100 Mo au maximum).');
  const buf = await readFile(file);
  const invalid = (): Error => new Error('Ce fichier n’est pas une archive .zip valide.');
  if (buf.length < 22) throw invalid();

  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw invalid();
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('Les archives ZIP64 ne sont pas prises en charge.');
  }
  if (total > MAX_ENTRIES) throw new Error(`Archive trop fournie (plus de ${MAX_ENTRIES} fichiers).`);
  if (cdOffset + cdSize > buf.length) throw invalid();

  const names: string[] = [];
  let uncompressed = 0;
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL_SIGNATURE) throw invalid();
    const flags = buf.readUInt16LE(p + 8);
    const size = buf.readUInt32LE(p + 24);
    const nameLength = buf.readUInt16LE(p + 28);
    const extraLength = buf.readUInt16LE(p + 30);
    const commentLength = buf.readUInt16LE(p + 32);
    if (p + 46 + nameLength > buf.length) throw invalid();
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLength);
    if (flags & 0x1) throw new Error('Les archives protégées par mot de passe ne sont pas prises en charge.');
    if (size === 0xffffffff) throw new Error('Les archives ZIP64 ne sont pas prises en charge.');
    if (!isSafeEntryName(name)) throw new Error(`Chemin refusé dans l’archive : « ${name} ».`);
    uncompressed += size;
    if (uncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw new Error('Archive trop volumineuse une fois décompressée (200 Mo au maximum).');
    }
    names.push(name);
    p += 46 + nameLength + extraLength + commentLength;
  }
  return { entries: total, uncompressedBytes: uncompressed, names };
}

function powershellPath(): string {
  const root = process.env['SystemRoot'] ?? process.env['windir'] ?? 'C:\\Windows';
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Script PowerShell d'extraction. PowerShell 5.1 écrit stderr dans la page de code OEM (accents illisibles une fois
 * décodés en UTF-8) et y met tout l'enregistrement d'erreur (« Expand-Archive : … Au caractère … ») : on force l'UTF-8
 * sans BOM et on ne renvoie que le message de l'exception la plus profonde (« Impossible de trouver… »).
 */
const EXPAND_SCRIPT =
  "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; " +
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; ' +
  'try { Expand-Archive -LiteralPath $env:EUNDEM_ZIP -DestinationPath $env:EUNDEM_DEST -Force } ' +
  'catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; [Console]::Error.WriteLine($e.Message); exit 1 }';

/** Extrait `zip` dans `destination` (créé au besoin) avec Expand-Archive. */
export function expandArchive(zip: string, destination: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      powershellPath(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', EXPAND_SCRIPT],
      {
        env: { ...process.env, EUNDEM_ZIP: zip, EUNDEM_DEST: destination },
        windowsHide: true,
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      },
      (err, _stdout, stderr) => {
        if (!err) return resolve();
        const detail = String(stderr).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
        reject(new Error(`Impossible de décompresser l’archive${detail ? ` : ${detail}` : '.'}`));
      },
    );
  });
}
