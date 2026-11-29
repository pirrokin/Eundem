/**
 * Mises à jour par electron-updater, fournisseur « generic » pointé à l'exécution sur <serveur>/updates/
 * (latest.yml + installeur publiés par deploy.sh). Pas de téléchargement automatique : l'interface propose,
 * puis download() et quitAndInstall(). Inactif hors de l'appli installée (app.isPackaged).
 *
 * L'installeur n'est pas signé (pas de certificat de signature de code, donc pas de `publisherName`) : electron-updater
 * ne vérifie que la somme sha512 annoncée par le même latest.yml, ce qui ne prouve rien sur sa provenance. Or le
 * renderer exécute aussi les scripts des mods. Il ne doit donc jamais pouvoir faire installer un exécutable seul :
 *  - flux limité au réseau local et à Tailscale, chemin en « …/updates/ » ;
 *  - téléchargement puis installation confirmés par une boîte de dialogue native (hors de portée du renderer) qui
 *    montre la version et le serveur d'origine ; la mise à jour retenue ne peut plus changer une fois montrée ;
 *  - jamais d'installation implicite à la fermeture (autoInstallOnAppQuit = false).
 */
import { app, type BrowserWindow } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { isIP } from 'node:net';
import type { UpdateStatus } from '../shared/bridge';
import { ask } from './dialogs';
import { createLogger, errorMessage } from './log';

const log = createLogger('mises à jour');

/** Suffixes de noms qui restent sur le réseau local (dnsmasq du homelab, mDNS, noms réservés à l'usage privé). */
const PRIVATE_SUFFIXES = ['.lab', '.local', '.lan', '.home', '.internal', '.home.arpa', '.localhost'];

function isPrivateIpv4(host: string): boolean {
  const [a = -1, b = -1] = host.split('.').map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    // 100.64.0.0/10 : adresses Tailscale (CGNAT).
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Hôte du réseau local, de Tailscale (100.64.0.0/10, fd7a:…) ou de la machine elle-même. */
export function isPrivateUpdateHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  const family = isIP(host);
  if (family === 4) return isPrivateIpv4(host);
  // ::1, ou adresse unique locale fc00::/7 (Tailscale : fd7a:115c:a1e0::/48).
  if (family === 6) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host);
  // « localhost », ou nom sans point (« fable », « eundem ») résolu par le DNS local.
  if (host === 'localhost' || !host.includes('.')) return true;
  return PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export type FeedCheck = { ok: true; url: string } | { ok: false; error: string };

/** « http://192.168.1.67:4747/updates » → « http://192.168.1.67:4747/updates/ », seulement sur le réseau local. */
export function checkFeedUrl(raw: unknown): FeedCheck {
  const invalid: FeedCheck = { ok: false, error: 'Adresse de mise à jour invalide.' };
  if (typeof raw !== 'string' || raw.length > 2048) return invalid;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return invalid;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return invalid;
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  if (!url.pathname.endsWith('/updates/')) {
    return { ok: false, error: 'Adresse de mise à jour invalide : elle doit se terminer par « /updates/ ».' };
  }
  if (!isPrivateUpdateHost(url.hostname)) {
    return {
      ok: false,
      error: `Mises à jour refusées depuis « ${url.host} » : seul un serveur du réseau local ou de Tailscale est accepté.`,
    };
  }
  url.search = '';
  url.hash = '';
  return { ok: true, url: url.toString() };
}

/** Adresse normalisée du flux, ou null si elle est invalide ou hors du réseau local. */
export function normalizeFeedUrl(raw: unknown): string | null {
  const checked = checkFeedUrl(raw);
  return checked.ok ? checked.url : null;
}

/** Résume les erreurs d'electron-updater (souvent une pile entière avec les en-têtes HTTP) pour l'interface. */
export function describeUpdateError(err: unknown): string {
  const raw = errorMessage(err);
  if (/\b404\b/.test(raw) && /latest\.yml/i.test(raw)) return 'aucune version publiée sur ce serveur (latest.yml introuvable)';
  if (/ERR_CONNECTION_REFUSED|ECONNREFUSED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|ERR_INTERNET_DISCONNECTED|ERR_ADDRESS_UNREACHABLE|ETIMEDOUT|ERR_CONNECTION_TIMED_OUT|ERR_NETWORK_CHANGED/i.test(raw)) {
    return 'serveur de mises à jour injoignable';
  }
  if (/sha512 checksum mismatch/i.test(raw)) return 'fichier téléchargé corrompu (somme de contrôle invalide)';
  const first = raw.split(/\r?\n/)[0]?.trim() ?? '';
  return first.length > 200 ? `${first.slice(0, 199)}…` : first || 'erreur inconnue';
}

