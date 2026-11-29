/**
 * Réconciliation de l'état désiré (`output.sync`) avec ce que fait le lecteur — logique PURE (aucune E/S).
 *
 * Le serveur publie un état désiré idempotent ; l'agent compare avec ce que joue mpv et en déduit la liste
 * minimale d'actions. Appeler `reconcile` deux fois de suite sur un état déjà appliqué ne produit aucune action.
 *
 * Règles :
 *  - volume / muet appliqués en premier (un nouveau morceau ne démarre jamais au mauvais volume) ;
 *  - rien à jouer (entryId null, ou adresse de flux inutilisable) → arrêt ;
 *  - entrée différente de celle chargée → chargement à la position désirée (+ pause si besoin) ;
 *  - même entrée : `seekSeq` changé → seek explicite ; sinon dérive > 1,5 s (lecteur stable) → seek ;
 *  - lecture / pause ;
 *  - préchargement de `next` (enchaînement sans blanc) ou retrait d'un préchargement obsolète ;
 *  - morceau déjà terminé ici (output.ended envoyé) → on attend que le serveur avance, sans le recharger ;
 *  - échec de chargement → nouvel essai différé, puis abandon (statut « error ») ; rien d'autre ne joue.
 */
import { clamp, streamPath, type OutputSyncMessage } from '@eundem/shared';
import { finiteOr } from './util.js';

export interface DesiredNext {
  entryId: string;
  /** URL absolue. */
  url: string;
}

/** État désiré, dérivé d'un `output.sync` (URL résolues en absolu). */
export interface DesiredState {
  seq: number;
  /** Entrée à jouer (null : rien à jouer). */
  entryId: string | null;
  /** URL absolue (http/https) ; null avec une entrée renseignée = adresse inutilisable (rien ne joue, erreur signalée). */
  url: string | null;
  /** Durée annoncée de la piste (0 si inconnue). */
  durationMs: number;
  playing: boolean;
  positionMs: number;
  /** Horloge serveur de l'ancre de position. */
  at: number;
  seekSeq: number;
  /** 0..1 */
  volume: number;
  muted: boolean;
  next: DesiredNext | null;
}

export type PlayerPhase = 'idle' | 'loading' | 'ready';

/** Vue du lecteur utile à la réconciliation. */
export interface PlayerView {
  currentEntryId: string | null;
  preloadedEntryId: string | null;
  /** idle : rien de chargé ; loading : chargement en cours ; ready : fichier ouvert. */
  phase: PlayerPhase;
  paused: boolean;
  /** Seek en cours ou attente de cache réseau. */
  buffering: boolean;
  positionMs: number;
  durationMs: number;
  /** 0..1 */
  volume: number;
  muted: boolean;
  /** Temps écoulé depuis le dernier chargement / seek / reprise. */
  msSinceDiscontinuity: number;
}

/** L'entrée s'est terminée naturellement ici (output.ended envoyé) : ancre de l'état désiré à ce moment-là. */
export interface EndedMemory {
  entryId: string;
  seekSeq: number;
  positionMs: number;
  at: number;
}

export interface FailureMemory {
  entryId: string;
  seekSeq: number;
  /** Nombre d'échecs de chargement pour (entryId, seekSeq). */
  attempts: number;
  /** Heure (horloge monotone locale) à partir de laquelle un nouvel essai est permis. */
  retryAt: number;
  message: string;
}

export interface ReconcileMemory {
  /** seekSeq de référence de l'entrée désirée : seul un changement de seekSeq sur la MÊME entrée est un seek explicite. */
  seek: { entryId: string; seekSeq: number } | null;
  ended: EndedMemory | null;
  failure: FailureMemory | null;
}

export const EMPTY_MEMORY: ReconcileMemory = Object.freeze({ seek: null, ended: null, failure: null });

export type PlayerAction =
  | { type: 'stop' }
  | { type: 'load'; entryId: string; url: string; positionMs: number; paused: boolean }
  | { type: 'seek'; positionMs: number }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'setVolume'; volume: number }
  | { type: 'setMuted'; muted: boolean }
  | { type: 'preload'; entryId: string; url: string }
  | { type: 'clearPreload' };

export interface ReconcileOptions {
  /** Écart toléré entre position jouée et position désirée. */
  driftThresholdMs: number;
  /** Pas de correction de dérive juste après un chargement / seek / reprise. */
  driftGraceMs: number;
  /** Pas de correction de dérive dans les dernières secondes du morceau (on le laisse finir). */
  endGuardMs: number;
  /** Morceau terminé ici puis ré-ancré par le serveur loin de la fin → le rejouer. */
  replayMarginMs: number;
  /** Nombre maximal de tentatives de chargement pour un même (entryId, seekSeq). */
  maxLoadAttempts: number;
  volumeEpsilon: number;
}

