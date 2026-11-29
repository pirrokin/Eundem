/** Petits utilitaires fichiers : écriture atomique (fichier temporaire + fsync + renommage) avec reprise sous Windows. */
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { open, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

/** Erreurs transitoires typiques de Windows (antivirus, indexeur qui tient le fichier un instant). */
function isTransient(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

let tmpCounter = 0;
const tmpName = (file: string): string => `${file}.${process.pid}.${++tmpCounter}.tmp`;

export function writeFileAtomicSync(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = tmpName(file);
  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, content, null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (err) {
      if (attempt >= 5 || !isTransient(err)) {
        rmSync(tmp, { force: true });
        throw err;
      }
      sleepSync(20 * (attempt + 1));
    }
  }
}

export async function writeFileAtomic(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = tmpName(file);
  const handle = await open(tmp, 'w');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await renameWithRetry(tmp, file).catch(async (err: unknown) => {
    await rm(tmp, { force: true });
    throw err;
  });
}

/** fs.rename avec quelques reprises (un dossier fraîchement extrait est souvent ouvert par l'antivirus). */
export async function renameWithRetry(from: string, to: string, attempts = 8): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      if (attempt >= attempts - 1 || !isTransient(err)) throw err;
      await sleep(60 * (attempt + 1));
    }
  }
}

/** Résout `rel` dans `root` ; null si le chemin est absolu ou sort de `root`. */
export function resolveInside(root: string, rel: string): string | null {
  if (!rel || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.includes('\0')) return null;
  const abs = resolve(root, rel);
  const back = relative(root, abs);
  if (!back || back.startsWith('..') || isAbsolute(back)) return null;
  return abs;
}

/** `child` est-il `parent` lui-même ou l'un de ses descendants ? (insensible à la casse, comme NTFS) */
export function isInsideOrSame(child: string, parent: string): boolean {
  const back = relative(resolve(parent).toLowerCase(), resolve(child).toLowerCase());
  return back === '' || (!back.startsWith('..') && !isAbsolute(back));
}
