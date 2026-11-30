// Faux pont Electron (window.eundem) pour `capture.js --desktop` : préchargé dans la page de capture, il simule l'appli
// Windows (contrôles de fenêtre, réglages en mémoire, aucun mod) pour vérifier le rendu « desktop » du renderer servi
// par Vite, sans lancer l'appli. Contrat : apps/desktop/src/shared/bridge.ts (lecture seule).
// Configuration reçue en argument : --eu-fake=<base64 JSON { settings, server }>.
const arg = process.argv.find((a) => a.startsWith('--eu-fake='));
const cfg = arg ? JSON.parse(Buffer.from(arg.slice('--eu-fake='.length), 'base64').toString('utf8')) : {};
const settings = { 'onboarding.speakerAsked': true, ...(cfg.settings || {}) };
const noop = () => undefined;
const off = () => noop;

window.eundem = {
  isDesktop: true,
  platform: 'win32',
  appVersion: '0.1.0',
  launch: { screenshotTour: false, serverUrl: cfg.server || 'http://localhost:4747', startedHidden: false },
  canTranslucent: true,
  window: {
    minimize: noop,
    toggleMaximize: noop,
    close: noop,
    setFullScreen: noop,
    setTranslucent: noop,
    getState: async () => ({ maximized: false, fullScreen: false, focused: true, visible: true }),
    onStateChange: off,
  },
  settings: {
    getAll: async () => ({ ...settings }),
    set: async (key, value) => {
      settings[key] = value;
    },
  },
  mods: {
    list: async () => [],
    read: async (id) => {
      throw new Error(`Mod introuvable : ${id}`);
    },
    setEnabled: async () => [],
    saveTheme: async () => {
      throw new Error('Indisponible en capture');
    },
    remove: async () => undefined,
    installFromDialog: async () => null,
    openFolder: async () => undefined,
    folderPath: async () => '',
    onChange: off,
  },
  media: { onCommand: off, setNowPlaying: noop },
  speaker: { setState: noop, onToggleRequest: off },
  discovery: { onCastDevices: off, refresh: noop },
  updater: {
    check: async () => ({ state: 'not-available' }),
    download: async () => undefined,
    quitAndInstall: noop,
    onStatus: off,
  },
  app: {
    openExternal: noop,
    getOpenAtLogin: async () => false,
    setOpenAtLogin: async () => undefined,
    setCloseToTray: async () => undefined,
    setKeepAwake: noop,
    relaunch: noop,
    quit: noop,
  },
  screenshots: { capture: async () => '', finish: noop },
};
