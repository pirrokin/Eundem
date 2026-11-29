/**
 * Contrôleur de sortie : applique les `output.sync` du serveur au lecteur (via la réconciliation pure) et
 * remonte `output.status` (à chaque changement + toutes les 2 s en lecture) et `output.ended`.
 *
 * Toutes les commandes au lecteur passent par une boucle unique et sérialisée (`runReconcile`) : un nouvel
 * état désiré arrivé pendant l'exécution relance un calcul, sans jamais entrelacer deux séries de commandes.
 * Une commande refusée par le lecteur (ou restée sans réponse) est retentée avec une attente croissante
 * (0,5 s → 5 s) jusqu'à ce que l'état désiré soit appliqué.
 */
import { formatDuration, type ClientMessage, type OutputStatusMessage, type OutputSyncMessage, type PlaybackStatus, type SessionState, type Track } from '@eundem/shared';
import { Backoff } from './backoff.js';
import type { Logger } from './log.js';
import type { PlayerBase, PlayerEndedInfo, PlayerErrorInfo, PlayerSnapshot } from './player.js';
import {
  DEFAULT_RECONCILE_OPTIONS,
  EMPTY_MEMORY,
  describeAction,
  reconcile,
  toDesiredState,
  type DesiredState,
  type PlayerAction,
  type PlayerView,
  type ReconcileMemory,
  type ReconcileOptions,
} from './reconcile.js';
import { errorMessage, formatDelay, monotonicNow } from './util.js';

export interface ControllerTimings {
  /** Rapport périodique pendant la lecture. */
  statusIntervalMs: number;
  /** Délai avant de réessayer un chargement en échec. */
  loadRetryDelayMs: number;
  /** Nouvel essai après une commande refusée par le lecteur (ou sans réponse) : attente croissante de min à max. */
  commandRetryMinMs: number;
  commandRetryMaxMs: number;
  /** Une fin de fichier plus de N ms avant la fin annoncée est une coupure (flux interrompu). */
  prematureEndMarginMs: number;
  /** Reprises tentées après une coupure avant de considérer le morceau comme terminé. */
  maxPrematureRetries: number;
}

export const DEFAULT_CONTROLLER_TIMINGS: ControllerTimings = {
  statusIntervalMs: 2000,
  loadRetryDelayMs: 2000,
  commandRetryMinMs: 500,
  commandRetryMaxMs: 5000,
  prematureEndMarginMs: 5000,
  maxPrematureRetries: 2,
};

export interface OutputControllerOptions {
  player: PlayerBase;
  /** Envoie un message au serveur ; false si la connexion est fermée. */
  send: (msg: ClientMessage) => boolean;
  /** Heure serveur estimée. */
  serverNow: () => number;
  /** Adresse du serveur, pour résoudre les URL relatives. */
  serverUrl: string;
  log: Logger;
  timings?: Partial<ControllerTimings>;
  reconcileOptions?: Partial<ReconcileOptions>;
  /** Horloge monotone (défaut performance.now()). */
  now?: () => number;
}

interface TrackLabel {
  title: string;
  artist: string;
}

/** Série de commandes calculée par un passage de la boucle. */
interface Plan {
  /** release : arrêt après le choix d'une autre sortie ; offline : pause, serveur injoignable ; sync : état désiré. */
  kind: 'none' | 'release' | 'offline' | 'sync';
  actions: PlayerAction[];
  /** État désiré réconcilié (plan « sync »). */
  applying: DesiredState | null;
  /** Mémoire de réconciliation avant / après le calcul (plan « sync »). */
  memoryBefore: ReconcileMemory | null;
  memoryAfter: ReconcileMemory | null;
}

interface PlanRun {
  /** Actions exécutées avec succès (dans l'ordre). */
  done: number;
  /** Toutes les actions ont été exécutées. */
  completed: boolean;
  /** Une action a échoué. */
  failed: boolean;
}

const NO_PLAN: Plan = { kind: 'none', actions: [], applying: null, memoryBefore: null, memoryAfter: null };

const ACTIVE_STATES: ReadonlySet<PlaybackStatus> = new Set(['playing', 'buffering', 'loading']);

