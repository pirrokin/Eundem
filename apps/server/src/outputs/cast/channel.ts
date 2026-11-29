/**
 * Canal CASTV2 : connexion TLS vers <hôte>:8009 (certificat auto-signé de l'appareil accepté), trames protobuf,
 * connexion virtuelle (tp.connection), battement de cœur (tp.heartbeat) et requêtes JSON corrélées par requestId.
 */
import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import { FrameDecoder, encodeFrame, jsonMessage, type CastMessage } from './protobuf.js';

export const CAST_PORT = 8009;

export const NS = {
  connection: 'urn:x-cast:com.google.cast.tp.connection',
  heartbeat: 'urn:x-cast:com.google.cast.tp.heartbeat',
  receiver: 'urn:x-cast:com.google.cast.receiver',
  media: 'urn:x-cast:com.google.cast.media',
} as const;

/** Default Media Receiver (appli de réception générique de Google). */
export const DEFAULT_MEDIA_RECEIVER = 'CC1AD845';
/** Écran d'attente (fond d'écran) : ne compte pas comme une appli « occupant » l'enceinte. */
export const BACKDROP_APP = 'E8C28D3C';
export const RECEIVER_ID = 'receiver-0';

export interface CastIncoming {
  namespace: string;
  sourceId: string;
  destinationId: string;
  /** Charge JSON décodée (null si binaire ou JSON invalide). */
  data: Record<string, unknown> | null;
}

export interface CastChannelOptions {
  host: string;
  port?: number;
  senderId?: string;
  connectTimeoutMs?: number;
  /** Intervalle des PING (5 s par défaut). */
  heartbeatMs?: number;
  /** Silence total au-delà duquel la connexion est considérée morte (15 s par défaut). */
  deadAfterMs?: number;
  requestTimeoutMs?: number;
}

export class CastRequestError extends Error {
  constructor(
    message: string,
    readonly response: CastIncoming | null = null,
  ) {
    super(message);
    this.name = 'CastRequestError';
  }
}

interface Pending {
  resolve(msg: CastIncoming): void;
  reject(err: Error): void;
  timer: NodeJS.Timeout;
}

/**
 * Événements : 'message' (CastIncoming), 'close' (Error | null) — émis une seule fois.
 */
export class CastChannel extends EventEmitter {
  readonly host: string;
  readonly port: number;
  readonly senderId: string;
  private readonly opts: Required<Omit<CastChannelOptions, 'host' | 'port' | 'senderId'>>;
  private socket: tls.TLSSocket | null = null;
  private readonly decoder = new FrameDecoder();
  private heartbeat: NodeJS.Timeout | null = null;
  private lastRx = 0;
  private nextRequestId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;
  private opened = false;
  private readonly virtualConnections = new Set<string>();

  constructor(options: CastChannelOptions) {
    super();
    this.host = options.host;
    this.port = options.port ?? CAST_PORT;
    this.senderId = options.senderId ?? `sender-eundem-${Math.random().toString(36).slice(2, 8)}`;
    this.opts = {
      connectTimeoutMs: options.connectTimeoutMs ?? 5000,
      heartbeatMs: options.heartbeatMs ?? 5000,
      deadAfterMs: options.deadAfterMs ?? 15000,
      requestTimeoutMs: options.requestTimeoutMs ?? 8000,
    };
  }

  get isOpen(): boolean {
    return this.opened && !this.closed;
  }

  /** Ouvre la connexion TLS puis la connexion virtuelle avec receiver-0. */
  connect(): Promise<void> {
    if (this.socket) return Promise.reject(new Error('Canal déjà utilisé'));
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = tls.connect({
        host: this.host,
        port: this.port,
        rejectUnauthorized: false,
      });
      this.socket = socket;
      const timer = setTimeout(() => {
        fail(new Error(`Délai de connexion dépassé (${this.host}:${this.port})`));
      }, this.opts.connectTimeoutMs);

      const fail = (err: Error) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
        this.shutdown(err);
      };