const sameStatus = (a: UpdateStatus, b: UpdateStatus): boolean =>
  a.state === b.state && a.version === b.version && a.percent === b.percent && a.error === b.error;

/** « http://192.168.1.67:4747/updates/ » → « 192.168.1.67:4747 » (affiché dans les confirmations). */
const feedHost = (feedUrl: string): string => new URL(feedUrl).host;

export interface UpdaterOptions {
  onStatus(status: UpdateStatus): void;
  /** Fenêtre principale : parent des confirmations quand elle est affichée. */
  getWindow(): BrowserWindow | null;
  /** Ce PC joue le Salon : l'installation coupera la musique pour tout le monde. */
  isSpeakerActive(): boolean;
  /** Juste avant quitAndInstall : la fenêtre ne doit plus se cacher dans la zone de notification. */
  prepareQuit(): void;
  /** L'installation n'a pas pu démarrer : l'appli reste ouverte (annule prepareQuit). */
  cancelQuit(): void;
}

/** Une version proposée par un flux précis : ce qui est montré à l'utilisateur, puis téléchargé et installé. */
interface Offer {
  version: string;
  feedUrl: string;
}

export class UpdaterController {
  private status: UpdateStatus = { state: 'idle' };
  private wired = false;
  private checking: Promise<UpdateStatus> | null = null;
  /** Confirmation puis téléchargement en cours. */
  private downloading: Promise<void> | null = null;
  /** Confirmation d'installation affichée, ou installation lancée. */
  private installing = false;
  private feedUrl: string | null = null;
  /** Mise à jour trouvée par la dernière vérification (ce que download() propose de télécharger). */
  private offer: Offer | null = null;
  /** Mise à jour téléchargée, prête à installer. */
  private ready: Offer | null = null;
  /** Étape en cours : sert à formuler l'erreur pareil, qu'elle vienne de l'événement ou de la promesse. */
  private phase: 'check' | 'download' | 'install' | null = null;

  constructor(private readonly opts: UpdaterOptions) {}

  get enabled(): boolean {
    return app.isPackaged;
  }

  get current(): UpdateStatus {
    return this.status;
  }

  private set(status: UpdateStatus): UpdateStatus {
    // Les événements d'electron-updater et le résultat de checkForUpdates() annoncent souvent le même état.
    if (sameStatus(status, this.status)) return this.status;
    this.status = status;
    this.opts.onStatus(status);
    return status;
  }

  private errorStatus(err: unknown): UpdateStatus {
    const prefix =
      this.phase === 'check'
        ? 'Impossible de vérifier les mises à jour'
        : this.phase === 'download'
          ? 'Téléchargement de la mise à jour impossible'
          : this.phase === 'install'
            ? 'Installation de la mise à jour impossible'
            : 'Mise à jour impossible';
    const status: UpdateStatus = { state: 'error', error: `${prefix} : ${describeUpdateError(err)}` };
    if (this.status.version) status.version = this.status.version;
    return status;
  }

