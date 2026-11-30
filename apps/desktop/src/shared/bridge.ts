/**
 * Pont entre le processus principal Electron et le renderer : `window.eundem` (exposé par le preload).
 * En version web (servie par le serveur), `window.eundem` est absent : le renderer doit tout gérer sans.
 * (Écrit par l'orchestrateur — le preload l'implémente, le renderer le consomme. Toute évolution se fait ici d'abord.)
 */
import type { CastDeviceReport, ModContent, ModInfo, ThemeDefinition } from '@eundem/shared';

export type MediaCommand = 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'stop';

export interface NowPlayingInfo {
  playing: boolean;
  title: string | null;
  artist: string | null;
  /** Contexte affiché : écoute perso ou Salon. */
  context: 'local' | 'salon';
  canPrevious: boolean;
  canNext: boolean;
}

export interface WindowState {
  maximized: boolean;
  fullScreen: boolean;
  focused: boolean;
  /** Fenêtre visible (ni cachée dans la zone de notification, ni réduite) : sinon mettre les animations en pause. */
  visible: boolean;
}

/** État du Mode Enceinte communiqué au processus principal (case de la zone de notification, confirmation à la sortie). */
export interface SpeakerModeState {
  active: boolean;
  /** Nom de la sortie, ex. « Hisense (PC du salon) ». */
  name: string | null;
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  percent?: number;
  error?: string;
}

export interface LaunchArgs {
  /** Lancement avec --screenshot-tour : le renderer enchaîne les vues et appelle screenshots.capture(). */
  screenshotTour: boolean;
  /** --server=http://… : force l'adresse du serveur. */
  serverUrl: string | null;
  /** Lancé au démarrage de Windows (--hidden) : démarrer réduit dans la zone de notification. */
  startedHidden: boolean;
}

export interface EundemBridge {
  readonly isDesktop: true;
  /** La fenêtre peut devenir translucide (matériau acrylique : Windows 11 22H2 ou plus récent). */
  readonly canTranslucent: boolean;
  readonly platform: string;
  readonly appVersion: string;
  readonly launch: LaunchArgs;

  window: {
    minimize(): void;
    toggleMaximize(): void;
    /** Ferme la fenêtre (ou la cache dans la zone de notification si « fermer = réduire » est actif). */
    close(): void;
    setFullScreen(on: boolean): void;
    /**
     * Fenêtre translucide : le bureau se devine, flouté, derrière l'appli (matériau « acrylique » de Windows 11 ;
     * sans effet sur les systèmes qui ne le proposent pas).
     */
    setTranslucent(on: boolean): void;
    getState(): Promise<WindowState>;
    onStateChange(cb: (state: WindowState) => void): () => void;
  };

  /**
   * Réglages persistants côté main (userData/settings.json). Le renderer y range ses préférences (serveur, profil, thème…).
   * Le processus principal y tient aussi ses clés (`app.closeToTray`, toujours présente : valeur effective de « fermer = réduire »).
   */
  settings: {
    getAll(): Promise<Record<string, unknown>>;
    set(key: string, value: unknown): Promise<void>;
  };

  mods: {
    list(): Promise<ModInfo[]>;
    read(id: string): Promise<ModContent>;
    setEnabled(id: string, enabled: boolean): Promise<ModInfo[]>;
    /** Écrit (ou remplace) un mod de type thème dans mods/<theme.id>/. */
    saveTheme(theme: ThemeDefinition): Promise<ModInfo>;
    /** Envoie le dossier du mod à la corbeille. */
    remove(id: string): Promise<void>;
    /** Choisir un dossier ou un .zip de mod et l'installer. */
    installFromDialog(): Promise<ModInfo | null>;
    openFolder(): Promise<void>;
    folderPath(): Promise<string>;
    /** Rechargement à chaud : appelé (anti-rebond 250 ms) à chaque modification du dossier des mods. */
    onChange(cb: (mods: ModInfo[]) => void): () => void;
  };

  media: {
    /** Touches multimédia, boutons de miniature de la barre des tâches, menu de l'icône de notification. */
    onCommand(cb: (cmd: MediaCommand) => void): () => void;
    /** Met à jour boutons de miniature, infobulle de l'icône et titre de fenêtre. */
    setNowPlaying(info: NowPlayingInfo): void;
  };

