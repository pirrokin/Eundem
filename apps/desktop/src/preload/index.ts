/**
 * Preload (sandboxé, CommonJS) : expose `window.eundem` conforme à src/shared/bridge.ts via contextBridge.
 * Seuls 'electron' (contextBridge, ipcRenderer) et le module partagé des canaux sont utilisés.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CastDeviceReport, ModContent, ModInfo, ThemeDefinition } from '@eundem/shared';
import {
  IPC,
  type EundemBridge,
  type LaunchArgs,
  type MediaCommand,
  type NowPlayingInfo,
  type SpeakerModeState,
  type UpdateStatus,
  type WindowState, supportsTranslucency } from '../shared/bridge';

type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

interface BootPayload {
  appVersion: string;
  launch: LaunchArgs;
}

/** Version et arguments de lancement, passés par le processus principal (webPreferences.additionalArguments). */
function readBoot(): BootPayload {
  const fallback: BootPayload = {
    appVersion: '0.0.0',
    launch: { screenshotTour: false, serverUrl: null, startedHidden: false },
  };
  const prefix = '--eundem-bridge=';
  const arg = process.argv.find((a) => a.startsWith(prefix));
  if (!arg) return fallback;
  try {
    const parsed = JSON.parse(decodeURIComponent(arg.slice(prefix.length))) as Partial<BootPayload>;
    const launch = parsed.launch;
    return {
      appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion : fallback.appVersion,
      launch: {
        screenshotTour: launch?.screenshotTour === true,
        serverUrl: typeof launch?.serverUrl === 'string' ? launch.serverUrl : null,
        startedHidden: launch?.startedHidden === true,
      },
    };
  } catch {
    return fallback;
  }
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T> | undefined;
  if (result?.ok) return result.value;
  throw new Error(result && !result.ok ? result.error : 'Réponse inattendue du processus principal.');
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => {
    try {
      cb(payload);
    } catch (err) {
      console.error(`[eundem] abonné à ${channel} en erreur`, err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

/**
 * Canal « d'état » : la dernière valeur reçue est rejouée à chaque nouvel abonné, pour qu'un composant monté
 * après coup ne rate pas la liste des enceintes ou l'état d'une mise à jour.
 */
function replayed<T>(channel: string): (cb: (payload: T) => void) => () => void {
  let last: { value: T } | null = null;
  ipcRenderer.on(channel, (_event: IpcRendererEvent, payload: T) => {
    last = { value: payload };
  });
  return (cb) => {
    let active = true;
    const off = subscribe(channel, cb);
    const snapshot = last;
    if (snapshot) {
      queueMicrotask(() => {
        if (active) cb(snapshot.value);
      });
    }
    return () => {
      active = false;
      off();
    };
  };
}

const boot = readBoot();
const onCastDevices = replayed<CastDeviceReport[]>(IPC.discoveryCast);
const onUpdateStatus = replayed<UpdateStatus>(IPC.updaterStatus);

const bridge: EundemBridge = {
  isDesktop: true,
  // getSystemVersion fait partie du `process` réduit des préchargements en bac à sable ; absent = pas de translucidité.
  canTranslucent: typeof process.getSystemVersion === 'function' && supportsTranslucency(process.platform, process.getSystemVersion()),
  platform: process.platform,
  appVersion: boot.appVersion,
  launch: boot.launch,

  window: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    setFullScreen: (on: boolean) => ipcRenderer.send(IPC.windowSetFullScreen, on),
    setTranslucent: (on: boolean) => ipcRenderer.send(IPC.windowSetTranslucent, on),
    getState: () => invoke<WindowState>(IPC.windowGetState),
    onStateChange: (cb: (state: WindowState) => void) => subscribe(IPC.windowState, cb),
  },

  settings: {
    getAll: () => invoke<Record<string, unknown>>(IPC.settingsGetAll),
    set: (key: string, value: unknown) => invoke<void>(IPC.settingsSet, key, value),
  },

  mods: {
    list: () => invoke<ModInfo[]>(IPC.modsList),
    read: (id: string) => invoke<ModContent>(IPC.modsRead, id),
    setEnabled: (id: string, enabled: boolean) => invoke<ModInfo[]>(IPC.modsSetEnabled, id, enabled),
    saveTheme: (theme: ThemeDefinition) => invoke<ModInfo>(IPC.modsSaveTheme, theme),
    remove: (id: string) => invoke<void>(IPC.modsRemove, id),
    installFromDialog: () => invoke<ModInfo | null>(IPC.modsInstall),
    openFolder: () => invoke<void>(IPC.modsOpenFolder),
    folderPath: () => invoke<string>(IPC.modsFolderPath),
    onChange: (cb: (mods: ModInfo[]) => void) => subscribe(IPC.modsChanged, cb),
  },

  media: {
    onCommand: (cb: (cmd: MediaCommand) => void) => subscribe(IPC.mediaCommand, cb),
    setNowPlaying: (info: NowPlayingInfo) => ipcRenderer.send(IPC.mediaSetNowPlaying, info),
  },

  speaker: {
    setState: (state: SpeakerModeState) => ipcRenderer.send(IPC.speakerSetState, state),
    onToggleRequest: (cb: () => void) => subscribe<void>(IPC.speakerToggleRequest, () => cb()),
  },

  discovery: {
    onCastDevices,
    refresh: () => ipcRenderer.send(IPC.discoveryRefresh),
  },

  updater: {
    check: (feedUrl: string) => invoke<UpdateStatus>(IPC.updaterCheck, feedUrl),
    download: () => invoke<void>(IPC.updaterDownload),
    quitAndInstall: () => ipcRenderer.send(IPC.updaterInstall),
    onStatus: onUpdateStatus,
  },

  app: {
    openExternal: (url: string) => ipcRenderer.send(IPC.appOpenExternal, url),
    getOpenAtLogin: () => invoke<boolean>(IPC.appGetOpenAtLogin),
    setOpenAtLogin: (on: boolean) => invoke<void>(IPC.appSetOpenAtLogin, on),
    setCloseToTray: (on: boolean) => invoke<void>(IPC.appSetCloseToTray, on),
    setKeepAwake: (on: boolean) => ipcRenderer.send(IPC.appSetKeepAwake, on),
    relaunch: () => ipcRenderer.send(IPC.appRelaunch),
    quit: () => ipcRenderer.send(IPC.appQuit),
  },

  screenshots: {
    capture: (name: string, opts?: { width?: number; height?: number }) => invoke<string>(IPC.screenshotCapture, name, opts),
    finish: () => ipcRenderer.send(IPC.screenshotFinish),
  },
};

contextBridge.exposeInMainWorld('eundem', bridge);
