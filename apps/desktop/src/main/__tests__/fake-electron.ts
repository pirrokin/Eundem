/**
 * Doublure d'« electron » pour les tests du processus principal (vitest sous Node, sans Electron) : juste ce que
 * src/main utilise. Usage : vi.mock('electron', () => import('./fake-electron')) puis resetFakes() avant chaque test.
 */
import { EventEmitter } from 'node:events';
import { rm } from 'node:fs/promises';

/** Événement Electron annulable (close, will-navigate, will-prevent-unload…). */
export class FakeEvent {
  defaultPrevented = false;
  constructor(readonly url = '') {}
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

/* ------------------------------------------------------------------ dialog */

export interface MessageBoxCall {
  parent: unknown;
  options: { type?: string; title?: string; message?: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number };
}

export const dialog = {
  /** Réponses des prochains dialogues (index du bouton, ou promesse pour garder le dialogue ouvert) ; 0 par défaut. */
  queue: [] as Array<number | Promise<number>>,
  calls: [] as MessageBoxCall[],
  async showMessageBox(a: unknown, b?: unknown): Promise<{ response: number; checkboxChecked: boolean }> {
    const call: MessageBoxCall = b === undefined ? { parent: null, options: a as MessageBoxCall['options'] } : { parent: a, options: b as MessageBoxCall['options'] };
    dialog.calls.push(call);
    return { response: await (dialog.queue.shift() ?? 0), checkboxChecked: false };
  },
  async showOpenDialog(): Promise<{ canceled: boolean; filePaths: string[] }> {
    return { canceled: true, filePaths: [] };
  },
  showErrorBox(): void {},
};

/* ------------------------------------------------------------------ shell */

export const shell = {
  trashed: [] as string[],
  opened: [] as string[],
  async trashItem(path: string): Promise<void> {
    shell.trashed.push(path);
    await rm(path, { recursive: true, force: true });
  },
  async openPath(): Promise<string> {
    return '';
  },
  async openExternal(url: string): Promise<void> {
    shell.opened.push(url);
  },
};

/* -------------------------------------------------------------------- app */

export interface FakeLaunchItem {
  name: string;
  path: string;
  args: string[];
  scope: 'user' | 'machine';
  enabled: boolean;
}

export const app = {
  isPackaged: true,
  version: '0.1.0',
  quitCalls: 0,
  loginItemCalls: [] as Array<Record<string, unknown>>,
  loginItemSettings: { openAtLogin: false, launchItems: [] as FakeLaunchItem[] },
  getVersion: (): string => app.version,
  getAppPath: (): string => 'C:\\Eundem\\apps\\desktop',
  getPath: (): string => 'C:\\Users\\test\\AppData\\Roaming\\Eundem',
  quit: (): void => {
    app.quitCalls++;
  },
  getLoginItemSettings: (options?: Record<string, unknown>) => {
    app.loginItemCalls.push({ get: true, ...options });
    return { ...app.loginItemSettings, wasOpenedAtLogin: false, executableWillLaunchAtLogin: false, status: 'not-registered' };
  },
  setLoginItemSettings: (settings: Record<string, unknown>): void => {
    app.loginItemCalls.push({ set: true, ...settings });
  },
};

/* ------------------------------------------------ globalShortcut, veille */

export const globalShortcut = {
  /** Touches déjà prises par « une autre application ». */
  takenElsewhere: new Set<string>(),
  registered: new Map<string, () => void>(),
  register(accelerator: string, callback: () => void): boolean {
    if (globalShortcut.takenElsewhere.has(accelerator) || globalShortcut.registered.has(accelerator)) return false;
    globalShortcut.registered.set(accelerator, callback);
    return true;
  },
  unregister(accelerator: string): void {
    globalShortcut.registered.delete(accelerator);
  },
};

export const powerSaveBlocker = {
  started: new Set<number>(),
  nextId: 1,
  start(): number {
    const id = powerSaveBlocker.nextId++;
    powerSaveBlocker.started.add(id);
    return id;
  },
  stop(id: number): void {
    powerSaveBlocker.started.delete(id);
  },
  isStarted(id: number): boolean {
    return powerSaveBlocker.started.has(id);
  },
};

/* ------------------------------------------------- images, menus, écran */

export const nativeImage = {
  createFromPath: () => ({ isEmpty: () => false }),
};

export const Menu = {
  buildFromTemplate: (items: unknown[]) => ({ items }),
  setApplicationMenu: (): void => {},
};

export class Tray extends EventEmitter {
  destroyed = false;
  tooltip = '';
  menu: unknown = null;
  setToolTip(text: string): void {
    this.tooltip = text;
  }
  setContextMenu(menu: unknown): void {
    this.menu = menu;
  }
  displayBalloon(): void {}
  isDestroyed(): boolean {
    return this.destroyed;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

const WORK_AREA = { x: 0, y: 0, width: 1920, height: 1040 };
export const screen = {
  getDisplayMatching: () => ({ workArea: WORK_AREA }),
  getAllDisplays: () => [{ workArea: WORK_AREA }],
};

/* ---------------------------------------------------------- BrowserWindow */

export class FakeWebContents extends EventEmitter {
  destroyed = false;
  sent: Array<[string, ...unknown[]]> = [];
  windowOpenHandler: ((details: { url: string }) => unknown) | null = null;
  isDestroyed(): boolean {
    return this.destroyed;
  }
  send(channel: string, ...args: unknown[]): void {
    this.sent.push([channel, ...args]);
  }
  setWindowOpenHandler(handler: (details: { url: string }) => unknown): void {
    this.windowOpenHandler = handler;
  }
  async setVisualZoomLevelLimits(): Promise<void> {}
  toggleDevTools(): void {}
  reloadIgnoringCache(): void {}
}

export class BrowserWindow extends EventEmitter {
  static instances: BrowserWindow[] = [];
  readonly webContents = new FakeWebContents();
  visible = false;
  minimized = false;
  maximized = false;
  fullScreen = false;
  focused = false;
  destroyed = false;
  loads = 0;

  constructor(readonly options: Record<string, unknown> = {}) {
    super();
    BrowserWindow.instances.push(this);
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }
  isVisible(): boolean {
    return this.visible;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  isMaximized(): boolean {
    return this.maximized;
  }
  isFullScreen(): boolean {
    return this.fullScreen;
  }
  backgroundColor: string | null = null;
  backgroundMaterial: string | null = null;
  setBackgroundColor(color: string): void {
    this.backgroundColor = color;
  }
  setBackgroundMaterial(material: string): void {
    this.backgroundMaterial = material;
  }
  isFocused(): boolean {
    return this.focused;
  }
  show(): void {
    this.visible = true;
    this.emit('show');
  }
  showInactive(): void {
    this.show();
  }
  hide(): void {
    this.visible = false;
    this.emit('hide');
  }
  focus(): void {
    this.focused = true;
  }
  minimize(): void {
    this.minimized = true;
    this.emit('minimize');
  }
  restore(): void {
    this.minimized = false;
    this.emit('restore');
  }
  maximize(): void {
    this.maximized = true;
    this.emit('maximize');
  }
  unmaximize(): void {
    this.maximized = false;
    this.emit('unmaximize');
  }
  setFullScreen(on: boolean): void {
    this.fullScreen = on;
  }
  close(): void {
    const event = new FakeEvent();
    this.emit('close', event);
    if (!event.defaultPrevented) {
      this.destroyed = true;
      this.emit('closed');
    }
  }
  setTitle(): void {}
  setThumbarButtons(): boolean {
    return true;
  }
  getNormalBounds() {
    return { x: 10, y: 10, width: 1280, height: 800 };
  }
  async loadFile(): Promise<void> {
    this.loads++;
  }
  async loadURL(): Promise<void> {
    this.loads++;
  }
}

/* ------------------------------------------- electron-updater (autoUpdater) */

interface FakeCheckResult {
  isUpdateAvailable: boolean;
  updateInfo: { version: string };
}

export const autoUpdater = Object.assign(new EventEmitter(), {
  autoDownload: true,
  autoInstallOnAppQuit: true,
  allowPrerelease: true,
  allowDowngrade: true,
  disableWebInstaller: false,
  logger: null as unknown,
  feeds: [] as unknown[],
  checkResult: null as FakeCheckResult | null,
  downloads: 0,
  installs: [] as Array<[boolean, boolean]>,
  /** Erreur émise de façon synchrone par quitAndInstall (installeur introuvable…). */
  installError: null as Error | null,
  setFeedURL(options: unknown): void {
    autoUpdater.feeds.push(options);
  },
  async checkForUpdates(): Promise<FakeCheckResult | null> {
    return autoUpdater.checkResult;
  },
  async downloadUpdate(): Promise<string[]> {
    autoUpdater.downloads++;
    return [];
  },
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void {
    autoUpdater.installs.push([isSilent, isForceRunAfter]);
    if (autoUpdater.installError) autoUpdater.emit('error', autoUpdater.installError);
  },
});

/* ------------------------------------------------------------- remise à zéro */

export function resetFakes(): void {
  dialog.queue = [];
  dialog.calls = [];
  shell.trashed = [];
  shell.opened = [];
  app.isPackaged = true;
  app.version = '0.1.0';
  app.quitCalls = 0;
  app.loginItemCalls = [];
  app.loginItemSettings = { openAtLogin: false, launchItems: [] };
  globalShortcut.takenElsewhere.clear();
  globalShortcut.registered.clear();
  powerSaveBlocker.started.clear();
  BrowserWindow.instances = [];
  autoUpdater.removeAllListeners();
  Object.assign(autoUpdater, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    allowDowngrade: true,
    disableWebInstaller: false,
    logger: null,
    feeds: [],
    checkResult: null,
    downloads: 0,
    installs: [],
    installError: null,
  });
}
