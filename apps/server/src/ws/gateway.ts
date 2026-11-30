/**
 * Passerelle WebSocket /api/ws (packages/shared/src/protocol.ts) :
 * hello → welcome, ping → pong, cmd → ack (+ diffusion `session`), présence (`listeners`), réactions,
 * sorties client/agent (output.register / sync / status / ended), relais des événements du bus,
 * enceintes Cast vues en mDNS par les clients (devices.report).
 */
import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type {
  CastDeviceReport,
  ClientMessage,
  ClientPlatform,
  HelloMessage,
  LibraryStats,
  Profile,
  ProfileRef,
  ServerMessage,
  WelcomeMessage,
} from '@eundem/shared';
import { PROTOCOL_VERSION } from '@eundem/shared';
import type { Actor, AppContext } from '../context.js';
import { isEundemError } from '../errors.js';
import { profileRef } from '../library/profiles.js';
import type { OutputManager } from '../outputs/manager.js';
import type { SessionRuntime } from '../session/service.js';
import { parseSessionCommand } from '../session/validate.js';
import { ProtocolError, decodeClientMessage } from './messages.js';
import { isAllowedOrigin } from './origin.js';

/** Sous-ensemble utilisé de la socket `ws` fournie par @fastify/websocket. */
export interface WsSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  ping?(): void;
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: 'close', listener: (code: number, reason: unknown) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'pong', listener: () => void): unknown;
}

const OPEN = 1;

export interface GatewayOptions {
  /** Ping WebSocket de contrôle (défaut 15 s). */
  pingIntervalMs?: number;
  /** Connexion silencieuse au-delà de ce délai = morte (défaut 45 s). */
  idleTimeoutMs?: number;
  /**
   * Origines autorisées en plus du même hôte, de file://, de localhost et de l'URL publique (voir ws/origin.ts).
   * Défaut : variable d'environnement EUNDEM_ALLOWED_ORIGINS.
   */
  allowedOrigins?: string[];
  /** Écart minimal entre deux devices.report traités pour une même connexion (défaut 5 s ; le plus récent l'emporte). */
  reportIntervalMs?: number;
}

interface Conn {
  id: string;
  socket: WsSocket;
  identified: boolean;
  deviceId: string;
  deviceName: string;
  platform: ClientPlatform;
  app: HelloMessage['app'];
  appVersion: string;
  profile: Profile | null;
  adminToken: string | null;
  connectedAt: number;
  lastSeen: number;
  outputId: string | null;
  baseUrl: string;
  remoteAddress: string | null;
  /** devices.report : dernier traité, et le plus récent en attente (débit limité par connexion). */
  lastReportAt: number;
  pendingReport: CastDeviceReport[] | null;
  reportTimer: NodeJS.Timeout | null;
}

const EMPTY_STATS: LibraryStats = { tracks: 0, albums: 0, artists: 0, genres: 0, playlists: 0, durationMs: 0, sizeBytes: 0 };

function toRef(p: Profile | null): ProfileRef | null {
  return p ? profileRef(p) : null;
}

function rawToText(data: unknown): string | null {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data.filter((d): d is Buffer => Buffer.isBuffer(d))).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return null;
}

