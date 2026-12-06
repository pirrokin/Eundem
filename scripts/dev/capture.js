// Capture d'écran d'une page web avec Electron (outil de dev pour vérifier visuellement l'interface).
// Usage (depuis la racine du dépôt) :
//   node_modules/electron/dist/electron.exe scripts/dev/capture.js --url=<url> --out=<sortie.png>
//       [--size=1440x900] [--wait=2500] [--storage='{"clé":"valeur"}'] [--before="js à exécuter"] [--scale=1]
// (l'URL passe par --url= : Electron intercepte les arguments positionnels de type file://)
//  --storage : localStorage injecté puis rechargement (ex. profil choisi en version web).
//  --before  : JavaScript exécuté après chargement (ex. "location.hash='#/salon'"), suivi d'une nouvelle attente.
//  --desktop : rendu « appli Windows » : faux window.eundem préchargé (fake-bridge.cjs) ; --storage remplit alors les
//              réglages du pont (préfixe « eundem. » facultatif) et --server=<url> fixe le serveur (défaut localhost:4747).
//              --settings-file=<settings.json> part des réglages d'une vraie installation (%APPDATA%/Eundem/settings.json),
//              --storage ne fait alors que les compléter ; --mods-dir=<dossier> sert les thèmes de ce dossier de mods.
//  Transitions et animations CSS sont neutralisées (la fenêtre cachée ne rend qu'environ 2 images/s et ne fait pas
//  avancer les animations lancées après le chargement : sans cela on capture des états intermédiaires, ex. un menu ou un
//  toast encore à opacité 0) ; --transitions les conserve.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2).filter((a) => !a.startsWith('--inspect'));
const opt = (name, def) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const url = opt('url', '');
const out = opt('out', '');
if (!url || !out) {
  console.error('Usage : electron capture.js --url=<url> --out=<sortie.png> [--size=WxH] [--wait=ms] [--storage=json] [--before=js]');
  process.exit(2);
}
const [w, h] = opt('size', '1440x900').split('x').map(Number);
const wait = Number(opt('wait', '2500'));
const storage = opt('storage', '');
const before = opt('before', '');
const desktop = argv.includes('--desktop');
const keepTransitions = argv.includes('--transitions');
const NO_TRANSITIONS =
  '*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }';
const fakeBridge = desktop
  ? Buffer.from(
      JSON.stringify({
        server: opt('server', 'http://localhost:4747'),
        settingsFile: opt('settings-file', ''),
        modsDir: opt('mods-dir', ''),
        appVersion: require('../../apps/desktop/package.json').version,
        settings: Object.fromEntries(Object.entries(storage ? JSON.parse(storage) : {}).map(([k, v]) => [k.replace(/^eundem\./, ''), v])),
      }),
    ).toString('base64')
  : '';
app.commandLine.appendSwitch('force-device-scale-factor', opt('scale', '1'));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Une capture peut lancer la lecture (--before) : jamais de son sur le PC.
app.commandLine.appendSwitch('mute-audio');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: w,
    height: h,
    useContentSize: true,
    show: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#0b0b10',
    webPreferences: desktop
      ? {
          backgroundThrottling: false,
          preload: path.join(__dirname, 'fake-bridge.cjs'),
          contextIsolation: false,
          sandbox: false,
          additionalArguments: [`--eu-fake=${fakeBridge}`],
        }
      : { backgroundThrottling: false },
  });
  win.webContents.on('console-message', (e) => {
    const level = String(e.level ?? '');
    if (level === 'error' || level === 'warning' || level === '2' || level === '3') console.error(`[page] ${e.message}`);
  });
  try {
    await win.loadURL(url);
    if (storage && !desktop) {
      const entries = JSON.parse(storage);
      await win.webContents.executeJavaScript(
        `(() => { const e = ${JSON.stringify(entries)}; for (const [k, v] of Object.entries(e)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); })()`,
      );
      await win.loadURL(url);
    }
    if (!keepTransitions) await win.webContents.insertCSS(NO_TRANSITIONS);
    await sleep(wait);
    if (before) {
      await win.webContents.executeJavaScript(before);
      await sleep(wait);
    }
    const img = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, img.toPNG());
    console.log(`Capture écrite : ${path.resolve(out)} (${img.getSize().width}x${img.getSize().height})`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
});
