/**
 * Pilote d'une enceinte Chromecast (ex. JBL Link Music) côté serveur.
 * Réconcilie l'état désiré du Salon avec l'appareil : LAUNCH du Default Media Receiver, LOAD (métadonnées
 * MusicTrackMediaMetadata), PLAY / PAUSE / SEEK, volume ; remonte statut, fin (IDLE + FINISHED), erreurs,
 * « occupée » (autre appli) ; reconnexion avec backoff, hors ligne après 3 échecs consécutifs.
 *
 * Politesse : on ne lance jamais notre appli sur l'enceinte tant que le Salon est en pause, et on ne reprend pas
 * la main sur une appli tierce qui nous a remplacés tant que personne n'a relancé la lecture.
 *
 * Sessions média : chaque LOAD crée une nouvelle session (mediaSessionId croissant). Pendant un LOAD, seule SA
 * réponse fait foi : les statuts encore en vol de l'ancienne session (réponse à un SEEK, à un sondage, diffusion
 * « INTERRUPTED », réponse à un LOAD remplacé) ne doivent jamais être pris pour le nouveau morceau. Si notre session
 * n'apparaît plus ou qu'une commande est refusée (INVALID_REQUEST…), on redemande l'état complet (GET_STATUS sans
 * mediaSessionId) et on se recale dessus.
 */
import type { OutputDevice, PlaybackStatus, Track } from '@eundem/shared';
import { coverPath } from '@eundem/shared';
import type { Logger } from '../../context.js';
import type { DesiredOutputState, DriverState, KnownCastDevice, OutputSignal } from '../types.js';
import {
  BACKDROP_APP,
  CastChannel,
  CastRequestError,
  DEFAULT_MEDIA_RECEIVER,
  NS,
  RECEIVER_ID,
  type CastIncoming,
} from './channel.js';

export interface CastTiming {
  connectTimeoutMs: number;
  heartbeatMs: number;
  deadAfterMs: number;
  requestTimeoutMs: number;
  /** Délais successifs entre deux tentatives de reconnexion. */
  backoffMs: number[];
  /** Nombre d'échecs consécutifs avant de déclarer l'enceinte hors ligne. */
  offlineAfterFailures: number;
  /** Interrogation du statut média pendant la lecture (position). */
  pollMs: number;
  /** Délai avant de fermer la connexion d'une enceinte libérée (le PAUSE doit partir). */
  releaseCloseMs: number;
  /** Après une commande de notre part, délai pendant lequel un changement d'état n'est pas attribué à l'enceinte. */
  externalGraceMs: number;
  /** Après un SET_VOLUME, délai pendant lequel le volume remonté n'est pas adopté. */
  volumeEchoMs: number;
  launchTimeoutMs: number;
  /** Écart minimal entre deux demandes d'état complet (resynchronisation). */
  resyncMinIntervalMs: number;
}

export const DEFAULT_CAST_TIMING: CastTiming = {
  connectTimeoutMs: 5000,
  heartbeatMs: 5000,
  deadAfterMs: 15000,
  requestTimeoutMs: 8000,
  backoffMs: [1000, 2000, 5000, 10000, 30000],
  offlineAfterFailures: 3,
  pollMs: 5000,
  releaseCloseMs: 3000,
  externalGraceMs: 1500,
  volumeEchoMs: 1500,
  launchTimeoutMs: 20000,
  resyncMinIntervalMs: 1000,
};

export interface CastDriverOptions {
  device: KnownCastDevice;
  /** URL publique du serveur (flux et pochettes absolus pour l'enceinte). */
  publicUrl(): string;
  log: Logger;
  signal(s: OutputSignal): void;
  /** Appareil modifié (en ligne, volume…) : rediffuser la liste des sorties. */
  onDeviceChange(): void;
  timing?: Partial<CastTiming>;
}

/** Type MIME annoncé à l'enceinte selon le codec de la piste. */
export function mimeForCodec(codec: string | null | undefined): string {
  const c = (codec ?? '').toLowerCase();
  if (c.includes('flac')) return 'audio/flac';
  if (c.includes('opus') || c.includes('vorbis') || c.includes('ogg')) return 'audio/ogg';
  if (c.includes('aac') || c.includes('alac') || c.includes('mp4') || c.includes('m4a')) return 'audio/mp4';
  if (c.includes('wav') || c.includes('pcm')) return 'audio/wav';
  if (c.includes('aif')) return 'audio/aiff';
  if (c.includes('wma')) return 'audio/x-ms-wma';
  return 'audio/mpeg';
}

