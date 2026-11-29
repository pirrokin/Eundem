/**
 * Connexion WebSocket au serveur Eundem (WebSocket global de Node 24).
 *  hello (app « agent ») → welcome → output.register ; ping 5 fois au démarrage puis toutes les 10 s (décalage
 *  d'horloge) ; serveur muet trop longtemps → reconnexion ; reconnexion avec attente croissante 0,5 s → 10 s.
 * Toutes les durées locales sont mesurées sur l'horloge monotone (un réglage de l'heure système ne fausse ni le
 * décalage d'horloge ni la détection de connexion morte) ; `clientTime` des pings n'est qu'informatif.
 */
import { EventEmitter } from 'node:events';
import {
  PROTOCOL_VERSION,
  WS_PATH,
  type ClientMessage,
  type ServerMessage,
  type WelcomeMessage,
} from '@eundem/shared';
import { Backoff } from './backoff.js';
import { ClockSync } from './clock.js';
import type { Logger } from './log.js';
import { errorMessage, formatDelay, isRecord, monotonicNow } from './util.js';

/** Pings sans réponse gardés en mémoire (au-delà, les plus anciens sont oubliés). */
const MAX_PENDING_PINGS = 16;

/* ------------------------------------------------------------ transport */

export interface SocketHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  onClose(code: number, reason: string): void;
  onError(error: unknown): void;
}

export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketFactory = (url: string, handlers: SocketHandlers) => SocketLike;

/** Transport par défaut : WebSocket global de Node (undici). */
export const nodeSocketFactory: SocketFactory = (url, handlers) => {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  ws.addEventListener('open', () => handlers.onOpen());
  ws.addEventListener('message', (ev) => {
    const data: unknown = ev.data;
    if (typeof data === 'string') handlers.onMessage(data);
    else if (data instanceof ArrayBuffer) handlers.onMessage(Buffer.from(data).toString('utf8'));
  });
  ws.addEventListener('close', (ev) => handlers.onClose(ev.code, ev.reason));
  ws.addEventListener('error', (ev) => handlers.onError((ev as { error?: unknown }).error ?? ev.type));
  return {
    send: (data) => ws.send(data),
    close: (code, reason) => {
      try {
        ws.close(code, reason);
      } catch {
        // déjà fermée
      }
    },
  };
};

