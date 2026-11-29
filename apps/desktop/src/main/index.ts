/**
 * Processus principal d'Eundem (docs/ARCHITECTURE.md §5) : instance unique, fenêtre sans bordure, zone de
 * notification, touches multimédia, mods, découverte Chromecast, mises à jour, visite pour captures.
 * Le renderer ne voit que window.eundem (src/shared/bridge.ts), exposé par le preload.
 */
import { app, dialog, Menu, session } from 'electron';
import { join } from 'node:path';
import { IPC, type LaunchArgs, type MediaCommand, type NowPlayingInfo } from '../shared/bridge';
import { parseArgs } from './args';
import { CastDiscovery } from './discovery';
import { registerIpc, type Services } from './ipc';
import { createLogger, enableFileLog, errorMessage } from './log';
import { MediaController } from './media';
import { ModsManager } from './mods';
import { APP_ID, defaultScreenshotDir, modsExamplesDir } from './paths';
import { QuitGuard } from './quit';
import { ScreenshotService } from './screenshots';
import { applyPermissionPolicy } from './security';
import { MAIN_KEYS, SettingsStore, isRecord } from './settings';
import { KeepAwake } from './system';
import { TrayController } from './tray';
import { UpdaterController } from './updater';
import { MainWindowController, TOUR_SIZE } from './window';

const log = createLogger('appli');

// Une erreur asynchrone d'une bibliothèque (socket mDNS, par exemple) ne doit pas figer le PC hôte, caché dans la zone
// de notification, derrière la boîte modale « A JavaScript error occurred in the main process » : on la journalise
// et l'appli continue (Electron continuait déjà, mais seulement après un clic sur cette boîte).
process.on('uncaughtException', (err) => log.error('exception non gérée', err));
process.on('unhandledRejection', (reason) => log.error('promesse rejetée non gérée', reason));

const args = parseArgs(process.argv.slice(1));
const TOUR_TIMEOUT_MS = 20 * 60_000;
const IDLE_NOW_PLAYING: NowPlayingInfo = {
  playing: false,
  title: null,
  artist: null,
  context: 'local',
  canPrevious: true,
  canNext: true,
};

/* ------------------------------------------------------- avant « ready » */

// Profil séparé (--profile, ou « captures » pendant une visite) : réglages, mods et verrou d'instance propres,
// sans toucher à ceux de l'appli habituelle.
const profile = args.profile ?? (args.screenshotTour ? 'captures' : null);
if (profile) app.setPath('userData', join(app.getPath('appData'), `Eundem-${profile}`));
// Visite : l'échelle 1 garantit des captures de 1440×900 pixels quel que soit l'écran.
if (args.screenshotTour) app.commandLine.appendSwitch('force-device-scale-factor', '1');
// HardwareMediaKeyHandling reste actif : sans lui, pas de contrôles média Windows (SMTC). Les touches multimédia
// passent en plus par globalShortcut, seulement quand il y a quelque chose à piloter (voir media.ts).
// Mode Enceinte : le rendu ne doit pas être ralenti quand la fenêtre est cachée ou réduite.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath);
enableFileLog(join(app.getPath('userData'), 'logs'));

if (!app.requestSingleInstanceLock({ hidden: args.hidden })) {
  log.info('Eundem est déjà ouvert : l’instance existante prend le relais.');
  app.quit();
} else {
  bootstrap();
}

/* ------------------------------------------------------------- cycle de vie */

function bootstrap(): void {
  let quitting = false;
  let services: Services | null = null;

  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('second-instance', (_event, argv, _cwd, data) => {
    const hidden = (isRecord(data) && data['hidden'] === true) || argv.includes('--hidden');
    if (!hidden) services?.window.show();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    if (!services) return;
    services.media.allowShortcuts(false);
    services.discovery.stop();
    services.mods.stop();
    services.keepAwake.set(false);
    services.tray?.destroy();
    services.settings.flushSync();
  });

  app
    .whenReady()
    .then(async () => {
      services = await start({
        isQuitting: () => quitting,
        markQuitting: () => {
          quitting = true;
        },
        cancelQuitting: () => {
          quitting = false;
        },
      });
    })
    .catch((err: unknown) => {
      log.error('démarrage impossible', err);
      dialog.showErrorBox('Eundem', `Eundem n’a pas pu démarrer :\n${errorMessage(err)}`);
      app.exit(1);
    });
}

interface QuitState {
  isQuitting(): boolean;
  /** L'arrêt va commencer (avant que les fenêtres ne se ferment). */
  markQuitting(): void;
  /** L'arrêt annoncé n'a finalement pas lieu. */
  cancelQuitting(): void;
}

