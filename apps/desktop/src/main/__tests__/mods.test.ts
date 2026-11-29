import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModsManager, THEME_OPTION_DEFAULTS, compareVersions, validateManifest, validateThemeBody } from '../mods';
import { MAIN_KEYS, SettingsStore } from '../settings';
import { dialog, resetFakes, shell } from './fake-electron';
import { removeDir, tempDir } from './helpers';

vi.mock('electron', () => import('./fake-electron'));

describe('validation des manifestes', () => {
  const base = { id: 'lueur-neon', name: 'Lueur néon', version: '1.0.0' };

  it('accepte un mod et un thème corrects, en complétant les options du thème', () => {
    expect(validateManifest({ ...base, kind: 'mod', script: 'main.js', styles: ['a.css'] })).toEqual({
      ok: true,
      value: { ...base, kind: 'mod', script: 'main.js', styles: ['a.css'] },
    });
    const theme = validateManifest({ ...base, id: 'sable', kind: 'theme', theme: { vars: { '--eu-accent': '#fa2d48' } } });
    expect(theme).toMatchObject({ ok: true, value: { theme: { name: 'Lueur néon', options: THEME_OPTION_DEFAULTS, vars: { accent: '#fa2d48' } } } });
  });

  it.each(['verre', 'pomme', 'emeraude', 'oled', 'nocturne'])('refuse un thème qui reprend l’identifiant intégré « %s »', (id) => {
    const checked = validateManifest({ ...base, id, kind: 'theme', theme: {} });
    expect(checked).toEqual({ ok: false, error: `L’identifiant « ${id} » est celui d’un thème intégré : choisis-en un autre dans « id ».` });
  });

  it('laisse un mod (sans thème) porter un tel identifiant', () => {
    expect(validateManifest({ ...base, id: 'verre', kind: 'mod' }).ok).toBe(true);
  });

  it('refuse un script dans un thème, un identifiant ou un chemin invalide', () => {
    expect(validateManifest({ ...base, kind: 'theme', script: 'x.js', theme: {} })).toMatchObject({ ok: false });
    expect(validateManifest({ ...base, id: '-x', kind: 'mod' })).toMatchObject({ ok: false, error: expect.stringContaining('Identifiant') });
    expect(validateManifest({ ...base, kind: 'mod', script: '../evil.js' })).toMatchObject({ ok: false, error: expect.stringContaining('Chemin refusé') });
    expect(validateManifest({ ...base, kind: 'mod', styles: ['C:\\x.css'] })).toMatchObject({ ok: false });
  });

  it('valide le corps d’un thème', () => {
    expect(validateThemeBody({ name: 'X', options: { background: 'video' } })).toMatchObject({ ok: false, error: expect.stringContaining('options.background') });
    expect(validateThemeBody({ name: 'X', vars: { 'pas bien': 'red' } })).toMatchObject({ ok: false });
    expect(validateThemeBody({ options: { density: 'compact' } }, 'Repli')).toMatchObject({ ok: true, value: { name: 'Repli', options: { density: 'compact' } } });
  });

  it('compare les versions', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.2.0-beta', '1.3')).toBe(-1);
  });
});