/** Charge utile LOAD du Default Media Receiver (MusicTrackMediaMetadata = metadataType 3). */
export function buildLoadMedia(track: Track, relativeUrl: string, publicUrl: string): Record<string, unknown> {
  const base = `${publicUrl.replace(/\/+$/, '')}/`;
  const url = new URL(relativeUrl, base).toString();
  const metadata: Record<string, unknown> = {
    metadataType: 3,
    title: track.title,
    artist: track.artist,
    albumName: track.album,
    albumArtist: track.albumArtist,
    images: track.coverId
      ? [{ url: new URL(coverPath(track.coverId, 600), base).toString(), width: 600, height: 600 }]
      : [],
  };
  if (track.trackNo) metadata.trackNumber = track.trackNo;
  if (track.discNo) metadata.discNumber = track.discNo;
  if (track.year) metadata.releaseDate = String(track.year);
  const media: Record<string, unknown> = {
    contentId: url,
    contentUrl: url,
    contentType: mimeForCodec(track.codec),
    streamType: 'BUFFERED',
    metadata,
  };
  if (track.durationMs > 0) media.duration = track.durationMs / 1000;
  return media;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

type MediaStatus = Record<string, unknown>;

function msidOf(s: MediaStatus): number | null {
  return num(s.mediaSessionId);
}

/** Session la plus récente d'une liste de statuts (les identifiants de session média croissent à chaque LOAD). */
function newestSession(list: MediaStatus[]): MediaStatus | undefined {
  let best: MediaStatus | undefined;
  let bestId = -1;
  for (const s of list) {
    const id = msidOf(s);
    if (id !== null && id > bestId) {
      best = s;
      bestId = id;
    }
  }
  return best;
}

/** contentId du média (absent des statuts abrégés : seuls la réponse au LOAD et GET_STATUS le donnent à coup sûr). */
function contentIdOf(s: MediaStatus): string | null {
  const media = s.media;
  if (!media || typeof media !== 'object') return null;
  const id = (media as Record<string, unknown>).contentId;
  return typeof id === 'string' ? id : null;
}

function isPlayingState(playerState: unknown): boolean {
  return playerState === 'PLAYING' || playerState === 'BUFFERING';
}

interface ReceiverApp {
  appId: string;
  displayName: string;
  sessionId: string;
  transportId: string;
}

function parseApps(status: Record<string, unknown>): ReceiverApp[] {
  const list = Array.isArray(status.applications) ? status.applications : [];
  const apps: ReceiverApp[] = [];
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const r = a as Record<string, unknown>;
    if (r.isIdleScreen === true || r.appId === BACKDROP_APP) continue;
    apps.push({
      appId: String(r.appId ?? ''),
      displayName: String(r.displayName ?? r.appId ?? 'une autre appli'),
      sessionId: String(r.sessionId ?? ''),
      transportId: String(r.transportId ?? ''),
    });
  }
  return apps;
}

export class CastDriver {
  readonly id: string;
  private known: KnownCastDevice;
  private readonly opts: CastDriverOptions;
  private readonly timing: CastTiming;

  private active = false;
  private disposed = false;
  private channel: CastChannel | null = null;
  private connecting = false;
  private failures = 0;
  private online = false;
  private signaled: DriverState | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private releaseTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private launchTimer: NodeJS.Timeout | null = null;
  private resyncTimer: NodeJS.Timeout | null = null;

  // Récepteur
  private app: { sessionId: string; transportId: string } | null = null;
  private transportAttached = false;
  private otherApp: string | null = null;
  private launching = false;
  private busyLatched = false;
  private deviceVolume: { level: number; muted: boolean } | null = null;
  private lastVolumeCommandAt = 0;

  // Média
  private mediaSessionId: number | null = null;
  private loadedEntryId: string | null = null;
  /** URL absolue (contentId) du média chargé : sert à reconnaître notre média lors d'une resynchronisation. */
  private loadedUrl: string | null = null;
  private loadingEntryId: string | null = null;
  private loadingUrl: string | null = null;
  private failedEntry: { entryId: string; seq: number } | null = null;
  private appliedSeekSeq = -1;
  private appliedPlaying = false;
  private mediaSeq = 0;
  private lastCommandAt = 0;
  private lastCommandRid = 0;
  private loadRid = 0;
  private pendingCommands = 0;
  /** Libérée pendant un LOAD en vol : l'enceinte va démarrer ce morceau, à mettre en pause dès la réponse. */
  private pauseWhenLoaded = false;
  /** requestId du GET_STATUS de resynchronisation en cours (0 = aucun). */
  private resyncRid = 0;
  private lastResyncAt = 0;
  /** Une commande refusée n'est rejouée qu'une fois par état désiré (pas de boucle si l'enceinte refuse toujours). */
  private retriedForSeq = -1;
  private lastDesiredVolume: number | null = null;
  /** Position figée annoncée (« chargement ») au début d'un LAUNCH : le LOAD qui suit démarre exactement là. */
  private pendingStart: { entryId: string; seekSeq: number; positionMs: number } | null = null;
  /** Session Default Media Receiver trouvée sur l'enceinte, en cours d'examen (laissée par Eundem ?). */
  private adoptCandidate: string | null = null;
  private readonly adoptRejected = new Set<string>();
  private lastDesiredMuted: boolean | null = null;
  private desired: DesiredOutputState | null = null;
  private lastMedia: { state: PlaybackStatus; positionMs: number; durationMs: number } | null = null;

  constructor(opts: CastDriverOptions) {
    this.opts = opts;
    this.known = { ...opts.device };
    this.id = `cast:${opts.device.uuid}`;
    this.timing = { ...DEFAULT_CAST_TIMING, ...(opts.timing ?? {}) };
  }

  /* ------------------------------------------------------------ Interface */

  device(): OutputDevice {
    return {
      id: this.id,
      kind: 'cast',
      name: this.known.name,
      online: this.online,
      host: this.known.host,
      model: this.known.model,
      platform: null,
      owner: null,
      supportsVolume: true,
      volume: this.deviceVolume?.level ?? null,
      lastSeenAt: this.known.lastSeenAt,
    };
  }

  get info(): KnownCastDevice {
    return { ...this.known };
  }

  /** Connexion CASTV2 ouverte (l'adresse actuelle répond réellement). */
  get connected(): boolean {
    return this.channel?.isOpen === true;
  }

  state(): DriverState {
    if (this.failures >= this.timing.offlineAfterFailures) return 'offline';
    if (!this.channel?.isOpen) return 'connecting';
    if (this.app || this.launching) return 'ready';
    if (this.otherApp && (this.busyLatched || !this.desired?.playing)) return 'busy';
    return 'ready';
  }

  activate(desired: DesiredOutputState): void {
    if (this.disposed) return;
    this.active = true;
    this.signaled = null;
    this.busyLatched = false;
    this.pauseWhenLoaded = false;
    this.desired = desired;
    this.lastDesiredVolume = desired.volume;
    this.lastDesiredMuted = desired.muted;
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
    if (this.channel?.isOpen) {
      this.emitState();
      this.signalVolume();
      this.reconcile();
    } else {
      this.failures = 0;
      this.connect();
      this.emitState();
    }
  }

