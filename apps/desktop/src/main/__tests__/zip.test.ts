import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expandArchive, inspectZip, isSafeEntryName } from '../zip';
import { buildZip, removeDir, tempDir, type ZipEntry } from './helpers';

describe('archives .zip de mods : contrôle préalable', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tempDir('zip');
  });
  afterEach(() => removeDir(dir));

  const zipFile = async (entries: readonly ZipEntry[] | Buffer): Promise<string> => {
    const file = join(dir, `archive-${Math.random().toString(36).slice(2)}.zip`);
    await writeFile(file, Buffer.isBuffer(entries) ? entries : buildZip(entries));
    return file;
  };

  it('résume une archive saine', async () => {
    const file = await zipFile([
      { name: 'lueur/manifest.json', data: '{"id":"lueur"}' },
      { name: 'lueur/thème.css', data: 'a{}' },
    ]);
    expect(await inspectZip(file)).toEqual({ entries: 2, uncompressedBytes: 17, names: ['lueur/manifest.json', 'lueur/thème.css'] });
  });

  it.each(['../evil.js', '/racine.txt', '\\racine.txt', 'C:/Windows/evil.dll', 'mod/../../evil.js', 'mod\\..\\..\\evil.js', 'mod/flux:secret', 'nul\0.txt'])(
    'refuse le chemin « %s »',
    async (name) => {
      await expect(inspectZip(await zipFile([{ name, data: 'x' }]))).rejects.toThrow('Chemin refusé dans l’archive');
    },
  );

  it('refuse les archives chiffrées et ZIP64', async () => {
    await expect(inspectZip(await zipFile([{ name: 'a.txt', data: 'x', flags: 0x801 }]))).rejects.toThrow('mot de passe');
    await expect(inspectZip(await zipFile([{ name: 'a.txt', data: 'x', declaredSize: 0xffffffff }]))).rejects.toThrow('ZIP64');
  });

  it('refuse une bombe de décompression annoncée', async () => {
    const big = 150 * 1024 * 1024;
    const file = await zipFile([
      { name: 'a.bin', data: 'x', declaredSize: big },
      { name: 'b.bin', data: 'x', declaredSize: big },
    ]);
    await expect(inspectZip(file)).rejects.toThrow('200 Mo');
  });

  it('refuse ce qui n’est pas une archive, ou une archive tronquée', async () => {
    await expect(inspectZip(await zipFile(Buffer.from('ceci n’est pas une archive, vraiment pas')))).rejects.toThrow(
      'n’est pas une archive .zip valide',
    );
    const whole = buildZip([{ name: 'a.txt', data: 'contenu' }]);
    // Fin d'archive intacte, mais répertoire central annoncé au-delà du fichier.
    const truncated = Buffer.concat([whole.subarray(0, 10), whole.subarray(whole.length - 22)]);
    await expect(inspectZip(await zipFile(truncated))).rejects.toThrow('n’est pas une archive .zip valide');
  });

  it('nomme les entrées dangereuses', () => {
    expect(isSafeEntryName('mod/styles/main.css')).toBe(true);
    expect(isSafeEntryName('mod/..hidden/ok.css')).toBe(true);
    expect(isSafeEntryName('mod/../x')).toBe(false);
    expect(isSafeEntryName('')).toBe(false);
  });
});

describe.runIf(process.platform === 'win32')('archives .zip de mods : extraction (PowerShell)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tempDir('extraction');
  });
  afterEach(() => removeDir(dir));

  it('extrait une archive saine', async () => {
    const zip = join(dir, 'mod.zip');
    await writeFile(zip, buildZip([{ name: 'lueur/manifest.json', data: '{"id":"lueur"}' }, { name: 'lueur/thème.css', data: 'a{}' }]));
    const out = join(dir, 'sortie');
    await expandArchive(zip, out);
    expect(await readFile(join(out, 'lueur', 'manifest.json'), 'utf8')).toBe('{"id":"lueur"}');
    expect(await readFile(join(out, 'lueur', 'thème.css'), 'utf8')).toBe('a{}');
  }, 60_000);

  it.each([
    ['une archive illisible', 'illisible.zip', Buffer.from('pas une archive')],
    ['une archive introuvable', 'introuvable.zip', null],
  ])('renvoie un message lisible pour %s', async (_label, name, content) => {
    const zip = join(dir, name);
    if (content) await writeFile(zip, content);
    const error = await expandArchive(zip, join(dir, 'sortie')).then(
      () => null,
      (err: unknown) => err as Error,
    );
    expect(error).toBeInstanceOf(Error);
    const message = error?.message ?? '';
    expect(message).toMatch(/^Impossible de décompresser l’archive : \S/);
    // Ni caractère de remplacement (page de code OEM décodée en UTF-8), ni enregistrement d'erreur PowerShell complet.
    expect(message).not.toContain('\uFFFD');
    expect(message).not.toMatch(/Expand-Archive :|New-Object :|Au caract|At line/);
  }, 60_000);
});
