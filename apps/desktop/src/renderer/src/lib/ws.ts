/**
 * Client WebSocket du protocole Eundem (packages/shared/src/protocol.ts).
 *  - `hello` à l'ouverture (deviceId stable, plateforme, profil, jeton admin) → statut « open » à la réception de `welcome` ;
 *  - reconnexion à 1, 2, 5, 10 puis 30 s ; chien de garde (aucun message depuis 30 s → reconnexion) ;
 *  - ping toutes les 10 s (5 rapides au démarrage) → décalage d'horloge au plus petit RTT (lib/clock) ;
 *  - `command()` : promesse résolue par l'`ack` correspondant (délai 8 s) ;
 *  - abonnements typés : `ws.on('session', (m) => …)`.
 */
import {
  PROTOCOL_VERSION,
  WS_PATH,
  type ClientMessage,
  type HelloMessage,
  type ServerMessage,
  type SessionCommand,
} from '@eundem/shared';
import { recordPong, seedClock } from './clock';
import { ApiError } from './errors';

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed';

export interface WsSnapshot {
  status: WsStatus;
  /** Nombre d'échecs consécutifs (0 une fois connecté). */
  attempt: number;
  /** Prochaine tentative (ms epoch) si déconnecté. */
  nextRetryAt: number | null;
  clientId: string | null;
}

export type ServerMessageType = ServerMessage['t'];
export type ServerMessageOf<K extends ServerMessageType> = Extract<ServerMessage, { t: K }>;

const RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000];
const PING_INTERVAL_MS = 10_000;
const WATCHDOG_MS = 30_000;
const COMMAND_TIMEOUT_MS = 8000;

/** Champs variables du `hello` (le reste est fixé par le client). */
export type HelloProvider = () => Omit<HelloMessage, 't' | 'protocol'>;

