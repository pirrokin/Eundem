/**
 * Faux appareil Chromecast pour les tests : serveur TLS local (certificat auto-signé de test) parlant CASTV2
 * (connexion virtuelle, heartbeat, receiver, media) + serveur HTTP eureka_info. Enregistre tout ce qu'il reçoit.
 *
 * Comportements réalistes activables pour éprouver la fenêtre d'un LOAD : délais de traitement par type de message,
 * réponses retenues puis libérées (réponse « en vol » de l'ancienne session), diffusion de l'ancienne session juste
 * avant le LOAD, IDLE/INTERRUPTED de l'ancienne session, BUFFERING intermédiaire, refus INVALID_REQUEST d'une
 * commande portant une session média inconnue.
 */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import { FrameDecoder, encodeFrame, jsonMessage } from '../../src/outputs/cast/protobuf.js';
import { NS } from '../../src/outputs/cast/channel.js';

const FIXTURES = new URL('./fixtures/', import.meta.url);

export interface Received {
  namespace: string;
  sourceId: string;
  destinationId: string;
  data: Record<string, unknown>;
}

interface App {
  appId: string;
  displayName: string;
  sessionId: string;
  transportId: string;
  isIdleScreen: boolean;
}

interface Media {
  mediaSessionId: number;
  playerState: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
  idleReason?: string;
  currentTime: number;
  media: Record<string, unknown>;
}

export class FakeCastDevice {
  readonly received: Received[] = [];
  readonly volume = { level: 0.35, muted: false };
  app: App | null = null;
  media: Media | null = null;
  /** Répondre aux PING (sinon l'émetteur finit par couper). */
  answerPings = true;
  /** Délai simulé de démarrage de l'appli (LAUNCH), comme sur un vrai appareil. */
  launchDelayMs = 0;
  /** Délai de traitement par type de message (ex. { LOAD: 400 } : le flux met 400 ms à se charger). */
  delayMs: Partial<Record<string, number>> = {};
  /** Réponses retenues pour ces types de commandes média (l'état change quand même) ; voir flushHeld(). */
  readonly holdRepliesOf = new Set<string>();
  /** Envoyer les réponses retenues juste avant de traiter un LOAD (réponse de l'ancienne session encore en vol). */
  releaseHeldBeforeLoad = false;
  /** Juste avant de traiter un LOAD : diffuser l'état courant de l'ancienne session (ex. toujours PLAYING). */
  staleStatusBeforeLoad = false;
  /** Un LOAD remplace la session en cours : diffuser l'ancienne en IDLE/INTERRUPTED (comme un vrai récepteur). */
  interruptOnLoad = true;
  /** Répondre au LOAD en BUFFERING, puis diffuser PLAYING après `bufferingMs`. */
  bufferingOnLoad = false;
  bufferingMs = 100;
  private server: tls.Server | null = null;
  private http: http.Server | null = null;
  private readonly sockets = new Set<tls.TLSSocket>();
  private readonly held: Array<() => void> = [];
  private mediaSeq = 0;
  private sessionSeq = 0;
  port = 0;
  httpPort = 0;

  constructor(
    readonly eureka: Record<string, unknown> = {
      name: 'Enceinte Test',
      device_info: { model_name: 'Fake Cast', ssdp_udn: '12345678-90ab-cdef-1234-567890abcdef' },
    },
  ) {}

