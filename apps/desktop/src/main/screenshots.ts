/**
 * Captures d'écran pour la documentation (--screenshot-tour) : le renderer enchaîne les vues et appelle
 * screenshots.capture(nom) ; on écrit <dossier>/<nom>.png à partir de webContents.capturePage().
 * L'échelle d'affichage est forcée à 1 pendant la visite (index.ts) : 1440×900 donne une image de 1440×900.
 */
import type { BrowserWindow } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from './log';

const log = createLogger('captures');

export interface ScreenshotOptions {
  /** Actif seulement en mode --screenshot-tour. */
  enabled: boolean;
  dir: string;
  defaultSize: { width: number; height: number };
  getWindow(): BrowserWindow | null;
  quit(): void;
}

const delay = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** « 01 Accueil.png » → « 01-Accueil » ; null si rien d'utilisable. */
export function sanitizeShotName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw
    .trim()
    .replace(/\.png$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100);
  return name || null;
}

function dimension(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

export class ScreenshotService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: ScreenshotOptions) {}

  get dir(): string {
    return this.opts.dir;
  }

  /** `force` : capture de diagnostic (--screenshot-selftest) permise hors visite. */
  capture(rawName: unknown, rawOptions?: unknown, force = false): Promise<string> {
    const run = this.chain.then(() => this.doCapture(rawName, rawOptions, force));
    this.chain = run.catch(() => undefined);
    return run;
  }

  finish(): void {
    if (!this.opts.enabled) return;
    log.info('visite terminée');
    this.opts.quit();
  }

  private async doCapture(rawName: unknown, rawOptions: unknown, force: boolean): Promise<string> {
    if (!this.opts.enabled && !force) throw new Error('Les captures ne sont possibles qu’en mode --screenshot-tour.');
    const name = sanitizeShotName(rawName);
    if (!name) throw new Error('Nom de capture invalide.');
    const options = typeof rawOptions === 'object' && rawOptions !== null ? (rawOptions as Record<string, unknown>) : {};
    const width = dimension(options['width'], this.opts.defaultSize.width, 320, 3840);
    const height = dimension(options['height'], this.opts.defaultSize.height, 320, 2160);

    const win = this.opts.getWindow();
    if (!win) throw new Error('Fenêtre indisponible.');
    if (!win.isVisible()) win.showInactive();
    if (win.isMinimized()) win.restore();
    const [currentWidth, currentHeight] = win.getContentSize();
    if (this.opts.enabled && (currentWidth !== width || currentHeight !== height)) {
      if (win.isFullScreen()) win.setFullScreen(false);
      if (win.isMaximized()) win.unmaximize();
      win.setContentSize(width, height);
      await delay(350);
    }
    await this.nextFrames(win);
    const image = await win.webContents.capturePage();
    if (image.isEmpty()) throw new Error('La capture est vide (fenêtre pas encore peinte ?).');
    await mkdir(this.opts.dir, { recursive: true });
    const file = join(this.opts.dir, `${name}.png`);
    await writeFile(file, image.toPNG());
    const size = image.getSize();
    log.info(`capture écrite : ${file} (${size.width}×${size.height})`);
    return file;
  }

  /** Attend deux images peintes par le renderer (mise en page terminée), une seconde au plus. */
  private async nextFrames(win: BrowserWindow): Promise<void> {
    const frames = win.webContents
      .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))')
      .catch(() => undefined);
    await Promise.race([frames, delay(1000)]);
  }
}