interface Pending {
  resolve: () => void;
  reject: (err: ApiError) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Convertit l'adresse HTTP du serveur en URL WebSocket (`''` = même origine). */
export function wsUrlFor(baseUrl: string): string {
  if (!baseUrl) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${WS_PATH}`;
  }
  const u = new URL(baseUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = WS_PATH;
  u.search = '';
  u.hash = '';
  return u.toString();
}

class WsClient {
  private socket: WebSocket | null = null;
  private url: string | null = null;
  private snapshot: WsSnapshot = { status: 'idle', attempt: 0, nextRetryAt: null, clientId: null };
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private burstTimers: Array<ReturnType<typeof setTimeout>> = [];
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private pingId = 0;
  private cmdSeq = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly handlers = new Map<string, Set<(msg: ServerMessage) => void>>();
  private readonly anyHandlers = new Set<(msg: ServerMessage) => void>();
  private readonly statusListeners = new Set<() => void>();
  private helloProvider: HelloProvider | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.reconnectSoon());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.reconnectSoon();
      });
    }
  }

  /* ------------------------------------------------------------ État */

  getSnapshot = (): WsSnapshot => this.snapshot;

  subscribeStatus = (cb: () => void): (() => void) => {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  };

  get isOpen(): boolean {
    return this.snapshot.status === 'open';
  }

  private setSnapshot(patch: Partial<WsSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const cb of [...this.statusListeners]) cb();
  }

  setHelloProvider(provider: HelloProvider): void {
    this.helloProvider = provider;
  }

  /* ------------------------------------------------------ Connexion */

  connect(url: string): void {
    if (this.url === url && this.socket && this.snapshot.status !== 'closed') return;
    this.url = url;
    this.setSnapshot({ attempt: 0 });
    this.open();
  }

  disconnect(): void {
    this.url = null;
    this.clearTimers();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close(1000, 'Déconnexion');
      } catch {
        /* déjà fermée */
      }
    }
    this.rejectAll();
    this.setSnapshot({ status: 'idle', nextRetryAt: null, clientId: null, attempt: 0 });
  }

  /** Nouvelle tentative immédiate (bouton « Réessayer »). */
  reconnectNow(): void {
    if (!this.url) return;
    if (this.snapshot.status === 'open' || this.snapshot.status === 'connecting') return;
    this.open();
  }

  private reconnectSoon(): void {
    if (this.url && this.snapshot.status === 'closed') this.open();
  }

  /** Renvoie `hello` (changement de profil, de jeton admin, de nom d'appareil). */
  resendHello(): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) this.sendHello();
  }

  private open(): void {
    if (!this.url) return;
    this.clearTimers();
    const previous = this.socket;
    if (previous) {
      previous.onopen = previous.onmessage = previous.onclose = previous.onerror = null;
      try {
        previous.close();
      } catch {
        /* ignore */
      }
    }
    this.setSnapshot({ status: 'connecting', nextRetryAt: null });
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.socket = null;
      this.scheduleRetry();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.sendHello();
      this.startPings();
      this.armWatchdog();
    };
    socket.onmessage = (ev) => {
      if (this.socket !== socket) return;
      this.armWatchdog();
      if (typeof ev.data !== 'string') return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(ev.data) as ServerMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof (msg as { t?: unknown }).t !== 'string') return;
      this.dispatch(msg);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearTimers();
      this.rejectAll();
      this.scheduleRetry();
    };
    socket.onerror = () => {
      /* onclose suit toujours */
    };
  }

  private scheduleRetry(): void {
    if (!this.url) return;
    const attempt = this.snapshot.attempt;
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!;
    const nextRetryAt = Date.now() + delay;
    this.setSnapshot({ status: 'closed', attempt: attempt + 1, nextRetryAt, clientId: null });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  private sendHello(): void {
    const fields = this.helloProvider?.();
    if (!fields) return;
    this.rawSend({ t: 'hello', protocol: PROTOCOL_VERSION, ...fields });
  }

  private startPings(): void {
    const ping = () => this.rawSend({ t: 'ping', id: ++this.pingId, clientTime: Date.now() });
    this.burstTimers = [0, 300, 600, 900, 1200].map((d) => setTimeout(ping, d));
    this.pingTimer = setInterval(ping, PING_INTERVAL_MS);
  }

  private armWatchdog(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      // Connexion muette (veille, Wi-Fi perdu) : on force la reconnexion.
      const s = this.socket;
      if (s) {
        this.socket = null;
        s.onopen = s.onmessage = s.onclose = s.onerror = null;
        try {
          s.close();
        } catch {
          /* ignore */
        }
        this.clearTimers();
        this.rejectAll();
        this.scheduleRetry();
      }
    }, WATCHDOG_MS);
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.watchdog) clearTimeout(this.watchdog);
    for (const t of this.burstTimers) clearTimeout(t);
    this.retryTimer = null;
    this.pingTimer = null;
    this.watchdog = null;
    this.burstTimers = [];
  }

  private rejectAll(): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ApiError('offline'));
      this.pending.delete(id);
    }
  }

  /* ------------------------------------------------------- Messages */

  private dispatch(msg: ServerMessage): void {
    switch (msg.t) {
      case 'welcome':
        seedClock(msg.serverTime);
        this.setSnapshot({ status: 'open', attempt: 0, nextRetryAt: null, clientId: msg.clientId });
        break;
      case 'pong':
        recordPong(msg.clientTime, msg.serverTime);
        break;
      case 'ack': {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.ok) p.resolve();
          else p.reject(new ApiError(msg.error?.code ?? 'internal', msg.error?.message));
        }
        break;
      }
      default:
        break;
    }
    const set = this.handlers.get(msg.t);
    if (set) {
      for (const cb of [...set]) {
        try {
          cb(msg);
        } catch (err) {
          console.error(`[eundem] abonné WS « ${msg.t} » en erreur`, err);
        }
      }
    }
    for (const cb of [...this.anyHandlers]) {
      try {
        cb(msg);
      } catch (err) {
        console.error('[eundem] abonné WS en erreur', err);
      }
    }
  }

  private rawSend(msg: ClientMessage): boolean {
    const s = this.socket;
    if (!s || s.readyState !== WebSocket.OPEN) return false;
    try {
      s.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** Envoie un message (après `welcome`, sauf `hello`/`ping`). Retourne false si la connexion n'est pas prête. */
  send(msg: ClientMessage): boolean {
    if (this.snapshot.status !== 'open') return false;
    return this.rawSend(msg);
  }

  /** Commande du Salon : résolue à l'`ack` positif, rejetée (ApiError, message français) sinon. */
  command(cmd: SessionCommand, timeoutMs = COMMAND_TIMEOUT_MS): Promise<void> {
    if (this.snapshot.status !== 'open') return Promise.reject(new ApiError('offline'));
    const id = `c${Date.now().toString(36)}${(++this.cmdSeq).toString(36)}`;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ApiError('timeout'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.rawSend({ t: 'cmd', id, cmd })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new ApiError('offline'));
      }
    });
  }

  /** Abonnement typé à un type de message serveur. */
  on<K extends ServerMessageType>(type: K, cb: (msg: ServerMessageOf<K>) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    const handler = cb as (msg: ServerMessage) => void;
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }

  onAny(cb: (msg: ServerMessage) => void): () => void {
    this.anyHandlers.add(cb);
    return () => this.anyHandlers.delete(cb);
  }
}

/** Client WebSocket unique de l'appli. */
export const ws = new WsClient();
