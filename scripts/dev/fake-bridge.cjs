// Faux pont Electron (window.eundem) pour `capture.js --desktop` : préchargé dans la page de capture, il simule l'appli
// Windows (contrôles de fenêtre, réglages en mémoire, aucun mod) pour vérifier le rendu « desktop » du renderer servi
// par Vite, sans lancer l'appli. Contrat : apps/desktop/src/shared/bridge.ts (lecture seule).
// Configuration reçue en argument : --eu-fake=<base64 JSON { settings, server }>.
const arg = process.argv.find((a) => a.startsWith('--eu-fake='));
const cfg = arg ? JSON.parse(Buffer.from(arg.slice('--eu-fake='.length), 'base64').toString('utf8')) : {};
const fs = require('node:fs');
const path = require('node:path');
// Réglages d'une vraie installation (thème, image de fond, profil…), complétés par ceux de la ligne de commande.
const fromFile = cfg.settingsFile ? JSON.parse(fs.readFileSync(cfg.settingsFile, 'utf8')) : {};
const settings = { 'onboarding.speakerAsked': true, ...fromFile, ...(cfg.settings || {}) };
// Thèmes du dossier de mods (manifest seul : ni CSS ni script, rien n'est exécuté pendant une capture).
const themeMods = [];
if (cfg.modsDir) {
  for (const dir of fs.readdirSync(cfg.modsDir)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(cfg.modsDir, dir, 'manifest.json'), 'utf8'));
      if (manifest.kind === 'theme') themeMods.push({ manifest, path: path.join(cfg.modsDir, dir), enabled: false, hasScript: false, error: null, updatedAt: 0 });
    } catch {
      // dossier sans manifest lisible : ignoré
    }
  }
}
const noop = () => undefined;
const off = () => noop;

window.eundem = {
  isDesktop: true,
  platform: 'win32',
  appVersion: cfg.appVersion || '0.1.0',
  launch: { screenshotTour: false, serverUrl: cfg.server || 'http://localhost:4747', startedHidden: false },
  // Une capture n'a pas de bureau derrière elle : fenêtre opaque quand on rejoue de vrais réglages.
  canTranslucent: !cfg.settingsFile,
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
    list: async () => themeMods,
    read: async (id) => {
      const mod = themeMods.find((m) => m.manifest.id === id);
      if (!mod) throw new Error(`Mod introuvable : ${id}`);
      return { id, manifest: mod.manifest, css: '', script: null, previewDataUrl: null };
    },
    setEnabled: async () => themeMods,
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
