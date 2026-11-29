import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { computeColors, DARK_MAX_LUMINANCE, LIGHT_MIN_LUMINANCE, paletteFromPixels, relativeLuminance } from '../../src/library/colors.js';
import { snapCoverSize, preferredCoverFormat } from '../../src/library/covers.js';
import { isNotFoundError, KeyedMutex, TimeoutError, zoneWriteError } from '../../src/library/fsutil.js';
import { parseLatestYml, downloadUrlFor } from '../../src/library/info.js';
import { id3v23ArtistCredit } from '../../src/library/metadata.js';
import { numberedRelPath, placeWithoutOverwrite } from '../../src/library/upload.js';
import { queryPath, requiredPath } from '../../src/library/validate.js';
import { fsError, patchFsPromises, removeDir, tempDir } from './helpers.js';
import { looksLikeLrc, lrcToPlain, parseLrc } from '../../src/library/lyrics.js';
import { etagMatches, parseRange } from '../../src/library/media.js';
import { createRateLimiter } from '../../src/library/ratelimit.js';
import { ftsQuery } from '../../src/library/search.js';
import {
  infoFromPath,
  isVariousArtists,
  likeContains,
  normalizeText,
  normKey,
  parseFileName,
  primaryArtist,
  sanitizeSegment,
  searchTokens,
  sortKeyFr,
} from '../../src/library/text.js';
import { uploadDestination, uploadDisplayName } from '../../src/library/upload.js';
import type { ParsedTrack } from '../../src/library/metadata.js';

const hexToRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];

