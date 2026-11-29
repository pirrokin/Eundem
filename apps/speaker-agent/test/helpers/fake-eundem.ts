/**
 * Faux serveur Eundem (WebSocket /api/ws via le paquet « ws ») : welcome, pong, journal des messages reçus.
 * Il juge les rapports de la sortie avec les règles du vrai moteur (apps/server/src/session/engine.ts, outputStatus /
 * outputEnded) : un output.status est retenu si son entrée est l'entrée courante et seq ≥ statusSeqMin, un
 * output.ended si seq ≥ endedSeqMin. Les seuils suivent les output.sync envoyés : changement d'entrée ou de seekSeq
 * → les deux seuils ; changement de lecture/pause → statusSeqMin.
 */
import {
  DEFAULT_SESSION_SETTINGS,
  PROTOCOL_VERSION,
  type ClientMessage,
  type OutputSyncMessage,
  type ServerMessage,
  type SessionState,
  type Track,
  type WelcomeMessage,
} from '@eundem/shared';
import { WebSocketServer, type WebSocket } from 'ws';
import { waitUntil } from './util.js';

export function makeTrack(id: string, title: string, durationMs = 180_000): Track {
  return {
    id,
    title,
    artist: 'Artiste test',
    artistId: 'ar1',
    albumArtist: 'Artiste test',
    album: 'Album test',
    albumId: 'al1',
    trackNo: 1,
    discNo: 1,
    year: 2024,
    genre: 'Pop',
    durationMs,
    codec: 'mp3',
    bitrate: 320,
    sampleRate: 44100,
    sizeBytes: 4_000_000,
    coverId: null,
    colors: null,
    hasLyrics: false,
    addedAt: 0,
    playCount: 0,
    zoneId: 'z1',
    favorite: false,
  };
}

export function makeSession(outputId: string | null, version = 1): SessionState {
  return {
    version,
    current: null,
    queue: [],
    history: [],
    playback: { status: 'idle', positionMs: 0, positionUpdatedAt: 0, durationMs: 0, volume: 1, muted: false, error: null },
    outputId,
    outputState: outputId ? 'ready' : 'none',
    settings: DEFAULT_SESSION_SETTINGS,
    listeners: [],
    skipVotes: [],
    skipVotesNeeded: 0,
  };
}

export function makeSync(p: Partial<OutputSyncMessage> & { seq: number; entryId: string | null }): OutputSyncMessage {
  return {
    t: 'output.sync',
    track: null,
    url: null,
    playing: true,
    positionMs: 0,
    at: Date.now(),
    seekSeq: 0,
    volume: 1,
    muted: false,
    next: null,
    crossfadeMs: 0,
    ...p,
  };
}

type ByType<T extends ClientMessage['t']> = Extract<ClientMessage, { t: T }>;

export interface Received {
  msg: ClientMessage;
  connection: number;
  /** output.status / output.ended : retenu par les règles du vrai serveur ; null pour les autres messages. */
  accepted: boolean | null;
}

export class FakeEundemServer {
  readonly url: string;
  readonly received: Received[] = [];
  /** Décalage de l'horloge du faux serveur par rapport à Date.now(). */
  clockOffsetMs = 0;
  /** outputId du Salon annoncé dans le welcome. */
  welcomeOutputId: string | null = null;
  /** Seuils du vrai moteur (voir l'en-tête). */
  statusSeqMin = 0;
  endedSeqMin = 0;
  private lastSync: OutputSyncMessage | null = null;
  private readonly wss: WebSocketServer;
  private sockets: WebSocket[] = [];
  private connectionCount = 0;

  private constructor(wss: WebSocketServer, url: string) {
    this.wss = wss;
    this.url = url;
    wss.on('connection', (ws) => this.onConnection(ws));
  }

  static async start(): Promise<FakeEundemServer> {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/api/ws' });
    await new Promise<void>((resolve, reject) => {
      wss.once('listening', () => resolve());
      wss.once('error', reject);
    });
    const addr = wss.address();
    if (!addr || typeof addr === 'string') throw new Error('adresse inattendue');
    return new FakeEundemServer(wss, `http://127.0.0.1:${addr.port}`);
  }

  now(): number {
    return Date.now() + this.clockOffsetMs;
  }

  get connections(): number {
    return this.connectionCount;
  }

  get openSockets(): number {
    return this.sockets.length;
  }

  /** Dernier output.sync envoyé. */
  get sync(): OutputSyncMessage | null {
    return this.lastSync;
  }

