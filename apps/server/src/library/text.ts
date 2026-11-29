/**
 * Normalisation de texte, déduction depuis l'arborescence, assainissement des noms de fichiers.
 */

export const UNKNOWN_ARTIST = 'Artiste inconnu';
export const UNKNOWN_ALBUM = 'Album inconnu';
export const VARIOUS_ARTISTS = 'Artistes multiples';
/** Dossier des envois non rangés : `Envois/AAAA-MM/<nom>` (jamais utilisé pour déduire artiste/album). */
export const UPLOADS_DIR = 'Envois';

const EXTRA_FOLDS: Record<string, string> = {
  œ: 'oe',
  Œ: 'oe',
  æ: 'ae',
  Æ: 'ae',
  ß: 'ss',
  ø: 'o',
  Ø: 'o',
  đ: 'd',
  Đ: 'd',
  ł: 'l',
  Ł: 'l',
  ı: 'i',
};
const EXTRA_FOLD_RE = /[œŒæÆßøØđĐłŁı]/g;

/** Minuscules, sans accents ni ligatures, apostrophes et espaces normalisés (« Pluie d’Été » → « pluie d'ete »). */
export function normalizeText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(EXTRA_FOLD_RE, (c) => EXTRA_FOLDS[c] ?? c)
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’‛ʼ`´]/g, "'")
    .replace(/[\s ​]+/g, ' ')
    .trim();
}

const LEADING_ARTICLE_RE = /^(?:(?:the|les|le|la)\s+|l'\s*)/;

/**
 * Clé de tri : comme normalizeText, article initial ignoré seulement s'il est un mot entier
 * (« The », « Le », « La », « Les » suivis d'un espace, « L' »/« L’ »). « Lady Gaga » reste à L, « Les Rita Mitsouko » va à R.
 * (Remplace `sortKey` du contrat partagé, dont l'expression retire « la » de « Lady » ou « le » de « Léo ».)
 */
export function sortKeyFr(input: string): string {
  const base = normalizeText(input);
  return base.replace(LEADING_ARTICLE_RE, '') || base;
}

/** Clé de regroupement (identifiants d'albums/artistes) : comme normalizeText, ponctuation ignorée. */
export function normKey(input: string): string {
  const base = normalizeText(input);
  const key = base.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return key || base;
}

/** Minuscules ASCII seulement, comme lower() / COLLATE NOCASE de SQLite (sans ICU). */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Jetons de recherche (lettres/chiffres), au plus 8. */
export function searchTokens(query: string): string[] {
  return normalizeText(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8);
}

/** Motif LIKE « contient » échappé (à utiliser avec ESCAPE '\\'). */
export function likeContains(token: string): string {
  return `%${token.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Nettoie une valeur de tag : chaîne trimée sans caractères de contrôle, ou null. */
export function cleanTag(value: unknown, max = 300): string | null {
  if (typeof value !== 'string') return null;
  const s = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  return s.length > max ? Array.from(s).slice(0, max).join('').trim() : s;
}

const FEAT_RE = /\s*[([]?\s*\b(?:featuring|feat|ft)\b\.?[\s\S]*$/i;
const SEPARATOR_RE = /\s+&\s+|\s*[,;]\s*|\s+\/\s+/;

/**
 * Artiste principal : partie avant « feat. | ft. | featuring | & | , | ; | / ».
 * « Lumen Drive feat. Mira Sol » → « Lumen Drive ».
 */
export function primaryArtist(credit: string): string {
  const full = credit.trim();
  if (!full) return full;
  const noFeat = full.replace(FEAT_RE, '').trim();
  const first = (noFeat || full).split(SEPARATOR_RE)[0]?.trim() ?? '';
  return first || full;
}

const VARIOUS_RE = /^(?:various(?: artists)?|va|v\.a\.?|artistes? (?:multiples|divers|varies)|compilation|multi-?artistes?)$/;

/** « Various Artists », « VA », « Artistes divers »… */
export function isVariousArtists(name: string | null | undefined): boolean {
  return !!name && VARIOUS_RE.test(normalizeText(name));
}

export interface PathInfo {
  title: string;
  trackNo: number | null;
  discNo: number | null;
  artist: string | null;
  album: string | null;
}

const NUM_PREFIX_RE = /^(?:(\d{1,2})[-.](?=\d))?(\d{1,3})(?:\s*[-–—._)]\s*|\s+)(?=\S)(.+)$/;
const DISC_DIR_RE = /^(?:cd|dis[ck]|disque)\s*(\d{1,2})$/i;

/** Déduit titre / numéros depuis un nom de fichier sans extension (« 01 - Titre », « 1-03 Titre »). */
export function parseFileName(base: string): { title: string; trackNo: number | null; discNo: number | null } {
  const name = base.replace(/_/g, ' ').trim();
  const m = NUM_PREFIX_RE.exec(name);
  if (m) {
    const title = m[3]!.trim();
    const trackNo = Number(m[2]);
    if (title && trackNo > 0) {
      return { title, trackNo, discNo: m[1] ? Number(m[1]) || null : null };
    }
  }
  return { title: name || base, trackNo: null, discNo: null };
}

/**
 * Déduit les informations manquantes de l'arborescence `Artiste/Album/NN - Titre.ext` (chemin relatif POSIX).
 * Les sous-dossiers « CD1 », « Disc 2 »… donnent le numéro de disque ; le dossier `Envois/` n'apporte rien.
 */
export function infoFromPath(relPath: string): PathInfo {
  const parts = relPath.split('/').filter(Boolean);
  const file = parts.pop() ?? relPath;
  const base = file.replace(/\.[^.]+$/, '');
  const parsed = parseFileName(base);
  let dirs = parts;
  if (dirs[0] && dirs[0].toLowerCase() === UPLOADS_DIR.toLowerCase()) dirs = [];
  let discNo = parsed.discNo;
  const last = dirs[dirs.length - 1];
  const disc = last ? DISC_DIR_RE.exec(last) : null;
  if (disc) {
    discNo ??= Number(disc[1]) || null;
    dirs = dirs.slice(0, -1);
  }
  const artist = dirs.length >= 2 ? dirs[dirs.length - 2]! : dirs.length === 1 ? dirs[0]! : null;
  const album = dirs.length >= 2 ? dirs[dirs.length - 1]! : null;
  return { title: parsed.title, trackNo: parsed.trackNo, discNo, artist: cleanTag(artist), album: cleanTag(album) };
}

/** Dossier parent d'un chemin relatif POSIX ('' pour la racine de la zone). */
export function dirOf(relPath: string): string {
  const i = relPath.lastIndexOf('/');
  return i < 0 ? '' : relPath.slice(0, i);
}

/** Nom de fichier sans extension. */
export function baseNameNoExt(relPath: string): string {
  const name = relPath.slice(relPath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

const RESERVED_WIN = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

/**
 * Assainit un segment de chemin pour Windows/SMB : pas de caractères interdits (<>:"/\|?*), de contrôle,
 * de point initial (caché, ignoré par le scanner) ni de point/espace final ; noms réservés évités ; longueur bornée.
 */
export function sanitizeSegment(input: string, fallback = 'Sans titre', maxLength = 120): string {
  let s = input
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\|]/g, '-')
    .replace(/:/g, ' - ')
    .replace(/"/g, "'")
    .replace(/[<>?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  if (s.length > maxLength) {
    s = Array.from(s).slice(0, maxLength).join('').replace(/[.\s]+$/, '');
  }
  if (!s) s = fallback;
  if (RESERVED_WIN.test(s)) s = `_${s}`;
  return s;
}