export class Gateway {
  private readonly conns = new Map<string, Conn>();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly sweepTimer: NodeJS.Timeout;
  private readonly idleTimeoutMs: number;
  private readonly reportIntervalMs: number;
  private readonly extraOrigins: readonly string[];
  private closed = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly runtime: SessionRuntime,
    private readonly outputs: OutputManager,
    opts: GatewayOptions = {},
  ) {
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 45_000;
    this.reportIntervalMs = opts.reportIntervalMs ?? 5000;
    this.extraOrigins = [...(opts.allowedOrigins ?? [])];
    this.unsubscribers.push(runtime.subscribe((msg) => this.broadcast(msg)));
    // Arrêt du Salon (arrêt du serveur) : plus aucune commande ne doit passer, on ferme les connexions tout de suite.
    this.unsubscribers.push(runtime.onStop(() => this.close()));
    const bus = ctx.bus;
    this.unsubscribers.push(
      bus.on('library.changed', (p) => this.broadcast({ t: 'library.changed', reason: p.reason, stats: p.stats })),
      bus.on('scan.progress', (status) => this.broadcast({ t: 'scan', status })),
      bus.on('playlists.changed', (p) => this.broadcast({ t: 'playlists.changed', ...p })),
      bus.on('favorites.changed', (p) => this.broadcast({ t: 'favorites.changed', ...p })),
      bus.on('profiles.changed', () => {
        this.refreshProfiles();
        this.broadcast({ t: 'profiles.changed' });
      }),
    );
    this.sweepTimer = setInterval(() => this.sweep(), opts.pingIntervalMs ?? 15_000);
    this.sweepTimer.unref?.();
  }

  get connectionCount(): number {
    return this.conns.size;
  }

  /** Origine autorisée à piloter le Salon (WebSocket et commandes REST) — voir ws/origin.ts. */
  allowsOrigin(origin: unknown, host: unknown): boolean {
    return isAllowedOrigin(origin, host, [this.ctx.config.publicUrl, this.outputs.publicUrl(), ...this.extraOrigins]);
  }

  /** Nouvelle connexion WebSocket. */
  handle(socket: WsSocket, req: FastifyRequest): void {
    if (this.closed) {
      socket.close(1001, "Serveur en cours d'arrêt");
      return;
    }
    // Normalement refusée avant la mise à niveau (preValidation de la route) ; contrôle redoublé ici.
    if (!this.allowsOrigin(req.headers.origin, req.headers.host)) {
      socket.close(1008, 'Origine non autorisée');
      return;
    }
    const now = Date.now();
    let baseUrl = '';
    try {
      baseUrl = req.host ? `${req.protocol}://${req.host}` : '';
    } catch {
      baseUrl = '';
    }
    const conn: Conn = {
      id: randomBytes(9).toString('base64url'),
      socket,
      identified: false,
      deviceId: '',
      deviceName: '',
      platform: 'web',
      app: 'web',
      appVersion: '',
      profile: null,
      adminToken: null,
      connectedAt: now,
      lastSeen: now,
      outputId: null,
      baseUrl,
      remoteAddress: req.ip ?? null,
      lastReportAt: 0,
      pendingReport: null,
      reportTimer: null,
    };
    this.conns.set(conn.id, conn);
    socket.on('message', (data, isBinary) => {
      conn.lastSeen = Date.now();
      void this.onMessage(conn, data, isBinary);
    });
    socket.on('pong', () => {
      conn.lastSeen = Date.now();
    });
    socket.on('close', () => this.onClose(conn));
    socket.on('error', (err) => this.ctx.log.debug({ err: err.message, clientId: conn.id }, 'WS : erreur de socket'));
  }

  /** Arrête la passerelle (fermeture du serveur). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.sweepTimer);
    for (const off of this.unsubscribers) off();
    for (const conn of [...this.conns.values()]) {
      if (conn.reportTimer) clearTimeout(conn.reportTimer);
      conn.reportTimer = null;
      try {
        conn.socket.close(1001, 'Arrêt du serveur');
      } catch {
        /* déjà fermée */
      }
    }
  }

  broadcast(msg: ServerMessage): void {
    const text = JSON.stringify(msg);
    for (const conn of this.conns.values()) {
      if (!conn.identified || conn.socket.readyState !== OPEN) continue;
      try {
        conn.socket.send(text);
      } catch (err) {
        this.ctx.log.debug({ err, clientId: conn.id }, 'WS : diffusion impossible');
      }
    }
  }

  private send(conn: Conn, msg: unknown): void {
    if (conn.socket.readyState !== OPEN) return;
    try {
      conn.socket.send(JSON.stringify(msg));
    } catch (err) {
      this.ctx.log.debug({ err, clientId: conn.id }, 'WS : envoi impossible');
    }
  }

  private sendError(conn: Conn, code: string, message: string): void {
    this.send(conn, { t: 'error', code, message });
  }

  private actorOf(conn: Conn): Actor {
    let isAdmin = false;
    if (conn.adminToken) {
      try {
        isAdmin = this.ctx.auth.isAdminToken(conn.adminToken);
      } catch {
        isAdmin = false;
      }
    }
    return { profile: toRef(conn.profile), isAdmin, clientId: conn.id };
  }

  private lookupProfile(id: string | null): Profile | null {
    if (!id) return null;
    try {
      return this.ctx.profiles.get(id);
    } catch {
      return null;
    }
  }

  private libraryStats(): LibraryStats {
    try {
      return this.ctx.library.stats();
    } catch {
      return EMPTY_STATS;
    }
  }

  /* ------------------------------------------------------------- Messages */

  private async onMessage(conn: Conn, data: unknown, isBinary: boolean): Promise<void> {
    const text = isBinary ? null : rawToText(data);
    if (text === null) {
      this.sendError(conn, 'bad_request', 'Messages binaires non pris en charge.');
      return;
    }
    let msg: ClientMessage;
    try {
      msg = decodeClientMessage(text);
    } catch (err) {
      this.sendError(conn, err instanceof ProtocolError ? err.code : 'bad_request', (err as Error).message);
      return;
    }
    try {
      await this.dispatch(conn, msg);
    } catch (err) {
      if (err instanceof ProtocolError || isEundemError(err)) {
        this.sendError(conn, err.code, err.message);
      } else {
        this.ctx.log.error({ err, t: msg.t }, 'WS : erreur de traitement');
        this.sendError(conn, 'internal', 'Erreur interne du serveur.');
      }
    }
  }

  private async dispatch(conn: Conn, msg: ClientMessage): Promise<void> {
    if (msg.t === 'ping') {
      this.send(conn, { t: 'pong', id: msg.id, clientTime: msg.clientTime, serverTime: Date.now() });
      return;
    }
    if (msg.t === 'hello') {
      this.onHello(conn, msg);
      return;
    }
    if (!conn.identified) throw new ProtocolError("Envoie d'abord « hello ».");

    switch (msg.t) {
      case 'cmd': {
        try {
          const cmd = parseSessionCommand(msg.cmd);
          await this.runtime.command(this.actorOf(conn), cmd);
          this.send(conn, { t: 'ack', id: msg.id, ok: true });
        } catch (err) {
          const e = isEundemError(err)
            ? { code: err.code, message: err.message }
            : { code: 'internal', message: 'Erreur interne du serveur.' };
          if (!isEundemError(err)) this.ctx.log.error({ err }, 'Salon : commande en échec');
          this.send(conn, { t: 'ack', id: msg.id, ok: false, error: e });
        }
        return;
      }
      case 'context': {
        this.runtime.presenceUpdate(conn.id, { context: msg.context });
        return;
      }
      case 'profile': {
        conn.profile = this.lookupProfile(msg.profileId);
        conn.adminToken = msg.adminToken;
        this.runtime.presenceUpdate(conn.id, { profile: toRef(conn.profile) });
        if (conn.outputId) this.outputs.updateSocketOwner(conn.outputId, conn.id, toRef(conn.profile));
        return;
      }
      case 'output.register': {
        const kind = conn.app === 'agent' ? 'agent' : 'client';
        const id = this.outputs.registerSocket(
          { connId: conn.id, baseUrl: conn.baseUrl, send: (m) => this.send(conn, m) },
          {
            kind,
            deviceId: conn.deviceId,
            name: msg.name || conn.deviceName,
            supportsVolume: msg.supportsVolume,
            host: conn.remoteAddress,
            platform: conn.platform,
            owner: toRef(conn.profile),
          },
        );
        conn.outputId = id;
        this.runtime.presenceUpdate(conn.id, { outputId: id });
        return;
      }
      case 'output.unregister': {
        if (conn.outputId) this.outputs.unregisterSocket(conn.outputId, conn.id, true);
        conn.outputId = null;
        this.runtime.presenceUpdate(conn.id, { outputId: null });
        return;
      }
      case 'output.status': {
        if (!conn.outputId) throw new ProtocolError("Cet appareil n'est pas enregistré comme sortie.");
        this.outputs.socketStatus(conn.outputId, conn.id, {
          seq: msg.seq,
          entryId: msg.entryId,
          state: msg.state,
          positionMs: msg.positionMs,
          durationMs: msg.durationMs,
          volume: msg.volume,
          muted: msg.muted,
          error: msg.error,
          errorKind: msg.errorKind ?? null,
        });
        return;
      }
      case 'output.ended': {
        if (!conn.outputId) throw new ProtocolError("Cet appareil n'est pas enregistré comme sortie.");
        this.outputs.socketEnded(conn.outputId, conn.id, {
          seq: msg.seq,
          entryId: msg.entryId,
          startedNext: msg.startedNext,
        });
        return;
      }
      case 'devices.report':
        this.onDevicesReport(conn, msg.devices);
        return;
      case 'react':
        this.runtime.react(this.actorOf(conn), msg.emoji);
        return;
    }
  }

  private onHello(conn: Conn, msg: HelloMessage): void {
    const first = !conn.identified;
    conn.identified = true;
    conn.deviceId = msg.deviceId;
    conn.deviceName = msg.deviceName.trim() || 'Appareil sans nom';
    conn.platform = msg.platform;
    conn.app = msg.app;
    conn.appVersion = msg.appVersion;
    conn.adminToken = msg.adminToken;
    conn.profile = this.lookupProfile(msg.profileId);
    const ref = toRef(conn.profile);
    if (first) {
      this.runtime.presenceJoin({
        clientId: conn.id,
        profile: ref,
        deviceName: conn.deviceName,
        platform: conn.platform,
        connectedAt: conn.connectedAt,
        outputId: conn.outputId,
        context: msg.context ?? 'salon',
      });
    } else {
      this.runtime.presenceUpdate(conn.id, {
        profile: ref,
        deviceName: conn.deviceName,
        platform: conn.platform,
        context: msg.context ?? 'salon',
      });
    }
    const welcome: WelcomeMessage = {
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      serverVersion: this.ctx.config.version,
      serverTime: Date.now(),
      clientId: conn.id,
      profile: conn.profile,
      session: this.runtime.getState(),
      devices: this.outputs.list(),
      // Sans les événements encore en attente (dont le « a rejoint » de cette connexion) : ils arrivent juste après.
      events: this.runtime.welcomeEvents(50),
      libraryStats: this.libraryStats(),
    };
    this.send(conn, welcome);
  }

  /**
   * devices.report : au plus un rapport traité par connexion et par intervalle ; un rapport reçu entre-temps
   * remplace le précédent et sera traité à la fin de l'intervalle (le plus récent l'emporte).
   */
  private onDevicesReport(conn: Conn, devices: CastDeviceReport[]): void {
    conn.pendingReport = devices;
    if (conn.reportTimer) return;
    const run = () => {
      conn.reportTimer = null;
      const list = conn.pendingReport;
      conn.pendingReport = null;
      if (!list || this.closed || !this.conns.has(conn.id)) return;
      conn.lastReportAt = Date.now();
      this.outputs.reportCastDevices(list).catch((err: unknown) => {
        this.ctx.log.warn({ err, clientId: conn.id }, 'WS : rapport d’enceintes en échec');
      });
    };
    const wait = conn.lastReportAt + this.reportIntervalMs - Date.now();
    if (wait <= 0) {
      run();
      return;
    }
    conn.reportTimer = setTimeout(run, wait);
    conn.reportTimer.unref?.();
  }

  private onClose(conn: Conn): void {
    if (!this.conns.delete(conn.id)) return;
    if (conn.reportTimer) clearTimeout(conn.reportTimer);
    conn.reportTimer = null;
    if (conn.outputId) this.outputs.unregisterSocket(conn.outputId, conn.id, false);
    if (conn.identified) this.runtime.presenceLeave(conn.id);
  }

  /** profiles.changed : noms/couleurs à jour dans la présence, profils supprimés retirés. */
  private refreshProfiles(): void {
    for (const conn of this.conns.values()) {
      if (!conn.identified || !conn.profile) continue;
      const fresh = this.lookupProfile(conn.profile.id);
      const before = JSON.stringify(toRef(conn.profile));
      const after = JSON.stringify(toRef(fresh));
      conn.profile = fresh;
      if (before !== after) {
        this.runtime.presenceUpdate(conn.id, { profile: toRef(fresh) });
        if (conn.outputId) this.outputs.updateSocketOwner(conn.outputId, conn.id, toRef(fresh));
      }
    }
  }

  /** Ping de contrôle ; une connexion muette trop longtemps (veille, Wi-Fi perdu) est coupée. */
  private sweep(): void {
    const now = Date.now();
    for (const conn of this.conns.values()) {
      if (now - conn.lastSeen > this.idleTimeoutMs) {
        this.ctx.log.debug({ clientId: conn.id }, 'WS : connexion muette, fermeture');
        if (conn.socket.terminate) conn.socket.terminate();
        else conn.socket.close(4000, 'Inactivité');
        this.onClose(conn);
        continue;
      }
      try {
        conn.socket.ping?.();
      } catch {
        /* socket en cours de fermeture */
      }
    }
  }
}