describe('texte', () => {
  it('normalise accents, ligatures, apostrophes et espaces', () => {
    expect(normalizeText('  Pluie d’Été  ŒUVRE ')).toBe("pluie d'ete oeuvre");
    expect(normKey('AC/DC')).toBe(normKey('ac-dc'));
    expect(normKey('Clémence Arcade')).toBe(normKey('clemence  arcade'));
    expect(normKey('!!!')).toBe('!!!');
  });

  it('extrait l’artiste principal', () => {
    expect(primaryArtist('Lumen Drive feat. Mira Sol')).toBe('Lumen Drive');
    expect(primaryArtist('Lumen Drive (feat. Mira Sol)')).toBe('Lumen Drive');
    expect(primaryArtist('A ft. B')).toBe('A');
    expect(primaryArtist('A featuring B & C')).toBe('A');
    expect(primaryArtist('A & B')).toBe('A');
    expect(primaryArtist('A, B')).toBe('A');
    expect(primaryArtist('A; B')).toBe('A');
    expect(primaryArtist('A / B')).toBe('A');
    expect(primaryArtist('AC/DC')).toBe('AC/DC');
    expect(primaryArtist('Daft Punk')).toBe('Daft Punk');
    expect(primaryArtist('FT Island')).toBe('FT Island');
  });

  it('reconnaît les compilations « Various Artists »', () => {
    for (const name of ['Various Artists', 'VA', 'Artistes multiples', 'Artistes divers', 'Compilation']) {
      expect(isVariousArtists(name)).toBe(true);
    }
    expect(isVariousArtists('Mira Sol')).toBe(false);
    expect(isVariousArtists(null)).toBe(false);
  });

  it('déduit titre et numéros du nom de fichier', () => {
    expect(parseFileName("01 Pluie d'été")).toEqual({ title: "Pluie d'été", trackNo: 1, discNo: null });
    expect(parseFileName('03 - Mystère')).toEqual({ title: 'Mystère', trackNo: 3, discNo: null });
    expect(parseFileName('1-07 Titre')).toEqual({ title: 'Titre', trackNo: 7, discNo: 1 });
    expect(parseFileName('12. Fin')).toEqual({ title: 'Fin', trackNo: 12, discNo: null });
    expect(parseFileName('1979')).toEqual({ title: '1979', trackNo: null, discNo: null });
    expect(parseFileName('2pac - Changes')).toEqual({ title: '2pac - Changes', trackNo: null, discNo: null });
  });

  it('déduit artiste/album de Artiste/Album/NN - Titre.ext', () => {
    expect(infoFromPath('Kilo Motel/Basse fréquence/02 Kilowatt.mp3')).toEqual({
      title: 'Kilowatt',
      trackNo: 2,
      discNo: null,
      artist: 'Kilo Motel',
      album: 'Basse fréquence',
    });
    expect(infoFromPath('A/B/CD2/05 X.flac')).toMatchObject({ artist: 'A', album: 'B', discNo: 2, trackNo: 5 });
    expect(infoFromPath('Solo/titre.mp3')).toMatchObject({ artist: 'Solo', album: null, title: 'titre' });
    expect(infoFromPath('racine.mp3')).toMatchObject({ artist: null, album: null, title: 'racine' });
    expect(infoFromPath('Envois/2026-11/chanson.mp3')).toMatchObject({ artist: null, album: null, title: 'chanson' });
  });

  it('assainit les noms de fichiers pour Windows/SMB', () => {
    expect(sanitizeSegment('AC/DC: Live? <2024> "best" *')).toBe("AC-DC - Live 2024 'best'");
    expect(sanitizeSegment('...caché')).toBe('caché');
    expect(sanitizeSegment('fin. ')).toBe('fin');
    expect(sanitizeSegment('CON')).toBe('_CON');
    expect(sanitizeSegment('lpt1.mp3')).toBe('_lpt1.mp3');
    expect(sanitizeSegment('a\u0000b\u001fc')).toBe('abc');
    expect(sanitizeSegment('   ', 'Défaut')).toBe('Défaut');
    expect(Array.from(sanitizeSegment('é'.repeat(300))).length).toBe(120);
  });

  it('prépare des jetons de recherche sûrs', () => {
    expect(searchTokens('  Néons, de MINUIT! ')).toEqual(['neons', 'de', 'minuit']);
    expect(ftsQuery(['neons', 'minuit'])).toBe('"neons"* AND "minuit"*');
    expect(likeContains('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
  });
});

describe('paroles LRC', () => {
  it('gère plusieurs horodatages, l’offset, les métadonnées et les horodatages de mots', () => {
    const lrc = [
      '\uFEFF[ar:Artiste]',
      '[ti:Titre]',
      '[offset:+500]',
      '[00:12.00][01:15.30]Refrain',
      '[00:05.5]Intro',
      '[00:20.123]<00:20.10>Mot <00:20.50>par <00:21.00>mot',
      '[00:30.00]',
      'texte libre ignoré',
    ].join('\r\n');
    expect(parseLrc(lrc)).toEqual([
      { timeMs: 5000, text: 'Intro' },
      { timeMs: 11_500, text: 'Refrain' },
      { timeMs: 19_623, text: 'Mot par mot' },
      { timeMs: 29_500, text: '' },
      { timeMs: 74_800, text: 'Refrain' },
    ]);
  });

  it('applique un offset négatif et ne descend pas sous zéro', () => {
    expect(parseLrc('[offset:-1000]\n[00:01.00]A')).toEqual([{ timeMs: 2000, text: 'A' }]);
    expect(parseLrc('[offset:3000]\n[00:01.00]A')).toEqual([{ timeMs: 0, text: 'A' }]);
  });

  it('reconnaît le LRC et produit un texte brut', () => {
    expect(looksLikeLrc('[00:01.00]a\n[00:02.00]b')).toBe(true);
    expect(looksLikeLrc('juste des paroles\nsans temps')).toBe(false);
    expect(lrcToPlain('[ar:X]\n[00:01.00]Bonjour\n[00:02.00]Salut')).toBe('Bonjour\nSalut');
    expect(parseLrc('pas de temps du tout')).toEqual([]);
  });
});

describe('couleurs de pochette', () => {
  it('extrait une palette lisible d’une image sombre et saturée', async () => {
    const img = await sharp({ create: { width: 120, height: 120, channels: 3, background: { r: 20, g: 24, b: 90 } } })
      .composite([
        {
          input: await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 255, g: 120, b: 0 } } })
            .png()
            .toBuffer(),
          top: 40,
          left: 40,
        },
      ])
      .png()
      .toBuffer();
    const c = await computeColors(img);
    const [r, g, b] = hexToRgb(c.dominant);
    expect(b).toBeGreaterThan(r);
    expect(b).toBeGreaterThan(g);
    const [vr, , vb] = hexToRgb(c.vibrant);
    expect(vr).toBeGreaterThan(vb); // l'orange saturé est l'accent
    expect(relativeLuminance(hexToRgb(c.dark))).toBeLessThanOrEqual(DARK_MAX_LUMINANCE);
    expect(relativeLuminance(hexToRgb(c.light))).toBeGreaterThanOrEqual(LIGHT_MIN_LUMINANCE);
    expect(c.isDark).toBe(true);
  });

  it('gère une image claire et une image grise uniforme', () => {
    const light = new Uint8Array(64 * 64 * 3).fill(240);
    const c = paletteFromPixels(light, 3);
    expect(c.isDark).toBe(false);
    expect(c.dominant).toBe('#f0f0f0');
    expect(relativeLuminance(hexToRgb(c.dark))).toBeLessThanOrEqual(DARK_MAX_LUMINANCE);
    expect(relativeLuminance(hexToRgb(c.light))).toBeGreaterThanOrEqual(LIGHT_MIN_LUMINANCE);
    const gray = paletteFromPixels(new Uint8Array(64 * 64).fill(128), 1);
    expect(gray.dominant).toBe('#808080');
  });
});

