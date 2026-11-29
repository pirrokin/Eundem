/**
 * Contrôleur du Mode Enceinte : une instance SÉPARÉE du moteur audio qui fait de ce PC une sortie du Salon.
 *  - `output.register` (à chaque `welcome`, donc après chaque reconnexion) / `output.unregister` ;
 *  - applique `output.sync` (audio/reconcile.ts) : chargement si entryId change, seek si seekSeq change ou dérive > 1,5 s,
 *    lecture / pause, volume (mis à l'échelle sous « Volume max. de l'enceinte »), préchargement de `next` ;
 *  - renvoie `output.status` à chaque changement et toutes les 2 s en lecture (position = position audio − latence),
 *    `output.ended` en fin naturelle (avec `startedNext` si le préchargé a pris le relais) ;
 *  - garde le PC éveillé (bridge.app.setKeepAwake) ;
 *  - sortie audio perdue (devicechange) → pause + statut « error » / 'sink-lost' avec `errorKind: 'output'` (le serveur
 *    met le Salon en pause sans passer de morceau), jamais de repli sur un autre périphérique ; retour en moins de 10 min
 *    → reprise automatique si le Salon jouait (DESIGN §7.7) ;
 *  - coupure réseau passagère pendant la lecture → rechargement sur place avant de signaler une erreur au serveur ;
 *  - annonce l'état du Mode Enceinte au processus principal (bridge.speaker) et obéit à la case de la zone de notification.
 */
import type { OutputStatusMessage, OutputSyncMessage, PlaybackStatus } from '@eundem/shared';
import { serverUrl } from '../lib/api';
import { serverNow } from '../lib/clock';
import { bridge } from '../lib/env';
import { NNBSP, quote } from '../lib/format';
import { ws } from '../lib/ws';
import { salonCan, shortOutputName, useSalon } from '../state/salon';
import { DEFAULT_SPEAKER_NAME, speakerOutputId, useSpeaker } from '../state/speaker';
import { toast } from '../state/ui';
import { listAudioOutputs, onAudioDevicesChange } from './devices';
import { AudioEngine, type EngineEvent } from './engine';
import { EMPTY_MEMORY, reconcile, toDesired, type DesiredState, type ReconcileMemory, type SpeakerAction } from './reconcile';

const STATUS_INTERVAL_MS = 2000;
const SINK_RESUME_WINDOW_MS = 10 * 60_000;
const LONG_PAUSE_MS = 10 * 60_000;
const RETRY_DELAY_MS = 3000;
/** Rechargements sur place après une erreur réseau, avant de la signaler au serveur (qui passerait le morceau). */
const NETWORK_RETRY_DELAYS_MS = [1000, 2500];

type WakeLockSentinelLike = { release(): Promise<void> };

class SpeakerController {
  private engine: AudioEngine | null = null;
  private desired: DesiredState | null = null;
  private memory: ReconcileMemory = EMPTY_MEMORY;
  private lastDiscontinuity = 0;
  private offs: Array<() => void> = [];
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReportKey = '';
  private lastPausedAt: number | null = null;
  private keepAwakeOn = false;
  private wakeLock: WakeLockSentinelLike | null = null;
  private claimOnRegister = false;
  private notFoundAttempts = new Map<string, number>();
  /** Le Salon jouait quand l'enceinte a disparu (reprise automatique à son retour, en moins de 10 min). */
  private sinkLostWhilePlaying = false;
  /**
   * Rechargements sur place après une coupure réseau, pour l'entrée (et le seekSeq) en cours ; `recovering` tant qu'un
   * rechargement est prévu (l'erreur n'est alors pas signalée au serveur).
   */
  private networkRetry: { entryId: string; seekSeq: number; attempts: number; recovering: boolean } | null = null;

  get running(): boolean {
    return this.engine !== null;
  }

  /** Analyseur indisponible : le Mode Enceinte n'utilise pas Web Audio. */
  get engineInstance(): AudioEngine | null {
    return this.engine;
  }