/** http://hôte:port → ws://hôte:port/api/ws (https → wss). */
export function toWebSocketUrl(serverUrl: string): string {
  const url = new URL(WS_PATH, serverUrl.endsWith('/') ? serverUrl : `${serverUrl}/`);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/* ----------------------------------------------------------- connexion */

export interface ConnectionTimings {
  pingIntervalMs: number;
  startupPings: number;
  startupPingSpacingMs: number;
  reconnectMinMs: number;
  reconnectMaxMs: number;
  /** Délai pour obtenir le welcome après l'ouverture de la connexion. */
  connectTimeoutMs: number;
  /** Sans aucun message du serveur pendant ce délai, la connexion est considérée comme morte. */
  livenessTimeoutMs: number;
}

export const DEFAULT_CONNECTION_TIMINGS: ConnectionTimings = {
  pingIntervalMs: 10_000,
  startupPings: 5,
  startupPingSpacingMs: 300,
  reconnectMinMs: 500,
  reconnectMaxMs: 10_000,
  connectTimeoutMs: 10_000,
  livenessTimeoutMs: 35_000,
};

export interface ConnectionOptions {
  serverUrl: string;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  /** Déclaration de sortie envoyée après chaque welcome. */
  output: { name: string; supportsVolume: boolean };
  log: Logger;
  socketFactory?: SocketFactory;
  timings?: Partial<ConnectionTimings>;
  clock?: ClockSync;
}

type ConnectionEvents = {
  /** welcome reçu (et output.register envoyé) ; generation change à chaque connexion. */
  connected: [welcome: WelcomeMessage, generation: number];
  disconnected: [reason: string];
  /** Messages du serveur après le welcome (sauf pong). */
  message: [msg: ServerMessage];
};

export class EundemConnection extends EventEmitter<ConnectionEvents> {
  readonly clock: ClockSync;
  readonly url: string;
  private readonly opts: ConnectionOptions;
  private readonly timings: ConnectionTimings;
  private readonly factory: SocketFactory;
  private readonly backoff: Backoff;
  private socket: SocketLike | null = null;
  private stopped = true;
  private isConnected = false;
  private generationCounter = 0;
  private failures = 0;
  private everConnected = false;
  /** Horloge de mesure (monotone) à l'envoi du hello. */
  private helloSentAt = 0;
  /** Horloge monotone du dernier message reçu. */
  private lastMessageAt = 0;
  private pingId = 0;
  /** Pings en attente de pong : id → horloge de mesure (monotone) à l'envoi. */
  private readonly pendingPings = new Map<number, number>();
  private connectTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private startupPingTimers: NodeJS.Timeout[] = [];

  constructor(opts: ConnectionOptions) {
    super();
    this.opts = opts;
    this.timings = { ...DEFAULT_CONNECTION_TIMINGS, ...opts.timings };
    this.factory = opts.socketFactory ?? nodeSocketFactory;
    this.clock = opts.clock ?? new ClockSync();
    this.backoff = new Backoff(this.timings.reconnectMinMs, this.timings.reconnectMaxMs);
    this.url = toWebSocketUrl(opts.serverUrl);
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get generation(): number {
    return this.generationCounter;
  }

  serverNow(): number {
    return this.clock.serverNow();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000, "Arrêt de l'agent");
    if (this.isConnected) {
      this.isConnected = false;
      this.emit('disconnected', 'arrêt');
    }
  }

  /** Envoie un message (false si la connexion n'est pas établie). */
  send(msg: ClientMessage): boolean {
    if (!this.isConnected) return false;
    return this.sendRaw(msg);
  }

  private sendRaw(msg: ClientMessage): boolean {
    const socket = this.socket;
    if (!socket) return false;
    try {
      socket.send(JSON.stringify(msg));
      return true;
    } catch (err) {
      this.opts.log.debug(`Envoi impossible (${msg.t}) : ${errorMessage(err)}`);
      return false;
    }
  }

  private open(): void {
    let socket: SocketLike | null = null;
    const handlers: SocketHandlers = {
      onOpen: () => {
        if (this.socket !== socket || !socket) return;
        this.lastMessageAt = monotonicNow();
        this.helloSentAt = this.clock.localNow();
        this.sendRaw({
          t: 'hello',
          protocol: PROTOCOL_VERSION,
          deviceId: this.opts.deviceId,
          profileId: null,
          deviceName: this.opts.deviceName,
          platform: 'agent',
          app: 'agent',
          appVersion: this.opts.appVersion,
          adminToken: null,
        });
      },
      onMessage: (data) => {
        if (this.socket !== socket) return;
        this.onMessage(data);
      },
      onClose: (code, reason) => {
        if (this.socket !== socket) return;
        this.onSocketClosed(`code ${code}${reason ? `, ${reason}` : ''}`);
      },
      onError: (error) => {
        if (this.socket !== socket) return;
        const text = errorMessage(error);
        if (text) this.opts.log.debug(`Erreur WebSocket : ${text}`);
      },
    };
    try {
      socket = this.factory(this.url, handlers);
    } catch (err) {
      this.scheduleReconnect(errorMessage(err));
      return;
    }
    this.socket = socket;
    const opened = socket;
    this.connectTimer = setTimeout(() => {
      if (this.socket === opened && !this.isConnected) this.abandon(opened, 'pas de réponse du serveur');
    }, this.timings.connectTimeoutMs);
  }

  private onMessage(data: string): void {
    this.lastMessageAt = monotonicNow();
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      this.opts.log.debug('Message illisible du serveur ignoré.');
      return;
    }
    if (!isRecord(msg) || typeof msg.t !== 'string') return;
    const m = msg as unknown as ServerMessage;
    switch (m.t) {
      case 'welcome':
        this.onWelcome(m);
        return;
      case 'pong': {
        // Mesure datée par l'horloge monotone, retrouvée par l'identifiant du ping (clientTime n'est pas utilisé).
        const sentAt = this.pendingPings.get(m.id);
        if (sentAt !== undefined) {
          this.pendingPings.delete(m.id);
          this.clock.addSample(sentAt, m.serverTime, this.clock.localNow());
        }
        return;
      }
      case 'error':
        this.opts.log.warn(`Le serveur signale : ${m.message} (${m.code}).`);
        break;
      default:
        break;
    }
    if (this.isConnected) this.emit('message', m);
  }

  private onWelcome(w: WelcomeMessage): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    this.clock.addSample(this.helloSentAt, w.serverTime, this.clock.localNow());
    if (w.protocol !== PROTOCOL_VERSION) {
      this.opts.log.warn(
        `Version de protocole différente (serveur ${w.protocol}, agent ${PROTOCOL_VERSION}) : mettez à jour l'agent ou le serveur.`,
      );
    }
    const wasRetrying = this.everConnected;
    this.failures = 0;
    this.backoff.reset();
    this.isConnected = true;
    this.everConnected = true;
    this.generationCounter++;
    this.sendRaw({ t: 'output.register', name: this.opts.output.name, supportsVolume: this.opts.output.supportsVolume });
    this.startPings();
    this.opts.log.info(
      wasRetrying ? `Reconnecté au serveur ${this.opts.serverUrl}.` : `Connecté au serveur ${this.opts.serverUrl} (Eundem ${w.serverVersion}).`,
    );
    this.emit('connected', w, this.generationCounter);
  }

  private startPings(): void {
    this.clearPingTimers();
    for (let i = 0; i < this.timings.startupPings; i++) {
      this.startupPingTimers.push(setTimeout(() => this.ping(), i * this.timings.startupPingSpacingMs));
    }
    this.pingTimer = setInterval(() => {
      if (monotonicNow() - this.lastMessageAt > this.timings.livenessTimeoutMs) {
        if (this.socket) this.abandon(this.socket, 'serveur muet');
        return;
      }
      this.ping();
    }, this.timings.pingIntervalMs);
  }

  private ping(): void {
    if (!this.isConnected) return;
    const id = ++this.pingId;
    this.pendingPings.set(id, this.clock.localNow());
    if (this.pendingPings.size > MAX_PENDING_PINGS) {
      const oldest = this.pendingPings.keys().next().value;
      if (oldest !== undefined) this.pendingPings.delete(oldest);
    }
    this.sendRaw({ t: 'ping', id, clientTime: Date.now() });
  }

  /** Abandonne une connexion qui ne répond plus (sans attendre la fermeture propre). */
  private abandon(socket: SocketLike, reason: string): void {
    if (this.socket !== socket) return;
    socket.close(4000, 'Délai dépassé');
    this.onSocketClosed(reason);
  }

  private onSocketClosed(reason: string): void {
    this.clearTimers();
    this.socket = null;
    const wasConnected = this.isConnected;
    this.isConnected = false;
    if (wasConnected) {
      this.opts.log.warn(`Connexion au serveur perdue (${reason}).`);
      this.emit('disconnected', reason);
    }
    if (!this.stopped) this.scheduleReconnect(reason, wasConnected);
  }

  private scheduleReconnect(reason: string, justLost = false): void {
    if (this.stopped) return;
    const wait = this.backoff.next();
    this.failures++;
    const message = `Serveur ${this.opts.serverUrl} injoignable (${reason}) : nouvelle tentative dans ${formatDelay(wait)}.`;
    // Journal sobre : la première tentative, puis une sur dix.
    if (!justLost && (this.failures === 1 || this.failures % 10 === 0)) this.opts.log.warn(message);
    else this.opts.log.debug(message);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.open();
    }, wait);
  }

  private clearPingTimers(): void {
    for (const t of this.startupPingTimers) clearTimeout(t);
    this.startupPingTimers = [];
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.pendingPings.clear();
  }

  private clearTimers(): void {
    this.clearPingTimers();
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }
}
