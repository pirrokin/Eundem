import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeServerUrl, parseArgs } from '../args';
import { isInsideOrSame, resolveInside } from '../fsutil';
import { sanitizeShotName } from '../screenshots';
import { SettingsStore } from '../settings';
import { removeDir, tempDir } from './helpers';

describe('arguments de lancement', () => {
  it('reconnaît les drapeaux et les deux formes de valeurs', () => {
    const args = parseArgs(['--hidden', '--server', 'http://192.168.1.67:4747/', '--profile=Enceinte', '--screenshot-tour']);
    expect(args).toMatchObject({
      hidden: true,
      screenshotTour: true,
      serverUrl: 'http://192.168.1.67:4747',
      profile: 'enceinte',
      devtools: false,
    });
  });

  it('refuse un profil ou une adresse douteux', () => {
    expect(parseArgs(['--profile=../autre']).profile).toBeNull();
    expect(parseArgs(['--profile', 'a'.repeat(40)]).profile).toBeNull();
    expect(parseArgs(['--server=file:///C:/Windows']).serverUrl).toBeNull();
    expect(normalizeServerUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeServerUrl('https://eundem.lab/base/')).toBe('https://eundem.lab/base');
  });

  it('ne prend pas le drapeau suivant pour une valeur', () => {
    const args = parseArgs(['--server', '--hidden']);
    expect(args.serverUrl).toBeNull();
    expect(args.hidden).toBe(true);
  });

  it('rend le dossier des captures absolu', () => {
    const dir = parseArgs(['--screenshot-dir', 'captures']).screenshotDir;
    expect(dir && isAbsolute(dir)).toBe(true);
  });
});

describe('chemins confinés', () => {
  const root = join(process.cwd(), 'mods', 'essai');

  it('garde les chemins relatifs dans la racine', () => {
    expect(resolveInside(root, 'styles/main.css')).toBe(join(root, 'styles', 'main.css'));
    expect(resolveInside(root, './a/../b.css')).toBe(join(root, 'b.css'));
  });

  it('refuse les chemins absolus, avec lecteur, remontées, octet nul ou la racine elle-même', () => {
    for (const rel of ['../x.css', 'a/../../x.css', 'C:\\Windows\\x.css', 'D:x.css', '/etc/passwd', 'a\0b.css', '', '.', 'a/..']) {
      expect(resolveInside(root, rel), rel).toBeNull();
    }
  });

  it.runIf(process.platform === 'win32')('refuse aussi les remontées Windows et les chemins réseau', () => {
    for (const rel of ['..\\x.css', 'a\\..\\..\\x.css', '\\\\serveur\\partage\\x.css', '\\x.css']) {
      expect(resolveInside(root, rel), rel).toBeNull();
    }
  });

  it('reconnaît un dossier et ses descendants, sans confondre les préfixes', () => {
    expect(isInsideOrSame(root, root)).toBe(true);
    expect(isInsideOrSame(join(root, 'a', 'b'), root)).toBe(true);
    expect(isInsideOrSame(`${root}-bis`, root)).toBe(false);
    expect(isInsideOrSame(join(root, '..', 'autre'), root)).toBe(false);
  });

  it.runIf(process.platform === 'win32')('ignore la casse comme NTFS', () => {
    expect(isInsideOrSame(join(root.toUpperCase(), 'x'), root)).toBe(true);
  });
});

describe('noms de captures', () => {
  it('assainit les noms', () => {
    expect(sanitizeShotName('01 Accueil.png')).toBe('01-Accueil');
    expect(sanitizeShotName('../../evil')).toBe('evil');
    expect(sanitizeShotName('   ')).toBeNull();
    expect(sanitizeShotName(42)).toBeNull();
    expect(sanitizeShotName('x'.repeat(300))?.length).toBe(100);
  });
});

describe('réglages (settings.json)', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await tempDir('reglages');
    file = join(dir, 'settings.json');
  });
  afterEach(() => removeDir(dir));

  it('regroupe les écritures, écrit un JSON lisible et le relit au démarrage', async () => {
    const store = new SettingsStore(file);
    const first = store.set('serveur', 'http://192.168.1.67:4747');
    const second = store.set('fenetre', { width: 1280, height: 800 });
    expect(store.get('serveur')).toBe('http://192.168.1.67:4747');
    await Promise.all([first, second]);
    const expected = { serveur: 'http://192.168.1.67:4747', fenetre: { width: 1280, height: 800 } };
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(expected);
    expect(new SettingsStore(file).getAll()).toEqual(expected);
    // Aucun fichier temporaire ne traîne après l'écriture atomique.
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('supprime une clé avec undefined, refuse les clés dangereuses, renvoie des copies', async () => {
    const store = new SettingsStore(file);
    await store.set('a', { liste: [1] });
    (store.getAll()['a'] as { liste: number[] }).liste.push(2);
    expect(store.get('a')).toEqual({ liste: [1] });
    await store.set('a', undefined);
    expect(store.getAll()).toEqual({});
    await expect(store.set('__proto__', 1)).rejects.toThrow('Clé de réglage invalide');
    await expect(store.set('', 1)).rejects.toThrow('Clé de réglage invalide');
  });

  it('met de côté un fichier illisible et repart des valeurs par défaut', async () => {
    await writeFile(file, '{ pas du JSON', 'utf8');
    const store = new SettingsStore(file);
    expect(store.getAll()).toEqual({});
    expect(existsSync(file)).toBe(false);
    expect((await readdir(dir)).some((name) => name.startsWith('settings.json.corrompu-'))).toBe(true);
  });

  it('ignore une BOM et les clés __proto__ du fichier', async () => {
    await writeFile(file, '\uFEFF{"__proto__": {"pollue": true}, "ok": 1}', 'utf8');
    const store = new SettingsStore(file);
    expect(store.getAll()).toEqual({ ok: 1 });
    expect(({} as Record<string, unknown>)['pollue']).toBeUndefined();
  });

  it('flushSync écrit immédiatement ce qui attend', async () => {
    const store = new SettingsStore(file);
    const pending = store.set('a', 1);
    store.flushSync();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ a: 1 });
    await pending;
  });
});