  async start(port = 0): Promise<void> {
    const server = tls.createServer(
      { key: readFileSync(new URL('fake-cast-key.pem', FIXTURES)), cert: readFileSync(new URL('fake-cast-cert.pem', FIXTURES)) },
      (socket) => this.onSocket(socket),
    );
    this.server = server;
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', () => resolve()));
    this.port = (server.address() as AddressInfo).port;
    const h = http.createServer((req, res) => {
      if (req.url?.startsWith('/setup/eureka_info')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(this.eureka));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    this.http = h;
    await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', () => resolve()));
    this.httpPort = (h.address() as AddressInfo).port;
  }

  /** Nombre de connexions TLS ouvertes par des émetteurs. */
  get connectionCount(): number {
    return this.sockets.size;
  }

  /** Coupe brutalement les connexions en cours (le serveur continue d'accepter). */
  dropConnections(): void {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }

  /** Arrête le serveur TLS (les reconnexions échouent). */
  async stopTls(): Promise<void> {
    this.dropConnections();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async close(): Promise<void> {
    await this.stopTls();
    const h = this.http;
    this.http = null;
    if (h) await new Promise<void>((resolve) => h.close(() => resolve()));
  }

  /** Messages reçus d'un type donné (« LOAD », « PAUSE »…). */
  ofType(type: string, namespace?: string): Received[] {
    return this.received.filter((m) => m.data.type === type && (namespace === undefined || m.namespace === namespace));
  }

  /** Envoie les réponses retenues (dans l'ordre). */
  flushHeld(): void {
    for (const send of this.held.splice(0)) send();
  }

  /** Fin naturelle du média en cours. */
  finish(): void {
    if (!this.media) return;
    this.media = { ...this.media, playerState: 'IDLE', idleReason: 'FINISHED' };
    this.broadcastMedia(0);
    this.media = null;
  }

  /** Quelqu'un caste une autre appli : la nôtre est remplacée. */
  launchOtherApp(name = 'YouTube Music'): void {
    this.app = { appId: 'ABCDEF12', displayName: name, sessionId: `other-${++this.sessionSeq}`, transportId: 'other-transport', isIdleScreen: false };
    this.media = null;
    this.broadcastReceiver(0);
  }

  /** Pause appuyée sur l'enceinte (message non sollicité). */
  pressPause(): void {
    if (!this.media) return;
    this.media.playerState = 'PAUSED';
    this.broadcastMedia(0);
  }

  /** Le récepteur renumérote sa session média sans rien diffuser (l'émetteur garde un identifiant périmé). */
  renumberMedia(): void {
    if (this.media) this.media.mediaSessionId = ++this.mediaSeq;
  }

  /** Diffuse l'état média courant (requestId 0). */
  broadcastMedia(requestId = 0): void {
    const transport = this.app?.transportId ?? 'transport-1';
    for (const s of this.sockets) this.send(s, NS.media, transport, '*', this.mediaStatus(requestId));
  }

  private onSocket(socket: tls.TLSSocket): void {
    this.sockets.add(socket);
    const decoder = new FrameDecoder();
    socket.on('data', (chunk: Buffer) => {
      for (const raw of decoder.push(chunk)) {
        let data: Record<string, unknown> = {};
        try {
          data = JSON.parse(raw.payloadUtf8 ?? '{}') as Record<string, unknown>;
        } catch {
          /* ignoré */
        }
        const msg: Received = { namespace: raw.namespace, sourceId: raw.sourceId, destinationId: raw.destinationId, data };
        this.received.push(msg);
        const delay = typeof data.type === 'string' ? (this.delayMs[data.type] ?? 0) : 0;
        if (delay > 0) setTimeout(() => this.handle(socket, msg), delay);
        else this.handle(socket, msg);
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', () => this.sockets.delete(socket));
  }

  private send(socket: tls.TLSSocket, namespace: string, source: string, dest: string, payload: unknown): void {
    if (!socket.destroyed) socket.write(encodeFrame(jsonMessage(namespace, source, dest, payload)));
  }

  private receiverStatus(requestId: number) {
    return {
      type: 'RECEIVER_STATUS',
      requestId,
      status: {
        applications: this.app ? [{ ...this.app, namespaces: [{ name: NS.media }] }] : [],
        volume: { level: this.volume.level, muted: this.volume.muted, controlType: 'attenuation', stepInterval: 0.05 },
      },
    };
  }

  private mediaStatus(requestId: number) {
    return { type: 'MEDIA_STATUS', requestId, status: this.media ? [{ ...this.media }] : [] };
  }

  private broadcastReceiver(requestId: number): void {
    for (const s of this.sockets) this.send(s, NS.receiver, 'receiver-0', '*', this.receiverStatus(requestId));
  }

  private handle(socket: tls.TLSSocket, m: Received): void {
    const type = m.data.type;
    const requestId = typeof m.data.requestId === 'number' ? m.data.requestId : 0;
    if (m.namespace === NS.heartbeat) {
      if (type === 'PING' && this.answerPings) this.send(socket, NS.heartbeat, m.destinationId, m.sourceId, { type: 'PONG' });
      return;
    }
    if (m.namespace === NS.receiver) {
      if (type === 'GET_STATUS') this.send(socket, NS.receiver, 'receiver-0', m.sourceId, this.receiverStatus(requestId));
      if (type === 'LAUNCH') {
        const launch = () => {
          this.app = {
            appId: String(m.data.appId),
            displayName: 'Default Media Receiver',
            sessionId: `session-${++this.sessionSeq}`,
            transportId: `transport-${this.sessionSeq}`,
            isIdleScreen: false,
          };
          this.media = null;
          this.send(socket, NS.receiver, 'receiver-0', m.sourceId, this.receiverStatus(requestId));
        };
        if (this.launchDelayMs > 0) setTimeout(launch, this.launchDelayMs);
        else launch();
      }
      if (type === 'SET_VOLUME') {
        const v = (m.data.volume ?? {}) as { level?: number; muted?: boolean };
        if (typeof v.level === 'number') this.volume.level = v.level;
        if (typeof v.muted === 'boolean') this.volume.muted = v.muted;
        this.broadcastReceiver(0);
        this.send(socket, NS.receiver, 'receiver-0', m.sourceId, this.receiverStatus(requestId));
      }
      if (type === 'STOP') {
        this.app = null;
        this.media = null;
        this.send(socket, NS.receiver, 'receiver-0', m.sourceId, this.receiverStatus(requestId));
      }
      return;
    }
    if (m.namespace !== NS.media || !this.app || m.destinationId !== this.app.transportId) return;
    const transport = this.app.transportId;
    const reply = (payload: unknown = this.mediaStatus(requestId)) => this.send(socket, NS.media, transport, m.sourceId, payload);
    if (type === 'GET_STATUS') {
      reply();
      return;
    }
    if (type === 'LOAD') {
      if (this.releaseHeldBeforeLoad) this.flushHeld();
      if (this.media && this.staleStatusBeforeLoad) this.broadcastMedia(0);
      if (this.media && this.interruptOnLoad && this.media.playerState !== 'IDLE') {
        this.media = { ...this.media, playerState: 'IDLE', idleReason: 'INTERRUPTED' };
        this.broadcastMedia(0);
      }
      const media: Media = {
        mediaSessionId: ++this.mediaSeq,
        playerState: this.bufferingOnLoad ? 'BUFFERING' : m.data.autoplay === false ? 'PAUSED' : 'PLAYING',
        currentTime: typeof m.data.currentTime === 'number' ? m.data.currentTime : 0,
        media: (m.data.media ?? {}) as Record<string, unknown>,
      };
      this.media = media;
      reply();
      if (this.bufferingOnLoad) {
        setTimeout(() => {
          if (this.media !== media || media.playerState !== 'BUFFERING') return;
          media.playerState = m.data.autoplay === false ? 'PAUSED' : 'PLAYING';
          // Diffusion abrégée, sans « media » (comme un vrai récepteur une fois la session décrite).
          const short: Partial<Media> = { ...media };
          delete short.media;
          for (const s of this.sockets) this.send(s, NS.media, transport, '*', { type: 'MEDIA_STATUS', requestId: 0, status: [short] });
        }, this.bufferingMs);
      }
      return;
    }
    if (type !== 'PLAY' && type !== 'PAUSE' && type !== 'SEEK' && type !== 'STOP') return;
    if (!this.media || m.data.mediaSessionId !== this.media.mediaSessionId) {
      // Comme un vrai récepteur : commande sur une session média inconnue → refus explicite.
      reply({ type: 'INVALID_REQUEST', requestId, reason: 'INVALID_MEDIA_SESSION_ID' });
      return;
    }
    if (type === 'PLAY') this.media.playerState = 'PLAYING';
    if (type === 'PAUSE') this.media.playerState = 'PAUSED';
    if (type === 'SEEK') {
      this.media.currentTime = Number(m.data.currentTime ?? 0);
      if (m.data.resumeState === 'PLAYBACK_PAUSE') this.media.playerState = 'PAUSED';
      if (m.data.resumeState === 'PLAYBACK_START') this.media.playerState = 'PLAYING';
    }
    if (type === 'STOP') {
      this.media = { ...this.media, playerState: 'IDLE', idleReason: 'CANCELLED' };
      reply();
      this.media = null;
      return;
    }
    if (this.holdRepliesOf.has(type)) {
      const payload = this.mediaStatus(requestId);
      this.held.push(() => reply(payload));
      return;
    }
    reply();
  }
}
