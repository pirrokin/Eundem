/**
 * Faux mpv : serveur JSON IPC (tube nommé Windows / socket Unix) qui simule le comportement utile de mpv —
 * playlist avec playlist_entry_id, loadfile replace/append (arguments positionnels ou nommés, option start=),
 * start-file / file-loaded / playback-restart / end-file / idle, propriétés observées, seek, stop, playlist-clear.
 * `script` : commandes à refuser (erreur, sans effet) ou à laisser sans réponse (mpv figé).
 */
import { unlink } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { uniqueIpcPath, waitUntil } from './util.js';

export interface FakeEntry {
  id: number;
  url: string;
  options: Record<string, string>;
}

export interface ReceivedCommand {
  name: string;
  args: unknown[];
  named: Record<string, unknown> | null;
}

type PropValue = number | boolean | string | null;

/** Comportement imposé aux `times` prochaines commandes vérifiant `match` : refus (« error ») ou silence (« stall »). */
export interface ScriptedFailure {
  match: (c: ReceivedCommand) => boolean;
  reply: 'error' | 'stall';
  times: number;
}

/** Filtre pratique : `set_property <name>`. */
export const setProperty =
  (name: string) =>
  (c: ReceivedCommand): boolean =>
    c.name === 'set_property' && c.args[0] === name;

function parseOptions(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v === 'string') {
    for (const pair of v.split(',')) {
      const i = pair.indexOf('=');
      if (i > 0) out[pair.slice(0, i)] = pair.slice(i + 1);
    }
  } else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) out[k] = String(val);
  }
  return out;
}

export class FakeMpv {
  readonly path: string;
  readonly commands: ReceivedCommand[] = [];
  playlist: FakeEntry[] = [];
  currentIndex = -1;
  props: Record<string, PropValue> = {
    'time-pos': null,
    duration: null,
    pause: false,
    'idle-active': true,
    'eof-reached': false,
    'paused-for-cache': false,
    seeking: false,
    volume: 100,
    mute: false,
    'mpv-version': 'mpv 0.40.0 (faux)',
  };
  /** Durée (s) annoncée pour chaque fichier chargé. */
  durationSec = 180;
  loadDelayMs = 5;
  /** false : simule un mpv < 0.33 (pas de playlist_entry_id). */
  includeEntryIds = true;
  /** Échecs scriptés (voir ScriptedFailure). */
  readonly script: ScriptedFailure[] = [];
  private readonly server: Server;
  private readonly clients = new Set<Socket>();
  private observers: Array<{ socket: Socket; id: number; name: string }> = [];
  private nextId = 1;

  private constructor(path: string, server: Server) {
    this.path = path;
    this.server = server;
    server.on('connection', (socket) => this.onConnection(socket));
  }