describe('aides HTTP', () => {
  it('analyse les en-têtes Range', () => {
    expect(parseRange(undefined, 1000)).toBeNull();
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=500-', 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=1000-', 1000)).toBe('unsatisfiable');
    expect(parseRange('bytes=-0', 1000)).toBe('unsatisfiable');
    expect(parseRange('bytes=5-1', 1000)).toBeNull();
    expect(parseRange('bytes=0-1,4-5', 1000)).toBeNull();
    expect(parseRange('items=0-1', 1000)).toBeNull();
  });

  it('compare les ETag', () => {
    expect(etagMatches('W/"a-b"', 'W/"a-b"')).toBe(true);
    expect(etagMatches('"a-b", "c"', 'W/"a-b"')).toBe(true);
    expect(etagMatches('*', 'W/"x"')).toBe(true);
    expect(etagMatches('"z"', 'W/"x"')).toBe(false);
  });

  it('choisit taille et format des pochettes', () => {
    expect(snapCoverSize(undefined)).toBe(600);
    expect(snapCoverSize('96')).toBe(96);
    expect(snapCoverSize('200')).toBe(300);
    expect(snapCoverSize('5000')).toBe(1200);
    expect(snapCoverSize('abc')).toBe(600);
    expect(preferredCoverFormat('image/avif,image/webp,*/*')).toBe('webp');
    expect(preferredCoverFormat('*/*')).toBe('jpeg');
    expect(preferredCoverFormat(undefined)).toBe('jpeg');
  });

  it('lit latest.yml', () => {
    const yml = "version: 1.2.3\nfiles:\n  - url: Eundem-Setup-1.2.3.exe\n    sha512: abc\npath: 'Eundem Setup 1.2.3.exe'\nreleaseDate: '2026-11-29'\n";
    const r = parseLatestYml(yml)!;
    expect(r).toEqual({ version: '1.2.3', path: 'Eundem Setup 1.2.3.exe' });
    expect(downloadUrlFor(r)).toBe('/updates/Eundem%20Setup%201.2.3.exe');
    expect(parseLatestYml('files: []')).toBeNull();
  });

  it('limite les tentatives', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 5 });
    for (let i = 0; i < 5; i++) expect(limiter.hit('ip', 1000 + i)).toBe(0);
    expect(limiter.hit('ip', 2000)).toBeGreaterThan(0);
    expect(limiter.hit('autre', 2000)).toBe(0);
    expect(limiter.hit('ip', 62_000)).toBe(0);
  });
});

describe('rangement des envois', () => {
  const meta = (over: Partial<ParsedTrack>): ParsedTrack => ({
    title: 'Titre',
    artist: 'Artiste feat. Invité',
    primaryArtist: 'Artiste',
    tagAlbumArtist: null,
    album: 'Album',
    albumKnown: true,
    compilation: false,
    trackNo: 3,
    discNo: null,
    year: null,
    genre: null,
    durationMs: 1000,
    codec: 'mp3',
    container: null,
    bitrate: null,
    sampleRate: null,
    picture: null,
    embeddedLyrics: false,
    ...over,
  });

  it('range en Artiste/Album/NN Titre.ext avec des noms assainis', () => {
    expect(uploadDestination(meta({}), 'x.mp3', '.mp3', true)).toBe('Artiste/Album/03 Titre.mp3');
    expect(uploadDestination(meta({ title: 'Q: R?', album: 'A/B', tagAlbumArtist: 'Groupe' }), 'x.mp3', '.mp3', true)).toBe(
      'Groupe/A-B/03 Q - R.mp3',
    );
    expect(uploadDestination(meta({ compilation: true, discNo: 2 }), 'x.mp3', '.mp3', true)).toBe('Artistes multiples/Album/2-03 Titre.mp3');
    expect(uploadDestination(meta({ trackNo: null }), 'x.mp3', '.mp3', true)).toBe('Artiste/Album/Titre.mp3');
  });

  it('range les envois non organisés dans Envois/AAAA-MM', () => {
    expect(uploadDestination(meta({}), 'Ma chanson?.mp3', '.mp3', false, new Date(2026, 10, 5))).toBe('Envois/2026-11/Ma chanson.mp3');
    expect(uploadDisplayName('C:\\Users\\x\\Musique\\a.mp3')).toBe('a.mp3');
    expect(uploadDisplayName('../../etc/passwd')).toBe('passwd');
    expect(uploadDisplayName(undefined)).toBe('fichier');
  });
});