  private wire(): void {
    if (this.wired) return;
    this.wired = true;
    autoUpdater.autoDownload = false;
    // Jamais d'installation implicite à la fermeture : seulement après la confirmation native de quitAndInstall().
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    // L'installeur NSIS est complet (pas d'installeur web à compléter par un second téléchargement).
    autoUpdater.disableWebInstaller = true;
    autoUpdater.logger = {
      info: (message?: unknown) => log.info(String(message)),
      warn: (message?: unknown) => log.warn(String(message)),
      error: (message?: unknown) => log.error(String(message)),
      debug: () => undefined,
    };
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }));
    autoUpdater.on('update-available', (info: UpdateInfo) => this.set({ state: 'available', version: info.version }));
    autoUpdater.on('update-not-available', (info: UpdateInfo) => this.set({ state: 'not-available', version: info.version }));
    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      const status: UpdateStatus = { state: 'downloading', percent: Math.round(progress.percent * 10) / 10 };
      if (this.status.version) status.version = this.status.version;
      this.set(status);
    });
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => this.set({ state: 'downloaded', version: info.version }));
    autoUpdater.on('error', (err: Error) => this.set(this.errorStatus(err)));
  }

  check(rawFeedUrl: unknown): Promise<UpdateStatus> {
    if (!this.enabled) return Promise.resolve({ state: 'not-available' });
    const feed = checkFeedUrl(rawFeedUrl);
    if (!feed.ok) return Promise.resolve(this.set({ state: 'error', error: feed.error }));
    // Pendant une confirmation, un téléchargement ou une installation, la mise à jour retenue ne doit plus changer.
    if (this.downloading || this.installing || this.status.state === 'downloading' || this.status.state === 'downloaded') {
      return Promise.resolve(this.status);
    }
    if (this.checking) return this.checking;
    this.wire();
    this.checking = (async (): Promise<UpdateStatus> => {
      this.phase = 'check';
      this.offer = null;
      try {
        if (feed.url !== this.feedUrl) {
          autoUpdater.setFeedURL({ provider: 'generic', url: feed.url });
          this.feedUrl = feed.url;
        }
        const result = await autoUpdater.checkForUpdates();
        if (!result) return this.set({ state: 'not-available' });
        const { version } = result.updateInfo;
        if (!result.isUpdateAvailable) return this.set({ state: 'not-available', version });
        this.offer = { version, feedUrl: feed.url };
        return this.set({ state: 'available', version });
      } catch (err) {
        return this.set(this.errorStatus(err));
      } finally {
        this.checking = null;
        this.phase = null;
      }
    })();
    return this.checking;
  }

  /** Télécharge la mise à jour trouvée, après confirmation native. Refusée : rien ne change (état « available »). */
  download(): Promise<void> {
    if (!this.enabled) return Promise.reject(new Error('Les mises à jour ne concernent que l’appli installée.'));
    if (this.status.state === 'downloaded') return Promise.resolve();
    if (this.downloading) return this.downloading;
    this.downloading = this.confirmAndDownload().finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }

  private async confirmAndDownload(): Promise<void> {
    if (this.checking) await this.checking;
    const offer = this.offer;
    if (!offer || (this.status.state !== 'available' && this.status.state !== 'error')) {
      throw new Error('Aucune mise à jour à télécharger : vérifie d’abord s’il y en a une.');
    }
    const choice = await ask(this.opts.getWindow(), {
      type: 'question',
      title: 'Mise à jour d’Eundem',
      message: `Télécharger Eundem ${offer.version} ?`,
      detail:
        `Depuis le serveur ${feedHost(offer.feedUrl)} (version installée : ${app.getVersion()}).\n\n` +
        'N’accepte que si tu viens de demander cette mise à jour et que tu reconnais l’adresse de ton serveur Eundem.',
      buttons: ['Télécharger', 'Annuler'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice !== 0) {
      log.info(`téléchargement de la version ${offer.version} refusé`);
      return;
    }
    // check() est bloqué depuis l'appel à download() : electron-updater télécharge bien la version montrée.
    this.set({ state: 'downloading', percent: 0, version: offer.version });
    this.phase = 'download';
    try {
      await autoUpdater.downloadUpdate();
      this.ready = offer;
    } catch (err) {
      const status = this.set(this.errorStatus(err));
      throw new Error(status.error ?? 'Téléchargement de la mise à jour impossible.');
    } finally {
      this.phase = null;
    }
  }

  /** Installe la mise à jour téléchargée (silencieusement, puis relance) après confirmation native. */
  quitAndInstall(): void {
    const ready = this.ready;
    if (!this.enabled || this.status.state !== 'downloaded' || !ready || this.installing) return;
    this.installing = true;
    void this.confirmInstall(ready)
      .then((confirmed) => {
        if (!confirmed) return;
        this.phase = 'install';
        // L'arrêt ferme les fenêtres : « fermer = réduire » ne doit plus les cacher.
        this.opts.prepareQuit();
        autoUpdater.quitAndInstall(true, true);
        // Échec immédiat (installeur introuvable…) : electron-updater a émis « error » et ne quittera pas.
        if (this.status.state === 'error') this.opts.cancelQuit();
      })
      .catch((err: unknown) => {
        log.error('installation de la mise à jour impossible', err);
        this.opts.cancelQuit();
        this.set(this.errorStatus(err));
      })
      .finally(() => {
        this.installing = false;
        this.phase = null;
      });
  }

  private async confirmInstall(ready: Offer): Promise<boolean> {
    const salon = this.opts.isSpeakerActive()
      ? '\n\nCe PC joue le Salon : la musique s’arrêtera pour tout le monde pendant l’installation.'
      : '';
    const choice = await ask(this.opts.getWindow(), {
      type: 'question',
      title: 'Mise à jour d’Eundem',
      message: `Installer Eundem ${ready.version} et redémarrer ?`,
      detail: `Eundem va se fermer, installer la version ${ready.version} (téléchargée depuis ${feedHost(ready.feedUrl)}) puis se rouvrir.${salon}`,
      buttons: ['Installer et redémarrer', 'Plus tard'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice !== 0) log.info(`installation de la version ${ready.version} remise à plus tard`);
    return choice === 0;
  }
}