export class OutputController {
  private readonly player: PlayerBase;
  private readonly send: (msg: ClientMessage) => boolean;
  private readonly serverNow: () => number;
  private readonly serverUrl: string;
  private readonly log: Logger;
  private readonly timings: ControllerTimings;
  private readonly reconcileOptions: ReconcileOptions;
  private readonly now: () => number;
  private readonly detach: Array<() => void> = [];
  private readonly commandBackoff: Backoff;

  private desired: DesiredState | null = null;
  private readonly labels = new Map<string, TrackLabel>();
  private memory: ReconcileMemory = EMPTY_MEMORY;
  private connected = false;
  private generation = 0;
  /** Génération de connexion du dernier output.sync (un état reçu avant une coupure n'est plus appliqué). */
  private syncGeneration = -1;
  private selected: boolean | null = null;
  /** Arrêt à faire (autre sortie choisie) : levé seulement une fois l'arrêt confirmé par le lecteur. */
  private releasePending = false;
  private offlinePauseLogged = false;
  /** seq du dernier output.sync entièrement appliqué (sur cette connexion). */
  private lastAppliedSeq = 0;
  private endedSent: { entryId: string; seq: number; generation: number; startedNext: string | null } | null = null;
  private readonly prematureRetries = new Map<string, number>();
  private unavailableReason: string | null = null;
  private statusTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private commandRetryTimer: NodeJS.Timeout | null = null;
  /** Dernier échec de commande signalé (un échec identique qui se répète n'est journalisé qu'une fois). */
  private lastCommandFailure: string | null = null;
  private lastStatus: { key: string; entryId: string | null; positionMs: number; at: number; playing: boolean } | null = null;
  private reconciling = false;
  private reconcileAgain = false;
  private closed = false;

  constructor(opts: OutputControllerOptions) {
    this.player = opts.player;
    this.send = opts.send;
    this.serverNow = opts.serverNow;
    this.serverUrl = opts.serverUrl;
    this.log = opts.log;
    this.timings = { ...DEFAULT_CONTROLLER_TIMINGS, ...opts.timings };
    this.reconcileOptions = { ...DEFAULT_RECONCILE_OPTIONS, ...opts.reconcileOptions };
    this.now = opts.now ?? monotonicNow;
    this.commandBackoff = new Backoff(this.timings.commandRetryMinMs, this.timings.commandRetryMaxMs);

    const onAvailable = (): void => this.onPlayerAvailable();
    const onUnavailable = (reason: string): void => this.onPlayerUnavailable(reason);
    const onChange = (): void => this.maybeSendStatus();
    const onStarted = (entryId: string): void => this.onStarted(entryId);
    const onEnded = (info: PlayerEndedInfo): void => this.onEnded(info);
    const onError = (info: PlayerErrorInfo): void => this.onError(info);
    this.player.on('available', onAvailable);
    this.player.on('unavailable', onUnavailable);
    this.player.on('change', onChange);
    this.player.on('started', onStarted);
    this.player.on('ended', onEnded);
    this.player.on('error', onError);
    this.detach.push(() => {
      this.player.off('available', onAvailable);
      this.player.off('unavailable', onUnavailable);
      this.player.off('change', onChange);
      this.player.off('started', onStarted);
      this.player.off('ended', onEnded);
      this.player.off('error', onError);
    });
  }

  /* ------------------------------------------------------------ entrées */

  /** Connexion établie (welcome reçu, output.register envoyé). */
  onConnected(generation: number): void {
    if (this.closed) return;
    this.connected = true;
    this.generation = generation;
    this.lastStatus = null;
    // Les seq d'une connexion précédente ne disent rien de l'état du serveur actuel (il a pu redémarrer).
    this.lastAppliedSeq = 0;
    this.offlinePauseLogged = false;
    this.startStatusTimer();
  }

  /** Connexion perdue : le serveur met le Salon en pause, on fait de même (reprise au prochain output.sync). */
  onDisconnected(): void {
    if (this.closed) return;
    this.connected = false;
    this.stopStatusTimer();
    this.scheduleReconcile();
  }

  /** État du Salon (welcome / session) : détecte qu'une autre sortie a été choisie. */
  onSession(state: SessionState | null | undefined, outputId: string): void {
    if (this.closed || !state) return;
    const isMe = state.outputId === outputId;
    const was = this.selected;
    this.selected = isMe;
    if (was === true && !isMe) this.release();
    else if (was !== true && isMe) this.log.info('Cette enceinte est la sortie du Salon.');
  }

