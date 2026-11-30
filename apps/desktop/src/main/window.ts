/**
 * Fenêtre principale : sans bordure, fond opaque, bornes mémorisées, « fermer = réduire », navigation verrouillée,
 * état (maximisée / plein écran / active / visible) poussé au renderer, rechargement automatique si le rendu plante.
 */
import { BrowserWindow, screen, shell, type Rectangle, type RenderProcessGoneDetails, type WebContents } from 'electron';
import { normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC, type WindowState, supportsTranslucency } from '../shared/bridge';
import { createLogger } from './log';
import { preloadPath, rendererDir, rendererTarget, windowIconPath } from './paths';
import { MAIN_KEYS, isRecord, type SettingsStore } from './settings';

const log = createLogger('fenêtre');

export const BACKGROUND_COLOR = '#0b0b10';
const DEFAULT_SIZE = { width: 1280, height: 800 };
export const TOUR_SIZE = { width: 1440, height: 900 };
const MIN_SIZE = { width: 960, height: 600 };
const SAVE_BOUNDS_DELAY_MS = 400;

/** Que fait la croix (hors arrêt de l'appli) : cacher dans la zone de notification, demander confirmation, ou fermer. */
export type CloseBehavior = 'hide' | 'ask' | 'close';

/**
 * État de la fenêtre poussé au renderer. `visible` n'est pas encore dans WindowState (bridge.ts) : avec
 * backgroundThrottling: false, document.visibilityState reste « visible » fenêtre cachée ou réduite, et seul le
 * processus principal sait qu'il faut passer `data-window="hidden"` (DESIGN §8, animations en pause).
 */
export type MainWindowState = WindowState & { visible: boolean };

export interface MainWindowOptions {
  settings: SettingsStore;
  /** Visite pour captures : taille fixe 1440×900, bornes non mémorisées, fermer = quitter. */
  tour: boolean;
  /** Lancé avec --hidden (et icône de notification disponible) : ne pas montrer la fenêtre au démarrage. */
  startHidden(): boolean;
  allowDevTools: boolean;
  /** Argument ajouté au processus de rendu, lu par le preload (version, arguments de lancement). */
  bridgeArgument: string;
  isQuitting(): boolean;
  /** Comportement de la croix, décidé à chaque clic (réglage, icône de notification, Mode Enceinte). */
  closeBehavior(): CloseBehavior;
  /** La croix a été retenue parce que closeBehavior() vaut « ask » : à l'appelant de demander. */
  onCloseAsk(): void;
  onHiddenToTray(): void;
  onShow(): void;
  onLoaded(): void;
  /**
   * La page a été (re)chargée pour de bon, ou le rendu s'est arrêté : l'état du renderer repart de zéro (Mode Enceinte
   * inactif, rien en lecture) jusqu'à ses prochains appels.
   */
  onPageReset(): void;
}

type SavedBounds = Partial<Pick<Rectangle, 'x' | 'y'>> & Pick<Rectangle, 'width' | 'height'>;

/** Liens autorisés vers l'extérieur (navigateur / client mail). */
export function openExternalSafe(url: unknown): void {
  if (typeof url !== 'string' || url.length > 4096) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
    log.warn(`lien externe refusé (${parsed.protocol})`);
    return;
  }
  shell.openExternal(parsed.toString()).catch((err: unknown) => log.warn('ouverture du lien impossible', err));
}

export class MainWindowController {
  private win: BrowserWindow | null = null;
  private translucent = false;
  private lastState: MainWindowState | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private restoreMaximized = false;
  private shownOnce = false;
  private crashes: number[] = [];

