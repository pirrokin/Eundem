/**
 * « Écouter aussi ici » : ce PC (ou ce navigateur) suit le Salon en même temps que l'enceinte, par exemple dans un
 * casque. Ce n'est PAS une sortie du Salon : rien n'est rapporté au serveur, le morceau, la position et la pause
 * viennent de l'état diffusé (`session`), appliqués par la même réconciliation que le Mode Enceinte (audio/reconcile.ts).
 *  - moteur audio séparé, sur la sortie de l'écoute perso (`player.sinkId`) et au volume perso ;
 *  - la position du Salon est celle entendue sur l'enceinte (la latence de l'hôte est déjà retranchée) ;
 *    `monitor.latencyMs` compense celle du casque (Bluetooth : ~150–250 ms) ;
 *  - la dérive > 1,5 s est corrigée par un seek ; en dessous, le recalage fin (audio/finesync.ts) la résorbe sans
 *    coupure en jouant à peine plus vite ou plus lentement ; le morceau suivant est préchargé ;
 *  - l'écoute perso est mise en pause tant que le suivi est actif (un seul son à la fois dans le casque).
 */
import type { SessionState } from '@eundem/shared';
import { streamUrl } from '../lib/api';
import { serverNow } from '../lib/clock';
import { useMonitor } from '../state/monitor';
import { usePlayer } from '../state/player';
import { useSalon } from '../state/salon';
import { useSpeaker } from '../state/speaker';
import { toast } from '../state/ui';
import { AudioEngine } from './engine';
import { FINE_IDLE, FINE_SYNC, fineRest, fineSync, type FineSyncState } from './finesync';
import { localEngine } from './local';
import { desiredPositionMs, EMPTY_MEMORY, reconcile, type DesiredState, type ReconcileMemory, type SpeakerAction } from './reconcile';

const TICK_MS = 1000;
const RETRY_DELAY_MS = 3000;

/** État désiré tiré de l'état du Salon (même forme qu'un output.sync). */
export function desiredFromSession(session: SessionState | null, seekSeq: number): DesiredState | null {
  const cur = session?.current;
  if (!session || !cur) return null;
  const st = session.playback.status;
  // Rien ne joue réellement sans sortie (le serveur garde « loading ») : on n'avance pas seul.
  const playing = session.outputState !== 'none' && (st === 'playing' || st === 'buffering');
  const next = session.queue[0];
  return {
    seq: session.version,
    entryId: cur.id,
    url: streamUrl(cur.track.id),
    durationMs: Math.max(0, session.playback.durationMs || cur.track.durationMs),
    playing,
    positionMs: Math.max(0, session.playback.positionMs),
    at: session.playback.positionUpdatedAt,
    seekSeq,
    volume: 1,
    // Son du Salon coupé : le casque se tait aussi.
    muted: session.playback.muted,
    next: next ? { entryId: next.id, url: streamUrl(next.track.id), durationMs: next.track.durationMs } : null,
    crossfadeMs: session.settings.crossfadeMs,
  };
}

/**
 * Ce PC joue déjà le Salon (Mode Enceinte) sur la même sortie audio que l'écoute perso : suivre le Salon ici
 * jouerait le morceau deux fois, décalé, dans le même haut-parleur.
 */
export function monitorSinkConflict(): boolean {
  const speaker = useSpeaker.getState();
  if (!speaker.enabled) return false;
  const norm = (id: string) => (id && id !== 'default' ? id : '');
  return norm(speaker.sinkId) === norm(usePlayer.getState().sinkId);
}

function refuseConflict(): void {
  useMonitor.getState().setEnabled(false);
  toast({
    message: 'Ce PC joue déjà le Salon sur cette sortie',
    description: "Choisis ton casque comme sortie de l'écoute perso (Écouter sur… › Ce PC › ›) pour l'entendre aussi ici.",
    kind: 'warning',
    mergeKey: 'monitor-conflict',
  });
}

class MonitorController {
  private engine: AudioEngine | null = null;
  private memory: ReconcileMemory = EMPTY_MEMORY;
  private lastDiscontinuity = 0;
  private offs: Array<() => void> = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private fineTimer: ReturnType<typeof setInterval> | null = null;
  private fine: FineSyncState = FINE_IDLE;
  /**
   * L'état du Salon n'a pas de seekSeq : un ré-ancrage (position ou instant changé) sur la même entrée en compte un,
   * pour que les seeks et reprises soient appliqués tout de suite plutôt qu'à la prochaine correction de dérive.
   */
  private anchor: { entryId: string; positionMs: number; at: number; playing: boolean } | null = null;
  private seekSeq = 0;

  get running(): boolean {
    return this.engine !== null;
  }