      socket.once('secureConnect', () => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        this.opened = true;
        this.lastRx = Date.now();
        this.connectTo(RECEIVER_ID);
        this.startHeartbeat();
        resolve();
      });
      socket.on('data', (chunk: Buffer) => this.onData(chunk));
      socket.on('error', (err) => fail(err));
      socket.on('close', () => fail(new Error("Connexion fermée par l'enceinte")));
    });
  }

  /** Connexion virtuelle vers un destinataire (receiver-0 ou le transportId d'une appli). */
  connectTo(destinationId: string): void {
    if (this.virtualConnections.has(destinationId)) return;
    this.virtualConnections.add(destinationId);
    this.send(NS.connection, { type: 'CONNECT', origin: {}, userAgent: 'Eundem' }, destinationId);
  }

  /** Oublie une connexion virtuelle (l'appli s'est arrêtée). */
  forget(destinationId: string): void {
    this.virtualConnections.delete(destinationId);
  }

  send(namespace: string, payload: Record<string, unknown>, destinationId: string = RECEIVER_ID): void {
    const socket = this.socket;
    if (!socket || this.closed || !this.opened) return;
    socket.write(encodeFrame(jsonMessage(namespace, this.senderId, destinationId, payload)));
  }

  /**
   * Envoie une requête et attend la réponse portant le même requestId (pré-alloué via allocateRequestId() si
   * `payload.requestId` est fourni). Rejette si la réponse est une erreur (LAUNCH_ERROR, LOAD_FAILED,
   * INVALID_REQUEST…) ou en cas de délai dépassé.
   */
  request(
    namespace: string,
    payload: Record<string, unknown>,
    destinationId: string = RECEIVER_ID,
    timeoutMs: number = this.opts.requestTimeoutMs,
  ): Promise<CastIncoming> {
    if (!this.isOpen) return Promise.reject(new CastRequestError('Canal fermé'));
    const requestId = typeof payload.requestId === 'number' && payload.requestId > 0 ? payload.requestId : this.nextRequestId++;
    return new Promise<CastIncoming>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new CastRequestError(`Pas de réponse à ${String(payload.type)}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.send(namespace, { ...payload, requestId }, destinationId);
    });
  }

  /** Prochain requestId (pour les envois sans attente de réponse). */
  allocateRequestId(): number {
    return this.nextRequestId++;
  }

  close(): void {
    if (this.closed) return;
    if (this.isOpen) {
      for (const dest of this.virtualConnections) this.send(NS.connection, { type: 'CLOSE' }, dest);
    }
    this.shutdown(null);
  }

  private startHeartbeat(): void {
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastRx > this.opts.deadAfterMs) {
        this.shutdown(new Error("L'enceinte ne répond plus (battement de cœur)"));
        return;
      }
      this.send(NS.heartbeat, { type: 'PING' }, RECEIVER_ID);
    }, this.opts.heartbeatMs);
    this.heartbeat.unref?.();
  }

  private onData(chunk: Buffer): void {
    this.lastRx = Date.now();
    let messages: CastMessage[];
    try {
      messages = this.decoder.push(chunk);
    } catch (err) {
      this.shutdown(err as Error);
      return;
    }
    for (const raw of messages) this.dispatch(raw);
  }

  private dispatch(raw: CastMessage): void {
    let data: Record<string, unknown> | null = null;
    if (raw.payloadType === 0 && raw.payloadUtf8 !== undefined) {
      try {
        const parsed: unknown = JSON.parse(raw.payloadUtf8);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
      } catch {
        data = null;
      }
    }
    const msg: CastIncoming = { namespace: raw.namespace, sourceId: raw.sourceId, destinationId: raw.destinationId, data };

    if (raw.namespace === NS.heartbeat && data?.type === 'PING') {
      this.send(NS.heartbeat, { type: 'PONG' }, raw.sourceId);
      return;
    }
    if (raw.namespace === NS.connection && data?.type === 'CLOSE') {
      this.virtualConnections.delete(raw.sourceId);
    }

    const requestId = typeof data?.requestId === 'number' ? data.requestId : 0;
    if (requestId > 0) {
      const p = this.pending.get(requestId);
      if (p) {
        this.pending.delete(requestId);
        clearTimeout(p.timer);
        const type = String(data?.type ?? '');
        if (/ERROR|FAILED|CANCELLED|INVALID/.test(type)) {
          p.reject(new CastRequestError(`${type}${data?.reason ? ` (${String(data.reason)})` : ''}`, msg));
        } else {
          p.resolve(msg);
        }
      }
    }
    try {
      this.emit('message', msg);
    } catch {
      /* une erreur d'un abonné ne doit jamais faire tomber le processus (handler 'data' de la socket) */
    }
  }

  private shutdown(err: Error | null): void {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new CastRequestError(err ? err.message : 'Canal fermé'));
    }
    this.pending.clear();
    const socket = this.socket;
    if (socket) {
      socket.removeAllListeners('data');
      socket.on('error', () => undefined);
      if (err || !this.opened) {
        socket.destroy();
      } else {
        // Fermeture volontaire : laisser partir les derniers messages (PAUSE, CLOSE) avant de couper.
        socket.end();
        setTimeout(() => socket.destroy(), 1000).unref?.();
      }
    }
    this.emit('close', err);
  }
}