async function start(quit: QuitState): Promise<Services> {
  const tour = args.screenshotTour;
  log.info(
    `Eundem ${app.getVersion()} (${app.isPackaged ? 'installé' : 'développement'}${tour ? ', visite pour captures' : ''}` +
      `${args.hidden ? ', lancé caché' : ''}) — données : ${app.getPath('userData')}`,
  );
  Menu.setApplicationMenu(null);
  applyPermissionPolicy(session.defaultSession);

  const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'));
  // « Fermer = réduire » est actif par défaut : la valeur est écrite pour que le renderer lise la valeur effective
  // dans settings.getAll() (clé « app.closeToTray ») au lieu de supposer un défaut différent.
  if (typeof settings.get(MAIN_KEYS.closeToTray) !== 'boolean') {
    settings.set(MAIN_KEYS.closeToTray, true).catch((err: unknown) => log.warn('réglage « fermer = réduire » non enregistré', err));
  }
  const launch: LaunchArgs = { screenshotTour: tour, serverUrl: args.serverUrl, startedHidden: args.hidden && !tour };
  const bridgeArgument = `--eundem-bridge=${encodeURIComponent(JSON.stringify({ appVersion: app.getVersion(), launch }))}`;
  // Mode Enceinte : état annoncé par le renderer (bridge.speaker.setState) ; l'anti-veille sert de repli.
  const keepAwake = new KeepAwake(() => media.refreshShortcuts());
  let speakerState: { active: boolean; name: string | null } = { active: false, name: null };
  const speakerActive = (): boolean => speakerState.active || keepAwake.active;
  const setSpeakerState = (state: { active: boolean; name: string | null }): void => {
    speakerState = state;
    tray?.setSpeaker(state);
    media.refreshShortcuts();
  };

  let selftestDone = false;
  const sendMedia = (cmd: MediaCommand): void => mainWindow.send(IPC.mediaCommand, cmd);
  const quitGuard = new QuitGuard({
    isSpeakerActive: speakerActive,
    getWindow: () => mainWindow.window,
    quit: () => app.quit(),
    putAway: () => {
      if (tray?.available) mainWindow.window?.hide();
      else mainWindow.minimize();
    },
  });
  const requestQuit = (): void => {
    quitGuard.request().catch((err: unknown) => log.error('confirmation de sortie impossible', err));
  };
  const tray = tour
    ? null
    : new TrayController({
        show: () => mainWindow.show(),
        command: sendMedia,
        quit: requestQuit,
        toggleSpeaker: () => mainWindow.send(IPC.speakerToggleRequest),
      });

  const mainWindow: MainWindowController = new MainWindowController({
    settings,
    tour,
    startHidden: () => launch.startedHidden && !!tray?.available,
    allowDevTools: !app.isPackaged || args.devtools,
    bridgeArgument,
    isQuitting: quit.isQuitting,
    closeBehavior: () => {
      const speaker = speakerActive();
      // DESIGN §4 : « Fermer réduit dans la zone de notification », forcé en Mode Enceinte.
      if (tray?.available && (speaker || settings.get(MAIN_KEYS.closeToTray) !== false)) return 'hide';
      // Sans icône de notification, la fenêtre ne peut pas se cacher : sur le PC hôte, on demande avant de couper le Salon.
      return speaker ? 'ask' : 'close';
    },
    onCloseAsk: requestQuit,
    onHiddenToTray: () => {
      if (settings.get(MAIN_KEYS.trayHintShown) === true) return;
      tray?.showBackgroundHint();
      settings.set(MAIN_KEYS.trayHintShown, true).catch(() => undefined);
    },
    onShow: () => media.apply(),
    onPageReset: () => {
      keepAwake.set(false);
      setSpeakerState({ active: false, name: null });
      media.setNowPlaying(IDLE_NOW_PLAYING);
      tray?.setNowPlaying(IDLE_NOW_PLAYING);
    },
    onLoaded: () => {
      if (!args.screenshotSelftest || selftestDone) return;
      selftestDone = true;
      setTimeout(() => {
        screenshots
          .capture('selftest', undefined, true)
          .then((file) => log.info(`capture de diagnostic : ${file}`))
          .catch((err: unknown) => log.error('capture de diagnostic impossible', err));
      }, 1500);
    },
  });

  const media = new MediaController(() => mainWindow.window, sendMedia, speakerActive);
  const mods = new ModsManager({
    dir: join(app.getPath('userData'), 'mods'),
    examplesDir: modsExamplesDir(),
    settings,
    appVersion: app.getVersion(),
    getWindow: () => mainWindow.window,
    onChange: (list) => mainWindow.send(IPC.modsChanged, list),
  });
  const discovery = new CastDiscovery((devices) => mainWindow.send(IPC.discoveryCast, devices));
  const updater = new UpdaterController({
    onStatus: (status) => mainWindow.send(IPC.updaterStatus, status),
    getWindow: () => mainWindow.window,
    isSpeakerActive: speakerActive,
    prepareQuit: quit.markQuitting,
    cancelQuit: quit.cancelQuitting,
  });
  const screenshots = new ScreenshotService({
    enabled: tour,
    dir: args.screenshotDir ?? defaultScreenshotDir(),
    defaultSize: TOUR_SIZE,
    getWindow: () => mainWindow.window,
    quit: () => app.quit(),
  });

  const services: Services = {
    window: mainWindow,
    settings,
    mods,
    media,
    tray,
    discovery,
    updater,
    keepAwake,
    screenshots,
    tour,
    profile,
    setSpeakerState,
    relaunch: () => {
      app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== '--hidden') });
      app.quit();
    },
    quit: () => app.quit(),
  };
  registerIpc(services);

  await mods.init().catch((err: unknown) => log.error('dossier des mods indisponible', err));
  tray?.create();
  mainWindow.create();
  media.allowShortcuts(!tour);
  discovery.start();

  if (tour) {
    log.info(`visite pour captures : ${screenshots.dir}${args.serverUrl ? ` — serveur ${args.serverUrl}` : ''}`);
    setTimeout(() => {
      log.warn('visite pour captures trop longue : arrêt automatique');
      app.quit();
    }, TOUR_TIMEOUT_MS).unref();
  }
  return services;
}