  constructor(private readonly opts: MainWindowOptions) {}

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  get webContents(): WebContents | null {
    const wc = this.window?.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  send(channel: string, ...args: unknown[]): void {
    this.webContents?.send(channel, ...args);
  }

  create(): BrowserWindow {
    const { tour } = this.opts;
    const saved = tour ? null : this.loadBounds();
    const size = saved ?? (tour ? TOUR_SIZE : DEFAULT_SIZE);
    const hasPosition = saved?.x !== undefined && saved.y !== undefined;
    const win = new BrowserWindow({
      ...size,
      ...(hasPosition ? { x: saved.x, y: saved.y } : { center: true }),
      useContentSize: tour,
      minWidth: tour ? 320 : MIN_SIZE.width,
      minHeight: tour ? 320 : MIN_SIZE.height,
      frame: false,
      show: false,
      backgroundColor: BACKGROUND_COLOR,
      title: 'Eundem',
      icon: windowIconPath(),
      autoHideMenuBar: true,
      webPreferences: {
        preload: preloadPath(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Le Mode Enceinte doit rester réactif fenêtre réduite ou cachée.
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        spellcheck: false,
        webviewTag: false,
        navigateOnDragDrop: false,
        devTools: this.opts.allowDevTools,
        additionalArguments: [this.opts.bridgeArgument],
      },
    });
    this.win = win;
    this.shownOnce = false;
    if (this.translucent) this.applyTranslucent();

    win.once('ready-to-show', () => {
      if (tour || !this.opts.startHidden()) this.show();
    });
    win.on('show', () => {
      this.opts.onShow();
      this.pushState();
    });
    const push = (): void => this.pushState();
    win.on('hide', push);
    win.on('maximize', push);
    win.on('unmaximize', push);
    win.on('enter-full-screen', push);
    win.on('leave-full-screen', push);
    win.on('focus', push);
    win.on('blur', push);
    win.on('restore', push);
    win.on('minimize', push);
    if (!tour) {
      const schedule = (): void => this.scheduleSaveBounds();
      win.on('resize', schedule);
      win.on('move', schedule);
      win.on('maximize', schedule);
      win.on('unmaximize', schedule);
    }
    win.on('close', (event) => {
      if (!tour) this.saveBoundsNow();
      if (tour || this.opts.isQuitting()) return;
      const behavior = this.opts.closeBehavior();
      if (behavior === 'close') return;
      event.preventDefault();
      if (behavior === 'hide') {
        win.hide();
        this.opts.onHiddenToTray();
      } else {
        this.opts.onCloseAsk();
      }
    });
    // Le titre de la fenêtre (barre des tâches) est piloté par media.setNowPlaying, pas par <title>.
    win.on('page-title-updated', (event) => event.preventDefault());
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });

    const wc = win.webContents;
    this.guardNavigation(wc);
    wc.on('render-process-gone', (_event, details) => this.onRendererGone(details));
    wc.on('unresponsive', () => log.warn('le rendu ne répond plus'));
    wc.on('responsive', () => log.info('le rendu répond de nouveau'));
    // « did-navigate » : seulement un chargement réellement validé du cadre principal (démarrage, rechargement).
    // « did-start-navigation » part AVANT « will-navigate », donc aussi pour les liens externes que guardNavigation
    // annule : la page resterait en Mode Enceinte alors que l'anti-veille serait relâché.
    wc.on('did-navigate', () => this.opts.onPageReset());
    // Un beforeunload de la page (envoi en cours, mod…) annulerait sans un mot Quitter, Redémarrer ou l'installation
    // d'une mise à jour, et laisserait l'appli « en train de quitter ». Les confirmations passent par les dialogues de
    // l'appli : on l'ignore.
    wc.on('will-prevent-unload', (event) => {
      log.warn('la page a voulu empêcher sa fermeture (beforeunload) : ignoré');
      event.preventDefault();
    });
    wc.on('did-finish-load', () => {
      void wc.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
      this.opts.onLoaded();
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = input.key.toLowerCase();
      if (this.opts.allowDevTools && (key === 'f12' || (input.control && input.shift && key === 'i'))) {
        wc.toggleDevTools();
        event.preventDefault();
      } else if (this.opts.allowDevTools && (key === 'f5' || (input.control && key === 'r'))) {
        wc.reloadIgnoringCache();
        event.preventDefault();
      }
    });

    this.load(win);
    return win;
  }

  private load(win: BrowserWindow): void {
    const target = rendererTarget();
    const loading = target.kind === 'url' ? win.loadURL(target.url) : win.loadFile(target.file);
    loading.catch((err: unknown) => log.error('chargement de l’interface impossible', err));
  }

  /** Montre, restaure et met au premier plan (rétablit la maximisation mémorisée au premier affichage). */
  show(): void {
    const win = this.window;
    if (!win) return;
    if (!this.shownOnce && this.restoreMaximized) win.maximize();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    this.shownOnce = true;
  }

  isVisible(): boolean {
    const win = this.window;
    return !!win && win.isVisible() && !win.isMinimized();
  }

  state(): MainWindowState {
    const win = this.window;
    return {
      maximized: win?.isMaximized() ?? false,
      fullScreen: win?.isFullScreen() ?? false,
      focused: win?.isFocused() ?? false,
      visible: this.isVisible(),
    };
  }

  minimize(): void {
    this.window?.minimize();
  }

  toggleMaximize(): void {
    const win = this.window;
    if (!win) return;
    if (win.isFullScreen()) win.setFullScreen(false);
    else if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  }

  close(): void {
    this.window?.close();
  }

  setFullScreen(on: boolean): void {
    this.window?.setFullScreen(on);
  }