export const DEFAULT_RECONCILE_OPTIONS: ReconcileOptions = {
  driftThresholdMs: 1500,
  driftGraceMs: 2000,
  endGuardMs: 2000,
  replayMarginMs: 5000,
  maxLoadAttempts: 2,
  volumeEpsilon: 0.005,
};

export interface ReconcileInput {
  desired: DesiredState;
  player: PlayerView;
  memory: ReconcileMemory;
  /** Heure serveur estimée (Date.now() + décalage d'horloge). */
  serverNow: number;
  /** Horloge monotone locale (pour FailureMemory.retryAt). */
  now: number;
  options?: Partial<ReconcileOptions>;
}

export interface ReconcileResult {
  actions: PlayerAction[];
  memory: ReconcileMemory;
}

/**
 * Résout une URL de flux (relative ou absolue) contre l'adresse du serveur. Seulement http(s) : le WebSocket
 * circule en clair, un faux serveur ne doit pas pouvoir faire ouvrir à mpv un fichier ou un périphérique local
 * (file://, av://, lavfi://, edl://…).
 */
export function resolveStreamUrl(url: string | null | undefined, serverUrl: string): string | null {
  if (!url) return null;
  try {
    const resolved = new URL(url, serverUrl.endsWith('/') ? serverUrl : `${serverUrl}/`);
    return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.toString() : null;
  } catch {
    return null;
  }
}

/** Convertit un output.sync en état désiré (URL absolues ; repli sur /api/tracks/<id>/stream si l'URL manque). */
export function toDesiredState(msg: OutputSyncMessage, serverUrl: string): DesiredState {
  const entryId = typeof msg.entryId === 'string' && msg.entryId ? msg.entryId : null;
  const url = entryId ? resolveStreamUrl(msg.url ?? (msg.track ? streamPath(msg.track.id) : null), serverUrl) : null;
  let next: DesiredNext | null = null;
  if (msg.next) {
    const nextUrl = resolveStreamUrl(msg.next.url ?? (msg.next.track ? streamPath(msg.next.track.id) : null), serverUrl);
    if (nextUrl) next = { entryId: msg.next.entryId, url: nextUrl };
  }
  return {
    seq: finiteOr(msg.seq, 0),
    entryId,
    url,
    durationMs: Math.max(0, finiteOr(msg.track?.durationMs, 0)),
    playing: msg.playing === true,
    positionMs: Math.max(0, finiteOr(msg.positionMs, 0)),
    at: finiteOr(msg.at, 0),
    seekSeq: finiteOr(msg.seekSeq, 0),
    volume: clamp(finiteOr(msg.volume, 1), 0, 1),
    muted: msg.muted === true,
    next,
  };
}

/** Position désirée à l'instant serverNow : positionMs + (playing ? serverNow - at : 0), bornée à [0, durée]. */
export function desiredPositionMs(d: DesiredState, serverNow: number): number {
  const raw = d.positionMs + (d.playing ? Math.max(0, serverNow - d.at) : 0);
  const pos = Math.max(0, raw);
  return Math.round(d.durationMs > 0 ? Math.min(pos, d.durationMs) : pos);
}

function shouldReplay(d: DesiredState, ended: EndedMemory, target: number, o: ReconcileOptions): boolean {
  if (d.seekSeq !== ended.seekSeq) return true;
  const reanchored = d.positionMs !== ended.positionMs || d.at !== ended.at;
  if (!reanchored) return false;
  const limit = d.durationMs > 0 ? d.durationMs - o.replayMarginMs : o.replayMarginMs;
  return target < limit;
}

function shouldCorrectDrift(p: PlayerView, d: DesiredState, target: number, o: ReconcileOptions): boolean {
  if (p.phase !== 'ready' || p.buffering) return false;
  if (p.msSinceDiscontinuity < o.driftGraceMs) return false;
  const duration = d.durationMs > 0 ? d.durationMs : p.durationMs;
  if (duration > 0 && target >= duration - o.endGuardMs) return false;
  return Math.abs(p.positionMs - target) > o.driftThresholdMs;
}

/** Préchargement de `next` : `preloaded` = ce que le lecteur a déjà en attente (null après un chargement, qui vide la liste). */
function pushPreload(actions: PlayerAction[], d: DesiredState, preloaded: string | null): void {
  const next = d.next && d.next.entryId !== d.entryId ? d.next : null;
  if (!next) {
    if (preloaded !== null) actions.push({ type: 'clearPreload' });
    return;
  }
  if (preloaded === next.entryId) return;
  if (preloaded !== null) actions.push({ type: 'clearPreload' });
  actions.push({ type: 'preload', entryId: next.entryId, url: next.url });
}

