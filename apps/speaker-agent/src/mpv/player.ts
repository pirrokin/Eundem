/**
 * Lecteur mpv piloté en JSON IPC.
 *  - lance mpv (--idle --no-video --input-ipc-server=…) ou rejoint un mpv existant, et le relance s'il meurt ;
 *  - observe time-pos / duration / pause / idle-active / eof-reached / paused-for-cache / seeking / volume / mute ;
 *  - suit les entrées de la playlist mpv par leur `playlist_entry_id` (mpv ≥ 0.33) : la playlist contient au plus
 *    l'entrée courante et l'entrée préchargée (« loadfile … append ») ;
 *  - traduit start-file / file-loaded / end-file en événements : started, ended (avec l'entrée enchaînée), error ;
 *  - commandes : l'instantané est mis à jour tout de suite (de façon optimiste) puis annulé si mpv refuse la commande
 *    ou ne répond pas — la réconciliation la renverra ; arrêt et retrait du préchargement ne comptent qu'une fois
 *    confirmés ;
 *  - mpv figé (plusieurs commandes d'affilée sans réponse) : processus tué (SIGKILL) puis relancé.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { once } from 'node:events';
import { unlink } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { clamp } from '@eundem/shared';
import { Backoff } from '../backoff.js';
import type { Logger } from '../log.js';
import { PlayerBase, type LoadOptions, type PlayerEntry, type PlayerPhase, type PlayerSnapshot } from '../player.js';
import { errorMessage, formatDelay, isRecord, monotonicNow } from '../util.js';
import { MpvIpcClient, MpvTimeoutError, type MpvEvent } from './ipc.js';
import { buildMpvArgs, defaultIpcPath, mpvEnvironment } from './options.js';

export const OBSERVED_PROPERTIES = [
  'time-pos',
  'duration',
  'pause',
  'idle-active',
  'eof-reached',
  'paused-for-cache',
  'seeking',
  'volume',
  'mute',
] as const;

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface MpvPlayerOptions {
  log: Logger;
  /** true (défaut) : lancer mpv ; false : rejoindre un mpv déjà lancé sur `ipcPath` (tests, mpv lancé à la main). */
  spawn?: boolean;
  mpvPath?: string;
  ipcPath?: string;
  audioDevice?: string | null;
  verbose?: boolean;
  extraArgs?: readonly string[];
  /** Attente entre deux relances de mpv (défaut 1 s → 30 s). */
  restartMinMs?: number;
  restartMaxMs?: number;
  connectTimeoutMs?: number;
  /** Délai de réponse d'une commande (défaut 10 s). */
  commandTimeoutMs?: number;
  /** Commandes d'affilée sans réponse au-delà desquelles mpv est jugé figé et relancé (défaut 2). */
  maxCommandTimeouts?: number;
  /** Après une fin de fichier, délai d'attente du démarrage de l'entrée préchargée (défaut 1,5 s). */
  endedWaitMs?: number;
  spawnImpl?: SpawnFn;
}

interface Tracked extends PlayerEntry {
  mpvId: number | null;
  /** Sa fin (end-file) a été traitée. */
  ended: boolean;
}

interface IdState {
  started: boolean;
  loaded: boolean;
  end: { reason: string; error: string | null } | null;
}

interface PendingEnd {
  entryId: string;
  positionMs: number;
  durationMs: number;
  timer: NodeJS.Timeout;
}

/** Messages d'erreur de mpv (mpv_error_string) traduits. */
export function describeFileError(code: string | null): string {
  switch (code) {
    case 'loading failed':
      return 'échec du chargement du flux';
    case 'unrecognized file format':
      return 'format de fichier non reconnu';
    case 'audio output initialization failed':
      return 'sortie audio indisponible';
    case 'no audio or video data played':
      return 'aucun son lisible (sortie audio indisponible ?)';
    case 'not supported':
      return 'format non pris en charge';
    case null:
    case '':
      return 'lecture impossible';
    default:
      return `lecture impossible (${code})`;
  }
}

