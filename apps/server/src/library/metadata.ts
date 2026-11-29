/**
 * Lecture des tags d'un fichier audio (music-metadata) avec replis tirés de l'arborescence.
 */
import path from 'node:path';
import { parseFile, selectCover } from 'music-metadata';
import {
  cleanTag,
  infoFromPath,
  isVariousArtists,
  primaryArtist,
  UNKNOWN_ALBUM,
  UNKNOWN_ARTIST,
} from './text.js';

export const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  '.mp3',
  '.flac',
  '.m4a',
  '.aac',
  '.ogg',
  '.oga',
  '.opus',
  '.wav',
  '.aif',
  '.aiff',
  '.wma',
]);

export function isAudioFile(name: string): boolean {
  return AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase());
}

export interface ParsedTrack {
  title: string;
  /** Crédit complet affiché (« A feat. B »). */
  artist: string;
  /** Artiste principal (« A »). */
  primaryArtist: string;
  /** Tag « album artist » brut. */
  tagAlbumArtist: string | null;
  album: string;
  /** L'album vient d'un tag ou du dossier (sinon « Album inconnu »). */
  albumKnown: boolean;
  /** Tag compilation, ou album artist « Various Artists »… */
  compilation: boolean;
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  genre: string | null;
  durationMs: number;
  codec: string;
  container: string | null;
  bitrate: number | null;
  sampleRate: number | null;
  picture: { data: Uint8Array; format: string } | null;
  embeddedLyrics: boolean;
}

const CODEC_BY_EXT: Record<string, string> = {
  '.mp3': 'mp3',
  '.flac': 'flac',
  '.m4a': 'aac',
  '.aac': 'aac',
  '.ogg': 'vorbis',
  '.oga': 'vorbis',
  '.opus': 'opus',
  '.wav': 'wav',
  '.aif': 'aiff',
  '.aiff': 'aiff',
  '.wma': 'wma',
};

export function codecName(codec: string | undefined, ext: string): string {
  const c = (codec ?? '').toLowerCase();
  if (c.includes('layer 3') || c === 'mp3') return 'mp3';
  if (c.includes('layer 2')) return 'mp2';
  if (c.includes('flac')) return 'flac';
  if (c.includes('alac')) return 'alac';
  if (c.includes('aac') || c.includes('mp4a')) return 'aac';
  if (c.includes('opus')) return 'opus';
  if (c.includes('vorbis')) return 'vorbis';
  if (c.includes('pcm')) return ext === '.aif' || ext === '.aiff' ? 'aiff' : 'wav';
  if (c.includes('wma') || c.includes('windows media')) return 'wma';
  return CODEC_BY_EXT[ext] ?? (c.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'inconnu');
}

/** Content-Type servi pour le flux. */
export function audioMime(ext: string, container?: string | null): string {
  switch (ext.toLowerCase()) {
    case '.mp3':
      return 'audio/mpeg';
    case '.flac':
      return 'audio/flac';
    case '.m4a':
      return 'audio/mp4';
    case '.aac':
      return container && /m4a|mp4|isom|iso\d|3gp|mp42|qt/i.test(container) ? 'audio/mp4' : 'audio/aac';
    case '.ogg':
    case '.oga':
    case '.opus':
      return 'audio/ogg';
    case '.wav':
      return 'audio/wav';
    case '.aif':
    case '.aiff':
      return 'audio/aiff';
    case '.wma':
      return 'audio/x-ms-wma';
    default:
      return 'application/octet-stream';
  }
}

