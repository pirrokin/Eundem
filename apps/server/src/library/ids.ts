import { createHash, randomBytes } from 'node:crypto';

/** Identifiant déterministe : base64url(sha1(entrée)).slice(0, 16) (ARCHITECTURE §3.1). */
export function hashId(input: string | Uint8Array): string {
  return createHash('sha1').update(input).digest('base64url').slice(0, 16);
}

/** Identifiant aléatoire opaque (playlists, entrées, profils). */
export function randomId(bytes = 12): string {
  return randomBytes(bytes).toString('base64url');
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Identifiant « sûr » : utilisable sans risque dans un nom de fichier (pochettes) ou une URL. */
export function isSafeId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID.test(id);
}