describe('clé de tri', () => {
  it('ne retire un article initial que s’il est un mot entier', () => {
    const cases: Array<[string, string]> = [
      ['Lady Gaga', 'lady gaga'],
      ['Léo Ferré', 'leo ferre'],
      ['Laurent Voulzy', 'laurent voulzy'],
      ['Les Rita Mitsouko', 'rita mitsouko'],
      ['Theo Lawrence', 'theo lawrence'],
      ['The Paper Comets', 'paper comets'],
      ['Legend', 'legend'],
      ['Laisse tomber les filles', 'laisse tomber les filles'],
      ['Late Call', 'late call'],
      ["L'été d'après", "ete d'apres"],
      ['L’Œuvre au noir', 'oeuvre au noir'],
      ['La Femme', 'femme'],
      ['Le Tigre', 'tigre'],
      ['  Les   Négresses Vertes ', 'negresses vertes'],
      ['The', 'the'],
      ["L'", "l'"],
    ];
    for (const [input, key] of cases) expect(sortKeyFr(input), input).toBe(key);
  });
});

describe('crédit d’artiste ID3v2.3', () => {
  const md = (values: string[], warnings: string[] = [], artist: string | undefined = values[0]) => ({
    common: { artist },
    native: { 'ID3v2.3': values.map((value) => ({ id: 'TPE1', value })) },
    quality: { warnings: warnings.map((message) => ({ message })) },
  });

  it('reconstitue le crédit découpé sur « / » par music-metadata', () => {
    expect(id3v23ArtistCredit(md(['AC', 'DC']))).toBe('AC/DC');
    expect(id3v23ArtistCredit(md(['Au', 'Ra']))).toBe('Au/Ra');
    expect(id3v23ArtistCredit(md(['Daft Punk', 'Pharrell Williams']))).toBe('Daft Punk / Pharrell Williams');
  });

  it('laisse tranquilles les tags non découpés et les vraies listes', () => {
    expect(id3v23ArtistCredit(md(['Solo']))).toBeNull();
    expect(id3v23ArtistCredit(md(['A', 'B'], ['ID3v2.3 TPE1 uses non standard null-separator.']))).toBeNull();
    expect(id3v23ArtistCredit({ common: { artist: 'AC/DC' }, native: { 'ID3v2.4': [{ id: 'TPE1', value: 'AC/DC' }] } })).toBeNull();
    expect(id3v23ArtistCredit(md(['AC', 'DC'], [], 'Autre source'))).toBeNull();
  });
});