const positiveInt = (v: unknown, max: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= max ? v : null;

function yearFrom(year: unknown, date: unknown): number | null {
  if (typeof year === 'number' && year >= 1000 && year <= 2100) return Math.trunc(year);
  if (typeof date === 'string') {
    const m = /(\d{4})/.exec(date);
    const y = m ? Number(m[1]) : Number.NaN;
    if (y >= 1000 && y <= 2100) return y;
  }
  return null;
}

/** Drapeau compilation écrit sous forme de tag libre (ex. ffmpeg : TXXX:compilation=1). */
function nativeCompilation(native: Record<string, Array<{ id: string; value: unknown }>> | undefined): boolean {
  for (const tags of Object.values(native ?? {})) {
    for (const t of tags) {
      if (/^(?:txxx:)?(?:compilation|tcmp|cpil)$/i.test(t.id) && /^(?:1|true|yes|oui)$/i.test(String(t.value).trim())) return true;
    }
  }
  return false;
}

interface MetadataLike {
  common: { artist?: string };
  native?: Record<string, Array<{ id: string; value: unknown }>>;
  quality?: { warnings?: Array<{ message: string }> };
}

/**
 * ID3v2.3 : music-metadata découpe TPE1 sur « / » (séparateur de la norme v2.3) et rogne chaque morceau, si bien
 * que « AC/DC » devient ["AC", "DC"] et `common.artist` « AC ». On reconstitue le crédit écrit dans le fichier pour que
 * la règle d'Eundem (couper sur « / » seulement s'il est entouré d'espaces) s'applique. Les espaces autour du « / »
 * étant perdus, on les déduit : morceaux sans espace → « AC/DC » (un seul nom), sinon « Daft Punk / Pharrell Williams ».
 * Renvoie null si TPE1 n'a pas été découpé de cette façon.
 */
export function id3v23ArtistCredit(md: MetadataLike): string | null {
  const values = (md.native?.['ID3v2.3'] ?? [])
    .filter((t) => t.id === 'TPE1' && typeof t.value === 'string')
    .map((t) => t.value as string);
  if (values.length < 2) return null;
  // Séparateur nul (non standard en v2.3) : vraie liste de valeurs, pas un découpage sur « / ».
  if (md.quality?.warnings?.some((w) => /\bTPE1 uses non standard null-separator/.test(w.message))) return null;
  // L'artiste retenu doit bien venir de ce TPE1 (et pas d'un autre type de tag prioritaire).
  if (md.common.artist !== undefined && md.common.artist !== values[0]) return null;
  return values.some((v) => /\s/.test(v)) ? values.join(' / ') : values.join('/');
}

/**
 * Lit les métadonnées d'un fichier (durée comprise). Lève une erreur si le fichier n'est pas de l'audio lisible.
 * `relPath` (chemin POSIX relatif à la zone) sert aux replis « Artiste/Album/NN - Titre.ext ».
 */
export async function readTrackMetadata(absPath: string, relPath: string): Promise<ParsedTrack> {
  const md = await parseFile(absPath, { duration: true });
  const c = md.common;
  const f = md.format;
  const ext = path.extname(absPath).toLowerCase();
  const durationMs = Math.max(0, Math.round((f.duration ?? 0) * 1000));
  if (f.hasAudio === false) throw new Error('Aucune piste audio dans ce fichier.');
  if (!f.codec && !f.container && durationMs <= 0) throw new Error('Format audio non reconnu.');

  const fromPath = infoFromPath(relPath);
  const title = cleanTag(c.title) ?? fromPath.title;
  const id3Credit = cleanTag(id3v23ArtistCredit(md));
  const artistTag = id3Credit ?? cleanTag(c.artist) ?? (c.artists?.length ? cleanTag(c.artists.join(', ')) : null);
  const artist = artistTag ?? fromPath.artist ?? UNKNOWN_ARTIST;
  // Vraie liste d'artistes (Vorbis, ID3v2.4) : le premier est l'artiste principal. Crédit ID3v2.3 reconstitué :
  // c'est primaryArtist() qui décide (« AC/DC » reste entier).
  const firstListed = !id3Credit && c.artists && c.artists.length > 1 ? cleanTag(c.artists[0]) : null;
  const primary = firstListed ?? primaryArtist(artist);
  const tagAlbumArtist = cleanTag(c.albumArtist);
  const albumTag = cleanTag(c.album) ?? fromPath.album;
  const genre = cleanTag(c.genres?.[0]?.split(/[;\u0000]/)[0], 60);

  const picture = selectCover(c.picture);
  const embeddedLyrics = !!c.lyrics?.some((l) => (l.text && l.text.trim()) || (l.syncText && l.syncText.length > 0));

  return {
    title,
    artist,
    primaryArtist: primary || artist,
    tagAlbumArtist,
    album: albumTag ?? UNKNOWN_ALBUM,
    albumKnown: albumTag !== null,
    compilation: c.compilation === true || (c.compilation === undefined && nativeCompilation(md.native)) || isVariousArtists(tagAlbumArtist),
    trackNo: positiveInt(c.trackNumber, 999) ?? fromPath.trackNo,
    discNo: positiveInt(c.discNumber, 99) ?? fromPath.discNo,
    year: yearFrom(c.year, c.date ?? c.originalDate),
    genre,
    durationMs,
    codec: codecName(f.codec, ext),
    container: f.container ?? null,
    bitrate: typeof f.bitrate === 'number' && f.bitrate > 0 ? Math.round(f.bitrate / 1000) : null,
    sampleRate: typeof f.sampleRate === 'number' && f.sampleRate > 0 ? Math.round(f.sampleRate) : null,
    picture: picture && picture.data?.byteLength ? { data: picture.data, format: picture.format } : null,
    embeddedLyrics,
  };
}