export function reconcile(input: ReconcileInput): ReconcileResult {
  const o: ReconcileOptions = { ...DEFAULT_RECONCILE_OPTIONS, ...input.options };
  const { desired: d, player: p, serverNow, now } = input;
  const memory: ReconcileMemory = { ...input.memory };
  const actions: PlayerAction[] = [];

  // 1. Volume et muet d'abord.
  const volume = clamp(d.volume, 0, 1);
  if (Math.abs(p.volume - volume) > o.volumeEpsilon) actions.push({ type: 'setVolume', volume });
  if (p.muted !== d.muted) actions.push({ type: 'setMuted', muted: d.muted });

  // 2. Rien à jouer (ou adresse inutilisable).
  if (d.entryId === null || d.url === null) {
    memory.seek = null;
    memory.ended = null;
    memory.failure = null;
    if (p.currentEntryId !== null || p.preloadedEntryId !== null) actions.push({ type: 'stop' });
    return { actions, memory };
  }
  const entryId = d.entryId;
  const target = desiredPositionMs(d, serverNow);
  const load = (): PlayerAction => ({ type: 'load', entryId, url: d.url as string, positionMs: target, paused: !d.playing });

  // 3. Déjà terminé ici : attendre que le serveur avance (on laisse jouer l'entrée enchaînée), sauf s'il demande de rejouer.
  if (memory.ended && memory.ended.entryId !== entryId) memory.ended = null;
  if (memory.ended) {
    if (!shouldReplay(d, memory.ended, target, o)) {
      if (p.currentEntryId !== null && p.paused === d.playing) actions.push({ type: 'setPaused', paused: !d.playing });
      return { actions, memory };
    }
    memory.ended = null;
    memory.failure = null;
    memory.seek = { entryId, seekSeq: d.seekSeq };
    actions.push(load());
    pushPreload(actions, d, null);
    return { actions, memory };
  }

  // 4. Échec de chargement : attendre l'heure du nouvel essai, ou abandonner (et ne rien laisser jouer d'autre).
  if (memory.failure && (memory.failure.entryId !== entryId || memory.failure.seekSeq !== d.seekSeq)) memory.failure = null;
  if (memory.failure && (memory.failure.attempts >= o.maxLoadAttempts || now < memory.failure.retryAt)) {
    if (p.currentEntryId !== null || p.preloadedEntryId !== null) actions.push({ type: 'stop' });
    return { actions, memory };
  }

  // 5. Bonne entrée chargée ?
  const isCurrent = p.currentEntryId === entryId;
  const explicitSeek = memory.seek !== null && memory.seek.entryId === entryId && memory.seek.seekSeq !== d.seekSeq;
  memory.seek = { entryId, seekSeq: d.seekSeq };
  if (!isCurrent) {
    actions.push(load());
    pushPreload(actions, d, null);
    return { actions, memory };
  }

  // 6. Repositionnement : seek explicite, ou correction de dérive.
  if (explicitSeek) {
    if (p.phase !== 'ready') {
      // Fichier pas encore ouvert : on le recharge directement à la bonne position.
      actions.push(load());
      pushPreload(actions, d, null);
      return { actions, memory };
    }
    actions.push({ type: 'seek', positionMs: target });
  } else if (shouldCorrectDrift(p, d, target, o)) {
    actions.push({ type: 'seek', positionMs: target });
  }

  // 7. Lecture / pause.
  if (p.paused === d.playing) actions.push({ type: 'setPaused', paused: !d.playing });

  // 8. Préchargement du suivant.
  pushPreload(actions, d, p.preloadedEntryId);
  return { actions, memory };
}

/** Description courte d'une action (journal détaillé). */
export function describeAction(a: PlayerAction): string {
  switch (a.type) {
    case 'stop':
      return 'arrêt';
    case 'load':
      return `chargement de ${a.entryId} à ${(a.positionMs / 1000).toFixed(1)} s${a.paused ? ' (en pause)' : ''}`;
    case 'seek':
      return `déplacement à ${(a.positionMs / 1000).toFixed(1)} s`;
    case 'setPaused':
      return a.paused ? 'pause' : 'lecture';
    case 'setVolume':
      return `volume ${Math.round(a.volume * 100)} %`;
    case 'setMuted':
      return a.muted ? 'son coupé' : 'son rétabli';
    case 'preload':
      return `préchargement de ${a.entryId}`;
    case 'clearPreload':
      return 'retrait du préchargement';
  }
}
