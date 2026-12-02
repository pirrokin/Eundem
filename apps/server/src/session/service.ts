/**
 * Service du Salon (ctx.session) : enveloppe le moteur pur avec les E/S — bibliothèque, sorties, persistance
 * kv['session.state'] (anti-rebond 1 s + à l'arrêt), présence des connexions, diffusion (session / événements /
 * réactions / sorties) vers la passerelle WebSocket, rediffusion toutes les 15 s pendant la lecture.
 */
import { randomBytes } from 'node:crypto';
import type {
  ClientPlatform,
  Listener,
  ListenContext,
  ProfileRef,
  ServerMessage,
  SessionCommand,
  SessionEvent,
  SessionState,
} from '@eundem/shared';
import type { Actor, AppContext, SessionService } from '../context.js';
import { kvGet, kvSet } from '../db/kv.js';
import { unavailable } from '../errors.js';
import type { OutputManager } from '../outputs/manager.js';
import type { OutputSignal } from '../outputs/types.js';
import { ERROR_SKIP_DELAY_MS, SessionEngine, type EngineResult, type PersistedSession } from './engine.js';

export const SESSION_KV_KEY = 'session.state';

const STOPPING_MESSAGE = "Le serveur est en cours d'arrêt : réessaie dans un instant.";

export interface SessionServiceOptions {
  /** Anti-rebond de l'écriture de kv['session.state'] (défaut 1 s). */
  persistDebounceMs?: number;
  /** Rediffusion de l'état pendant la lecture (défaut 15 s). */
  heartbeatMs?: number;
  /** Délai avant l'événement « a quitté » (évite le bruit des reconnexions ; défaut 3 s, 0 = immédiat). */
  leaveGraceMs?: number;
  /** Morceau illisible signalé par la sortie : délai avant de passer au suivant (défaut 2,5 s). */
  errorSkipDelayMs?: number;
  now?: () => number;
  random?: () => number;
  newId?: () => string;
}

/** Une connexion WebSocket identifiée (hello reçu). */
export interface PresenceInfo {
  clientId: string;
  profile: ProfileRef | null;
  deviceName: string;
  platform: ClientPlatform;
  connectedAt: number;
  /** Sortie enregistrée par cette connexion (output.register). */
  outputId: string | null;
  /** Écoute perso ou Salon (défaut « salon »). */
  context?: ListenContext;
}

export type PresencePatch = Partial<Pick<PresenceInfo, 'profile' | 'deviceName' | 'platform' | 'outputId' | 'context'>>;

export function newId(): string {
  return randomBytes(9).toString('base64url');
}

