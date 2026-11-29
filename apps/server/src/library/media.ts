/**
 * Aides HTTP pour les flux audio (Range) et les fichiers servis tels quels.
 */

export type ByteRange = { start: number; end: number };

/**
 * Analyse un en-tête Range (une seule plage, unité « bytes »).
 *  - null            : pas de plage exploitable → réponse complète (200) ;
 *  - 'unsatisfiable' : plage hors du fichier → 416 ;
 *  - { start, end }  : bornes incluses → 206.
 * Plusieurs plages (« bytes=0-1,5-6 ») sont ignorées (réponse complète, autorisé par la RFC 9110).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  if (!header) return null;
  const m = /^\s*bytes\s*=\s*(.+)$/i.exec(header);
  if (!m) return null;
  const spec = m[1]!.trim();
  if (spec.includes(',')) return null;
  const r = /^(\d*)\s*-\s*(\d*)$/.exec(spec);
  if (!r) return null;
  const [, a, b] = r;
  if (a === '' && b === '') return null;
  if (a === '') {
    const suffix = Number(b);
    if (!Number.isSafeInteger(suffix)) return null;
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (b !== '' && Number(b) < start) return null; // plage invalide syntaxiquement : ignorée
  if (start >= size) return 'unsatisfiable';
  return { start, end };
}

/** ETag faible dérivé de la taille et de la date de modification. */
export function weakEtag(size: number, mtimeMs: number): string {
  return `W/"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
}

/** If-None-Match correspond-il (comparaison faible) ? */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const bare = (s: string) => s.trim().replace(/^W\//, '');
  return header.split(',').some((part) => part.trim() === '*' || bare(part) === bare(etag));
}