  start(opts: { claimOutput: boolean }): void {
    if (this.engine) return;
    const engine = new AudioEngine({ webAudio: false, label: 'Mode Enceinte' });
    this.engine = engine;
    this.memory = EMPTY_MEMORY;
    this.desired = null;
    this.claimOnRegister = opts.claimOutput;
    const s = useSpeaker.getState();
    if (s.sinkId) void engine.setSinkId(s.sinkId);
    engine.setVolume(s.maxVolume);
    this.offs.push(
      engine.on((e) => this.onEngine(e)),
      ws.on('welcome', () => this.register()),
      ws.on('output.sync', (m) => this.onSync(m)),
      onAudioDevicesChange(() => void this.checkSink()),
      useSpeaker.subscribe((cur, prev) => {
        if (cur.sinkId !== prev.sinkId) {
          void engine.setSinkId(cur.sinkId).then(() => this.checkSink());
        }
        if (cur.maxVolume !== prev.maxVolume && this.desired) this.applyVolume(this.desired);
        if (cur.name !== prev.name && cur.registered) this.register();
        if (cur.keepAwake !== prev.keepAwake) this.updateKeepAwake();
      }),
    );
    this.statusTimer = setInterval(() => {
      if (this.engine?.wantsToPlay) this.report(true);
    }, STATUS_INTERVAL_MS);
    if (ws.isOpen) this.register();
    this.updateKeepAwake();
    void this.checkSink();
  }

  stop(): void {
    if (!this.engine) return;
    ws.send({ t: 'output.unregister' });
    for (const off of this.offs) off();
    this.offs = [];
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.statusTimer = null;
    this.retryTimer = null;
    this.engine.destroy();
    this.engine = null;
    this.desired = null;
    this.memory = EMPTY_MEMORY;
    this.lastReportKey = '';
    this.networkRetry = null;
    this.sinkLostWhilePlaying = false;
    this.setKeepAwake(false);
    useSpeaker.setState({ registered: false, status: 'idle', sinkLost: false, sinkLostAt: null });
  }

  /** « Réessayer » de la bannière « Rallume l'enceinte ou reconnecte le Bluetooth ». */
  async retrySink(): Promise<void> {
    await this.checkSink();
    if (useSpeaker.getState().sinkLost) {
      toast({ message: 'Enceinte toujours introuvable. Rallume-la ou reconnecte le Bluetooth.', kind: 'warning' });
    }
  }

  /* ------------------------------------------------------------- Serveur */

  private register(): void {
    const s = useSpeaker.getState();
    const name = s.name.trim() || DEFAULT_SPEAKER_NAME;
    if (!ws.send({ t: 'output.register', name, supportsVolume: true })) return;
    useSpeaker.setState({ registered: true });
    this.lastReportKey = '';
    // Nouvelle connexion : les échecs passés (souvent dus à la même coupure) ne bloquent plus le rechargement.
    this.memory = { ...this.memory, failure: null };
    this.networkRetry = null;
    if (this.claimOnRegister) {
      this.claimOnRegister = false;
      // Laisse le temps à l'état du Salon de refléter l'enregistrement.
      setTimeout(() => this.maybeClaimOutput(), 600);
    }
  }

  /** Aucune sortie choisie : ce PC devient l'enceinte du Salon (si le droit « output » le permet). */
  private maybeClaimOutput(): void {
    const session = useSalon.getState().session;
    if (!session || !this.engine) return;
    const me = speakerOutputId();
    if (session.outputId === me) return;
    if (session.outputId !== null && session.outputState !== 'offline') {
      toast({ message: `Ce PC est prêt à jouer le Salon${NNBSP}: choisis-le dans ${quote('Écouter sur…')}.`, kind: 'info' });
      return;
    }
    if (!salonCan('output').ok) return;
    ws.command({ type: 'output', outputId: me }).then(
      () => toast({ message: `Le Salon joue maintenant sur ${shortOutputName(useSpeaker.getState().name)}`, kind: 'success' }),
      () => undefined,
    );
  }

  private onSync(msg: OutputSyncMessage): void {
    if (!this.engine) return;
    this.desired = toDesired(msg, (u) => serverUrl(u));
    this.reconcileNow();
  }

  private reconcileNow(): void {
    const d = this.desired;
    const engine = this.engine;
    if (!d || !engine) return;
    this.applyVolume(d);
    engine.setCrossfade(d.crossfadeMs);
    const { actions, memory } = reconcile({
      desired: d,
      player: this.view(),
      memory: this.memory,
      serverNow: serverNow(),
      now: performance.now(),
    });
    this.memory = memory;
    for (const a of actions) this.exec(a);
    this.report(false);
  }