export class SessionRuntime implements SessionService {
  readonly engine: SessionEngine;
  private readonly presence = new Map<string, PresenceInfo>();
  private readonly leaveTimers = new Map<string, NodeJS.Timeout>();
  private readonly subscribers = new Set<(msg: ServerMessage) => void>();
  private pendingEvents: SessionEvent[] = [];
  private flushScheduled = false;
  private lastBroadcastVersion = -1;
  private persistTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private busUnsubscribe: (() => void) | null = null;
  private readonly outputUnsubscribers: Array<() => void> = [];
  private readonly stopListeners = new Set<() => void>();
  private errorSkip: { entryId: string; timer: NodeJS.Timeout } | null = null;
  private started = false;
  private stopped = false;
  /** Enceinte libérée par « Mettre fin à la lecture » (toujours sélectionnée) : à réactiver à la prochaine lecture. */
  private outputReleased = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly outputs: OutputManager,
    private readonly opts: SessionServiceOptions = {},
  ) {
    let persisted: PersistedSession | undefined;
    try {
      persisted = kvGet<PersistedSession>(ctx.db, SESSION_KV_KEY);
    } catch (err) {
      ctx.log.warn({ err }, 'Salon : état persistant illisible, on repart de zéro');
    }
    this.engine = new SessionEngine(
      {
        now: opts.now ?? Date.now,
        newId: opts.newId ?? newId,
        random: opts.random ?? Math.random,
        getTracks: (ids) => this.ctx.library.getTracks(ids, null),
        pickAutoplay: (o) => this.ctx.library.pickAutoplay(o),
        outputName: (id) => this.outputs.name(id),
      },
      persisted ?? null,
    );
    this.outputUnsubscribers.push(
      outputs.onSignal((s) => this.onOutputSignal(s)),
      outputs.onDevicesChanged(() => this.publish({ t: 'devices', devices: this.outputs.list() })),
    );
  }

  /* ------------------------------------------------------------ SessionService */

  getState(): SessionState {
    return this.engine.snapshot(this.listeners());
  }

  events(): SessionEvent[] {
    return this.engine.events();
  }

  /**
   * Événements à mettre dans un `welcome` : ceux encore en attente de diffusion (dont le « a rejoint le Salon » de la
   * connexion qui arrive) lui parviendront juste après en message `event` — jamais deux fois.
   */
  welcomeEvents(limit = 50): SessionEvent[] {
    const pending = new Set(this.pendingEvents.map((e) => e.id));
    return this.engine
      .events()
      .filter((e) => !pending.has(e.id))
      .slice(-limit);
  }

  async command(actor: Actor, cmd: SessionCommand): Promise<void> {
    // Après stop() : l'état n'est plus persisté et la sortie vient d'être libérée → plus aucune commande.
    if (this.stopped) throw unavailable(STOPPING_MESSAGE);
    this.handle(this.engine.command(actor, cmd));
    // « Mettre fin à la lecture » : l'enceinte est libérée (Cast : pause puis appli fermée) sans être désélectionnée ;
    // handle() la réactive dès que la lecture reprend.
    if (cmd.type === 'stop' && !this.engine.isPlaying) {
      this.outputs.release();
      this.outputReleased = true;
    }
  }

  /** Appelé au début de stop() (la passerelle ferme alors les connexions WebSocket). */
  onStop(fn: () => void): () => void {
    this.stopListeners.add(fn);
    return () => this.stopListeners.delete(fn);
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.handle(this.engine.refreshTracks());
    this.busUnsubscribe = this.ctx.bus.on('tracks.removed', ({ trackIds }) => {
      try {
        if (Array.isArray(trackIds) && trackIds.length > 0) this.handle(this.engine.tracksRemoved(trackIds));
      } catch (err) {
        this.ctx.log.error({ err }, 'Salon : retrait des pistes supprimées impossible');
      }
    });
    // Reprise (en pause) sur la sortie mémorisée.
    this.outputs.setActive(this.engine.activeOutputId, this.engine.desired());
    this.handle(this.engine.setOutputState(this.outputs.activeState(), { silent: true }));
    const every = this.opts.heartbeatMs ?? 15_000;
    this.heartbeatTimer = setInterval(() => this.tick(), every);
    this.heartbeatTimer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const fn of [...this.stopListeners]) {
      try {
        fn();
      } catch (err) {
        this.ctx.log.error({ err }, "Salon : erreur à l'arrêt");
      }
    }
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (this.errorSkip) clearTimeout(this.errorSkip.timer);
    this.heartbeatTimer = null;
    this.persistTimer = null;
    this.errorSkip = null;
    for (const t of this.leaveTimers.values()) clearTimeout(t);
    this.leaveTimers.clear();
    this.busUnsubscribe?.();
    this.busUnsubscribe = null;
    for (const off of this.outputUnsubscribers) off();
    this.persistNow();
    this.outputs.release();
  }

  /* --------------------------------------------------------------- Diffusion */

  /** Abonnement aux messages à diffuser à toutes les connexions identifiées. */
  subscribe(fn: (msg: ServerMessage) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  private publish(msg: ServerMessage): void {
    for (const fn of this.subscribers) {
      try {
        fn(msg);
      } catch (err) {
        this.ctx.log.error({ err }, 'Salon : erreur de diffusion');
      }
    }
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    // setImmediate : l'ack d'une commande part avant la diffusion de l'état.
    setImmediate(() => this.flush());
  }

  private flush(): void {
    this.flushScheduled = false;
    const version = this.engine.currentVersion;
    if (version !== this.lastBroadcastVersion) {
      this.lastBroadcastVersion = version;
      this.publish({ t: 'session', state: this.getState() });
    }
    const events = this.pendingEvents;
    this.pendingEvents = [];
    for (const event of events) this.publish({ t: 'event', event });
  }

  private tick(): void {
    if (this.engine.status() !== 'playing') return;
    this.handle(this.engine.heartbeat());
    this.lastBroadcastVersion = -1; // rediffusion forcée toutes les 15 s en lecture
    this.scheduleFlush();
    this.persistNow();
  }

  /* ------------------------------------------------------- Effets du moteur */

  private handle(result: EngineResult): void {
    if (this.stopped) return;
    for (const p of result.plays) {
      try {
        this.ctx.library.recordPlay({ trackId: p.trackId, profileId: p.profileId, source: 'session', context: p.context });
      } catch (err) {
        this.ctx.log.warn({ err, trackId: p.trackId }, 'Salon : écoute non enregistrée');
      }
    }
    if (result.output) {
      // Transfert : l'ancienne sortie est libérée, la nouvelle reçoit l'état courant (même position).
      this.outputReleased = false;
      this.outputs.setActive(result.output.to, this.engine.desired());
      this.handle(this.engine.setOutputState(this.outputs.activeState(), { silent: true }));
      // La sortie active n'est pas comptée parmi les auditeurs : le seuil du vote change avec elle.
      this.audienceChanged();
    } else if (result.sync) {
      if (this.outputReleased && this.engine.isPlaying && this.engine.currentEntry) {
        // Première lecture après « Mettre fin à la lecture » : l'enceinte est reprise.
        this.outputReleased = false;
        this.outputs.reactivate(this.engine.desired());
        this.handle(this.engine.setOutputState(this.outputs.activeState(), { silent: true }));
      } else {
        this.outputs.apply(this.engine.desired());
      }
    }
    if (result.reaction) this.publish({ t: 'reaction', ...result.reaction });
    if (result.errorSkip) this.scheduleErrorSkip(result.errorSkip.entryId);
    if (result.events.length > 0) {
      this.pendingEvents.push(...result.events);
      this.scheduleFlush();
    }
    if (result.changed) {
      this.scheduleFlush();
      if (result.sync) this.schedulePersist();
    }
  }

  /** Morceau illisible : on laisse quelques secondes à la sortie, puis on passe au suivant (voir skipUnplayable). */
  private scheduleErrorSkip(entryId: string): void {
    if (this.errorSkip?.entryId === entryId) return;
    if (this.errorSkip) clearTimeout(this.errorSkip.timer);
    const timer = setTimeout(() => {
      this.errorSkip = null;
      if (!this.stopped) this.handle(this.engine.skipUnplayable(entryId));
    }, this.opts.errorSkipDelayMs ?? ERROR_SKIP_DELAY_MS);
    timer.unref?.();
    this.errorSkip = { entryId, timer };
  }

  private onOutputSignal(s: OutputSignal): void {
    if (this.stopped || s.outputId !== this.engine.activeOutputId) return;
    switch (s.type) {
      case 'state':
        this.handle(this.engine.setOutputState(s.state, s.resume === false ? { resume: false } : {}));
        break;
      case 'status':
        this.handle(this.engine.outputStatus(s.report));
        break;
      case 'volume':
        this.handle(this.engine.outputVolume(s.volume, s.muted));
        break;
      case 'ended':
        this.handle(this.engine.outputEnded(s.report));
        break;
      case 'remote':
        this.handle(this.engine.outputRemote(s.action));
        break;
    }
  }

  /* ------------------------------------------------------------ Persistance */

  private schedulePersist(): void {
    if (this.persistTimer || this.stopped) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, this.opts.persistDebounceMs ?? 1000);
    this.persistTimer.unref?.();
  }

  persistNow(): void {
    try {
      kvSet(this.ctx.db, SESSION_KV_KEY, this.engine.toPersisted());
    } catch (err) {
      this.ctx.log.warn({ err }, "Salon : impossible d'enregistrer l'état");
    }
  }

  /* --------------------------------------------------------------- Présence */

  listeners(): Listener[] {
    const outputId = this.engine.activeOutputId;
    return [...this.presence.values()].map((p) => ({
      clientId: p.clientId,
      profile: p.profile,
      deviceName: p.deviceName,
      platform: p.platform,
      connectedAt: p.connectedAt,
      isOutput: p.outputId !== null && p.outputId === outputId,
      context: p.context ?? 'salon',
    }));
  }

  presenceJoin(info: PresenceInfo): void {
    if (this.stopped) return;
    this.presence.set(info.clientId, { ...info });
    if (info.profile) this.profileArrived(info.profile, info.clientId);
    this.audienceChanged();
  }

  presenceUpdate(clientId: string, patch: PresencePatch): void {
    const cur = this.presence.get(clientId);
    if (!cur || this.stopped) return;
    const next: PresenceInfo = { ...cur, ...patch };
    this.presence.set(clientId, next);
    const before = cur.profile?.id ?? null;
    const after = next.profile?.id ?? null;
    if (before !== after) {
      if (cur.profile) this.profileLeft(cur.profile);
      if (next.profile) this.profileArrived(next.profile, clientId);
    }
    this.audienceChanged();
  }

  presenceLeave(clientId: string): void {
    const cur = this.presence.get(clientId);
    if (!cur || this.stopped) return;
    this.presence.delete(clientId);
    this.engine.forgetClient(clientId);
    if (cur.profile) this.profileLeft(cur.profile);
    this.audienceChanged();
  }

  react(actor: Actor, emoji: string): void {
    if (this.stopped) throw unavailable(STOPPING_MESSAGE);
    this.handle(this.engine.react(actor, emoji));
  }

  private connectionsOf(profileId: string, exceptClientId?: string): number {
    let n = 0;
    for (const p of this.presence.values()) if (p.profile?.id === profileId && p.clientId !== exceptClientId) n++;
    return n;
  }

  private profileArrived(profile: ProfileRef, clientId: string): void {
    if (this.connectionsOf(profile.id, clientId) > 0) return;
    const pendingLeave = this.leaveTimers.get(profile.id);
    if (pendingLeave) {
      // Simple reconnexion : ni « a quitté » ni « a rejoint ».
      clearTimeout(pendingLeave);
      this.leaveTimers.delete(profile.id);
      return;
    }
    this.handle(this.engine.presence('joined', profile));
  }

  private profileLeft(profile: ProfileRef): void {
    if (this.connectionsOf(profile.id) > 0 || this.leaveTimers.has(profile.id)) return;
    const grace = this.opts.leaveGraceMs ?? 3000;
    if (grace <= 0 || this.stopped) {
      this.handle(this.engine.presence('left', profile));
      return;
    }
    const timer = setTimeout(() => {
      this.leaveTimers.delete(profile.id);
      if (this.connectionsOf(profile.id) === 0) this.handle(this.engine.presence('left', profile));
    }, grace);
    timer.unref?.();
    this.leaveTimers.set(profile.id, timer);
  }

  private audienceChanged(): void {
    // « À l'écoute dans le Salon » : profils identifiés en contexte Salon ; la sortie (hôte enceinte) n'est pas comptée.
    const outputId = this.engine.activeOutputId;
    const ids = [...this.presence.values()]
      .filter((p) => (p.context ?? 'salon') === 'salon' && !(p.outputId !== null && p.outputId === outputId))
      .map((p) => p.profile?.id)
      .filter((id): id is string => !!id);
    const r = this.engine.setAudience(ids);
    this.handle(r.changed ? r : this.engine.viewChanged());
  }
}
