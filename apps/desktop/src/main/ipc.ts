/**
 * Canaux IPC de bridge.ts côté processus principal.
 *  - invoke (Promise) : le gestionnaire renvoie { ok, value } ou { ok: false, error } ; le preload transforme
 *    l'échec en Error au message français propre (sans le préfixe technique d'Electron) ;
 *  - send (void) : sans réponse ;
 *  - seuls le cadre principal de notre fenêtre et nos propres pages sont écoutés.
 */
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { IPC } from '../shared/bridge';
import type { CastDiscovery } from './discovery';
import { createLogger, errorMessage } from './log';
import { parseNowPlaying, type MediaController } from './media';
import type { ModsManager } from './mods';
import type { ScreenshotService } from './screenshots';
import { MAIN_KEYS, type SettingsStore } from './settings';
import { getOpenAtLogin, setOpenAtLogin, type KeepAwake } from './system';
import type { TrayController } from './tray';
import type { UpdaterController } from './updater';
import { openExternalSafe, type MainWindowController } from './window';

const log = createLogger('ipc');

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface Services {
  window: MainWindowController;
  settings: SettingsStore;
  mods: ModsManager;
  media: MediaController;
  tray: TrayController | null;
  discovery: CastDiscovery;
  updater: UpdaterController;
  keepAwake: KeepAwake;
  screenshots: ScreenshotService;
  tour: boolean;
  /** État du Mode Enceinte annoncé par le renderer. */
  setSpeakerState(state: { active: boolean; name: string | null }): void;
  /** Profil séparé (--profile) de cette instance : il a sa propre entrée de lancement au démarrage. */
  profile: string | null;
  relaunch(): void;
  quit(): void;
}

function requireBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Valeur invalide : vrai ou faux attendu.');
  return value;
}

export function registerIpc(s: Services): void {
  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    const wc = s.window.webContents;
    const frame = event.senderFrame;
    return !!wc && event.sender === wc && !!frame && frame.parent === null && s.window.isAppUrl(frame.url);
  };

  const handle = (channel: string, fn: (...args: unknown[]) => unknown): void => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<IpcResult<unknown>> => {
      if (!trusted(event)) return { ok: false, error: 'Requête refusée.' };
      try {
        return { ok: true, value: await fn(...args) };
      } catch (err) {
        log.warn(`${channel} : ${errorMessage(err)}`);
        return { ok: false, error: errorMessage(err) };
      }
    });
  };

  const listen = (channel: string, fn: (...args: unknown[]) => void): void => {
    ipcMain.removeAllListeners(channel);
    ipcMain.on(channel, (event, ...args: unknown[]) => {
      if (!trusted(event)) return;
      try {
        fn(...args);
      } catch (err) {
        log.warn(`${channel} : ${errorMessage(err)}`);
      }
    });
  };

  // Fenêtre
  listen(IPC.windowMinimize, () => s.window.minimize());
  listen(IPC.windowToggleMaximize, () => s.window.toggleMaximize());
  listen(IPC.windowClose, () => s.window.close());
  listen(IPC.windowSetFullScreen, (on) => s.window.setFullScreen(on === true));
  listen(IPC.windowSetTranslucent, (on) => s.window.setTranslucent(on === true));
  handle(IPC.windowGetState, () => s.window.state());

  // Réglages
  handle(IPC.settingsGetAll, () => s.settings.getAll());
  handle(IPC.settingsSet, (key, value) => s.settings.set(key as string, value));

  // Mods
  handle(IPC.modsList, () => s.mods.list());
  handle(IPC.modsRead, (id) => s.mods.read(id));
  handle(IPC.modsSetEnabled, (id, enabled) => s.mods.setEnabled(id, enabled));
  handle(IPC.modsSaveTheme, (theme) => s.mods.saveTheme(theme));
  handle(IPC.modsRemove, (id) => s.mods.remove(id));
  handle(IPC.modsInstall, () => s.mods.installFromDialog());
  handle(IPC.modsOpenFolder, () => s.mods.openFolder());
  handle(IPC.modsFolderPath, () => s.mods.dir);

  // Multimédia
  listen(IPC.mediaSetNowPlaying, (raw) => {
    const info = parseNowPlaying(raw);
    if (!info) return;
    s.media.setNowPlaying(info);
    s.tray?.setNowPlaying(info);
  });

  // Découverte Chromecast
  listen(IPC.discoveryRefresh, () => s.discovery.refresh());
  listen(IPC.speakerSetState, (raw) => {
    if (typeof raw !== 'object' || raw === null) return;
    const r = raw as { active?: unknown; name?: unknown };
    s.setSpeakerState({
      active: r.active === true,
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 100) : null,
    });
  });

  // Mises à jour
  handle(IPC.updaterCheck, (feedUrl) => s.updater.check(feedUrl));
  handle(IPC.updaterDownload, () => s.updater.download());
  listen(IPC.updaterInstall, () => s.updater.quitAndInstall());

  // Appli
  listen(IPC.appOpenExternal, (url) => openExternalSafe(url));
  handle(IPC.appGetOpenAtLogin, () => getOpenAtLogin(s.profile));
  handle(IPC.appSetOpenAtLogin, (on) => {
    const enabled = requireBoolean(on);
    if (s.tour) return; // jamais depuis une visite de captures
    setOpenAtLogin(enabled, s.profile);
  });
  handle(IPC.appSetCloseToTray, (on) => s.settings.set(MAIN_KEYS.closeToTray, requireBoolean(on)));
  listen(IPC.appSetKeepAwake, (on) => s.keepAwake.set(on === true));
  listen(IPC.appRelaunch, () => s.relaunch());
  listen(IPC.appQuit, () => s.quit());

  // Captures
  handle(IPC.screenshotCapture, (name, options) => s.screenshots.capture(name, options));
  listen(IPC.screenshotFinish, () => s.screenshots.finish());
}