  start(): void {
    if (this.engine) return;
    if (monitorSinkConflict()) {
      refuseConflict();
      return;
    }
    const engine = new AudioEngine({ webAudio: false, label: 'Écoute du Salon' });
    this.engine = engine;
    this.memory = EMPTY_MEMORY;
    this.anchor = null;
    const p = usePlayer.getState();
    if (p.sinkId) void engine.setSinkId(p.sinkId);
    this.applyVolume();
    // Un seul son à la fois : l'écoute perso s'arrête pendant le suivi.
    localEngine.pause();
    this.offs.push(
      engine.on((e) => {
        if (e.type === 'state') useMonitor.setState({ status: e.snapshot.status });
        else if (e.type === 'ended') {
          const d = this.desired();
          if (d) this.memory = { ...this.memory, ended: { entryId: e.itemId, seekSeq: d.seekSeq, positionMs: d.positionMs, at: d.at } };
          if (e.startedNext) this.lastDiscontinuity = performance.now();
        } else if (e.type === 'error') {
          const d = this.desired();
          if (e.error.kind === 'blocked') {
            // Lecture automatique refusée (navigateur) : on arrête plutôt que de réessayer chaque seconde.
            useMonitor.getState().setEnabled(false);
            toast({ message: 'Le navigateur a bloqué le son : réactive « Écouter aussi ici ».', kind: 'warning', mergeKey: 'monitor-blocked' });
            return;
          }
          if (!d || d.entryId !== e.error.itemId) return;
          const prev = this.memory.failure;
          const attempts = prev && prev.entryId === e.error.itemId && prev.seekSeq === d.seekSeq ? prev.attempts + 1 : 1;
          this.memory = { ...this.memory, failure: { entryId: e.error.itemId, seekSeq: d.seekSeq, attempts, retryAt: performance.now() + RETRY_DELAY_MS } };
        }
      }),
      useSalon.subscribe((cur, prev) => {
        if (cur.session !== prev.session) this.reconcileNow();
      }),
      usePlayer.subscribe((cur, prev) => {
        if (cur.sinkId !== prev.sinkId) {
          if (monitorSinkConflict()) refuseConflict();
          else void engine.setSinkId(cur.sinkId);
        }
        // Retour à l'écoute perso : le suivi du Salon s'arrête (un seul son à la fois dans le casque).
        if (cur.context === 'local' && prev.context !== 'local') useMonitor.getState().setEnabled(false);
      }),
      useMonitor.subscribe((cur, prev) => {
        if (cur.latencyMs !== prev.latencyMs) this.reconcileNow();
        if (cur.volume !== prev.volume) this.applyVolume();
      }),
      useSpeaker.subscribe((cur, prev) => {
        if ((cur.enabled !== prev.enabled || cur.sinkId !== prev.sinkId) && monitorSinkConflict()) refuseConflict();
      }),
    );
    this.timer = setInterval(() => this.reconcileNow(), TICK_MS);
    this.fine = FINE_IDLE;
    this.fineTimer = setInterval(() => this.fineTick(), FINE_SYNC.tickMs);
    this.reconcileNow();
  }

