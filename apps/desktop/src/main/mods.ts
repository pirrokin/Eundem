/**
 * Mods et thèmes : dossiers userData/mods/<id>/ décrits par un manifest.json (voir @eundem/shared/mods).
 *  - le nom du dossier EST l'identifiant (unicité garantie par le système de fichiers) ;
 *  - un mod invalide reste listé avec `error` (jamais activable) pour que l'interface puisse l'expliquer ;
 *  - activation mémorisée dans settings « mods.enabled » ; rien n'est activé automatiquement par le processus
 *    principal (exemples copiés, mods installés ou thèmes créés arrivent désactivés : le renderer décide,
 *    avec confirmation pour les scripts). Une activation dont le dossier a disparu (supprimé à la main) est oubliée,
 *    pour qu'un mod réinstallé sous le même identifiant n'arrive pas déjà activé ;
 *  - surveillance récursive du dossier, notification anti-rebond (250 ms) à chaque modification.
 */
import { dialog, shell, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, watch, type Dirent, type FSWatcher } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import {
  BUILTIN_THEME_IDS,
  MOD_ID_PATTERN,
  MOD_MANIFEST_FILE,
  type ModContent,
  type ModInfo,
  type ModManifest,
  type ThemeDefinition,
  type ThemeOptions,
} from '@eundem/shared';
import { ask } from './dialogs';
import { isInsideOrSame, renameWithRetry, resolveInside, writeFileAtomic } from './fsutil';
import { createLogger, errorMessage } from './log';
import { MAIN_KEYS, isRecord, type SettingsStore } from './settings';
import { expandArchive, inspectZip } from './zip';

const log = createLogger('mods');

const WATCH_DEBOUNCE_MS = 250;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_COPY_BYTES = 100 * 1024 * 1024;
const MAX_COPY_FILES = 2000;
const SKIPPED_DIRS = new Set(['node_modules', '.git', '__MACOSX']);
const PREVIEW_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
};
/** Valeurs prises quand un thème n'indique pas une option (ThemeOptions est toujours complet en sortie). */
export const THEME_OPTION_DEFAULTS: ThemeOptions = {
  colorScheme: 'dark',
  background: 'solid',
  backgroundValue: null,
  sidebar: 'full',
  playerPosition: 'bottom',
  density: 'comfortable',
  dynamicAccent: false,
};

type Check<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Check<T> => ({ ok: true, value });
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** Identifiant d'un des 5 thèmes intégrés (verre, pomme…) : un thème de mod ne peut pas le reprendre. */
export function isBuiltinThemeId(id: string): boolean {
  return (BUILTIN_THEME_IDS as readonly string[]).includes(id);
}

/* ------------------------------------------------------------------ Validation */

function optionalText(value: unknown, field: string, max: number): Check<string | undefined> {
  if (value === undefined || value === null) return ok(undefined);
  if (typeof value !== 'string') return fail(`Le champ « ${field} » doit être un texte.`);
  const text = value.trim();
  if (text.length > max) return fail(`Le champ « ${field} » est trop long (${max} caractères au maximum).`);
  return ok(text || undefined);
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], field: string, fallback: T): Check<T> {
  if (value === undefined) return ok(fallback);
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return ok(value as T);
  return fail(`« ${field} » doit valoir ${allowed.map((a) => `« ${a} »`).join(' ou ')}.`);
}