describe('ModsManager', () => {
  let root: string;
  let modsDir: string;
  let sources: string;
  let examples: string;
  let settings: SettingsStore;
  let manager: ModsManager;

  /** Écrit un mod (manifest + fichiers référencés) dans `parent/folder`. */
  const writeMod = async (parent: string, folder: string, manifest: Record<string, unknown>): Promise<string> => {
    const dir = join(parent, folder);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
    if (typeof manifest['script'] === 'string') await writeFile(join(dir, manifest['script']), 'export default () => {};', 'utf8');
    for (const style of (manifest['styles'] as string[] | undefined) ?? []) await writeFile(join(dir, style), ':root{}', 'utf8');
    return dir;
  };
  const scriptMod = (id: string) => ({ id, name: `Mod ${id}`, version: '1.0.0', kind: 'mod', script: 'main.js' });
  const cssMod = (id: string, version = '1.0.0') => ({ id, name: `Mod ${id}`, version, kind: 'mod', styles: ['style.css'] });
  const enabled = () => settings.get<string[]>(MAIN_KEYS.modsEnabled) ?? [];

  beforeEach(async () => {
    resetFakes();
    root = await tempDir('mods');
    modsDir = join(root, 'mods');
    sources = join(root, 'sources');
    examples = join(root, 'exemples');
    await mkdir(modsDir, { recursive: true });
    await mkdir(examples, { recursive: true });
    settings = new SettingsStore(join(root, 'settings.json'));
    manager = new ModsManager({
      dir: modsDir,
      examplesDir: examples,
      settings,
      appVersion: '0.1.0',
      getWindow: () => null,
      onChange: () => undefined,
    });
  });
  afterEach(async () => {
    manager.stop();
    settings.flushSync();
    await removeDir(root);
  });

  it('un mod à script réinstallé après suppression à la main n’arrive pas déjà activé', async () => {
    // Dossier supprimé depuis l'Explorateur : l'activation est restée dans les réglages.
    await settings.set(MAIN_KEYS.modsEnabled, ['visualiseur']);
    const info = await manager.installFrom(await writeMod(sources, 'visualiseur', scriptMod('visualiseur')));
    expect(info).toMatchObject({ hasScript: true, enabled: false, error: null });
    expect(enabled()).toEqual([]);
  });

  it('un nouveau mod sans script arrive lui aussi désactivé', async () => {
    await settings.set(MAIN_KEYS.modsEnabled, ['neon', 'autre']);
    const info = await manager.installFrom(await writeMod(sources, 'neon', cssMod('neon')));
    expect(info?.enabled).toBe(false);
    expect(enabled()).toEqual(['autre']);
  });

  it('une mise à jour garde l’activation d’un mod sans script, mais fait reconfirmer un script', async () => {
    await manager.installFrom(await writeMod(join(sources, 'v1'), 'neon', cssMod('neon')));
    await manager.installFrom(await writeMod(join(sources, 'v1'), 'visu', scriptMod('visu')));
    await manager.setEnabled('neon', true);
    await manager.setEnabled('visu', true);
    expect(enabled()).toEqual(['neon', 'visu']);

    dialog.queue.push(0, 0); // « Remplacer » deux fois
    const neon = await manager.installFrom(await writeMod(join(sources, 'v2'), 'neon', cssMod('neon', '2.0.0')));
    const visu = await manager.installFrom(await writeMod(join(sources, 'v2'), 'visu', { ...scriptMod('visu'), version: '2.0.0' }));
    expect(shell.trashed).toEqual([join(modsDir, 'neon'), join(modsDir, 'visu')]);
    expect(neon).toMatchObject({ enabled: true, manifest: { version: '2.0.0' } });
    expect(visu).toMatchObject({ enabled: false, manifest: { version: '2.0.0' } });
    expect(enabled()).toEqual(['neon']);
  });

  it('renonce si l’utilisateur ne veut pas remplacer', async () => {
    await manager.installFrom(await writeMod(join(sources, 'v1'), 'neon', cssMod('neon')));
    dialog.queue.push(1); // « Annuler »
    expect(await manager.installFrom(await writeMod(join(sources, 'v2'), 'neon', cssMod('neon', '2.0.0')))).toBeNull();
    expect(shell.trashed).toEqual([]);
  });

  it('refuse d’installer un thème qui prendrait l’identifiant d’un thème intégré', async () => {
    const source = await writeMod(sources, 'verre', { id: 'verre', name: 'Faux verre', version: '1.0.0', kind: 'theme', theme: {} });
    await expect(manager.installFrom(source)).rejects.toThrow('thème intégré');
    expect(existsSync(join(modsDir, 'verre'))).toBe(false);
  });

  it('signale un thème intégré imité déjà présent dans le dossier', async () => {
    await writeMod(modsDir, 'oled', { id: 'oled', name: 'Faux OLED', version: '1.0.0', kind: 'theme', theme: {} });
    const [info] = await manager.list();
    expect(info).toMatchObject({ enabled: false, error: expect.stringContaining('thème intégré') });
  });

  it('un thème créé arrive désactivé, même si une ancienne activation traînait', async () => {
    await settings.set(MAIN_KEYS.modsEnabled, ['sable']);
    const info = await manager.saveTheme({ id: 'sable', name: 'Sable', options: {}, vars: {} });
    expect(info.enabled).toBe(false);
    expect(enabled()).toEqual([]);
    await expect(manager.saveTheme({ id: 'pomme', name: 'Pomme', options: {}, vars: {} })).rejects.toThrow('thème intégré');
  });

  it('au démarrage, oublie les activations sans dossier et copie les exemples désactivés', async () => {
    await writeMod(modsDir, 'garde', cssMod('garde'));
    await writeMod(examples, 'exemple-script', scriptMod('exemple-script'));
    await settings.set(MAIN_KEYS.modsEnabled, ['disparu', 'exemple-script', 'garde']);
    await manager.init();
    expect(enabled()).toEqual(['garde']);
    const list = await manager.list();
    expect(list.map((mod) => [mod.manifest.id, mod.enabled])).toEqual([
      ['exemple-script', false],
      ['garde', true],
    ]);
    expect(settings.get(MAIN_KEYS.modsExamplesSeeded)).toEqual(['exemple-script']);
  });
});