  stop(): void {
    if (!this.engine) return;
    for (const off of this.offs) off();
    this.offs = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.fineTimer) clearInterval(this.fineTimer);
    this.fineTimer = null;
    this.fine = FINE_IDLE;
    this.engine.destroy();
    this.engine = null;
    this.memory = EMPTY_MEMORY;
    this.anchor = null;
    useMonitor.setState({ status: 'idle' });
  }

  private applyVolume(): void {
    this.engine?.setVolume(useMonitor.getState().volume);
    this.engine?.setMuted(useSalon.getState().session?.playback.muted ?? false);
  }

  private desired(): DesiredState | null {
    const session = useSalon.getState().session;
    const cur = session?.current;
    if (!session || !cur) {
      this.anchor = null;
      return desiredFromSession(null, this.seekSeq);
    }
    const pb = session.playback;
    const a = this.anchor;
    const playing = pb.status === 'playing' || pb.status === 'buffering';
    if (a && a.entryId === cur.id && (a.positionMs !== pb.positionMs || a.at !== pb.positionUpdatedAt)) {
      // Ré-ancrage : on ne compte un seek que si la position s'écarte de celle prévue (sinon simple rapport périodique).
      const expected = a.positionMs + (a.playing ? pb.positionUpdatedAt - a.at : 0);
      if (Math.abs(pb.positionMs - expected) > 1000) this.seekSeq++;
    }
    this.anchor = { entryId: cur.id, positionMs: pb.positionMs, at: pb.positionUpdatedAt, playing };
    return desiredFromSession(session, this.seekSeq);
  }

  private reconcileNow(): void {
    const engine = this.engine;
    if (!engine) return;
    const d = this.desired();
    if (!d) {
      if (engine.snapshot().itemId) engine.stop();
      return;
    }
    engine.setCrossfade(d.crossfadeMs);
    this.applyVolume();
    const snap = engine.snapshot();
    const latency = useMonitor.getState().latencyMs;
    const failed = snap.status === 'error';
    const { actions, memory } = reconcile({
      desired: d,
      player: {
        currentEntryId: failed ? null : snap.itemId,
        preloadedEntryId: snap.preloadedId,
        phase: !snap.itemId || failed ? 'idle' : snap.status === 'loading' ? 'loading' : 'ready',
        paused: !engine.wantsToPlay,
        buffering: snap.status === 'buffering' || snap.status === 'loading',
        positionMs: Math.max(0, snap.positionMs - latency),
        durationMs: snap.durationMs,
        msSinceDiscontinuity: performance.now() - this.lastDiscontinuity,
      },
      memory: this.memory,
      serverNow: serverNow(),
      now: performance.now(),
    });
    this.memory = memory;
    // Chargement, saut ou pause décidés ici : la mesure fine repart de zéro.
    if (actions.some((a) => a.type === 'load' || a.type === 'seek' || a.type === 'stop' || a.type === 'setPaused')) {
      this.fine = FINE_IDLE;
      engine.setPlaybackRate(1);
    }
    for (const a of actions) this.exec(a, latency);
  }

  /**
   * Recalage fin : entre deux réconciliations, mesure l'écart avec l'enceinte et le résorbe par la vitesse de lecture.
   * Hors lecture stable (chargement, pause, fin de morceau, fondu), la vitesse revient à 1 et la mesure repart de zéro.
   */
  private fineTick(): void {
    const engine = this.engine;
    if (!engine) return;
    const session = useSalon.getState().session;
    const d = desiredFromSession(session, this.seekSeq);
    const snap = engine.snapshot();
    // `forget` : vrai changement de contexte (pause, autre morceau). Sinon simple attente (mise en tampon, délai après
    // un saut) : on garde le compte des sauts, pour ne pas sauter en boucle quand un saut ne suffit pas.
    const rest = (forget: boolean) => {
      this.fine = fineRest(this.fine, forget);
      engine.setPlaybackRate(1);
    };
    if (!d || !d.playing || snap.itemId !== d.entryId || this.memory.ended) return rest(true);
    if (snap.status !== 'playing' || performance.now() - this.lastDiscontinuity < FINE_SYNC.graceMs) return rest(false);
    // État du Salon pas encore passé par la réconciliation (seek ou reprise en cours de traitement) : elle d'abord.
    const pb = session!.playback;
    if (!this.anchor || this.anchor.positionMs !== pb.positionMs || this.anchor.at !== pb.positionUpdatedAt) return rest(false);
    const target = desiredPositionMs(d, serverNow());
    const duration = d.durationMs > 0 ? d.durationMs : snap.durationMs;
    // Fin de morceau et fondu enchaîné : on laisse l'enchaînement se faire à vitesse normale.
    if (duration > 0 && target >= duration - Math.max(3000, d.crossfadeMs + 1000)) return rest(false);
    const latency = useMonitor.getState().latencyMs;
    const result = fineSync(snap.positionMs - latency - target, this.fine);
    this.fine = result.state;
    if (result.seek) {
      this.lastDiscontinuity = performance.now();
      engine.setPlaybackRate(1);
      engine.seek(Math.max(0, target + latency));
      return;
    }
    engine.setPlaybackRate(result.rate);
  }

  private exec(a: SpeakerAction, latency: number): void {
    const engine = this.engine!;
    switch (a.type) {
      case 'stop':
        engine.stop();
        break;
      case 'load':
        this.lastDiscontinuity = performance.now();
        void engine.load({ id: a.entryId, url: a.url, durationMs: a.durationMs }, { positionMs: a.positionMs > 1000 ? a.positionMs + latency : a.positionMs, autoplay: !a.paused });
        break;
      case 'seek':
        this.lastDiscontinuity = performance.now();
        engine.seek(a.positionMs + latency);
        break;
      case 'setPaused':
        if (a.paused) engine.pause();
        else {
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
}

export const monitorController = new MonitorController();

/** Démarre / arrête le suivi selon `useMonitor.enabled` (appelé une fois au démarrage). */
export function initMonitorController(): () => void {
  // Mémorisé actif mais l'appli démarre en écoute perso : suivi coupé (à réactiver après avoir rejoint le Salon).
  if (useMonitor.getState().enabled) {
    if (usePlayer.getState().context === 'local') useMonitor.getState().setEnabled(false);
    else monitorController.start();
  }
  const off = useMonitor.subscribe((cur, prev) => {
    if (cur.enabled === prev.enabled) return;
    if (cur.enabled) monitorController.start();
    else monitorController.stop();
  });
  return () => {
    off();
    monitorController.stop();
  };
}