  apply(desired: DesiredOutputState): void {
    this.desired = desired;
    if (this.busyLatched && !desired.playing) this.busyLatched = false;
    if (!this.active) return;
    this.emitState();
    this.reconcile();
  }

  /**
   * N'est plus la sortie active : pause, puis fermeture de la connexion. Si un LOAD est en vol, l'enceinte va
   * démarrer ce morceau : la connexion reste ouverte jusqu'à sa réponse pour le mettre en pause (sinon, au-delà du
   * délai de lancement, notre appli est arrêtée).
   */
  release(): void {
    this.active = false;
    this.signaled = null;
    this.clearReconnect();
    this.stopPoll();
    let waitForDevice = this.launching;
    if (this.channel?.isOpen && this.app) {
      if (this.loadingEntryId !== null) {
        this.pauseWhenLoaded = true;
        waitForDevice = true;
      } else if (this.mediaSessionId !== null && this.appliedPlaying) {
        this.mediaCommand('PAUSE');
        this.appliedPlaying = false;
      }
    }
    this.failures = 0;
    this.scheduleReleaseClose(waitForDevice ? this.timing.launchTimeoutMs : this.timing.releaseCloseMs);
  }

  dispose(): void {
    // Arrêt du serveur ou enceinte oubliée pendant un LOAD : l'appli est arrêtée pour que l'enceinte ne joue pas seule.
    this.silenceLeftovers();
    this.disposed = true;
    this.active = false;
    this.clearReconnect();
    this.stopPoll();
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    if (this.launchTimer) clearTimeout(this.launchTimer);
    this.releaseTimer = null;
    this.launchTimer = null;
    this.closeChannel();
  }

  /** Nouvelles coordonnées (redécouverte, renommage). */
  updateDevice(next: KnownCastDevice): void {
    const moved = next.host !== this.known.host || next.port !== this.known.port;
    this.known = { ...next };
    if (!moved) return;
    // Autre adresse : tout ce qu'on savait de l'appareil (appli, session média) est à revalider.
    if (this.channel) this.closeChannel();
    this.clearReconnect();
    this.app = null;
    this.transportAttached = false;
    this.otherApp = null;
    this.launching = false;
    this.busyLatched = false;
    this.adoptCandidate = null;
    this.adoptRejected.clear();
    this.pauseWhenLoaded = false;
    this.clearMedia();
    this.failures = 0;
    if (this.active && !this.disposed) {
      this.connect();
      this.emitState();
    }
  }

  /** Résultat d'une sonde de joignabilité (quand l'enceinte n'est pas connectée). */
  setReachable(reachable: boolean): void {
    if (this.channel?.isOpen) return;
    this.setOnline(reachable);
  }

  /* ------------------------------------------------------------ Connexion */

  private connect(): void {
    if (this.disposed || this.connecting || this.channel?.isOpen) return;
    this.connecting = true;
    const ch = new CastChannel({
      host: this.known.host,
      port: this.known.port,
      connectTimeoutMs: this.timing.connectTimeoutMs,
      heartbeatMs: this.timing.heartbeatMs,
      deadAfterMs: this.timing.deadAfterMs,
      requestTimeoutMs: this.timing.requestTimeoutMs,
    });
    this.channel = ch;
    this.transportAttached = false;
    ch.on('message', (m: CastIncoming) => this.onMessage(ch, m));
    ch.on('close', (err: Error | null) => this.onChannelClose(ch, err));
    ch.connect().then(
      () => {
        if (this.channel !== ch) return;
        this.connecting = false;
        this.failures = 0;
        this.setOnline(true);
        this.emitState();
        ch.request(NS.receiver, { type: 'GET_STATUS' }).catch(() => undefined);
      },
      () => undefined, // l'événement 'close' gère l'échec
    );
  }