export function validateThemeOptions(raw: unknown): Check<ThemeOptions> {
  if (raw === undefined) return ok({ ...THEME_OPTION_DEFAULTS });
  if (!isRecord(raw)) return fail('« options » doit être un objet.');
  const d = THEME_OPTION_DEFAULTS;
  const colorScheme = pickEnum(raw['colorScheme'], ['dark', 'light'] as const, 'options.colorScheme', d.colorScheme);
  if (!colorScheme.ok) return colorScheme;
  const background = pickEnum(
    raw['background'],
    ['artwork', 'gradient', 'solid', 'image'] as const,
    'options.background',
    d.background,
  );
  if (!background.ok) return background;
  const sidebar = pickEnum(raw['sidebar'], ['full', 'rail'] as const, 'options.sidebar', d.sidebar);
  if (!sidebar.ok) return sidebar;
  const playerPosition = pickEnum(raw['playerPosition'], ['bottom', 'top'] as const, 'options.playerPosition', d.playerPosition);
  if (!playerPosition.ok) return playerPosition;
  const density = pickEnum(raw['density'], ['compact', 'comfortable'] as const, 'options.density', d.density);
  if (!density.ok) return density;
  const rawValue = raw['backgroundValue'];
  if (rawValue !== undefined && rawValue !== null && typeof rawValue !== 'string') {
    return fail('« options.backgroundValue » doit être un texte ou null.');
  }
  if (typeof rawValue === 'string' && rawValue.length > 6_000_000) {
    return fail('« options.backgroundValue » est trop volumineux (6 Mo au maximum).');
  }
  const dynamicAccent = raw['dynamicAccent'];
  if (dynamicAccent !== undefined && typeof dynamicAccent !== 'boolean') {
    return fail('« options.dynamicAccent » doit valoir true ou false.');
  }
  return ok({
    colorScheme: colorScheme.value,
    background: background.value,
    backgroundValue: typeof rawValue === 'string' && rawValue.trim() ? rawValue : null,
    sidebar: sidebar.value,
    playerPosition: playerPosition.value,
    density: density.value,
    dynamicAccent: dynamicAccent ?? d.dynamicAccent,
  });
}

function validateVars(raw: unknown): Check<Record<string, string>> {
  if (raw === undefined) return ok({});
  if (!isRecord(raw)) return fail('« vars » doit être un objet { nom: valeur }.');
  const entries = Object.entries(raw);
  if (entries.length > 500) return fail('Trop de variables (500 au maximum).');
  const vars: Record<string, string> = {};
  for (const [key, value] of entries) {
    const name = key.startsWith('--eu-') ? key.slice(5) : key;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/.test(name)) return fail(`Nom de variable invalide : « ${key} » (sans le préfixe --eu-).`);
    if (typeof value !== 'string' && typeof value !== 'number') return fail(`La variable « ${key} » doit être un texte.`);
    const text = String(value);
    if (text.length > 4000) return fail(`La valeur de « ${key} » est trop longue.`);
    vars[name] = text;
  }
  return ok(vars);
}

/** Valide un thème sans son identifiant (corps d'un ThemeDefinition ou champ `theme` d'un manifeste). */
export function validateThemeBody(raw: unknown, fallbackName?: string): Check<Omit<ThemeDefinition, 'id'>> {
  if (!isRecord(raw)) return fail('Le thème doit être un objet.');
  const name = optionalText(raw['name'], 'name', 80);
  if (!name.ok) return name;
  const themeName = name.value ?? fallbackName;
  if (!themeName) return fail('Le thème doit avoir un nom.');
  const author = optionalText(raw['author'], 'author', 80);
  if (!author.ok) return author;
  const description = optionalText(raw['description'], 'description', 500);
  if (!description.ok) return description;
  const options = validateThemeOptions(raw['options']);
  if (!options.ok) return options;
  const vars = validateVars(raw['vars']);
  if (!vars.ok) return vars;
  const css = raw['css'];
  if (css !== undefined && css !== null && typeof css !== 'string') return fail('« css » doit être un texte.');
  if (typeof css === 'string' && css.length > 256 * 1024) return fail('Le CSS du thème est trop long (256 Ko au maximum).');
  const theme: Omit<ThemeDefinition, 'id'> = { name: themeName, options: options.value, vars: vars.value };
  if (author.value) theme.author = author.value;
  if (description.value) theme.description = description.value;
  if (typeof css === 'string' && css.trim()) theme.css = css;
  return ok(theme);
}

function relativeFile(value: unknown, field: string, extensions: readonly string[]): Check<string | undefined> {
  if (value === undefined || value === null) return ok(undefined);
  if (typeof value !== 'string' || !value.trim()) return fail(`« ${field} » doit être un chemin de fichier.`);
  const rel = value.trim();
  if (!resolveInside('C:\\mod', rel)) return fail(`Chemin refusé dans « ${field} » : « ${rel} ».`);
  if (!extensions.includes(extname(rel).toLowerCase())) {
    return fail(`« ${field} » doit désigner un fichier ${extensions.join(', ')}.`);
  }
  return ok(rel);
}