  private view() {
    const engine = this.engine!;
    const snap = engine.snapshot();
    const latency = useSpeaker.getState().latencyMs;
    // Élément en erreur : il ne joue plus rien et play() n'y ferait rien (ni rechargement) ; reconcile() doit le traiter
    // comme absent, donc l'arrêter pendant l'attente puis le recharger (dans la limite de maxLoadAttempts).
    const failed = snap.status === 'error';
    return {
      currentEntryId: failed ? null : snap.itemId,
      preloadedEntryId: snap.preloadedId,
      phase: !snap.itemId || failed ? ('idle' as const) : snap.status === 'loading' ? ('loading' as const) : ('ready' as const),
      paused: !engine.wantsToPlay,
      buffering: snap.status === 'buffering' || snap.status === 'loading',
      positionMs: Math.max(0, snap.positionMs - latency),
      durationMs: snap.durationMs,
      msSinceDiscontinuity: performance.now() - this.lastDiscontinuity,
    };
  }

  private exec(a: SpeakerAction): void {
    const engine = this.engine!;
    const { latencyMs, sinkLost } = useSpeaker.getState();
    switch (a.type) {
      case 'stop':
        engine.stop();
        break;
      case 'load': {
        this.lastDiscontinuity = performance.now();
        const pos = a.positionMs > 1000 ? a.positionMs + latencyMs : a.positionMs;
        void engine.load({ id: a.entryId, url: a.url, durationMs: a.durationMs }, { positionMs: pos, autoplay: !a.paused && !sinkLost });
        break;
      }
      case 'seek':
        this.lastDiscontinuity = performance.now();
        engine.seek(a.positionMs + latencyMs);
        break;
      case 'setPaused':
        if (a.paused) engine.pause();
        else if (!sinkLost) {
          this.warnAfterLongPause();
          this.lastDiscontinuity = performance.now();
          void engine.play();
        }
        break;
      case 'preload':
        engine.preload({ id: a.entryId, url: a.url, durationMs: a.durationMs });
        break;
      case 'clearPreload':
        engine.preload(null);
        break;
    }
  }

  private applyVolume(d: DesiredState): void {
    const engine = this.engine;
    if (!engine) return;
    engine.setVolume(d.volume * useSpeaker.getState().maxVolume);
    engine.setMuted(d.muted);
  }

  private report(periodic: boolean): void {
    const engine = this.engine;
    const s = useSpeaker.getState();
    if (!engine || !s.registered || !ws.isOpen) return;
    const snap = engine.snapshot();
    // Rechargement sur place en cours après une coupure réseau : « en mémoire tampon », pas une erreur (sinon le
    // serveur passerait le morceau au bout de 2,5 s).
    const nr = this.networkRetry;
    const recovering = !s.sinkLost && snap.status === 'error' && !!snap.itemId && !!nr?.recovering && nr.entryId === snap.itemId;
    const state: PlaybackStatus = s.sinkLost ? 'error' : recovering ? 'buffering' : snap.status;
    const error = s.sinkLost ? 'sink-lost' : state === 'error' ? (snap.error?.message ?? 'Lecture impossible.') : null;
    // 'output' : la sortie elle-même est en panne (le serveur met le Salon en pause) ; 'track' : ce morceau est illisible.
    const errorKind = s.sinkLost ? 'output' : state === 'error' ? 'track' : null;
    const key = `${state}|${snap.itemId}|${error}|${this.desired?.seq}`;
    if (!periodic && key === this.lastReportKey) return;
    this.lastReportKey = key;
    const msg: OutputStatusMessage = {
      t: 'output.status',
      seq: this.desired?.seq ?? 0,
      entryId: snap.itemId,
      state,
      positionMs: Math.max(0, snap.positionMs - s.latencyMs),
      durationMs: snap.durationMs,
      volume: this.desired?.volume ?? 1,
      muted: this.desired?.muted ?? false,
      error,
      errorKind,
    };
    ws.send(msg);
  }

  /* -------------------------------------------------------------- Moteur */