  onSync(msg: OutputSyncMessage): void {
    if (this.closed) return;
    const desired = toDesiredState(msg, this.serverUrl);
    if (desired.entryId && !desired.url) this.log.warn(`Adresse de flux invalide pour l'entrée ${desired.entryId} : rien à jouer.`);
    if (this.selected !== true) {
      this.selected = true;
      this.log.info('Cette enceinte joue maintenant le Salon.');
    }
    this.releasePending = false;
    this.rememberLabel(msg.entryId, msg.track);
    if (msg.next) this.rememberLabel(msg.next.entryId, msg.next.track);
    this.log.debug(
      `Synchro n°${msg.seq} : ${desired.entryId ?? 'rien'}${desired.entryId ? ` (${desired.playing ? 'lecture' : 'pause'} à ${formatDuration(desired.positionMs)}, seek n°${desired.seekSeq})` : ''}, volume ${Math.round(desired.volume * 100)} %${desired.muted ? ' (muet)' : ''}, suivant : ${desired.next?.entryId ?? 'aucun'}`,
    );
    this.desired = desired;
    this.syncGeneration = this.generation;
    for (const id of this.prematureRetries.keys()) if (id !== desired.entryId) this.prematureRetries.delete(id);
    // Nouvel état désiré : essai immédiat, attente des nouveaux essais remise à zéro.
    this.clearCommandRetry();
    this.commandBackoff.reset();
    this.scheduleReconcile();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopStatusTimer();
    this.clearRetryTimer();
    this.clearCommandRetry();
    for (const off of this.detach.splice(0)) off();
  }

  /** Pour les tests et le journal. */
  get state(): { desired: DesiredState | null; memory: ReconcileMemory; selected: boolean | null; connected: boolean } {
    return { desired: this.desired, memory: this.memory, selected: this.selected, connected: this.connected };
  }

  /* ------------------------------------------------------ événements lecteur */

  private onPlayerAvailable(): void {
    this.unavailableReason = null;
    this.clearCommandRetry();
    this.commandBackoff.reset();
    this.scheduleReconcile();
    this.maybeSendStatus(true);
  }

  private onPlayerUnavailable(reason: string): void {
    this.unavailableReason = reason;
    this.maybeSendStatus(true);
  }

  private onStarted(entryId: string): void {
    if (this.memory.failure?.entryId === entryId) this.memory = { ...this.memory, failure: null };
    const label = this.labels.get(entryId);
    this.log.info(label ? `Lecture : « ${label.title} » — ${label.artist}` : `Lecture de l'entrée ${entryId}`);
    this.maybeSendStatus(true);
    this.scheduleReconcile();
  }

  private onEnded(info: PlayerEndedInfo): void {
    if (this.closed) return;
    const d = this.desired;
    if (!d || d.entryId !== info.entryId) {
      // Fin d'une entrée qui n'est plus celle désirée : la réconciliation remettra les choses en ordre.
      this.scheduleReconcile();
      return;
    }
    const known = [info.durationMs, d.durationMs].filter((v) => v > 0);
    const reference = known.length > 0 ? Math.min(...known) : 0;
    if (reference > 0 && info.positionMs < reference - this.timings.prematureEndMarginMs) {
      const retries = this.prematureRetries.get(info.entryId) ?? 0;
      if (retries < this.timings.maxPrematureRetries) {
        this.prematureRetries.set(info.entryId, retries + 1);
        this.log.warn(
          `Lecture de ${this.label(info.entryId)} interrompue à ${formatDuration(info.positionMs)} sur ${formatDuration(reference)} : reprise.`,
        );
        this.scheduleReconcile();
        return;
      }
    }
    this.memory = { ...this.memory, ended: { entryId: d.entryId, seekSeq: d.seekSeq, positionMs: d.positionMs, at: d.at } };
    this.sendEnded(d.entryId, d.seq, info.startedNext);
    this.log.debug(
      `Fin de ${this.label(info.entryId)}${info.startedNext ? `, enchaînement sur ${this.label(info.startedNext)}` : ''}.`,
    );
    this.maybeSendStatus(true);
    this.scheduleReconcile();
  }