  static async start(path: string = uniqueIpcPath('fake-mpv')): Promise<FakeMpv> {
    const server = createServer();
    const fake = new FakeMpv(path, server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.off('error', reject);
        resolve();
      });
    });
    return fake;
  }

  get current(): FakeEntry | null {
    return this.currentIndex >= 0 ? (this.playlist[this.currentIndex] ?? null) : null;
  }

  get connectionCount(): number {
    return this.clients.size;
  }

  async close(): Promise<void> {
    this.dropClients();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    if (process.platform !== 'win32') await unlink(this.path).catch(() => undefined);
  }

  /** Simule un plantage de mpv : coupe les connexions IPC et oublie la playlist. */
  dropClients(): void {
    for (const c of this.clients) c.destroy();
    this.clients.clear();
    this.observers = [];
    this.playlist = [];
    this.currentIndex = -1;
  }

  /* ------------------------------------------------------------ pilotage */

  setProp(name: string, value: PropValue): void {
    this.props[name] = value;
    for (const o of this.observers) {
      if (o.name !== name) continue;
      this.write(o.socket, value === null ? { event: 'property-change', id: o.id, name } : { event: 'property-change', id: o.id, name, data: value });
    }
  }

  emitEvent(ev: Record<string, unknown>): void {
    for (const c of this.clients) this.write(c, ev);
  }

  /** Fin naturelle du fichier courant : mpv enchaîne sur l'entrée suivante de la playlist s'il y en a une. */
  finishCurrent(): void {
    const entry = this.current;
    if (!entry) throw new Error('rien ne joue');
    this.emitEvent(this.withId({ event: 'end-file', reason: 'eof' }, entry.id));
    this.advance();
  }

  /** Échec d'ouverture du fichier courant (mpv passe alors à l'entrée suivante). */
  failCurrent(error = 'loading failed'): void {
    const entry = this.current;
    if (!entry) throw new Error('rien ne joue');
    this.emitEvent(this.withId({ event: 'end-file', reason: 'error', file_error: error }, entry.id));
    this.advance();
  }

  loads(flags?: 'replace' | 'append'): ReceivedCommand[] {
    return this.commands.filter((c) => c.name === 'loadfile' && (!flags || commandFlags(c) === flags));
  }

  count(predicate: (c: ReceivedCommand) => boolean): number {
    return this.commands.filter(predicate).length;
  }

  /** Attend une commande vérifiant `predicate` parmi celles reçues à partir de l'indice `from`. */
  async waitForCommand(
    predicate: (c: ReceivedCommand) => boolean,
    opts: { from?: number; timeoutMs?: number; message?: string } = {},
  ): Promise<ReceivedCommand> {
    return waitUntil(() => this.commands.slice(opts.from ?? 0).find(predicate), {
      timeoutMs: opts.timeoutMs,
      message: opts.message ?? 'commande mpv',
    });
  }

  /* ------------------------------------------------------------- interne */

  private withId(ev: Record<string, unknown>, id: number): Record<string, unknown> {
    return this.includeEntryIds ? { ...ev, playlist_entry_id: id } : ev;
  }

  private write(socket: Socket, msg: object): void {
    if (!socket.destroyed) socket.write(`${JSON.stringify(msg)}\n`);
  }

  private onConnection(socket: Socket): void {
    this.clients.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) this.onLine(socket, line);
        nl = buffer.indexOf('\n');
      }
    });
    socket.on('close', () => {
      this.clients.delete(socket);
      this.observers = this.observers.filter((o) => o.socket !== socket);
    });
    socket.on('error', () => undefined);
  }

  private onLine(socket: Socket, line: string): void {
    const msg = JSON.parse(line) as { command: unknown; request_id?: number };
    const requestId = msg.request_id ?? 0;
    const reply = (data?: unknown, error = 'success'): void =>
      this.write(socket, data === undefined ? { request_id: requestId, error } : { request_id: requestId, error, data });
    let cmd: ReceivedCommand;
    if (Array.isArray(msg.command)) cmd = { name: String(msg.command[0]), args: msg.command.slice(1), named: null };
    else {
      const named = msg.command as Record<string, unknown>;
      cmd = { name: String(named.name), args: [], named };
    }
    this.commands.push(cmd);

    const scripted = this.script.find((s) => s.times > 0 && s.match(cmd));
    if (scripted) {
      scripted.times--;
      if (scripted.reply === 'error') reply(undefined, 'error running command');
      return;
    }

    switch (cmd.name) {
      case 'observe_property': {
        const [id, name] = cmd.args as [number, string];
        this.observers.push({ socket, id, name });
        reply();
        const value = this.props[name] ?? null;
        this.write(socket, value === null ? { event: 'property-change', id, name } : { event: 'property-change', id, name, data: value });
        return;
      }
      case 'get_property': {
        const value = this.props[String(cmd.args[0])];
        if (value === null || value === undefined) reply(undefined, 'property unavailable');
        else reply(value);
        return;
      }
      case 'set_property':
        this.setProp(String(cmd.args[0]), cmd.args[1] as PropValue);
        reply();
        return;
      case 'loadfile': {
        const url = String(cmd.named ? cmd.named.url : cmd.args[0]);
        const flags = commandFlags(cmd);
        const entry: FakeEntry = { id: this.nextId++, url, options: parseOptions(cmd.named?.options) };
        // mpv < 0.33 ne renvoie rien pour loadfile.
        const result = this.includeEntryIds ? { playlist_entry_id: entry.id } : undefined;
        if (flags === 'append') {
          this.playlist.push(entry);
          reply(result);
          return;
        }
        const prev = this.current;
        this.playlist = [entry];
        this.currentIndex = -1;
        reply(result);
        if (prev) this.emitEvent(this.withId({ event: 'end-file', reason: 'stop' }, prev.id));
        this.startEntry(0);
        return;
      }
      case 'seek': {
        reply();
        this.emitEvent({ event: 'seek' });
        this.setProp('time-pos', Number(cmd.args[0]));
        this.emitEvent({ event: 'playback-restart' });
        return;
      }
      case 'stop': {
        const prev = this.current;
        this.playlist = [];
        this.currentIndex = -1;
        reply();
        if (prev) this.emitEvent(this.withId({ event: 'end-file', reason: 'stop' }, prev.id));
        this.setProp('time-pos', null);
        this.setProp('duration', null);
        this.setProp('idle-active', true);
        this.emitEvent({ event: 'idle' });
        return;
      }
      case 'playlist-clear': {
        const cur = this.current;
        this.playlist = cur ? [cur] : [];
        this.currentIndex = cur ? 0 : -1;
        reply();
        return;
      }
      case 'quit':
        reply();
        this.emitEvent({ event: 'shutdown' });
        setTimeout(() => this.dropClients(), 5);
        return;
      default:
        reply(undefined, 'invalid parameter');
    }
  }

  private startEntry(index: number): void {
    this.currentIndex = index;
    const entry = this.playlist[index];
    if (!entry) return;
    this.setProp('idle-active', false);
    this.emitEvent(this.withId({ event: 'start-file' }, entry.id));
    setTimeout(() => {
      if (this.current !== entry) return;
      this.setProp('duration', this.durationSec);
      this.setProp('time-pos', Number(entry.options.start ?? 0));
      this.emitEvent({ event: 'file-loaded' });
      this.emitEvent({ event: 'playback-restart' });
    }, this.loadDelayMs);
  }

  private advance(): void {
    const next = this.currentIndex + 1;
    if (next < this.playlist.length) {
      this.startEntry(next);
      return;
    }
    this.currentIndex = -1;
    this.setProp('time-pos', null);
    this.setProp('duration', null);
    this.setProp('idle-active', true);
    this.emitEvent({ event: 'idle' });
  }
}

export function commandFlags(c: ReceivedCommand): string {
  return String((c.named ? c.named.flags : c.args[1]) ?? 'replace');
}

export function commandUrl(c: ReceivedCommand): string {
  return String(c.named ? c.named.url : c.args[0]);
}

export function commandStart(c: ReceivedCommand): number | null {
  const start = parseOptions(c.named?.options).start;
  return start === undefined ? null : Number(start);
}
