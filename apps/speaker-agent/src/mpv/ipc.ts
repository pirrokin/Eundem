/**
 * Client du protocole JSON IPC de mpv (socket Unix, ou tube nommé \\.\pipe\… sous Windows).
 * Une ligne JSON par message :
 *   → { "command": ["get_property", "pause"], "request_id": 3 }
 *   ← { "request_id": 3, "error": "success", "data": false }
 *   ← { "event": "property-change", "id": 1, "name": "time-pos", "data": 12.5 }
 * `command` peut aussi être un objet à arguments nommés : { "name": "loadfile", "url": …, "flags": "append" }.
 */
import { EventEmitter } from 'node:events';
import { connect, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { errorMessage, isRecord, monotonicNow } from '../util.js';

export interface MpvEvent {
  event: string;
  [key: string]: unknown;
}

export type MpvCommand = readonly unknown[] | Readonly<Record<string, unknown>>;

/** Commande refusée par mpv (champ « error » différent de « success »). */
export class MpvCommandError extends Error {
  readonly code: string;
  readonly command: string;
  constructor(command: string, code: string) {
    super(`mpv a refusé « ${command} » : ${code}`);
    this.name = 'MpvCommandError';
    this.code = code;
    this.command = command;
  }
}

export class MpvClosedError extends Error {
  constructor() {
    super('Connexion à mpv fermée');
    this.name = 'MpvClosedError';
  }
}

/** Commande restée sans réponse dans le délai imparti (mpv figé ?). */
export class MpvTimeoutError extends Error {
  readonly command: string;
  constructor(command: string) {
    super(`mpv ne répond pas (« ${command} »)`);
    this.name = 'MpvTimeoutError';
    this.command = command;
  }
}

type IpcEvents = {
  event: [ev: MpvEvent];
  property: [name: string, value: unknown, id: number];
  /** Commande sans réponse ; `streak` = commandes restées sans réponse d'affilée (remis à zéro à chaque réponse). */
  timeout: [command: string, streak: number];
  close: [];
};

interface Pending {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  label: string;
}

const MAX_BUFFER = 4 * 1024 * 1024;

function commandLabel(cmd: MpvCommand): string {
  if (Array.isArray(cmd)) return String(cmd[0] ?? '?');
  const name = (cmd as Readonly<Record<string, unknown>>).name;
  return typeof name === 'string' ? name : '?';
}

function connectOnce(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const onError = (err: Error): void => {
      socket.destroy();
      reject(err);
    };
    socket.once('error', onError);
    socket.once('connect', () => {
      socket.off('error', onError);
      resolve(socket);
    });
  });
}

export interface MpvConnectOptions {
  /** Délai total pour joindre mpv (il crée son socket quelques ms après son lancement). */
  timeoutMs?: number;
  retryDelayMs?: number;
  signal?: AbortSignal;
  commandTimeoutMs?: number;
}

export class MpvIpcClient extends EventEmitter<IpcEvents> {
  readonly path: string;
  private readonly socket: Socket;
  private readonly commandTimeoutMs: number;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  private nextRequestId = 1;
  private nextObserveId = 1;
  private timeoutStreak = 0;
  private closed = false;

  private constructor(path: string, socket: Socket, commandTimeoutMs: number) {
    super();
    this.path = path;
    this.socket = socket;
    this.commandTimeoutMs = commandTimeoutMs;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('error', () => {
      // « close » suit toujours.
    });
    socket.on('close', () => this.onClose());
  }

  /** Se connecte à mpv, en réessayant jusqu'à `timeoutMs` (le socket n'existe pas tout de suite). */
  static async connect(path: string, opts: MpvConnectOptions = {}): Promise<MpvIpcClient> {
    const deadline = monotonicNow() + (opts.timeoutMs ?? 10_000);
    for (;;) {
      if (opts.signal?.aborted) throw new Error('connexion à mpv annulée');
      try {
        const socket = await connectOnce(path);
        if (opts.signal?.aborted) {
          socket.destroy();
          throw new Error('connexion à mpv annulée');
        }
        return new MpvIpcClient(path, socket, opts.commandTimeoutMs ?? 10_000);
      } catch (err) {
        if (opts.signal?.aborted) throw new Error('connexion à mpv annulée');
        if (monotonicNow() >= deadline) throw new Error(`mpv injoignable sur ${path} (${errorMessage(err)})`);
      }
      try {
        await delay(opts.retryDelayMs ?? 100, undefined, { signal: opts.signal });
      } catch {
        throw new Error('connexion à mpv annulée');
      }
    }
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /** Envoie une commande ; résout avec le champ « data » de la réponse. */
  command(cmd: MpvCommand, opts: { timeoutMs?: number } = {}): Promise<unknown> {
    if (this.closed) return Promise.reject(new MpvClosedError());
    const id = this.nextRequestId++;
    const label = commandLabel(cmd);
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.timeoutStreak++;
        reject(new MpvTimeoutError(label));
        this.emit('timeout', label, this.timeoutStreak);
      }, opts.timeoutMs ?? this.commandTimeoutMs);
      this.pending.set(id, { resolve, reject, timer, label });
      this.socket.write(`${JSON.stringify({ command: cmd, request_id: id })}\n`);
    });
  }

  getProperty(name: string): Promise<unknown> {
    return this.command(['get_property', name]);
  }

  async setProperty(name: string, value: unknown): Promise<void> {
    await this.command(['set_property', name, value]);
  }

  /** Observe une propriété : mpv envoie sa valeur actuelle puis chaque changement (événement « property »). */
  async observe(name: string): Promise<number> {
    const id = this.nextObserveId++;
    await this.command(['observe_property', id, name]);
    return id;
  }

  close(): void {
    if (this.closed) return;
    this.socket.destroy();
    this.onClose();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf('\n');
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.onLine(line);
      nl = this.buffer.indexOf('\n');
    }
    if (this.buffer.length > MAX_BUFFER) this.buffer = '';
  }

  private onLine(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(msg)) return;
    if (typeof msg.event === 'string') {
      const ev = msg as MpvEvent;
      if (ev.event === 'property-change' && typeof ev.name === 'string') {
        this.emit('property', ev.name, ev.data ?? null, typeof ev.id === 'number' ? ev.id : 0);
      }
      this.emit('event', ev);
      return;
    }
    if (typeof msg.request_id === 'number' && typeof msg.error === 'string') {
      // Toute réponse, même tardive, prouve que mpv traite encore les commandes.
      this.timeoutStreak = 0;
      const pending = this.pending.get(msg.request_id);
      if (!pending) return;
      this.pending.delete(msg.request_id);
      clearTimeout(pending.timer);
      if (msg.error === 'success') pending.resolve(msg.data ?? null);
      else pending.reject(new MpvCommandError(pending.label, msg.error));
    }
  }

  private onClose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new MpvClosedError());
    }
    this.pending.clear();
    this.emit('close');
  }
}