export function validateManifest(raw: unknown): Check<ModManifest> {
  if (!isRecord(raw)) return fail('Le manifeste doit être un objet JSON.');
  const id = raw['id'];
  if (typeof id !== 'string' || !MOD_ID_PATTERN.test(id)) {
    return fail('Identifiant (« id ») invalide : 2 à 48 caractères parmi a-z, 0-9 et « - », sans tiret au début.');
  }
  const name = optionalText(raw['name'], 'name', 80);
  if (!name.ok) return name;
  if (!name.value) return fail('Le champ « name » est obligatoire.');
  const version = optionalText(raw['version'], 'version', 40);
  if (!version.ok) return version;
  if (!version.value) return fail('Le champ « version » est obligatoire.');
  const kind = raw['kind'];
  if (kind !== 'theme' && kind !== 'mod') return fail('Le champ « kind » doit valoir « theme » ou « mod ».');
  const author = optionalText(raw['author'], 'author', 80);
  if (!author.ok) return author;
  const description = optionalText(raw['description'], 'description', 500);
  if (!description.ok) return description;
  const minAppVersion = optionalText(raw['minAppVersion'], 'minAppVersion', 40);
  if (!minAppVersion.ok) return minAppVersion;
  if (minAppVersion.value && !/^\d+(\.\d+){0,2}$/.test(minAppVersion.value)) {
    return fail('« minAppVersion » doit ressembler à « 1.2.0 ».');
  }
  const homepage = optionalText(raw['homepage'], 'homepage', 500);
  if (!homepage.ok) return homepage;
  if (homepage.value && !/^https?:\/\//i.test(homepage.value)) return fail('« homepage » doit être une adresse http(s).');

  let styles: string[] | undefined;
  if (raw['styles'] !== undefined) {
    const list = raw['styles'];
    if (!Array.isArray(list) || list.length > 32) return fail('« styles » doit être une liste (32 fichiers .css au maximum).');
    styles = [];
    for (const item of list) {
      const file = relativeFile(item, 'styles', ['.css']);
      if (!file.ok) return file;
      if (file.value) styles.push(file.value);
    }
  }
  const script = relativeFile(raw['script'], 'script', ['.js', '.mjs']);
  if (!script.ok) return script;
  const preview = relativeFile(raw['preview'], 'preview', Object.keys(PREVIEW_TYPES));
  if (!preview.ok) return preview;

  const manifest: ModManifest = { id, name: name.value, version: version.value, kind };
  if (author.value) manifest.author = author.value;
  if (description.value) manifest.description = description.value;
  if (kind === 'theme') {
    if (isBuiltinThemeId(id)) {
      return fail(`L’identifiant « ${id} » est celui d’un thème intégré : choisis-en un autre dans « id ».`);
    }
    if (script.value) return fail('Un thème ne peut pas contenir de script : déclare plutôt « kind »: « mod ».');
    const theme = validateThemeBody(raw['theme'], name.value);
    if (!theme.ok) return fail(`Thème invalide : ${theme.error}`);
    manifest.theme = theme.value;
  }
  if (styles && styles.length > 0) manifest.styles = styles;
  if (script.value) manifest.script = script.value;
  if (preview.value) manifest.preview = preview.value;
  if (minAppVersion.value) manifest.minAppVersion = minAppVersion.value;
  if (homepage.value) manifest.homepage = homepage.value;
  return ok(manifest);
}

/** Comparaison « x.y.z » numérique (les suffixes sont ignorés). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] => v.split('.').slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const [pa, pb] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

function placeholderManifest(folder: string, raw?: unknown): ModManifest {
  const r = isRecord(raw) ? raw : {};
  const text = (value: unknown, max: number): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
  const manifest: ModManifest = {
    id: folder,
    name: text(r['name'], 80) ?? folder,
    version: text(r['version'], 40) ?? '?',
    kind: r['kind'] === 'theme' ? 'theme' : 'mod',
  };
  const author = text(r['author'], 80);
  if (author) manifest.author = author;
  const description = text(r['description'], 500);
  if (description) manifest.description = description;
  return manifest;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')) as unknown;
}

/** Fichier référencé par un manifeste : dans le dossier du mod, réel (pas de lien vers l'extérieur), taille bornée. */
async function modFile(root: string, rel: string, maxBytes: number): Promise<{ path: string; size: number; mtimeMs: number }> {
  const path = resolveInside(root, rel);
  if (!path) throw new Error(`Chemin refusé : « ${rel} ».`);
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new Error(`Fichier manquant : « ${rel} ».`);
  }
  if (!info.isFile()) throw new Error(`« ${rel} » n’est pas un fichier.`);
  const [realFile, realRoot] = await Promise.all([realpath(path), realpath(root)]);
  if (!isInsideOrSame(realFile, realRoot)) throw new Error(`« ${rel} » pointe hors du dossier du mod.`);
  if (info.size > maxBytes) throw new Error(`« ${rel} » est trop volumineux (${Math.round(maxBytes / 1048576)} Mo au maximum).`);
  return { path, size: info.size, mtimeMs: info.mtimeMs };
}