describe('système de fichiers', () => {
  it('distingue « absent » (ENOENT, ENOTDIR) d’un état inconnu (EIO, EACCES, délai…)', () => {
    expect(isNotFoundError(fsError('ENOENT', 'stat', '/x'))).toBe(true);
    expect(isNotFoundError(fsError('ENOTDIR', 'stat', '/x'))).toBe(true);
    for (const code of ['EIO', 'EHOSTDOWN', 'ETIMEDOUT', 'EACCES']) expect(isNotFoundError(fsError(code, 'stat', '/x')), code).toBe(false);
    expect(isNotFoundError(new TimeoutError())).toBe(false);
  });

  it('traduit les erreurs d’écriture dans une zone en erreurs métier', () => {
    for (const code of ['EACCES', 'EPERM', 'EROFS']) {
      expect(zoneWriteError(fsError(code, 'unlink', '/x')), code).toMatchObject({ code: 'forbidden', status: 403 });
    }
    expect(zoneWriteError(fsError('EBUSY', 'unlink', '/x'))).toMatchObject({ code: 'conflict', status: 409 });
    expect(zoneWriteError(fsError('ENOSPC', 'write', '/x'))).toMatchObject({ code: 'unavailable', message: expect.stringMatching(/place/) });
    expect(zoneWriteError(fsError('EIO', 'unlink', '/x'))).toMatchObject({ code: 'unavailable', status: 503 });
    expect(zoneWriteError(new TimeoutError())).toMatchObject({ code: 'unavailable', message: expect.stringMatching(/ne répond pas/) });
  });

  it('sections critiques par clé : même clé en série, clés différentes en parallèle, libérées après une erreur', async () => {
    const mutex = new KeyedMutex();
    const order: string[] = [];
    const task = (key: string, label: string, ms: number) =>
      mutex.run(key, async () => {
        order.push(`${label}+`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`${label}-`);
        return label;
      });
    expect(await Promise.all([task('z', 'a', 30), task('z', 'b', 1), task('y', 'c', 1)])).toEqual(['a', 'b', 'c']);
    expect(order.indexOf('b+')).toBeGreaterThan(order.indexOf('a-'));
    expect(order.indexOf('c+')).toBeLessThan(order.indexOf('a-'));
    await expect(mutex.run('z', async () => Promise.reject(new Error('boum')))).rejects.toThrow('boum');
    await expect(mutex.run('z', async () => 'libre')).resolves.toBe('libre');
  });

  it('dépose sans jamais écraser, avec repli sur une copie exclusive si les liens physiques manquent', async () => {
    const dir = await tempDir('place');
    try {
      const tmp = async (name: string, content: string) => {
        const p = path.join(dir, `${name}.tmp`);
        await writeFile(p, content);
        return p;
      };
      expect(numberedRelPath('A/B/01 Titre.mp3', 2)).toBe('A/B/01 Titre (2).mp3');
      expect(numberedRelPath('A/v1.0/sans extension', 3)).toBe('A/v1.0/sans extension (3)');
      expect(await placeWithoutOverwrite(await tmp('un', 'un'), dir, 'A/x.mp3')).toBe('A/x.mp3');
      expect(await placeWithoutOverwrite(await tmp('deux', 'deux'), dir, 'A/x.mp3')).toBe('A/x (2).mp3');
      const restore = patchFsPromises(
        'link',
        () =>
          (async (src: unknown) => {
            throw fsError('EXDEV', 'link', String(src));
          }) as never,
      );
      try {
        expect(await placeWithoutOverwrite(await tmp('trois', 'trois'), dir, 'A/x.mp3')).toBe('A/x (3).mp3');
      } finally {
        restore();
      }
      expect(await readFile(path.join(dir, 'A', 'x.mp3'), 'utf8')).toBe('un');
      expect(await readFile(path.join(dir, 'A', 'x (2).mp3'), 'utf8')).toBe('deux');
      expect(await readFile(path.join(dir, 'A', 'x (3).mp3'), 'utf8')).toBe('trois');
      expect((await readdir(dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
      await expect(placeWithoutOverwrite(await tmp('evasion', 'x'), dir, '../hors-zone.mp3')).rejects.toThrow(/hors de la zone/);
    } finally {
      await removeDir(dir);
    }
  });
});

describe('chemins dans les requêtes', () => {
  it('gardés tels quels (espaces compris), caractères de contrôle refusés', () => {
    expect(requiredPath({ path: '/srv/Musique  (NAS) ' }, 'path', { max: 100 })).toBe('/srv/Musique  (NAS) ');
    expect(() => requiredPath({ path: '/srv/a\nb' }, 'path', { max: 100 })).toThrow(/invalides/);
    expect(() => requiredPath({}, 'path', { max: 100 })).toThrow(/requis/);
    expect(() => requiredPath({ path: 'x'.repeat(101) }, 'path', { max: 100 })).toThrow(/au plus/);
    expect(() => requiredPath({ path: 42 }, 'path', { max: 100 })).toThrow(/chaîne/);
    expect(queryPath({ path: '' }, 'path', 100)).toBeUndefined();
    expect(queryPath({ path: ['/a  b', '/c'] }, 'path', 100)).toBe('/a  b');
  });
});