  /**
   * Fenêtre translucide (matériau acrylique de Windows 11 22H2+) : le fond de la fenêtre devient transparent et la page
   * laisse passer un peu du bureau flouté. Mémorisé pour être réappliqué si la fenêtre est recréée.
   */
  setTranslucent(on: boolean): void {
    this.translucent = on;
    this.applyTranslucent();
  }

  private applyTranslucent(): void {
    const win = this.window;
    // Sans matériau (Windows 10, macOS, Linux), un fond transparent serait rendu noir : la fenêtre reste opaque.
    if (!win || !supportsTranslucency(process.platform, process.getSystemVersion())) return;
    win.setBackgroundColor(this.translucent ? '#00000000' : BACKGROUND_COLOR);
    win.setBackgroundMaterial(this.translucent ? 'acrylic' : 'none');
  }

  private pushState(): void {
    const state = this.state();
    const last = this.lastState;
    if (
      last &&
      last.maximized === state.maximized &&
      last.fullScreen === state.fullScreen &&
      last.focused === state.focused &&
      last.visible === state.visible
    ) {
      return;
    }
    this.lastState = state;
    this.send(IPC.windowState, state);
  }

  /** Seules les pages de l'appli elle-même sont autorisées dans la fenêtre. */
  isAppUrl(raw: string): boolean {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return false;
    }
    const target = rendererTarget();
    if (target.kind === 'url') return url.origin === new URL(target.url).origin;
    if (url.protocol !== 'file:') return false;
    try {
      const file = normalize(fileURLToPath(url)).toLowerCase();
      return file.startsWith(normalize(rendererDir()).toLowerCase() + sep);
    } catch {
      return false;
    }
  }

  private guardNavigation(wc: WebContents): void {
    wc.setWindowOpenHandler(({ url }) => {
      openExternalSafe(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event) => {
      if (this.isAppUrl(event.url)) return;
      event.preventDefault();
      openExternalSafe(event.url);
    });
    wc.on('will-redirect', (event) => {
      if (event.isMainFrame && !this.isAppUrl(event.url)) event.preventDefault();
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());
  }

  private onRendererGone(details: RenderProcessGoneDetails): void {
    log.error(`le processus de rendu s’est arrêté (${details.reason}, code ${details.exitCode})`);
    if (this.opts.isQuitting()) return;
    // Plus de page, donc plus de Mode Enceinte : l'anti-veille ne doit pas rester actif, surtout si le rechargement
    // est abandonné ci-dessous.
    this.opts.onPageReset();
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    this.crashes = this.crashes.filter((t) => now - t < 60_000);
    this.crashes.push(now);
    if (this.crashes.length > 3) {
      log.error('trop d’arrêts en une minute : rechargement abandonné');
      return;
    }
    setTimeout(() => {
      const win = this.window;
      if (win) this.load(win);
    }, 1000);
  }

  private loadBounds(): SavedBounds | null {
    const raw = this.opts.settings.get(MAIN_KEYS.windowBounds);
    if (!isRecord(raw)) return null;
    const { x, y, width, height, maximized } = raw;
    if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    this.restoreMaximized = maximized === true;
    const rect: Rectangle = {
      x: Math.round(x as number),
      y: Math.round(y as number),
      width: Math.max(MIN_SIZE.width, Math.round(width as number)),
      height: Math.max(MIN_SIZE.height, Math.round(height as number)),
    };
    const area = screen.getDisplayMatching(rect).workArea;
    rect.width = Math.min(rect.width, Math.max(MIN_SIZE.width, area.width));
    rect.height = Math.min(rect.height, Math.max(MIN_SIZE.height, area.height));
    // La bande du haut (où l'on attrape la fenêtre) doit rester visible sur un écran, sinon on recentre.
    const grabbable = screen.getAllDisplays().some(({ workArea: wa }) => {
      const w = Math.min(rect.x + rect.width, wa.x + wa.width) - Math.max(rect.x, wa.x);
      const h = Math.min(rect.y + 40, wa.y + wa.height) - Math.max(rect.y, wa.y);
      return w >= 160 && h >= 20;
    });
    return grabbable ? rect : { width: rect.width, height: rect.height };
  }

  private scheduleSaveBounds(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveBoundsNow(), SAVE_BOUNDS_DELAY_MS);
  }

  private saveBoundsNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const win = this.window;
    // Réduite : Windows ne dit plus si elle était maximisée ; on garde la dernière valeur connue.
    if (!win || win.isMinimized() || !this.shownOnce) return;
    const bounds = win.getNormalBounds();
    this.restoreMaximized = win.isMaximized();
    this.opts.settings
      .set(MAIN_KEYS.windowBounds, { ...bounds, maximized: this.restoreMaximized })
      .catch((err: unknown) => log.warn('bornes non enregistrées', err));
  }
}