async function checkReferencedFiles(root: string, manifest: ModManifest): Promise<{ error: string | null; updatedAt: number }> {
  const files: Array<[string, number]> = [
    ...(manifest.styles ?? []).map((rel): [string, number] => [rel, MAX_TEXT_BYTES]),
    ...(manifest.script ? [[manifest.script, MAX_TEXT_BYTES] as [string, number]] : []),
    ...(manifest.preview ? [[manifest.preview, MAX_PREVIEW_BYTES] as [string, number]] : []),
  ];
  let updatedAt = 0;
  for (const [rel, max] of files) {
    try {
      updatedAt = Math.max(updatedAt, (await modFile(root, rel, max)).mtimeMs);
    } catch (err) {
      return { error: errorMessage(err), updatedAt };
    }
  }
  return { error: null, updatedAt };
}

async function findManifestRoot(dir: string): Promise<string> {
  if (existsSync(join(dir, MOD_MANIFEST_FILE))) return dir;
  const candidates = (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED_DIRS.has(entry.name))
    .map((entry) => join(dir, entry.name))
    .filter((path) => existsSync(join(path, MOD_MANIFEST_FILE)));
  const [only] = candidates;
  if (candidates.length === 1 && only) return only;
  if (candidates.length > 1) throw new Error('Cette archive contient plusieurs mods : installe-les un par un.');
  throw new Error('Aucun fichier manifest.json trouvé (ni à la racine, ni dans un sous-dossier).');
}

/** Refuse de copier un dossier démesuré (mauvais dossier choisi, node_modules…). */
async function assertCopyable(root: string): Promise<void> {
  let files = 0;
  let bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        files++;
        bytes += (await stat(full)).size;
        if (files > MAX_COPY_FILES || bytes > MAX_COPY_BYTES) {
          throw new Error('Ce dossier est trop volumineux pour un mod (100 Mo et 2000 fichiers au maximum).');
        }
      }
    }
  };
  await walk(root);
}

/* ---------------------------------------------------------------------- Gestion */

export interface ModsManagerOptions {
  dir: string;
  examplesDir: string;
  settings: SettingsStore;
  appVersion: string;
  getWindow(): BrowserWindow | null;
  onChange(mods: ModInfo[]): void;
}

export class ModsManager {
  readonly dir: string;
  private index = new Map<string, ModInfo>();
  private watcher: FSWatcher | null = null;
  private emitTimer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(private readonly opts: ModsManagerOptions) {
    this.dir = opts.dir;
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // Avant la copie des exemples : un exemple dont l'activation traînait dans les réglages arrivera désactivé.
    await this.exclusive(() => this.scan({ prune: true })).catch((err: unknown) => log.warn('lecture du dossier des mods impossible', err));
    await this.seedExamples().catch((err: unknown) => log.warn('copie des exemples impossible', err));
    this.startWatching();
  }

  stop(): void {
    this.stopped = true;
    this.watcher?.close();
    this.watcher = null;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    if (this.restartTimer) clearTimeout(this.restartTimer);
  }

  list(): Promise<ModInfo[]> {
    return this.scan();
  }