function spawnErrorReason(err: Error, mpvPath: string): string {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') {
    const install = process.platform === 'win32' ? 'installez-le (https://mpv.io)' : 'installez-le (sudo apt install mpv)';
    return `mpv introuvable (« ${mpvPath} ») : ${install} ou indiquez son chemin avec --mpv`;
  }
  if (code === 'EACCES') return `mpv n'est pas exécutable (« ${mpvPath} »)`;
  return `impossible de lancer mpv (${err.message})`;
}

function exitDescription(code: number | null, signal: NodeJS.Signals | null): string {
  return `mpv s'est arrêté (${signal ? `signal ${signal}` : `code ${code ?? '?'}`})`;
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isRunning(c: ChildProcess): boolean {
  return c.exitCode === null && c.signalCode === null;
}

/** Arrête le processus : SIGTERM, puis SIGKILL s'il n'a pas quitté au bout de 2 s ; SIGKILL d'emblée si `force`. */
function terminate(child: ChildProcess, force: boolean): void {
  if (!isRunning(child)) return;
  child.kill(force ? 'SIGKILL' : 'SIGTERM');
  if (force) return;
  const timer = setTimeout(() => {
    if (isRunning(child)) child.kill('SIGKILL');
  }, 2000);
  timer.unref();
  child.once('exit', () => clearTimeout(timer));
}

const MAX_TRACKED_IDS = 64;
const STALLED_REASON = 'mpv ne répond plus';

export class MpvPlayer extends PlayerBase {
  readonly ipcPath: string;
  private readonly log: Logger;
  private readonly spawnMpv: boolean;
  private readonly mpvPath: string;
  private readonly audioDevice: string | null;
  private readonly verbose: boolean;
  private readonly extraArgs: readonly string[];
  private readonly connectTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly maxCommandTimeouts: number;
  private readonly endedWaitMs: number;
  private readonly spawnImpl: SpawnFn;
  private readonly restartBackoff: Backoff;
  private readonly abort = new AbortController();

  private running = false;
  private loop: Promise<void> | null = null;
  private ipc: MpvIpcClient | null = null;
  private child: ChildProcess | null = null;
  private available = false;

  private current: Tracked | null = null;
  private preloaded: Tracked | null = null;
  private phase: PlayerPhase = 'idle';
  private timePos: number | null = null;
  private duration: number | null = null;
  private paused = false;
  private pausedForCache = false;
  private seeking = false;
  private volume = 100;
  private muted = false;
  private lastPositionMs = 0;
  private lastDiscontinuityAt = monotonicNow();
  private pendingEnd: PendingEnd | null = null;
  /** playlist_entry_id du dernier start-file (file-loaded s'y rapporte). */
  private playingId: number | null = null;
  private readonly ids = new Map<number, IdState>();
  /** Nombre de changements reçus par propriété observée (une valeur signalée par mpv n'est jamais annulée). */
  private readonly propertyMarks = new Map<string, number>();
  private syntheticId = 0;
  private legacyWarned = false;

  constructor(opts: MpvPlayerOptions) {
    super();
    this.log = opts.log;
    this.spawnMpv = opts.spawn ?? true;
    this.mpvPath = opts.mpvPath ?? 'mpv';
    this.ipcPath = opts.ipcPath ?? defaultIpcPath();
    this.audioDevice = opts.audioDevice ?? null;
    this.verbose = opts.verbose ?? false;
    this.extraArgs = opts.extraArgs ?? [];
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 10_000;
    this.commandTimeoutMs = opts.commandTimeoutMs ?? 10_000;
    this.maxCommandTimeouts = Math.max(1, opts.maxCommandTimeouts ?? 2);
    this.endedWaitMs = opts.endedWaitMs ?? 1500;
    this.spawnImpl = opts.spawnImpl ?? nodeSpawn;
    this.restartBackoff = new Backoff(opts.restartMinMs ?? 1000, opts.restartMaxMs ?? 30_000);
  }

  /* ------------------------------------------------------------------ état */

  snapshot(): PlayerSnapshot {
    const cur = this.current;
    const live = cur !== null && !cur.ended && this.phase === 'ready';
    return {
      available: this.available,
      current: cur ? { entryId: cur.entryId, url: cur.url } : null,
      preloaded: this.preloaded ? { entryId: this.preloaded.entryId, url: this.preloaded.url } : null,
      phase: this.phase,
      paused: this.paused,
      buffering: this.phase === 'ready' && (this.pausedForCache || this.seeking),
      positionMs: cur ? (live && this.timePos !== null ? Math.round(this.timePos * 1000) : this.lastPositionMs) : 0,
      durationMs: cur && this.duration !== null ? Math.round(this.duration * 1000) : 0,
      volume: clamp(this.volume / 100, 0, 1),
      muted: this.muted,
      lastDiscontinuityAt: this.lastDiscontinuityAt,
    };
  }

  /* ------------------------------------------------------------ cycle de vie */

  start(): void {
    if (this.running || this.abort.signal.aborted) return;
    this.running = true;
    this.loop = this.supervise();
  }

  async close(): Promise<void> {
    if (!this.running) {
      this.abort.abort();
      return;
    }
    this.running = false;
    this.cancelPendingEnd();
    const ipc = this.ipc;
    const child = this.child;
    if (child && isRunning(child)) {
      // On demande à mpv de quitter, et on lui laisse le temps de le faire avant de forcer.
      const exited = once(child, 'exit').then(
        () => true,
        () => true,
      );
      if (ipc?.isOpen) await ipc.command(['quit'], { timeoutMs: 1000 }).catch(() => undefined);
      else child.kill();
      const done = isRunning(child) ? await Promise.race([exited, delay(2000, false, { ref: false })]) : true;
      if (!done) child.kill('SIGKILL');
    }
    this.abort.abort();
    await this.loop;
    if (this.spawnMpv && process.platform !== 'win32') await unlink(this.ipcPath).catch(() => undefined);
  }

  private async supervise(): Promise<void> {
    while (this.running) {
      const startedAt = monotonicNow();
      let reason: string;
      try {
        reason = await this.runOnce();
      } catch (err) {
        reason = errorMessage(err);
      }
      this.setUnavailable(reason, !this.running);
      if (!this.running) break;
      if (monotonicNow() - startedAt > 60_000) this.restartBackoff.reset();
      const wait = this.restartBackoff.next();
      this.log.warn(`${reason} — nouvelle tentative dans ${formatDelay(wait)}.`);
      try {
        await delay(wait, undefined, { signal: this.abort.signal });
      } catch {
        break;
      }
    }
  }

  /** Lance (ou rejoint) mpv, attend qu'il disparaisse ; renvoie la raison. */
  private async runOnce(): Promise<string> {
    const attempt = new AbortController();
    const abortAttempt = (): void => attempt.abort();
    this.abort.signal.addEventListener('abort', abortAttempt, { once: true });
    let exitReason: string | null = null;
    let child: ChildProcess | null = null;
    /** mpv ne répond plus : le processus est tué (SIGKILL), un SIGTERM pourrait rester sans effet. */
    let stalled = false;
    try {
      if (this.spawnMpv) {
        if (process.platform !== 'win32') await unlink(this.ipcPath).catch(() => undefined);
        const args = buildMpvArgs({
          ipcPath: this.ipcPath,
          audioDevice: this.audioDevice,
          verbose: this.verbose,
          extraArgs: this.extraArgs,
        });
        this.log.debug(`Lancement de mpv : ${this.mpvPath} ${args.join(' ')}`);
        const spawned = this.spawnImpl(this.mpvPath, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: mpvEnvironment(),
          windowsHide: true,
        });
        child = spawned;
        this.child = spawned;
        // « on » et non « once » : un second « error » sans écouteur ferait planter l'agent.
        spawned.on('error', (err) => {
          exitReason ??= spawnErrorReason(err, this.mpvPath);
          attempt.abort();
        });
        spawned.once('exit', (code, signal) => {
          exitReason ??= exitDescription(code, signal);
          attempt.abort();
        });
        this.pipeOutput(spawned);
      }

      let ipc: MpvIpcClient;
      try {
        ipc = await MpvIpcClient.connect(this.ipcPath, {
          timeoutMs: this.connectTimeoutMs,
          signal: attempt.signal,
          commandTimeoutMs: this.commandTimeoutMs,
        });
      } catch (err) {
        return exitReason ?? errorMessage(err);
      }
      this.ipc = ipc;
      const closed = new Promise<void>((resolve) => {
        if (!ipc.isOpen) resolve();
        ipc.once('close', () => resolve());
        attempt.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      ipc.on('event', (ev) => this.onEvent(ev));
      ipc.on('property', (name, value) => this.onProperty(name, value));
      ipc.on('timeout', (command, streak) => {
        // IPC ouvert mais mpv muet : seule une relance le débloque (sinon les commandes échoueraient sans fin).
        if (streak < this.maxCommandTimeouts || stalled || !this.running) return;
        stalled = true;
        this.log.warn(`mpv ne répond plus (${streak} commandes sans réponse, dernière : « ${command} ») : relance.`);
        if (child) terminate(child, true);
        ipc.close();
      });
      try {
        for (const name of OBSERVED_PROPERTIES) await ipc.observe(name);
      } catch (err) {
        if (err instanceof MpvTimeoutError) stalled = true;
        return exitReason ?? `mpv ne répond pas (${errorMessage(err)})`;
      }
      const version = await ipc.getProperty('mpv-version').catch(() => null);
      if (ipc.isOpen) this.setAvailable(typeof version === 'string' ? version : null);
      await closed;
      if (stalled) return STALLED_REASON;
      return exitReason ?? (this.running ? 'connexion à mpv perdue' : 'arrêt');
    } finally {
      this.abort.signal.removeEventListener('abort', abortAttempt);
      const ipc = this.ipc;
      this.ipc = null;
      ipc?.close();
      if (child) {
        terminate(child, stalled);
        if (this.child === child) this.child = null;
      }
    }
  }

  private pipeOutput(child: ChildProcess): void {
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      stream.on('error', () => undefined);
      createInterface({ input: stream }).on('line', (line) => {
        const text = line.trim();
        if (text) this.log.warn(`mpv : ${text}`);
      });
    }
  }

  private setAvailable(version: string | null): void {
    this.available = true;
    this.log.info(`Lecteur prêt : ${version ?? 'mpv'}${this.spawnMpv ? '' : ` (IPC ${this.ipcPath})`}.`);
    this.emit('available');
    this.emit('change');
  }

  /** `quiet` : arrêt demandé, rien à signaler dans le journal. */
  private setUnavailable(reason: string, quiet = false): void {
    const wasAvailable = this.available;
    this.available = false;
    this.cancelPendingEnd();
    this.current = null;
    this.preloaded = null;
    this.phase = 'idle';
    this.timePos = null;
    this.duration = null;
    this.paused = false;
    this.pausedForCache = false;
    this.seeking = false;
    this.lastPositionMs = 0;
    this.playingId = null;
    this.ids.clear();
    if (wasAvailable && !quiet) this.log.warn(`Lecteur perdu : ${reason}.`);
    this.emit('unavailable', reason);
    this.emit('change');
  }

  /* -------------------------------------------------------------- commandes */

  private requireIpc(): MpvIpcClient {
    const ipc = this.ipc;
    if (!ipc || !this.available || !ipc.isOpen) throw new Error('lecteur mpv indisponible');
    return ipc;
  }

  private propertyMark(name: string): number {
    return this.propertyMarks.get(name) ?? 0;
  }

  /**
   * Annule une mise à jour optimiste après l'échec de sa commande — sauf si mpv a été relancé entre-temps (état déjà
   * remis à zéro) ou s'il a signalé la valeur réelle de la propriété depuis l'envoi.
   */
  private undo(ipc: MpvIpcClient, property: string, mark: number, restore: () => void): void {
    if (this.ipc !== ipc || this.propertyMark(property) !== mark) return;
    restore();
    this.emit('change');
  }

  async load(entry: PlayerEntry, opts: LoadOptions): Promise<void> {
    const ipc = this.requireIpc();
    this.cancelPendingEnd();
    const tracked: Tracked = { entryId: entry.entryId, url: entry.url, mpvId: null, ended: false };
    const prevPaused = this.paused;
    const pauseMark = this.propertyMark('pause');
    this.current = tracked;
    this.preloaded = null;
    this.phase = 'loading';
    this.timePos = null;
    this.duration = null;
    this.lastPositionMs = Math.max(0, Math.round(opts.positionMs));
    this.paused = opts.paused;
    this.lastDiscontinuityAt = monotonicNow();
    this.emit('change');
    let pauseApplied = false;
    try {
      await ipc.setProperty('pause', opts.paused);
      pauseApplied = true;
      // Arguments nommés : la position de « options » a changé dans mpv 0.38 (argument « index » inséré).
      const cmd: Record<string, unknown> = { name: 'loadfile', url: entry.url, flags: 'replace' };
      if (opts.positionMs >= 50) cmd.options = `start=${(opts.positionMs / 1000).toFixed(3)}`;
      const reply = await ipc.command(cmd);
      this.assignId(tracked, reply);
    } catch (err) {
      if (!pauseApplied) this.undo(ipc, 'pause', pauseMark, () => (this.paused = prevPaused));
      if (this.current === tracked) {
        this.clearCurrent();
        this.emit('change');
      }
      throw err;
    }
  }

  async preload(entry: PlayerEntry): Promise<void> {
    const ipc = this.requireIpc();
    const tracked: Tracked = { entryId: entry.entryId, url: entry.url, mpvId: null, ended: false };
    this.preloaded = tracked;
    try {
      const reply = await ipc.command({ name: 'loadfile', url: entry.url, flags: 'append' });
      if (this.preloaded === tracked) this.assignId(tracked, reply);
    } catch (err) {
      if (this.preloaded === tracked) this.preloaded = null;
      throw err;
    }
  }

  async clearPreload(): Promise<void> {
    const ipc = this.requireIpc();
    const pre = this.preloaded;
    // Retire tout sauf l'entrée en cours (donc aussi les entrées déjà jouées). Pris en compte une fois confirmé :
    // tant que mpv n'a pas répondu, l'entrée préchargée peut encore démarrer.
    await ipc.command(['playlist-clear']);
    if (this.ipc === ipc && this.preloaded === pre) this.preloaded = null;
  }

  async stop(): Promise<void> {
    const ipc = this.requireIpc();
    this.cancelPendingEnd();
    // Pris en compte une fois confirmé : si mpv refuse ou ne répond pas, il joue toujours (nouvel essai à venir).
    await ipc.command(['stop']);
    if (this.ipc !== ipc) return;
    this.preloaded = null;
    this.clearCurrent();
    this.emit('change');
  }

  async seek(positionMs: number): Promise<void> {
    const ipc = this.requireIpc();
    const ms = Math.max(0, Math.round(positionMs));
    const cur = this.current;
    const prev = { timePos: this.timePos, lastPositionMs: this.lastPositionMs };
    const mark = this.propertyMark('time-pos');
    this.timePos = ms / 1000;
    this.lastPositionMs = ms;
    this.lastDiscontinuityAt = monotonicNow();
    try {
      await ipc.command(['seek', ms / 1000, 'absolute+exact']);
    } catch (err) {
      if (this.current === cur) {
        this.undo(ipc, 'time-pos', mark, () => {
          this.timePos = prev.timePos;
          this.lastPositionMs = prev.lastPositionMs;
        });
      }
      throw err;
    }
  }

  async setPaused(paused: boolean): Promise<void> {
    const ipc = this.requireIpc();
    const prev = this.paused;
    const mark = this.propertyMark('pause');
    this.paused = paused;
    this.lastDiscontinuityAt = monotonicNow();
    this.emit('change');
    try {
      await ipc.setProperty('pause', paused);
    } catch (err) {
      this.undo(ipc, 'pause', mark, () => (this.paused = prev));
      throw err;
    }
  }

  async setVolume(volume: number): Promise<void> {
    const ipc = this.requireIpc();
    const value = Math.round(clamp(volume, 0, 1) * 1000) / 10;
    const prev = this.volume;
    const mark = this.propertyMark('volume');
    this.volume = value;
    try {
      await ipc.setProperty('volume', value);
    } catch (err) {
      this.undo(ipc, 'volume', mark, () => (this.volume = prev));
      throw err;
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    const ipc = this.requireIpc();
    const prev = this.muted;
    const mark = this.propertyMark('mute');
    this.muted = muted;
    try {
      await ipc.setProperty('mute', muted);
    } catch (err) {
      this.undo(ipc, 'mute', mark, () => (this.muted = prev));
      throw err;
    }
  }

  /* -------------------------------------------------------- événements mpv */

  private onEvent(ev: MpvEvent): void {
    switch (ev.event) {
      case 'start-file': {
        const id = this.eventId(ev, 'start');
        if (id === null) return;
        this.playingId = id;
        this.idState(id).started = true;
        this.refresh();
        return;
      }
      case 'file-loaded':
        if (this.playingId !== null) this.idState(this.playingId).loaded = true;
        this.refresh();
        return;
      case 'end-file': {
        const id = this.eventId(ev, 'end');
        if (id === null) return;
        if (this.playingId === id) this.playingId = null;
        this.idState(id).end = {
          reason: typeof ev.reason === 'string' ? ev.reason : 'unknown',
          error: typeof ev.file_error === 'string' ? ev.file_error : null,
        };
        this.refresh();
        return;
      }
      case 'playback-restart':
        this.lastDiscontinuityAt = monotonicNow();
        this.emit('change');
        return;
      case 'seek':
        this.lastDiscontinuityAt = monotonicNow();
        return;
      case 'idle':
        this.onIdle();
        return;
      default:
        return;
    }
  }

  private onProperty(name: string, value: unknown): void {
    this.propertyMarks.set(name, this.propertyMark(name) + 1);
    switch (name) {
      case 'time-pos': {
        const v = finiteNumber(value);
        this.timePos = v;
        if (v !== null && this.current && !this.current.ended && this.phase === 'ready') this.lastPositionMs = Math.round(v * 1000);
        return;
      }
      case 'duration': {
        const v = finiteNumber(value);
        if (v !== this.duration) {
          this.duration = v;
          this.emit('change');
        }
        return;
      }
      case 'pause':
        this.updateFlag('paused', value === true);
        return;
      case 'paused-for-cache':
        this.updateFlag('pausedForCache', value === true);
        return;
      case 'seeking':
        if (value === true) this.lastDiscontinuityAt = monotonicNow();
        this.updateFlag('seeking', value === true);
        return;
      case 'mute':
        this.updateFlag('muted', value === true);
        return;
      case 'volume': {
        const v = finiteNumber(value);
        if (v !== null && v !== this.volume) {
          this.volume = v;
          this.emit('change');
        }
        return;
      }
      case 'idle-active':
        if (value === true) this.onIdle();
        return;
      default:
        return;
    }
  }

  private updateFlag(key: 'paused' | 'pausedForCache' | 'seeking' | 'muted', value: boolean): void {
    if (this[key] === value) return;
    this[key] = value;
    this.emit('change');
  }

  private onIdle(): void {
    // Plus rien dans la playlist : l'entrée préchargée ne démarrera pas.
    if (this.pendingEnd) this.resolvePendingEnd(null);
  }

  /** playlist_entry_id d'un événement ; sans identifiant (mpv < 0.33), on le déduit au mieux. */
  private eventId(ev: MpvEvent, kind: 'start' | 'end'): number | null {
    if (typeof ev.playlist_entry_id === 'number') return ev.playlist_entry_id;
    if (!this.legacyWarned) {
      this.legacyWarned = true;
      this.log.warn("mpv ne fournit pas d'identifiants d'entrée (mpv 0.33 ou plus récent recommandé) : suivi approximatif.");
    }
    if (kind === 'end') return this.playingId ?? this.current?.mpvId ?? null;
    const target = this.pendingEnd && this.preloaded ? this.preloaded : this.current;
    if (!target) return null;
    if (target.mpvId === null) target.mpvId = --this.syntheticId;
    return target.mpvId;
  }

  private idState(id: number): IdState {
    let st = this.ids.get(id);
    if (!st) {
      st = { started: false, loaded: false, end: null };
      this.ids.set(id, st);
      if (this.ids.size > MAX_TRACKED_IDS) {
        const keep = new Set([this.current?.mpvId, this.preloaded?.mpvId, this.playingId, id]);
        for (const key of this.ids.keys()) {
          if (this.ids.size <= MAX_TRACKED_IDS / 2) break;
          if (!keep.has(key)) this.ids.delete(key);
        }
      }
    }
    return st;
  }

  private assignId(tracked: Tracked, reply: unknown): void {
    const id = isRecord(reply) && typeof reply.playlist_entry_id === 'number' ? reply.playlist_entry_id : null;
    if (id === null || tracked.mpvId !== null) return;
    tracked.mpvId = id;
    this.refresh();
  }

  /** Applique les transitions déductibles de l'état connu des identifiants (indépendant de l'ordre réponses/événements). */
  private refresh(): void {
    let changed = false;
    for (let i = 0; i < 4; i++) {
      const step = this.step();
      if (!step) break;
      changed = true;
      if (step !== true) this.emit('started', step);
    }
    if (changed) this.emit('change');
  }

  /** Une transition : false si rien, true si changement, ou l'entryId qui vient de s'ouvrir. */
  private step(): boolean | string {
    // A. Fin de l'entrée courante.
    const cur = this.current;
    if (cur && !cur.ended && cur.mpvId !== null) {
      const end = this.ids.get(cur.mpvId)?.end;
      if (end) {
        this.handleEnd(cur, end);
        return true;
      }
    }
    // B. mpv a démarré l'entrée préchargée (enchaînement, ou saut automatique après une erreur).
    const pre = this.preloaded;
    if (pre && pre.mpvId !== null && this.ids.get(pre.mpvId)?.started) {
      this.current = pre;
      this.preloaded = null;
      this.phase = 'loading';
      this.timePos = null;
      this.duration = null;
      this.lastPositionMs = 0;
      this.lastDiscontinuityAt = monotonicNow();
      if (this.pendingEnd) this.resolvePendingEnd(pre.entryId);
      return true;
    }
    // C. L'entrée courante est ouverte.
    const now = this.current;
    if (now && !now.ended && now.mpvId !== null && this.phase === 'loading' && this.ids.get(now.mpvId)?.loaded) {
      this.phase = 'ready';
      this.lastDiscontinuityAt = monotonicNow();
      return now.entryId;
    }
    return false;
  }

  private handleEnd(cur: Tracked, end: { reason: string; error: string | null }): void {
    cur.ended = true;
    const positionMs = this.lastPositionMs;
    const durationMs = this.duration !== null ? Math.round(this.duration * 1000) : 0;
    if (end.reason === 'eof') {
      if (this.preloaded) {
        // mpv va enchaîner sur l'entrée préchargée : attendre son start-file pour renseigner startedNext.
        this.cancelPendingEnd();
        this.pendingEnd = {
          entryId: cur.entryId,
          positionMs,
          durationMs,
          timer: setTimeout(() => this.resolvePendingEnd(null), this.endedWaitMs),
        };
        return;
      }
      this.clearCurrent();
      this.emit('ended', { entryId: cur.entryId, startedNext: null, positionMs, durationMs });
      return;
    }
    this.clearCurrent();
    if (end.reason === 'error') this.emit('error', { entryId: cur.entryId, message: describeFileError(end.error) });
    // stop / quit / redirect : fin provoquée, rien à signaler.
  }

  private resolvePendingEnd(startedNext: string | null): void {
    const p = this.pendingEnd;
    if (!p) return;
    clearTimeout(p.timer);
    this.pendingEnd = null;
    if (startedNext === null && this.current?.entryId === p.entryId && this.current.ended) this.clearCurrent();
    this.emit('ended', { entryId: p.entryId, startedNext, positionMs: p.positionMs, durationMs: p.durationMs });
    this.emit('change');
  }

  private cancelPendingEnd(): void {
    if (!this.pendingEnd) return;
    clearTimeout(this.pendingEnd.timer);
    this.pendingEnd = null;
  }

  private clearCurrent(): void {
    this.current = null;
    this.phase = 'idle';
    this.timePos = null;
    this.duration = null;
    this.lastPositionMs = 0;
  }
}