  private onChannelClose(ch: CastChannel, err: Error | null): void {
    if (this.channel !== ch) return;
    this.channel = null;
    this.connecting = false;
    this.transportAttached = false;
    this.launching = false;
    this.loadingEntryId = null;
    this.loadingUrl = null;
    this.pendingCommands = 0;
    this.stopPoll();
    this.clearResync();
    if (!this.active || this.disposed) return;
    this.failures++;
    if (this.failures >= this.timing.offlineAfterFailures) this.setOnline(false);
    this.opts.log.debug(
      { output: this.id, failures: this.failures, err: err?.message },
      'Cast : connexion perdue, nouvelle tentative',
    );
    this.emitState();
    const delays = this.timing.backoffMs;
    const delay = delays[Math.min(this.failures - 1, delays.length - 1)] ?? 5000;
    this.clearReconnect();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.active && !this.disposed) this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private closeChannel(): void {
    const ch = this.channel;
    this.channel = null;
    this.connecting = false;
    this.transportAttached = false;
    this.launching = false;
    this.loadingEntryId = null;
    this.loadingUrl = null;
    this.pendingCommands = 0;
    this.stopPoll();
    this.clearResync();
    ch?.close();
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private scheduleReleaseClose(delayMs: number): void {
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      if (this.active) return;
      this.silenceLeftovers();
      this.closeChannel();
    }, delayMs);
    this.releaseTimer.unref?.();
  }

  /** LOAD resté en vol (ou en attente de sa pause) au moment de lâcher l'enceinte : on arrête notre appli de réception. */
  private silenceLeftovers(): void {
    const ch = this.channel;
    const app = this.app;
    if ((this.pauseWhenLoaded || this.loadingEntryId !== null) && ch?.isOpen && app) {
      ch.send(NS.receiver, { type: 'STOP', requestId: ch.allocateRequestId(), sessionId: app.sessionId });
    }
    this.pauseWhenLoaded = false;
  }

  private setOnline(online: boolean): void {
    if (online) this.known.lastSeenAt = Date.now();
    if (online === this.online) return;
    this.online = online;
    this.opts.onDeviceChange();
  }

  private emitState(): void {
    if (!this.active) return;
    const state = this.state();
    if (state === this.signaled) return;
    this.signaled = state;
    this.opts.signal({ type: 'state', outputId: this.id, state });
  }

  private absoluteUrl(relative: string): string | null {
    try {
      return new URL(relative, `${this.opts.publicUrl().replace(/\/+$/, '')}/`).toString();
    } catch {
      return null;
    }
  }

  /* -------------------------------------------------------------- Messages */

  private onMessage(ch: CastChannel, m: CastIncoming): void {
    try {
      this.handleMessage(ch, m);
    } catch (err) {
      this.opts.log.error({ err, output: this.id }, "Cast : erreur de traitement d'un message");
    }
  }

  private handleMessage(ch: CastChannel, m: CastIncoming): void {
    if (ch !== this.channel || !m.data) return;
    const d = m.data;
    const type = String(d.type ?? '');
    const requestId = typeof d.requestId === 'number' ? d.requestId : 0;
    if (m.namespace === NS.receiver) {
      if (type === 'RECEIVER_STATUS' && d.status && typeof d.status === 'object') {
        this.onReceiverStatus(d.status as Record<string, unknown>);
      } else if (type === 'LAUNCH_ERROR') {
        this.launching = false;
        this.reportError("L'enceinte n'a pas pu lancer la lecture.");
        this.emitState();
      }
      return;
    }
    if (m.namespace === NS.media) {
      if (!this.app || m.sourceId !== this.app.transportId) return;
      if (type === 'MEDIA_STATUS') this.onMediaStatus(Array.isArray(d.status) ? d.status : [], requestId);
      return;
    }
    if (m.namespace === NS.connection && type === 'CLOSE' && this.app && m.sourceId === this.app.transportId) {
      // L'appli de réception a fermé notre connexion virtuelle : elle s'est arrêtée.
      this.detachApp();
      ch.request(NS.receiver, { type: 'GET_STATUS' }).catch(() => undefined);
    }
  }

  private onReceiverStatus(status: Record<string, unknown>): void {
    const vol = status.volume as Record<string, unknown> | undefined;
    const level = num(vol?.level);
    if (vol && level !== null) {
      const next = { level: Math.min(1, Math.max(0, level)), muted: vol.muted === true };
      const prev = this.deviceVolume;
      this.deviceVolume = next;
      if (!prev || Math.abs(prev.level - next.level) > 0.001 || prev.muted !== next.muted) {
        this.opts.onDeviceChange();
        if (Date.now() - this.lastVolumeCommandAt > this.timing.volumeEchoMs) this.signalVolume();
      }
    }

    const apps = parseApps(status);
    const ours = this.app ? apps.find((a) => a.sessionId === this.app!.sessionId) : undefined;
    if (this.launching) {
      const dmr = apps.find((a) => a.appId === DEFAULT_MEDIA_RECEIVER && a.transportId);
      if (dmr) {
        this.launching = false;
        if (this.launchTimer) clearTimeout(this.launchTimer);
        this.launchTimer = null;
        if (!this.active) {
          // Libérée pendant le lancement : plus personne n'attend cette appli, on la referme.
          const ch = this.channel;
          if (ch?.isOpen) ch.send(NS.receiver, { type: 'STOP', requestId: ch.allocateRequestId(), sessionId: dmr.sessionId });
          this.scheduleReleaseClose(this.timing.releaseCloseMs);
          return;
        }
        this.app = { sessionId: dmr.sessionId, transportId: dmr.transportId };
        this.otherApp = null;
        this.busyLatched = false;
        this.attachTransport();
      }
    } else if (this.app && !ours) {
      // Notre appli a disparu : remplacée par une autre (enceinte « occupée ») ou arrêtée depuis l'enceinte.
      const hadMedia = (this.loadedEntryId !== null || this.loadingEntryId !== null) && this.appliedPlaying;
      this.detachApp();
      const other = apps[0];
      if (other) {
        this.otherApp = other.displayName;
        this.busyLatched = true;
      } else {
        this.otherApp = null;
        if (this.active && hadMedia) this.opts.signal({ type: 'remote', outputId: this.id, action: 'pause' });
      }
    } else if (this.app && ours) {
      if (!this.transportAttached) this.attachTransport();
    } else {
      // Pas d'appli à nous : une session Default Media Receiver laissée par Eundem (avant un redémarrage) ?
      const dmr = apps.find((a) => a.appId === DEFAULT_MEDIA_RECEIVER && a.transportId && !this.adoptRejected.has(a.sessionId));
      if (dmr && this.adoptCandidate !== dmr.sessionId) this.probeAdoption(dmr);
      this.otherApp = apps.find((a) => a !== dmr)?.displayName ?? null;
    }
    this.emitState();
    this.reconcile();
  }

  private probeAdoption(app: ReceiverApp): void {
    const ch = this.channel;
    if (!ch) return;
    this.adoptCandidate = app.sessionId;
    ch.connectTo(app.transportId);
    ch.request(NS.media, { type: 'GET_STATUS' }, app.transportId)
      .then((m) => {
        if (this.channel !== ch || this.app || this.adoptCandidate !== app.sessionId) return;
        this.adoptCandidate = null;
        const list = Array.isArray(m.data?.status) ? (m.data.status as unknown[]) : [];
        const st = newestSession(list.filter((x): x is MediaStatus => !!x && typeof x === 'object'));
        const contentId = st ? (contentIdOf(st) ?? '') : '';
        const base = `${this.opts.publicUrl().replace(/\/+$/, '')}/`;
        if (!contentId.startsWith(`${base}api/tracks/`)) {
          this.rejectAdoption(app);
          return;
        }
        this.app = { sessionId: app.sessionId, transportId: app.transportId };
        this.transportAttached = true;
        this.otherApp = null;
        const msid = st ? msidOf(st) : null;
        const state = String(st?.playerState ?? 'IDLE');
        if (msid !== null && state !== 'IDLE') {
          const d = this.desired;
          const expected = d?.url ? this.absoluteUrl(d.url) : null;
          const mine = !!d?.entryId && expected === contentId;
          this.mediaSessionId = msid;
          this.loadedEntryId = mine ? d!.entryId : null;
          this.loadedUrl = mine ? contentId : null;
          this.appliedSeekSeq = d?.seekSeq ?? -1;
          this.appliedPlaying = isPlayingState(state);
          this.mediaSeq = d?.seq ?? 0;
        }
        this.opts.log.debug({ output: this.id }, 'Cast : session Eundem existante reprise');
        this.emitState();
        this.reconcile();
      })
      .catch(() => {
        if (this.adoptCandidate === app.sessionId) this.rejectAdoption(app);
      });
  }

  private rejectAdoption(app: ReceiverApp): void {
    this.adoptCandidate = null;
    this.adoptRejected.add(app.sessionId);
    this.channel?.forget(app.transportId);
    if (!this.app) {
      this.otherApp = app.displayName;
      this.emitState();
    }
  }

  private attachTransport(): void {
    const ch = this.channel;
    const app = this.app;
    if (!ch || !app) return;
    ch.connectTo(app.transportId);
    this.transportAttached = true;
    ch.request(NS.media, { type: 'GET_STATUS' }, app.transportId).catch(() => undefined);
  }

  private detachApp(): void {
    if (this.app) this.channel?.forget(this.app.transportId);
    this.app = null;
    this.transportAttached = false;
    this.loadingEntryId = null;
    this.loadingUrl = null;
    this.clearMedia();
    this.clearResync();
  }

  /** Oublie la session média (terminée, arrêtée, remplacée). */
  private clearMedia(): void {
    this.mediaSessionId = null;
    this.loadedEntryId = null;
    this.loadedUrl = null;
    this.appliedPlaying = false;
    this.lastMedia = null;
    this.stopPoll();
  }

  private externalAllowed(requestId: number): boolean {
    return (
      requestId === 0 &&
      this.pendingCommands === 0 &&
      this.loadingEntryId === null &&
      Date.now() - this.lastCommandAt > this.timing.externalGraceMs
    );
  }

  private onMediaStatus(list: unknown[], requestId: number): void {
    const statuses = list.filter((s): s is MediaStatus => !!s && typeof s === 'object');
    const resync = requestId !== 0 && requestId === this.resyncRid;
    let s: MediaStatus | undefined;
    let settle = resync;

    const loadingId = this.loadingEntryId;
    if (loadingId !== null) {
      // LOAD en vol : seule SA réponse fait foi (voir l'en-tête du fichier).
      if (requestId !== this.loadRid) return;
      s = newestSession(statuses);
      const msid = s ? msidOf(s) : null;
      if (!s || msid === null) {
        this.loadFailed(loadingId, this.mediaSeq, "L'enceinte n'a pas pu lire ce morceau.");
        return;
      }
      this.mediaSessionId = msid;
      this.loadedEntryId = loadingId;
      this.loadedUrl = this.loadingUrl;
      this.loadingEntryId = null;
      this.loadingUrl = null;
      if (!this.active) {
        this.afterLoadWhileReleased(s);
        return;
      }
      // Le Salon a pu changer d'avis pendant le chargement (Suivant puis Précédent) : reconcile() rattrape.
      settle = true;
    } else if (this.mediaSessionId !== null) {
      const current = this.mediaSessionId;
      s = statuses.find((x) => msidOf(x) === current);
      if (!s) {
        // Notre session n'apparaît pas : statut périmé d'une session plus ancienne, ou session remplacée.
        const pool = resync ? statuses : statuses.filter((x) => (msidOf(x) ?? -1) > current);
        if (!resync && pool.length === 0 && statuses.length > 0) return;
        const mine = this.loadedUrl ? newestSession(pool.filter((x) => contentIdOf(x) === this.loadedUrl)) : undefined;
        if (mine) {
          this.mediaSessionId = msidOf(mine);
          this.appliedPlaying = isPlayingState(mine.playerState);
          s = mine;
          settle = true;
        } else if (!resync && pool.some((x) => contentIdOf(x) === null)) {
          // Statut abrégé (sans contentId) : on redemande l'état complet avant de conclure.
          this.requestResync();
          return;
        } else {
          this.mediaGone(requestId);
          return;
        }
      } else if (resync) {
        // État complet demandé après un refus : l'enceinte fait foi, reconcile() rejouera ce qui manque.
        this.appliedPlaying = isPlayingState(s.playerState);
      }
    } else {
      // Aucune session connue (appli tout juste rattachée, reconnexion pendant un LOAD…).
      const cand = newestSession(statuses);
      if (!cand) {
        if (resync && this.active) this.reconcile();
        return;
      }
      const content = contentIdOf(cand);
      const ours = this.loadedUrl !== null && content === this.loadedUrl;
      // Une session terminée qui n'est pas (ou plus) la nôtre ne se reprend pas.
      if (!ours && cand.playerState === 'IDLE') {
        if (resync && this.active) this.reconcile();
        return;
      }
      this.mediaSessionId = msidOf(cand);
      if (!ours) {
        const d = this.desired;
        const expected = d?.url ? this.absoluteUrl(d.url) : null;
        if (d?.entryId && expected !== null && content === expected) {
          this.loadedEntryId = d.entryId;
          this.loadedUrl = expected;
          this.mediaSeq = d.seq;
        } else {
          this.loadedEntryId = null;
          this.loadedUrl = null;
        }
      }
      this.appliedPlaying = isPlayingState(cand.playerState);
      s = cand;
      settle = true;
    }

    this.applyMediaStatus(s, requestId);
    if (settle && this.active) this.reconcile();
  }

  /** Statut de NOTRE session média (déjà identifiée). */
  private applyMediaStatus(s: MediaStatus, requestId: number): void {
    const playerState = String(s.playerState ?? '');
    const media = (s.media && typeof s.media === 'object' ? s.media : {}) as Record<string, unknown>;
    const positionMs = Math.max(0, (num(s.currentTime) ?? 0) * 1000);
    const durationMs = Math.max(0, (num(media.duration) ?? 0) * 1000) || (this.desired?.track?.durationMs ?? 0);

    if (playerState === 'IDLE') {
      const reason = String(s.idleReason ?? '');
      if (reason === 'FINISHED') {
        const entryId = this.loadedEntryId;
        this.clearMedia();
        if (entryId && this.active) {
          this.opts.signal({
            type: 'ended',
            outputId: this.id,
            report: { seq: this.mediaSeq, entryId, startedNext: null },
          });
        }
        return;
      }
      if (reason === 'ERROR') {
        const entryId = this.loadedEntryId;
        if (entryId) this.failedEntry = { entryId, seq: this.desired?.seq ?? 0 };
        this.clearMedia();
        this.reportError("L'enceinte n'a pas pu lire ce morceau.");
        return;
      }
      if (reason === 'CANCELLED') {
        const wasPlaying = this.appliedPlaying;
        this.clearMedia();
        if (this.active && wasPlaying && this.externalAllowed(requestId)) {
          this.opts.signal({ type: 'remote', outputId: this.id, action: 'pause' });
        }
        return;
      }
      if (reason === 'INTERRUPTED') {
        // Notre média remplacé alors que nous n'avons rien chargé (autre émetteur) : vérifier l'état complet.
        this.requestResync();
        return;
      }
    }

    const state: PlaybackStatus =
      playerState === 'PLAYING'
        ? 'playing'
        : playerState === 'PAUSED'
          ? 'paused'
          : playerState === 'BUFFERING'
            ? 'buffering'
            : 'loading';

    if (this.active && this.loadedEntryId && this.externalAllowed(requestId)) {
      if (state === 'paused' && this.appliedPlaying) {
        this.appliedPlaying = false;
        this.opts.signal({ type: 'remote', outputId: this.id, action: 'pause' });
      } else if (state === 'playing' && !this.appliedPlaying) {
        this.appliedPlaying = true;
        this.opts.signal({ type: 'remote', outputId: this.id, action: 'play' });
      }
    }

    this.lastMedia = { state, positionMs, durationMs };
    // Pendant qu'une commande est en vol, seule sa réponse fait foi (évite les statuts périmés).
    if (this.pendingCommands === 0 || requestId === this.lastCommandRid) this.report();
    this.updatePoll();
  }

  /** Notre session média a disparu (arrêtée depuis l'enceinte, remplacée par un autre émetteur…). */
  private mediaGone(requestId: number): void {
    const wasPlaying = this.appliedPlaying;
    this.clearMedia();
    if (!this.active) return;
    if (wasPlaying && this.externalAllowed(requestId)) {
      // Geste fait sur l'enceinte : le Salon se met en pause (politesse : on ne relance pas de nous-mêmes).
      this.opts.signal({ type: 'remote', outputId: this.id, action: 'pause' });
    } else {
      // Constaté par une requête à nous (sondage, resynchronisation) : remettre l'enceinte dans l'état désiré.
      this.reconcile();
    }
  }

  /** Réponse au LOAD arrivée après la libération : l'enceinte vient de démarrer le morceau → pause immédiate. */
  private afterLoadWhileReleased(s: MediaStatus): void {
    if (!this.pauseWhenLoaded) return;
    this.pauseWhenLoaded = false;
    if (s.playerState !== 'IDLE' && s.playerState !== 'PAUSED') this.mediaCommand('PAUSE');
    this.appliedPlaying = false;
    this.scheduleReleaseClose(this.timing.releaseCloseMs);
  }

  private loadFailed(entryId: string, seq: number, message: string): void {
    this.loadingEntryId = null;
    this.loadingUrl = null;
    this.loadedEntryId = null;
    this.loadedUrl = null;
    this.failedEntry = { entryId, seq };
    if (!this.active) {
      this.pauseWhenLoaded = false;
      this.scheduleReleaseClose(this.timing.releaseCloseMs);
      return;
    }
    this.reportError(message);
  }

  /** Redemande l'état complet (GET_STATUS sans mediaSessionId) ; au plus une fois par resyncMinIntervalMs. */
  private requestResync(): void {
    if (this.resyncRid !== 0 || this.resyncTimer) return;
    const wait = this.lastResyncAt + this.timing.resyncMinIntervalMs - Date.now();
    if (wait > 0) {
      this.resyncTimer = setTimeout(() => {
        this.resyncTimer = null;
        this.requestResync();
      }, wait);
      this.resyncTimer.unref?.();
      return;
    }
    const ch = this.channel;
    const app = this.app;
    if (!ch?.isOpen || !app || !this.active) return;
    this.lastResyncAt = Date.now();
    const rid = ch.allocateRequestId();
    this.resyncRid = rid;
    ch.request(NS.media, { type: 'GET_STATUS', requestId: rid }, app.transportId)
      .catch(() => undefined)
      .finally(() => {
        if (this.resyncRid === rid) this.resyncRid = 0;
      });
  }

  private clearResync(): void {
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.resyncTimer = null;
    this.resyncRid = 0;
  }

  /* ------------------------------------------------------------- Rapports */

  /** Volume réel de l'enceinte : il fait foi pour le Salon (jamais l'inverse à l'activation). */
  private signalVolume(): void {
    if (!this.active || !this.deviceVolume) return;
    this.opts.signal({
      type: 'volume',
      outputId: this.id,
      volume: this.deviceVolume.level,
      muted: this.deviceVolume.muted,
    });
  }

  private report(): void {
    if (!this.active) return;
    const d = this.desired;
    const entryId = this.loadingEntryId ?? this.loadedEntryId;
    this.opts.signal({
      type: 'status',
      outputId: this.id,
      report: {
        seq: d?.seq ?? 0,
        entryId,
        state: this.loadingEntryId ? 'loading' : entryId ? (this.lastMedia?.state ?? 'loading') : 'idle',
        positionMs: Math.round(this.lastMedia?.positionMs ?? 0),
        durationMs: Math.round(this.lastMedia?.durationMs ?? 0),
        volume: this.deviceVolume?.level ?? d?.volume ?? 1,
        muted: this.deviceVolume?.muted ?? d?.muted ?? false,
        error: null,
      },
    });
  }

  private reportError(message: string): void {
    const d = this.desired;
    if (!this.active || !d) return;
    this.opts.signal({
      type: 'status',
      outputId: this.id,
      report: {
        seq: d.seq,
        entryId: d.entryId,
        state: 'error',
        positionMs: Math.round(this.positionOf(d)),
        durationMs: d.track?.durationMs ?? 0,
        volume: d.volume,
        muted: d.muted,
        error: message,
      },
    });
  }

  /* ---------------------------------------------------------- Réconciliation */

  private positionOf(d: DesiredOutputState): number {
    return Math.max(0, d.positionMs + (d.playing ? Math.max(0, Date.now() - d.at) : 0));
  }

  private reconcile(): void {
    const ch = this.channel;
    const d = this.desired;
    if (!this.active || !ch?.isOpen || this.connecting || !d) return;

    // Volume de l'enceinte : seulement quand le Salon le change (jamais imposé à l'activation).
    const volChanged = this.lastDesiredVolume !== d.volume;
    const muteChanged = this.lastDesiredMuted !== d.muted;
    this.lastDesiredVolume = d.volume;
    this.lastDesiredMuted = d.muted;
    if (volChanged && (!this.deviceVolume || Math.abs(this.deviceVolume.level - d.volume) > 0.005)) {
      this.lastVolumeCommandAt = Date.now();
      ch.request(NS.receiver, { type: 'SET_VOLUME', volume: { level: d.volume } }).catch(() => undefined);
    }
    if (muteChanged && (!this.deviceVolume || this.deviceVolume.muted !== d.muted)) {
      this.lastVolumeCommandAt = Date.now();
      ch.request(NS.receiver, { type: 'SET_VOLUME', volume: { muted: d.muted } }).catch(() => undefined);
    }

    if (!d.entryId || !d.track || !d.url) {
      if (this.app && this.mediaSessionId !== null) {
        this.mediaCommand('STOP');
        this.clearMedia();
      }
      return;
    }
    const failed = this.failedEntry && this.failedEntry.entryId === d.entryId && this.failedEntry.seq === d.seq;

    if (!this.app) {
      if (this.launching || !d.playing || this.busyLatched || failed) return;
      this.launch();
      return;
    }
    if (!this.transportAttached) return;

    if (d.entryId !== this.loadedEntryId) {
      if (this.loadingEntryId === d.entryId || failed) return;
      this.load(d);
      return;
    }
    if (this.mediaSessionId === null || this.loadingEntryId !== null) return;

    if (d.seekSeq !== this.appliedSeekSeq) {
      this.appliedSeekSeq = d.seekSeq;
      this.appliedPlaying = d.playing;
      this.mediaSeq = d.seq;
      this.mediaCommand('SEEK', {
        currentTime: this.positionOf(d) / 1000,
        resumeState: d.playing ? 'PLAYBACK_START' : 'PLAYBACK_PAUSE',
      });
      return;
    }
    if (d.playing !== this.appliedPlaying) {
      this.appliedPlaying = d.playing;
      this.mediaCommand(d.playing ? 'PLAY' : 'PAUSE');
    }
  }

  /** Statut « chargement » pendant LAUNCH / LOAD (le Salon n'avance pas la position en attendant). */
  private reportLoading(d: DesiredOutputState, positionMs: number): void {
    if (!this.active || !d.entryId) return;
    this.opts.signal({
      type: 'status',
      outputId: this.id,
      report: {
        seq: d.seq,
        entryId: d.entryId,
        state: 'loading',
        positionMs: Math.round(positionMs),
        durationMs: d.track?.durationMs ?? 0,
        volume: this.deviceVolume?.level ?? d.volume,
        muted: this.deviceVolume?.muted ?? d.muted,
        error: null,
      },
    });
  }

  private launch(): void {
    const ch = this.channel;
    if (!ch) return;
    this.launching = true;
    this.lastCommandAt = Date.now();
    const d = this.desired;
    if (d?.entryId) {
      const positionMs = this.positionOf(d);
      this.pendingStart = { entryId: d.entryId, seekSeq: d.seekSeq, positionMs };
      this.reportLoading(d, positionMs);
    }
    if (this.launchTimer) clearTimeout(this.launchTimer);
    this.launchTimer = setTimeout(() => {
      this.launchTimer = null;
      if (this.launching) {
        this.launching = false;
        this.reportError("L'enceinte ne répond pas au lancement de la lecture.");
        this.emitState();
      }
    }, this.timing.launchTimeoutMs);
    this.launchTimer.unref?.();
    ch.request(NS.receiver, { type: 'LAUNCH', appId: DEFAULT_MEDIA_RECEIVER }, RECEIVER_ID, this.timing.launchTimeoutMs)
      .then(() => {
        // Certains appareils répondent avant que l'appli soit prête : redemander le statut.
        if (this.launching && this.channel === ch) {
          setTimeout(() => {
            if (this.launching && this.channel === ch) ch.request(NS.receiver, { type: 'GET_STATUS' }).catch(() => undefined);
          }, 500).unref?.();
        }
      })
      .catch((err: Error) => {
        if (!this.launching || this.channel !== ch) return;
        this.launching = false;
        this.opts.log.warn({ output: this.id, err: err.message }, 'Cast : lancement refusé');
        this.reportError("L'enceinte n'a pas pu lancer la lecture.");
        this.emitState();
      });
  }

  private load(d: DesiredOutputState): void {
    const ch = this.channel;
    const app = this.app;
    if (!ch || !app || !d.track || !d.url || !d.entryId) return;
    const entryId = d.entryId;
    let media: Record<string, unknown>;
    try {
      media = buildLoadMedia(d.track, d.url, this.opts.publicUrl());
    } catch {
      this.failedEntry = { entryId, seq: d.seq };
      this.reportError(`URL publique du serveur invalide (${this.opts.publicUrl()}) : réglages du serveur.`);
      return;
    }
    const start = this.pendingStart;
    const startMs = start && start.entryId === entryId && start.seekSeq === d.seekSeq ? start.positionMs : this.positionOf(d);
    this.pendingStart = null;
    this.loadingEntryId = entryId;
    this.loadingUrl = String(media.contentId);
    // L'ancien média est remplacé : un retour immédiat au morceau précédent devra le recharger.
    this.loadedEntryId = null;
    this.loadedUrl = null;
    this.mediaSessionId = null;
    this.appliedSeekSeq = d.seekSeq;
    this.appliedPlaying = d.playing;
    this.mediaSeq = d.seq;
    this.failedEntry = null;
    this.lastCommandAt = Date.now();
    this.lastMedia = { state: 'loading', positionMs: startMs, durationMs: d.track.durationMs };
    this.stopPoll();
    const rid = ch.allocateRequestId();
    this.lastCommandRid = rid;
    this.loadRid = rid;
    this.pendingCommands++;
    this.reportLoading(d, startMs);
    const title = d.track.title;
    ch.request(
      NS.media,
      { type: 'LOAD', requestId: rid, sessionId: app.sessionId, media, autoplay: d.playing, currentTime: startMs / 1000 },
      app.transportId,
      this.timing.launchTimeoutMs,
    )
      .catch((err: Error) => {
        // Seul l'échec du DERNIER LOAD compte : un LOAD remplacé par un autre est annulé par l'enceinte.
        if (this.loadRid !== rid || this.loadingEntryId === null || this.channel !== ch) return;
        this.opts.log.warn({ output: this.id, err: err.message }, 'Cast : LOAD refusé');
        this.loadFailed(entryId, d.seq, `L'enceinte n'a pas pu lire « ${title} ».`);
      })
      .finally(() => {
        if (this.channel === ch) this.pendingCommands = Math.max(0, this.pendingCommands - 1);
      });
  }

  private mediaCommand(type: 'PLAY' | 'PAUSE' | 'SEEK' | 'STOP', extra: Record<string, unknown> = {}): void {
    const ch = this.channel;
    const app = this.app;
    if (!ch?.isOpen || !app || this.mediaSessionId === null) return;
    const rid = ch.allocateRequestId();
    const sentSeekSeq = this.appliedSeekSeq;
    this.lastCommandRid = rid;
    this.lastCommandAt = Date.now();
    this.pendingCommands++;
    ch.request(NS.media, { type, requestId: rid, mediaSessionId: this.mediaSessionId, ...extra }, app.transportId)
      .catch((err: Error) => {
        this.opts.log.debug({ output: this.id, err: err.message }, `Cast : ${type} sans réponse`);
        // Refus explicite (INVALID_REQUEST : session média inconnue, INVALID_PLAYER_STATE…) : notre idée de la
        // session est fausse → état complet redemandé, puis reconcile() rejoue la commande (une seule fois).
        if (!(err instanceof CastRequestError) || !err.response || this.channel !== ch || type === 'STOP') return;
        if (!this.active) return;
        const seq = this.desired?.seq ?? -1;
        if (this.retriedForSeq === seq) return;
        this.retriedForSeq = seq;
        if (type === 'SEEK' && this.appliedSeekSeq === sentSeekSeq) this.appliedSeekSeq = -1;
        this.requestResync();
      })
      .finally(() => {
        if (this.channel === ch) this.pendingCommands = Math.max(0, this.pendingCommands - 1);
      });
  }

  private updatePoll(): void {
    const st = this.lastMedia?.state;
    const shouldPoll =
      this.active &&
      this.app !== null &&
      this.mediaSessionId !== null &&
      (st === 'playing' || st === 'buffering' || st === 'loading');
    if (shouldPoll && !this.pollTimer) {
      this.pollTimer = setInterval(() => {
        const ch = this.channel;
        const app = this.app;
        if (!ch?.isOpen || !app || this.mediaSessionId === null || this.loadingEntryId !== null) return;
        // Sans mediaSessionId : l'enceinte renvoie la session réellement en cours (resynchronisation implicite).
        ch.request(NS.media, { type: 'GET_STATUS' }, app.transportId).catch(() => undefined);
      }, this.timing.pollMs);
      this.pollTimer.unref?.();
    } else if (!shouldPoll) {
      this.stopPoll();
    }
  }

  private stopPoll(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }
}