  async read(rawId: unknown): Promise<ModContent> {
    if (typeof rawId !== 'string' || !MOD_ID_PATTERN.test(rawId)) throw new Error('Identifiant de mod invalide.');
    const info = await this.inspect(rawId, new Set(this.enabledIds()));
    if (info.error) throw new Error(info.error);
    const { manifest, path } = info;
    const css: string[] = [];
    for (const rel of manifest.styles ?? []) css.push(`/* ${rel} */\n${await this.readText(path, rel)}`);
    return {
      id: rawId,
      manifest,
      css: css.join('\n\n'),
      script: manifest.script ? await this.readText(path, manifest.script) : null,
      previewDataUrl: manifest.preview ? await this.readPreview(path, manifest.preview) : null,
    };
  }

  setEnabled(rawId: unknown, enabled: unknown): Promise<ModInfo[]> {
    return this.exclusive(async () => {
      if (typeof enabled !== 'boolean') throw new Error('Valeur d’activation invalide.');
      const info = await this.find(rawId);
      if (enabled && info.error) throw new Error(`Impossible d’activer « ${info.manifest.name} » : ${info.error}`);
      const ids = new Set(this.enabledIds());
      if (enabled) ids.add(info.manifest.id);
      else ids.delete(info.manifest.id);
      await this.saveEnabled(ids);
      const mods = await this.scan();
      this.scheduleEmit();
      return mods;
    });
  }