  send(msg: ServerMessage): void {
    if (msg.t === 'output.sync') this.trackSync(msg);
    for (const s of this.sockets) s.send(JSON.stringify(msg));
  }

  /**
   * Transfert vers une autre sortie, dans l'ordre du vrai serveur (manager.ts releaseOutput puis diffusion
   * différée) : output.sync de libération (même état, en pause, seq suivant) puis session avec la nouvelle sortie.
   */
  releaseTo(outputId: string, version = 2): void {
    const last = this.lastSync;
    if (last) this.send({ ...last, seq: last.seq + 1, playing: false, at: this.now() });
    this.send({ t: 'session', state: makeSession(outputId, version) });
  }

  messages<T extends ClientMessage['t']>(t: T): ByType<T>[] {
    return this.received.filter((r) => r.msg.t === t).map((r) => r.msg as ByType<T>);
  }

  /** Rapports (output.status / output.ended) que le vrai serveur aurait ignorés. */
  rejected<T extends 'output.status' | 'output.ended'>(t: T): ByType<T>[] {
    return this.received.filter((r) => r.msg.t === t && r.accepted === false).map((r) => r.msg as ByType<T>);
  }

  /** Attend un message de type `t` (vérifiant `predicate`) parmi ceux reçus à partir de l'indice `from`. */
  async waitFor<T extends ClientMessage['t']>(
    t: T,
    predicate: (m: ByType<T>) => boolean = () => true,
    opts: { from?: number; timeoutMs?: number; accepted?: boolean } = {},
  ): Promise<ByType<T>> {
    const found = await waitUntil(
      () =>
        this.received
          .slice(opts.from ?? 0)
          .find((r) => r.msg.t === t && (opts.accepted === undefined || r.accepted === opts.accepted) && predicate(r.msg as ByType<T>)),
      { timeoutMs: opts.timeoutMs, message: `message ${t}${opts.accepted ? ' retenu par le serveur' : ''}` },
    );
    return found.msg as ByType<T>;
  }

  /** Comme waitFor, mais seulement parmi les rapports que le vrai serveur aurait retenus. */
  waitForAccepted<T extends 'output.status' | 'output.ended'>(
    t: T,
    predicate: (m: ByType<T>) => boolean = () => true,
    opts: { from?: number; timeoutMs?: number } = {},
  ): Promise<ByType<T>> {
    return this.waitFor(t, predicate, { ...opts, accepted: true });
  }

  /** Coupe brutalement les connexions (le client doit se reconnecter). */
  dropConnections(): void {
    for (const s of this.sockets) s.terminate();
    this.sockets = [];
  }

  async close(): Promise<void> {
    this.dropConnections();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }

  private trackSync(s: OutputSyncMessage): void {
    const prev = this.lastSync;
    if (!prev || prev.entryId !== s.entryId || prev.seekSeq !== s.seekSeq) {
      this.statusSeqMin = s.seq;
      this.endedSeqMin = s.seq;
    } else if (prev.playing !== s.playing) {
      this.statusSeqMin = s.seq;
    }
    this.lastSync = s;
  }

  /** engine.ts : outputStatus / outputEnded. */
  private judge(msg: ClientMessage): boolean | null {
    const current = this.lastSync?.entryId ?? null;
    if (msg.t === 'output.status') return current !== null && msg.entryId === current && msg.seq >= this.statusSeqMin;
    if (msg.t === 'output.ended') return current !== null && msg.entryId === current && msg.seq >= this.endedSeqMin;
    return null;
  }

  private welcome(): WelcomeMessage {
    return {
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      serverVersion: '0.1.0-test',
      serverTime: this.now(),
      clientId: `c${this.connectionCount}`,
      profile: null,
      session: makeSession(this.welcomeOutputId),
      devices: [],
      events: [],
      libraryStats: { tracks: 0, albums: 0, artists: 0, genres: 0, playlists: 0, durationMs: 0, sizeBytes: 0 },
    };
  }

  private onConnection(ws: WebSocket): void {
    const connection = ++this.connectionCount;
    this.sockets.push(ws);
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8')) as ClientMessage;
      this.received.push({ msg, connection, accepted: this.judge(msg) });
      if (msg.t === 'hello') ws.send(JSON.stringify(this.welcome()));
      else if (msg.t === 'ping') ws.send(JSON.stringify({ t: 'pong', id: msg.id, clientTime: msg.clientTime, serverTime: this.now() }));
    });
    ws.on('close', () => {
      this.sockets = this.sockets.filter((s) => s !== ws);
    });
  }
}
