/**
 * Chemins de l'appli, en développement (electron . depuis apps/desktop) comme une fois installée (asar).
 * Le bundle principal est out/main/index.js : __dirname = out/main.
 */
import { app } from 'electron';
import { dirname, join, resolve } from 'node:path';

export const APP_ID = 'app.eundem.desktop';

export type RendererTarget = { kind: 'url'; url: string } | { kind: 'file'; file: string };

/** Dossier des ressources non empaquetées (icônes de notification/miniature, exemples de mods). */
export function resourcesDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'resources') : join(app.getAppPath(), 'resources');
}

export function resourcePath(name: string): string {
  return join(resourcesDir(), name);
}

/** Racine du dépôt en développement (apps/desktop/../..), null une fois installée. */
export function repoRoot(): string | null {
  return app.isPackaged ? null : resolve(app.getAppPath(), '..', '..');
}

/** Exemples copiés dans userData/mods au premier lancement. */
export function modsExamplesDir(): string {
  const root = repoRoot();
  return root ? join(root, 'mods-examples') : join(resourcesDir(), 'mods-examples');
}

export function defaultScreenshotDir(): string {
  const root = repoRoot();
  return root ? join(root, 'docs', 'screenshots') : join(app.getPath('pictures'), 'Eundem');
}

export function preloadPath(): string {
  return join(__dirname, '../preload/index.js');
}

/** En dev, electron-vite fournit l'URL du serveur Vite ; ignorée dans l'appli installée. */
export function rendererTarget(): RendererTarget {
  const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
  return devUrl ? { kind: 'url', url: devUrl } : { kind: 'file', file: join(__dirname, '../renderer/index.html') };
}

export function rendererDir(): string {
  const target = rendererTarget();
  return target.kind === 'file' ? dirname(target.file) : '';
}

/** Icône de fenêtre en développement (l'exécutable installé porte déjà la sienne). */
export function windowIconPath(): string | undefined {
  return app.isPackaged ? undefined : join(app.getAppPath(), 'build', 'icon.ico');
}