  private onEngine(e: EngineEvent): void {
    switch (e.type) {
      case 'state': {
        const prev = useSpeaker.getState().status;
        if (prev !== e.snapshot.status) {
          useSpeaker.setState({ status: e.snapshot.status });
          if (e.snapshot.status === 'paused' || e.snapshot.status === 'idle') this.lastPausedAt = Date.now();
          if (e.snapshot.status === 'playing') {
            this.lastPausedAt = null;
            this.networkRetry = null;
          }
          this.updateKeepAwake();
        }
        // Une erreur réseau est rapportée par l'événement « error » qui suit (rechargement sur place d'abord).
        if (e.snapshot.status !== 'error' || e.snapshot.error?.kind !== 'network') this.report(false);
        break;
      }
      case 'ended': {
        const d = this.desired;
        if (!d) break;
        ws.send({ t: 'output.ended', seq: d.seq, entryId: e.itemId, startedNext: e.startedNext });
        this.memory = { ...this.memory, ended: { entryId: e.itemId, seekSeq: d.seekSeq, positionMs: d.positionMs, at: d.at } };
        if (e.startedNext) this.lastDiscontinuity = performance.now();
        break;
      }
      case 'error': {
        const d = this.desired;
        if (e.error.kind === 'blocked') {
          toast({ message: 'Touche Lecture pour que ce PC joue le Salon.', kind: 'warning' });
          break;
        }
        if (!d || d.entryId !== e.error.itemId) break;
        // Coupure réseau passagère (Wi-Fi de l'hôte, redémarrage du serveur) : rechargement sur place, sans erreur
        // signalée, avant de suivre le chemin normal (erreur → le serveur passe le morceau).
        if (e.error.kind === 'network') {
          const nr = this.networkRetry;
          const attempts = nr && nr.entryId === e.error.itemId && nr.seekSeq === d.seekSeq ? nr.attempts + 1 : 1;
          const delay = NETWORK_RETRY_DELAYS_MS[attempts - 1];
          this.networkRetry = { entryId: e.error.itemId, seekSeq: d.seekSeq, attempts, recovering: delay !== undefined };
          if (delay !== undefined) {
            this.scheduleRetry(delay);
            this.report(false);
            break;
          }
        } else if (this.networkRetry?.recovering) {
          // Autre erreur pendant un rechargement sur place : elle est signalée telle quelle.
          this.networkRetry = { ...this.networkRetry, recovering: false };
        }
        const prev = this.memory.failure;
        const attempts = prev && prev.entryId === e.error.itemId && prev.seekSeq === d.seekSeq ? prev.attempts + 1 : 1;
        this.memory = {
          ...this.memory,
          failure: { entryId: e.error.itemId, seekSeq: d.seekSeq, attempts, retryAt: performance.now() + RETRY_DELAY_MS },
        };
        useSpeaker.setState({ lastError: e.error.message });
        this.report(false);
        if (e.error.kind === 'not-found') {
          const n = (this.notFoundAttempts.get(e.error.itemId) ?? 0) + 1;
          this.notFoundAttempts.set(e.error.itemId, n);
          if (n >= 2) {
            // Fichier définitivement absent : on passe au suivant pour ne pas bloquer le Salon.
            const title = useSalon.getState().session?.current?.track.title;
            if (title) toast({ message: `${quote(title)} est introuvable sur le serveur : passé.`, kind: 'warning' });
            ws.send({ t: 'output.ended', seq: d.seq, entryId: e.error.itemId, startedNext: null });
            break;
          }
        }
        this.scheduleRetry(RETRY_DELAY_MS + 50);
        break;
      }
      case 'time':
        break;
    }
  }