  private onError(info: PlayerErrorInfo): void {
    if (this.closed) return;
    this.log.warn(`Impossible de lire ${this.label(info.entryId)} : ${info.message}.`);
    const d = this.desired;
    if (!d || d.entryId !== info.entryId) {
      this.scheduleReconcile();
      return;
    }
    const prev = this.memory.failure;
    const attempts = prev && prev.entryId === d.entryId && prev.seekSeq === d.seekSeq ? prev.attempts + 1 : 1;
    this.memory = {
      ...this.memory,
      failure: {
        entryId: d.entryId,
        seekSeq: d.seekSeq,
        attempts,
        retryAt: this.now() + this.timings.loadRetryDelayMs,
        message: info.message,
      },
    };
    this.clearRetryTimer();
    if (attempts < this.reconcileOptions.maxLoadAttempts) {
      this.log.info(`Nouvel essai dans ${formatDelay(this.timings.loadRetryDelayMs)}.`);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.scheduleReconcile();
      }, this.timings.loadRetryDelayMs);
    }
    this.maybeSendStatus(true);
    // Immédiatement : mpv a pu sauter tout seul à l'entrée préchargée, on l'arrête.
    this.scheduleReconcile();
  }

  /* ---------------------------------------------------------- réconciliation */

  private release(): void {
    this.log.info('Le Salon joue désormais sur une autre sortie : lecture arrêtée.');
    this.desired = null;
    this.memory = EMPTY_MEMORY;
    this.endedSent = null;
    this.prematureRetries.clear();
    this.clearRetryTimer();
    this.clearCommandRetry();
    this.commandBackoff.reset();
    this.lastStatus = null;
    this.releasePending = true;
    this.scheduleReconcile();
  }

  private scheduleReconcile(): void {
    if (this.closed) return;
    if (this.reconciling) {
      this.reconcileAgain = true;
      return;
    }
    void this.runReconcile();
  }

  private async runReconcile(): Promise<void> {
    this.reconciling = true;
    try {
      do {
        this.reconcileAgain = false;
        const snap = this.player.snapshot();
        if (!snap.available) {
          // Rien à exécuter (le retour du lecteur relancera la boucle), mais l'appli doit savoir tout de suite que
          // l'état demandé ne peut pas être joué : statut « error » (voir buildStatus).
          this.maybeSendStatus();
          break;
        }
        const plan = this.plan(snap);
        const run = await this.executePlan(plan.actions);
        this.settle(plan, run);
        this.maybeSendStatus();
      } while (this.reconcileAgain && !this.closed);
    } finally {
      this.reconciling = false;
    }
  }

  /** Actions à exécuter pour le prochain passage (la mémoire de réconciliation est mise à jour par avance). */
  private plan(snap: PlayerSnapshot): Plan {
    if (this.releasePending) {
      return { ...NO_PLAN, kind: 'release', actions: snap.current || snap.preloaded ? [{ type: 'stop' }] : [] };
    }
    if (!this.connected) {
      if (snap.current && !snap.paused) {
        if (!this.offlinePauseLogged) this.log.info('Serveur injoignable : lecture en pause.');
        this.offlinePauseLogged = true;
        return { ...NO_PLAN, kind: 'offline', actions: [{ type: 'setPaused', paused: true }] };
      }
      return NO_PLAN;
    }
    const d = this.desired;
    if (!d || this.syncGeneration !== this.generation) return NO_PLAN;
    const before = this.memory;
    const result = reconcile({
      desired: d,
      player: this.view(snap),
      memory: before,
      serverNow: this.serverNow(),
      now: this.now(),
      options: this.reconcileOptions,
    });
    // Enregistrée tout de suite : les événements du lecteur pendant l'exécution (fin, erreur…) s'y ajoutent.
    this.memory = result.memory;
    return { kind: 'sync', actions: result.actions, applying: d, memoryBefore: before, memoryAfter: result.memory };
  }

  private async executePlan(actions: readonly PlayerAction[]): Promise<PlanRun> {
    let done = 0;
    for (const action of actions) {
      if (this.closed || this.reconcileAgain) return { done, completed: false, failed: false };
      this.log.debug(`mpv : ${describeAction(action)}`);
      try {
        await this.execute(action);
      } catch (err) {
        this.reportCommandFailure(action, err);
        return { done, completed: false, failed: true };
      }
      done++;
    }
    return { done, completed: true, failed: false };
  }

  /** Conséquences d'un passage : mémoire, nouvel essai, seq appliqué, renvoi de la fin. */
  private settle(plan: Plan, run: PlanRun): void {
    if (plan.memoryBefore && plan.memoryAfter) {
      const positional = plan.actions.findIndex((a) => a.type === 'load' || a.type === 'seek');
      if (positional >= 0 && run.done <= positional) {
        // Chargement / déplacement pas effectué (échec ou interruption) : il reste à faire. Sans ce retour en
        // arrière, un seek explicite refusé compterait comme fait et ne serait jamais renvoyé.
        const before = plan.memoryBefore;
        this.memory = this.memory === plan.memoryAfter ? before : { ...this.memory, seek: before.seek };
      }
      if (!this.memory.ended) this.endedSent = null;
    }
    if (plan.kind === 'release' && run.completed) this.releasePending = false;
    if (run.failed) {
      this.scheduleCommandRetry();
      return;
    }
    if (!run.completed) return;
    this.clearCommandRetry();
    this.commandBackoff.reset();
    this.lastCommandFailure = null;
    if (plan.applying && this.desired === plan.applying) {
      this.lastAppliedSeq = plan.applying.seq;
      this.maybeResendEnded();
    }
  }

  private reportCommandFailure(action: PlayerAction, err: unknown): void {
    const reason = errorMessage(err);
    const key = `${action.type}|${reason}`;
    const text = `Commande « ${describeAction(action)} » en échec : ${reason}`;
    if (key === this.lastCommandFailure) this.log.debug(text);
    else this.log.warn(text);
    this.lastCommandFailure = key;
  }

  private scheduleCommandRetry(): void {
    if (this.closed || this.commandRetryTimer) return;
    const wait = this.commandBackoff.next();
    this.log.debug(`Nouvel essai des commandes dans ${formatDelay(wait)}.`);
    this.commandRetryTimer = setTimeout(() => {
      this.commandRetryTimer = null;
      this.scheduleReconcile();
    }, wait);
  }

  private clearCommandRetry(): void {
    if (this.commandRetryTimer) clearTimeout(this.commandRetryTimer);
    this.commandRetryTimer = null;
  }

  private view(snap: PlayerSnapshot): PlayerView {
    return {
      currentEntryId: snap.current?.entryId ?? null,
      preloadedEntryId: snap.preloaded?.entryId ?? null,
      phase: snap.phase,
      paused: snap.paused,
      buffering: snap.buffering,
      positionMs: snap.positionMs,
      durationMs: snap.durationMs,
      volume: snap.volume,
      muted: snap.muted,
      msSinceDiscontinuity: Math.max(0, this.now() - snap.lastDiscontinuityAt),
    };
  }

  private execute(action: PlayerAction): Promise<void> {
    switch (action.type) {
      case 'stop':
        return this.player.stop();
      case 'load':
        return this.player.load({ entryId: action.entryId, url: action.url }, { positionMs: action.positionMs, paused: action.paused });
      case 'seek':
        return this.player.seek(action.positionMs);
      case 'setPaused':
        return this.player.setPaused(action.paused);
      case 'setVolume':
        return this.player.setVolume(action.volume);
      case 'setMuted':
        return this.player.setMuted(action.muted);
      case 'preload':
        return this.player.preload({ entryId: action.entryId, url: action.url });
      case 'clearPreload':
        return this.player.clearPreload();
    }
  }

  /* ----------------------------------------------------------------- rapports */

  private sendEnded(entryId: string, seq: number, startedNext: string | null): void {
    const ok = this.send({ t: 'output.ended', seq, entryId, startedNext });
    this.endedSent = { entryId, seq, generation: ok ? this.generation : -1, startedNext };
  }

  /**
   * Le serveur a renvoyé un état pour l'entrée déjà terminée ici (nouveau seq, ou nouvelle connexion) :
   * il n'a peut-être pas pris en compte notre output.ended (rapport jugé périmé, coupure…) → on le renvoie.
   */
  private maybeResendEnded(): void {
    const d = this.desired;
    const sent = this.endedSent;
    if (!d || !sent || this.memory.ended?.entryId !== d.entryId || sent.entryId !== d.entryId) return;
    if (sent.seq === d.seq && sent.generation === this.generation) return;
    const snap = this.player.snapshot();
    const startedNext =
      sent.startedNext !== null && snap.current?.entryId === sent.startedNext && d.next?.entryId === sent.startedNext
        ? sent.startedNext
        : null;
    this.log.debug(`Renvoi de la fin de ${this.label(d.entryId)} (synchro n°${d.seq}).`);
    this.sendEnded(d.entryId, d.seq, startedNext);
  }

  private canReport(): boolean {
    return !this.closed && this.connected && this.desired !== null && this.syncGeneration === this.generation;
  }

  buildStatus(): OutputStatusMessage {
    const snap = this.player.snapshot();
    const d = this.desired;
    const failure = this.memory.failure;
    let state: PlaybackStatus;
    let entryId = snap.current?.entryId ?? null;
    let error: string | null = null;
    if (d?.entryId && d.url === null) {
      state = 'error';
      entryId = d.entryId;
      error = 'Adresse de flux invalide';
    } else if (!snap.available) {
      if (d?.entryId) {
        state = 'error';
        entryId = d.entryId;
        error = `Lecteur mpv indisponible${this.unavailableReason ? ` : ${this.unavailableReason}` : ''}`;
      } else {
        state = 'idle';
      }
    } else if (d && failure && failure.entryId === d.entryId && failure.seekSeq === d.seekSeq && entryId !== d.entryId) {
      state = 'error';
      entryId = d.entryId;
      error = `Impossible de lire ce morceau : ${failure.message}`;
    } else if (!snap.current) {
      state = 'idle';
    } else if (snap.phase === 'loading') {
      state = 'loading';
    } else if (snap.buffering) {
      state = 'buffering';
    } else {
      state = snap.paused ? 'paused' : 'playing';
    }
    const live = snap.available && snap.current !== null && entryId === snap.current.entryId;
    const durationMs = (live && snap.durationMs) || (d && entryId === d.entryId ? d.durationMs : 0);
    return {
      t: 'output.status',
      // Une erreur décrit l'état désiré courant, qu'on n'a pas pu appliquer : elle porte le seq de ce dernier. Avec
      // le seq du dernier état appliqué, le serveur la jugerait périmée (seq < statusSeqMin) et l'ignorerait.
      seq: state === 'error' && d ? d.seq : this.lastAppliedSeq,
      entryId,
      state,
      positionMs: live ? Math.max(0, Math.round(snap.positionMs)) : 0,
      durationMs: Math.max(0, Math.round(durationMs)),
      volume: Math.round(snap.volume * 1000) / 1000,
      muted: snap.muted,
      error,
    };
  }

  /** Envoie un statut s'il a changé (ou si `force`), y compris lors d'un saut de position (seek terminé). */
  private maybeSendStatus(force = false): void {
    if (!this.canReport()) return;
    const status = this.buildStatus();
    const key = JSON.stringify([status.seq, status.entryId, status.state, status.durationMs, status.volume, status.muted, status.error]);
    const now = this.now();
    const last = this.lastStatus;
    let jumped = false;
    if (last && last.entryId === status.entryId) {
      const expected = last.positionMs + (last.playing ? now - last.at : 0);
      jumped = Math.abs(status.positionMs - expected) > 1000;
    }
    if (!force && last?.key === key && !jumped) return;
    this.lastStatus = { key, entryId: status.entryId, positionMs: status.positionMs, at: now, playing: status.state === 'playing' };
    this.send(status);
  }

  private startStatusTimer(): void {
    this.stopStatusTimer();
    this.statusTimer = setInterval(() => {
      if (!this.canReport()) return;
      const status = this.buildStatus();
      this.maybeSendStatus(ACTIVE_STATES.has(status.state));
    }, this.timings.statusIntervalMs);
  }

  private stopStatusTimer(): void {
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /* ---------------------------------------------------------------- journal */

  private rememberLabel(entryId: string | null, track: Track | null): void {
    if (!entryId || !track) return;
    this.labels.set(entryId, { title: track.title, artist: track.artist });
    if (this.labels.size > 50) {
      const oldest = this.labels.keys().next().value;
      if (oldest !== undefined) this.labels.delete(oldest);
    }
  }

  private label(entryId: string): string {
    const l = this.labels.get(entryId);
    return l ? `« ${l.title} »` : `l'entrée ${entryId}`;
  }
}