  saveTheme(raw: unknown): Promise<ModInfo> {
    return this.exclusive(async () => {
      if (!isRecord(raw)) throw new Error('Thème invalide.');
      const id = raw['id'];
      if (typeof id !== 'string' || !MOD_ID_PATTERN.test(id)) {
        throw new Error('Identifiant de thème invalide : 2 à 48 caractères parmi a-z, 0-9 et « - ».');
      }
      if (isBuiltinThemeId(id)) {
        throw new Error(`« ${id} » est l’identifiant d’un thème intégré : choisis-en un autre.`);
      }
      const body = validateThemeBody(raw);
      if (!body.ok) throw new Error(body.error);

      const manifestFile = join(this.dir, id, MOD_MANIFEST_FILE);
      let previous: Record<string, unknown> | null = null;
      if (existsSync(manifestFile)) {
        const unreadable = new Error(`Le dossier « ${id} » contient déjà un manifest.json illisible : corrige-le ou supprime ce mod.`);
        const parsed = await readJson(manifestFile).catch(() => {
          throw unreadable;
        });
        if (!isRecord(parsed)) throw unreadable;
        if (parsed['kind'] !== 'theme') {
          throw new Error(`Le mod « ${String(parsed['name'] ?? id)} » utilise déjà l’identifiant « ${id} ».`);
        }
        previous = parsed;
      }
      const theme = body.value;
      const manifest: ModManifest = {
        id,
        name: theme.name,
        version: typeof previous?.['version'] === 'string' ? previous['version'] : '1.0.0',
        kind: 'theme',
        theme,
      };
      if (theme.author) manifest.author = theme.author;
      if (theme.description) manifest.description = theme.description;
      // On conserve ce que l'éditeur de thème ne connaît pas (aperçu, CSS en fichiers…).
      if (Array.isArray(previous?.['styles'])) manifest.styles = (previous['styles'] as unknown[]).filter((s): s is string => typeof s === 'string');
      if (typeof previous?.['preview'] === 'string') manifest.preview = previous['preview'];
      if (typeof previous?.['homepage'] === 'string') manifest.homepage = previous['homepage'];
      if (typeof previous?.['minAppVersion'] === 'string') manifest.minAppVersion = previous['minAppVersion'];

      // Un thème créé arrive désactivé, même si une ancienne activation du même identifiant traînait.
      if (!previous) await this.dropEnabled(id);
      await writeFileAtomic(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
      await this.scan();
      this.scheduleEmit();
      const info = this.index.get(id);
      if (!info) throw new Error('Thème enregistré mais introuvable dans le dossier des mods.');
      return info;
    });
  }

  remove(rawId: unknown): Promise<void> {
    return this.exclusive(async () => {
      const info = await this.find(rawId);
      try {
        await shell.trashItem(info.path);
      } catch (err) {
        throw new Error(`Impossible d’envoyer « ${info.manifest.name} » à la corbeille : ${errorMessage(err)}`);
      }
      const ids = new Set(this.enabledIds());
      if (ids.delete(info.manifest.id)) await this.saveEnabled(ids);
      await this.scan();
      this.scheduleEmit();
    });
  }

  async installFromDialog(): Promise<ModInfo | null> {
    const ask: MessageBoxOptions = {
      type: 'question',
      title: 'Installer un mod',
      message: 'Que veux-tu installer ?',
      detail: 'Un mod ou un thème Eundem se présente comme une archive .zip ou un dossier contenant un fichier manifest.json.',
      buttons: ['Une archive .zip…', 'Un dossier…', 'Annuler'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    };
    const choice = await this.messageBox(ask);
    if (choice !== 0 && choice !== 1) return null;
    const pick: OpenDialogOptions =
      choice === 0
        ? {
            title: 'Choisir l’archive du mod',
            buttonLabel: 'Installer',
            filters: [{ name: 'Archive de mod Eundem', extensions: ['zip'] }],
            properties: ['openFile', 'dontAddToRecent'],
          }
        : { title: 'Choisir le dossier du mod', buttonLabel: 'Installer', properties: ['openDirectory', 'dontAddToRecent'] };
    const win = this.opts.getWindow();
    const picked = win ? await dialog.showOpenDialog(win, pick) : await dialog.showOpenDialog(pick);
    const source = picked.filePaths[0];
    if (picked.canceled || !source) return null;
    return this.exclusive(() => this.installFrom(source));
  }

  /** Installe depuis un dossier ou une archive .zip ; null si l'utilisateur renonce à remplacer un mod existant. */
  async installFrom(source: string): Promise<ModInfo | null> {
    const info = await stat(source).catch(() => null);
    if (!info) throw new Error('Fichier ou dossier introuvable.');
    const staging = join(this.dir, `.installation-${randomBytes(6).toString('hex')}`);
    const unpacked = join(staging, 'contenu');
    let id: string;
    try {
      if (info.isDirectory()) {
        if (isInsideOrSame(source, this.dir) || isInsideOrSame(this.dir, source)) {
          throw new Error('Choisis un dossier situé en dehors du dossier des mods.');
        }
        await assertCopyable(source);
        await cp(source, unpacked, {
          recursive: true,
          filter: async (src) => !SKIPPED_DIRS.has(basename(src)) && !(await lstat(src)).isSymbolicLink(),
        });
      } else if (info.isFile() && extname(source).toLowerCase() === '.zip') {
        await inspectZip(source);
        await mkdir(unpacked, { recursive: true });
        await expandArchive(source, unpacked);
      } else {
        throw new Error('Choisis un dossier de mod ou une archive .zip.');
      }

      const root = await findManifestRoot(unpacked);
      const checked = validateManifest(await readJson(join(root, MOD_MANIFEST_FILE)).catch((err: unknown) => {
        throw new Error(`manifest.json illisible : ${errorMessage(err)}`);
      }));
      if (!checked.ok) throw new Error(`Manifeste invalide : ${checked.error}`);
      const manifest = checked.value;
      const files = await checkReferencedFiles(root, manifest);
      if (files.error) throw new Error(files.error);
      id = manifest.id;

      const target = join(this.dir, id);
      const replacing = existsSync(target);
      if (replacing) {
        const current = this.index.get(id)?.manifest.name ?? id;
        const answer = await this.messageBox({
          type: 'warning',
          title: 'Remplacer le mod ?',
          message: `« ${current} » est déjà installé.`,
          detail: `La version installée partira à la corbeille et sera remplacée par « ${manifest.name} » ${manifest.version}.`,
          buttons: ['Remplacer', 'Annuler'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        if (answer !== 0) return null;
        await shell.trashItem(target);
      }
      // Avant que le dossier n'apparaisse : un nouveau mod arrive toujours désactivé (une activation restée dans les
      // réglages après une suppression à la main ne compte pas), et un script, même mis à jour, doit être reconfirmé.
      // Seule la mise à jour d'un mod sans script garde son activation.
      if (!replacing || manifest.script) await this.dropEnabled(id);
      await renameWithRetry(root, target).catch(async (err: unknown) => {
        log.warn('déplacement impossible, copie à la place', err);
        await cp(root, target, { recursive: true });
      });
      log.info(`mod installé : ${id} (${manifest.version})`);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
    await this.scan();
    this.scheduleEmit();
    return this.index.get(id) ?? null;
  }

  async openFolder(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const error = await shell.openPath(this.dir);
    if (error) throw new Error(`Impossible d’ouvrir le dossier des mods : ${error}`);
  }

  /* ------------------------------------------------------------ interne */

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private messageBox(options: MessageBoxOptions): Promise<number> {
    return ask(this.opts.getWindow(), options);
  }

  private enabledIds(): string[] {
    const raw = this.opts.settings.get(MAIN_KEYS.modsEnabled);
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
  }

  private saveEnabled(ids: Set<string>): Promise<void> {
    return this.opts.settings.set(MAIN_KEYS.modsEnabled, [...ids].sort());
  }

  /** Retire ces identifiants des mods activés (rien n'est écrit s'ils n'y étaient pas). */
  private async dropEnabled(...ids: string[]): Promise<void> {
    const enabled = new Set(this.enabledIds());
    let changed = false;
    for (const id of ids) changed = enabled.delete(id) || changed;
    if (changed) await this.saveEnabled(enabled);
  }

  /** Oublie l'activation des mods dont le dossier n'existe plus. À appeler sous exclusive(). */
  private async pruneEnabled(folders: readonly string[]): Promise<void> {
    const present = new Set(folders);
    const stale = this.enabledIds().filter((id) => !present.has(id));
    if (stale.length === 0) return;
    log.info(`activation oubliée (dossier disparu) : ${stale.join(', ')}`);
    await this.dropEnabled(...stale);
  }

  private async find(rawId: unknown): Promise<ModInfo> {
    if (typeof rawId !== 'string' || !rawId || /[\\/]/.test(rawId) || rawId.startsWith('.')) {
      throw new Error('Identifiant de mod invalide.');
    }
    await this.scan();
    const info = this.index.get(rawId);
    if (!info) throw new Error('Mod introuvable : la liste a peut-être changé.');
    return info;
  }

  /** `prune` : oublier aussi l'activation des dossiers disparus (seulement sous exclusive(), comme toute écriture). */
  private async scan(options: { prune?: boolean } = {}): Promise<ModInfo[]> {
    let entries: Dirent[];
    try {
      entries = await readdir(this.dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      await mkdir(this.dir, { recursive: true });
      entries = [];
    }
    const folders: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) folders.push(entry.name);
      else if (entry.isSymbolicLink() && (await stat(join(this.dir, entry.name)).catch(() => null))?.isDirectory()) {
        folders.push(entry.name);
      }
    }
    if (options.prune) await this.pruneEnabled(folders);
    const enabled = new Set(this.enabledIds());
    const mods = await Promise.all(folders.map((folder) => this.inspect(folder, enabled)));
    mods.sort(
      (a, b) =>
        a.manifest.name.localeCompare(b.manifest.name, 'fr', { sensitivity: 'base' }) ||
        a.manifest.id.localeCompare(b.manifest.id),
    );
    this.index = new Map(mods.map((mod) => [mod.manifest.id, mod]));
    return mods;
  }

  private async inspect(folder: string, enabled: ReadonlySet<string>): Promise<ModInfo> {
    const path = join(this.dir, folder);
    const broken = (error: string, manifest: ModManifest, updatedAt = 0): ModInfo => ({
      manifest: { ...manifest, id: folder },
      path,
      enabled: false,
      hasScript: false,
      error,
      updatedAt: Math.round(updatedAt),
    });
    const manifestFile = join(path, MOD_MANIFEST_FILE);
    let text: string;
    let mtime: number;
    try {
      mtime = (await stat(manifestFile)).mtimeMs;
      text = await readFile(manifestFile, 'utf8');
    } catch {
      return broken(existsSync(path) ? 'Fichier manifest.json introuvable.' : 'Mod introuvable.', placeholderManifest(folder));
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      return broken(`manifest.json n’est pas un JSON valide : ${errorMessage(err)}`, placeholderManifest(folder), mtime);
    }
    const checked = validateManifest(raw);
    if (!checked.ok) return broken(checked.error, placeholderManifest(folder, raw), mtime);
    const manifest = checked.value;
    if (manifest.id !== folder) {
      return broken(`L’identifiant « ${manifest.id} » du manifeste doit aussi être le nom du dossier (ici « ${folder} »).`, manifest, mtime);
    }
    const files = await checkReferencedFiles(path, manifest);
    const updatedAt = Math.max(mtime, files.updatedAt);
    if (files.error) return broken(files.error, manifest, updatedAt);
    if (manifest.minAppVersion && compareVersions(this.opts.appVersion, manifest.minAppVersion) < 0) {
      return broken(
        `Ce mod demande Eundem ${manifest.minAppVersion} ou plus récent (version actuelle : ${this.opts.appVersion}).`,
        manifest,
        updatedAt,
      );
    }
    return {
      manifest,
      path,
      enabled: enabled.has(manifest.id),
      hasScript: manifest.kind === 'mod' && !!manifest.script,
      error: null,
      updatedAt: Math.round(updatedAt),
    };
  }

  private async readText(root: string, rel: string): Promise<string> {
    const file = await modFile(root, rel, MAX_TEXT_BYTES);
    return (await readFile(file.path, 'utf8')).replace(/^\uFEFF/, '');
  }

  private async readPreview(root: string, rel: string): Promise<string> {
    const file = await modFile(root, rel, MAX_PREVIEW_BYTES);
    const mime = PREVIEW_TYPES[extname(rel).toLowerCase()] ?? 'application/octet-stream';
    return `data:${mime};base64,${(await readFile(file.path)).toString('base64')}`;
  }

  /** Copie chaque exemple une seule fois dans l'histoire de l'installation (désactivé). */
  private async seedExamples(): Promise<void> {
    const source = this.opts.examplesDir;
    if (!existsSync(source)) return;
    const raw = this.opts.settings.get(MAIN_KEYS.modsExamplesSeeded);
    const seeded = new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);
    let changed = false;
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (!entry.isDirectory() || !MOD_ID_PATTERN.test(entry.name) || seeded.has(entry.name)) continue;
      const target = join(this.dir, entry.name);
      if (!existsSync(target)) {
        try {
          // Copié désactivé, quoi que disent les réglages.
          await this.dropEnabled(entry.name);
          await cp(join(source, entry.name), target, { recursive: true, errorOnExist: false, force: false });
          log.info(`exemple copié : ${entry.name}`);
        } catch (err) {
          log.warn(`exemple « ${entry.name} » non copié`, err);
          continue;
        }
      }
      seeded.add(entry.name);
      changed = true;
    }
    if (changed) await this.opts.settings.set(MAIN_KEYS.modsExamplesSeeded, [...seeded].sort());
  }

  private startWatching(): void {
    if (this.stopped) return;
    try {
      const watcher = watch(this.dir, { recursive: true }, (_event, filename) => {
        const first = (filename ? String(filename) : '').split(/[\\/]/)[0] ?? '';
        if (first.startsWith('.')) return; // dossiers d'installation temporaires
        this.scheduleEmit();
      });
      watcher.on('error', (err) => {
        log.warn('surveillance du dossier des mods interrompue', err);
        watcher.close();
        if (this.watcher === watcher) this.watcher = null;
        this.restartWatchingLater();
      });
      this.watcher = watcher;
    } catch (err) {
      log.warn('surveillance du dossier des mods impossible', err);
      this.restartWatchingLater();
    }
  }

  private restartWatchingLater(): void {
    if (this.stopped || this.restartTimer) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void mkdir(this.dir, { recursive: true })
        .catch(() => undefined)
        .then(() => {
          this.startWatching();
          this.scheduleEmit();
        });
    }, 2000);
  }

  private scheduleEmit(): void {
    if (this.stopped) return;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      // Sous exclusive() : un dossier supprimé à la main perd son activation sans croiser une installation en cours.
      this.exclusive(() => this.scan({ prune: true })).then(
        (mods) => {
          if (!this.stopped) this.opts.onChange(mods);
        },
        (err: unknown) => log.warn('relecture du dossier des mods impossible', err),
      );
    }, WATCH_DEBOUNCE_MS);
  }
}