  /** Mode Enceinte : le renderer en est la source de vérité ; le processus principal l'affiche et peut demander à basculer. */
  speaker: {
    /** À appeler à chaque changement (activation, désactivation, renommage de la sortie). */
    setState(state: SpeakerModeState): void;
    /** La case « Mode Enceinte » du menu de la zone de notification a été cliquée : le renderer doit basculer le mode. */
    onToggleRequest(cb: () => void): () => void;
  };

  discovery: {
    /** Enceintes Chromecast vues en mDNS ; le renderer les relaie au serveur (message devices.report). */
    onCastDevices(cb: (devices: CastDeviceReport[]) => void): () => void;
    refresh(): void;
  };

  updater: {
    /** feedUrl = `${serveur}/updates/` (fournisseur « generic » d'electron-updater). */
    check(feedUrl: string): Promise<UpdateStatus>;
    download(): Promise<void>;
    quitAndInstall(): void;
    onStatus(cb: (status: UpdateStatus) => void): () => void;
  };

  app: {
    openExternal(url: string): void;
    getOpenAtLogin(): Promise<boolean>;
    /** Lancer Eundem au démarrage de Windows (réduit, avec --hidden). */
    setOpenAtLogin(on: boolean): Promise<void>;
    setCloseToTray(on: boolean): Promise<void>;
    /** Empêche la mise en veille de l'appli (Mode Enceinte actif sur le PC hôte). */
    setKeepAwake(on: boolean): void;
    relaunch(): void;
    quit(): void;
  };

  screenshots: {
    /** Capture la fenêtre en PNG dans docs/screenshots/<name>.png (mode --screenshot-tour). Retourne le chemin. */
    capture(name: string, opts?: { width?: number; height?: number }): Promise<string>;
    finish(): void;
  };
}

/** Canaux IPC (préfixés pour éviter les collisions). */
export const IPC = {
  windowMinimize: 'eu:window:minimize',
  windowToggleMaximize: 'eu:window:toggle-maximize',
  windowClose: 'eu:window:close',
  windowSetFullScreen: 'eu:window:set-fullscreen',
  windowSetTranslucent: 'eu:window:set-translucent',
  windowGetState: 'eu:window:get-state',
  windowState: 'eu:window:state',
  settingsGetAll: 'eu:settings:get-all',
  settingsSet: 'eu:settings:set',
  modsList: 'eu:mods:list',
  modsRead: 'eu:mods:read',
  modsSetEnabled: 'eu:mods:set-enabled',
  modsSaveTheme: 'eu:mods:save-theme',
  modsRemove: 'eu:mods:remove',
  modsInstall: 'eu:mods:install',
  modsOpenFolder: 'eu:mods:open-folder',
  modsFolderPath: 'eu:mods:folder-path',
  modsChanged: 'eu:mods:changed',
  mediaCommand: 'eu:media:command',
  mediaSetNowPlaying: 'eu:media:set-now-playing',
  speakerSetState: 'eu:speaker:set-state',
  speakerToggleRequest: 'eu:speaker:toggle-request',
  discoveryCast: 'eu:discovery:cast',
  discoveryRefresh: 'eu:discovery:refresh',
  updaterCheck: 'eu:updater:check',
  updaterDownload: 'eu:updater:download',
  updaterInstall: 'eu:updater:install',
  updaterStatus: 'eu:updater:status',
  appOpenExternal: 'eu:app:open-external',
  appGetOpenAtLogin: 'eu:app:get-open-at-login',
  appSetOpenAtLogin: 'eu:app:set-open-at-login',
  appSetCloseToTray: 'eu:app:set-close-to-tray',
  appSetKeepAwake: 'eu:app:set-keep-awake',
  appRelaunch: 'eu:app:relaunch',
  appQuit: 'eu:app:quit',
  screenshotCapture: 'eu:screenshots:capture',
  screenshotFinish: 'eu:screenshots:finish',
} as const;

declare global {
  interface Window {
    eundem?: EundemBridge;
  }
}

/** Première version de Windows qui propose le matériau acrylique aux fenêtres (Windows 11 22H2). */
export const TRANSLUCENT_MIN_BUILD = 22621;

/** « 10.0.26200 » → la fenêtre peut-elle être translucide ? */
export function supportsTranslucency(platform: string, systemVersion: string): boolean {
  if (platform !== 'win32') return false;
  const build = Number.parseInt(systemVersion.split('.')[2] ?? '', 10);
  return Number.isFinite(build) && build >= TRANSLUCENT_MIN_BUILD;
}
