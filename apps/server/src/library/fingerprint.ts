import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const CHUNK = 64 * 1024;

/**
 * Empreinte rapide d'un fichier : sha1(taille + 64 Kio de début + 64 Kio de fin), en hexadécimal.
 * Sert au relink (fichier renommé/déplacé) et à la détection des doublons à l'envoi.
 */
export async function quickFingerprint(file: string, knownSize?: number): Promise<string> {
  const fh = await open(file, 'r');
  try {
    const size = knownSize ?? (await fh.stat()).size;
    const hash = createHash('sha1');
    hash.update(String(size));
    const headLen = Math.min(CHUNK, size);
    const head = Buffer.alloc(headLen);
    if (headLen > 0) await fh.read(head, 0, headLen, 0);
    hash.update(head);
    const tailLen = Math.min(CHUNK, size);
    const tail = Buffer.alloc(tailLen);
    if (tailLen > 0) await fh.read(tail, 0, tailLen, size - tailLen);
    hash.update(tail);
    return hash.digest('hex');
  } finally {
    await fh.close();
  }
}