  private scheduleRetry(ms: number): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.reconcileNow();
    }, ms);
  }

  private warnAfterLongPause(): void {
    if (this.lastPausedAt && Date.now() - this.lastPausedAt > LONG_PAUSE_MS) {
      toast({ message: "Pas de son ? L'enceinte s'est peut-être mise en veille. Rallume-la.", kind: 'warning', duration: 8000 });
    }
    this.lastPausedAt = null;
  }

  /* ----------------------------------------------------------- Sortie audio */

  private async checkSink(): Promise<void> {
    const engine = this.engine;
    const s = useSpeaker.getState();
    if (!engine) return;
    if (!s.sinkId || s.sinkId === 'default') {
      if (s.sinkLost) useSpeaker.setState({ sinkLost: false, sinkLostAt: null });
      return;
    }
    const outputs = await listAudioOutputs();
    const present = outputs.some((d) => d.deviceId === s.sinkId);
    const label = s.sinkLabel ?? shortOutputName(s.name);
    if (!present && !s.sinkLost) {
      // sinkLost d'abord : le premier rapport (déclenché par la pause) est déjà l'erreur de sortie.
      this.sinkLostWhilePlaying = !!this.desired?.playing;
      useSpeaker.setState({ sinkLost: true, sinkLostAt: Date.now() });
      engine.pause();
      this.report(false);
      const body = `${label} s'est déconnectée du PC. Le Salon est en pause.`;
      toast({ message: body, kind: 'warning', duration: 8000 });
      if (bridge && typeof Notification !== 'undefined' && Notification.permission !== 'denied') {
        try {
          new Notification('Eundem', { body });
        } catch {
          /* notifications indisponibles */
        }
      }
    } else if (present && s.sinkLost) {
      const lostFor = Date.now() - (s.sinkLostAt ?? Date.now());
      const wasPlaying = this.sinkLostWhilePlaying;
      this.sinkLostWhilePlaying = false;
      useSpeaker.setState({ sinkLost: false, sinkLostAt: null });
      await engine.setSinkId(s.sinkId);
      // Rapport sans erreur (le serveur sort de l'état « sortie en panne »), puis application de l'état désiré.
      if (this.desired) this.reconcileNow();
      else this.report(false);
      if (lostFor >= SINK_RESUME_WINDOW_MS) {
        // Plus de 10 min : pas de reprise automatique, le Salon reste en pause (DESIGN §7.7).
        if (salonCan('playback').ok) void ws.command({ type: 'pause' }).catch(() => undefined);
        toast({ message: `${label} est de retour.`, kind: 'success' });
        return;
      }
      const d = this.desired;
      if (wasPlaying && d?.entryId && !d.playing && salonCan('playback').ok) {
        // Le serveur a mis le Salon en pause à la perte de l'enceinte : reprise automatique.
        ws.command({ type: 'play' }).then(
          () => toast({ message: `${label} est de retour. Lecture reprise.`, kind: 'success' }),
          () => toast({ message: `${label} est de retour.`, kind: 'success' }),
        );
      } else {
        toast({ message: wasPlaying && d?.playing ? `${label} est de retour. Lecture reprise.` : `${label} est de retour.`, kind: 'success' });
      }
    }
  }

  /* ------------------------------------------------------------ Veille */

  private updateKeepAwake(): void {
    const s = useSpeaker.getState();
    const playing = this.engine?.wantsToPlay ?? false;
    this.setKeepAwake(!!this.engine && (s.keepAwake || playing));
  }

  private setKeepAwake(on: boolean): void {
    if (on === this.keepAwakeOn) return;
    this.keepAwakeOn = on;
    if (bridge) {
      bridge.app.setKeepAwake(on);
      return;
    }
    // Web (expérimental) : Wake Lock de l'écran si disponible.
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } };
    if (on && nav.wakeLock) {
      nav.wakeLock.request('screen').then(
        (lock) => {
          this.wakeLock = lock;
        },
        () => undefined,
      );
    } else if (!on && this.wakeLock) {
      void this.wakeLock.release().catch(() => undefined);
      this.wakeLock = null;
    }
  }
}

export const speakerController = new SpeakerController();

/** Annonce l'état du Mode Enceinte au processus principal (case de la zone de notification, confirmation à la sortie). */
function announceSpeakerMode(): void {
  if (!bridge) return;
  const s = useSpeaker.getState();
  bridge.speaker.setState({ active: s.enabled, name: s.name.trim() || DEFAULT_SPEAKER_NAME });
}

/**
 * Démarre / arrête le contrôleur selon `useSpeaker.enabled` (appelé une fois au démarrage) ; tient le processus
 * principal informé (bridge.speaker.setState) et bascule le mode à sa demande (case de la zone de notification).
 */
export function initSpeakerController(): () => void {
  if (useSpeaker.getState().enabled) speakerController.start({ claimOutput: true });
  announceSpeakerMode();
  const off = useSpeaker.subscribe((cur, prev) => {
    if (cur.enabled !== prev.enabled || cur.name !== prev.name) announceSpeakerMode();
    if (cur.enabled === prev.enabled) return;
    if (cur.enabled) speakerController.start({ claimOutput: true });
    else speakerController.stop();
  });
  const offToggle = bridge
    ? bridge.speaker.onToggleRequest(() => {
        const s = useSpeaker.getState();
        // Refus (code admin demandé et non fourni) : la case reprend l'état réel.
        void s.setEnabled(!s.enabled).then((ok) => {
          if (!ok) announceSpeakerMode();
        });
      })
    : () => undefined;
  return () => {
    off();
    offToggle();
    speakerController.stop();
  };
}
