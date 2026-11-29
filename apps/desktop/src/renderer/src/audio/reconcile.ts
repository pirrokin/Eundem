/**
 * Réconciliation de l'état désiré du Salon (`output.sync`) avec ce que joue le Mode Enceinte — logique PURE.
 * Conforme à packages/shared/src/protocol.ts (et au même algorithme que l'agent sans écran) :
 *  - volume / muet d'abord ;
 *  - rien à jouer → arrêt ;
 *  - entryId différent de celui chargé → charger l'URL à la position désirée ;
 *  - même entrée : seekSeq changé → seek explicite ; sinon dérive > 1,5 s (hors périodes instables) → seek ;
 *  - lecture / pause ; préchargement de `next` ;
 *  - morceau déjà terminé ici (output.ended envoyé) → attendre que le serveur avance, sans recharger ;
 *  - échec de chargement → nouvel essai différé, puis abandon.
 * Position désirée à T (horloge serveur) = positionMs + (playing ? T − at : 0).
 */
import type { OutputSyncMessage } from '@eundem/shared';

export interface DesiredNext {
  entryId: string;
  url: string;
  durationMs: number;
}

export interface DesiredState {
  seq: number;
  entryId: string | null;
  url: string | null;
  durationMs: number;
  playing: boolean;
  positionMs: number;
  at: number;
  seekSeq: number;
  volume: number;
  muted: boolean;
  next: DesiredNext | null;
  crossfadeMs: number;
}

export interface PlayerView {
  currentEntryId: string | null;
  preloadedEntryId: string | null;
  phase: 'idle' | 'loading' | 'ready';
  paused: boolean;
  buffering: boolean;
  /** Position AUDIBLE (position audio − latence de l'enceinte). */
  positionMs: number;
  durationMs: number;
  /** Temps depuis le dernier chargement / seek / reprise (pas de correction de dérive juste après). */
  msSinceDiscontinuity: number;
}

export interface ReconcileMemory {
  seek: { entryId: string; seekSeq: number } | null;
  ended: { entryId: string; seekSeq: number; positionMs: number; at: number } | null;
  failure: { entryId: string; seekSeq: number; attempts: number; retryAt: number } | null;
}

export const EMPTY_MEMORY: ReconcileMemory = Object.freeze({ seek: null, ended: null, failure: null });

export type SpeakerAction =
  | { type: 'stop' }
  | { type: 'load'; entryId: string; url: string; durationMs: number; positionMs: number; paused: boolean }
  | { type: 'seek'; positionMs: number }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'preload'; entryId: string; url: string; durationMs: number }
  | { type: 'clearPreload' };

export const RECONCILE = {
  driftThresholdMs: 1500,
  driftGraceMs: 2000,
  endGuardMs: 2000,
  replayMarginMs: 5000,
  maxLoadAttempts: 2,
};

const finite = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Convertit un output.sync en état désiré, URL résolues contre l'adresse du serveur. */
export function toDesired(msg: OutputSyncMessage, resolveUrl: (url: string) => string): DesiredState {
  const url = msg.entryId && msg.url ? resolveUrl(msg.url) : null;
  return {
    seq: finite(msg.seq, 0),
    entryId: url ? msg.entryId : null,
    url,
    durationMs: Math.max(0, finite(msg.track?.durationMs, 0)),
    playing: msg.playing === true,
    positionMs: Math.max(0, finite(msg.positionMs, 0)),
    at: finite(msg.at, 0),
    seekSeq: finite(msg.seekSeq, 0),
    volume: Math.min(1, Math.max(0, finite(msg.volume, 1))),
    muted: msg.muted === true,
    next:
      msg.next && msg.next.url
        ? { entryId: msg.next.entryId, url: resolveUrl(msg.next.url), durationMs: Math.max(0, finite(msg.next.track?.durationMs, 0)) }
        : null,
    crossfadeMs: Math.max(0, finite(msg.crossfadeMs, 0)),
  };
}

export function desiredPositionMs(d: DesiredState, serverNow: number): number {
  const raw = d.positionMs + (d.playing ? Math.max(0, serverNow - d.at) : 0);
  const pos = Math.max(0, raw);
  return Math.round(d.durationMs > 0 ? Math.min(pos, d.durationMs) : pos);
}

function pushPreload(actions: SpeakerAction[], d: DesiredState, preloaded: string | null): void {
  const next = d.next && d.next.entryId !== d.entryId ? d.next : null;
  if (!next) {
    if (preloaded !== null) actions.push({ type: 'clearPreload' });
    return;
  }
  if (preloaded === next.entryId) return;
  actions.push({ type: 'preload', entryId: next.entryId, url: next.url, durationMs: next.durationMs });
}

export function reconcile(input: {
  desired: DesiredState;
  player: PlayerView;
  memory: ReconcileMemory;
  serverNow: number;
  now: number;
}): { actions: SpeakerAction[]; memory: ReconcileMemory } {
  const { desired: d, player: p, serverNow, now } = input;
  const memory: ReconcileMemory = { ...input.memory };
  const actions: SpeakerAction[] = [];

  if (d.entryId === null || d.url === null) {
    memory.seek = null;
    memory.ended = null;
    memory.failure = null;
    if (p.currentEntryId !== null || p.preloadedEntryId !== null) actions.push({ type: 'stop' });
    return { actions, memory };
  }
  const entryId = d.entryId;
  const target = desiredPositionMs(d, serverNow);
  const load = (): SpeakerAction => ({
    type: 'load',
    entryId,
    url: d.url as string,
    durationMs: d.durationMs,
    positionMs: target,
    paused: !d.playing,
  });

  // Déjà terminé ici : on attend que le serveur avance (on laisse jouer le préchargé), sauf demande de rejouer.
  if (memory.ended && memory.ended.entryId !== entryId) memory.ended = null;
  if (memory.ended) {
    const ended = memory.ended;
    const reanchored = d.positionMs !== ended.positionMs || d.at !== ended.at;
    const limit = d.durationMs > 0 ? d.durationMs - RECONCILE.replayMarginMs : RECONCILE.replayMarginMs;
    const replay = d.seekSeq !== ended.seekSeq || (reanchored && target < limit);
    if (!replay) {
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

  if (memory.failure && (memory.failure.entryId !== entryId || memory.failure.seekSeq !== d.seekSeq)) memory.failure = null;
  if (memory.failure && (memory.failure.attempts >= RECONCILE.maxLoadAttempts || now < memory.failure.retryAt)) {
    if (p.currentEntryId !== null || p.preloadedEntryId !== null) actions.push({ type: 'stop' });
    return { actions, memory };
  }

  const isCurrent = p.currentEntryId === entryId;
  const explicitSeek = memory.seek !== null && memory.seek.entryId === entryId && memory.seek.seekSeq !== d.seekSeq;
  memory.seek = { entryId, seekSeq: d.seekSeq };
  if (!isCurrent) {
    actions.push(load());
    pushPreload(actions, d, null);
    return { actions, memory };
  }

  if (explicitSeek) {
    if (p.phase !== 'ready') {
      actions.push(load());
      pushPreload(actions, d, null);
      return { actions, memory };
    }
    actions.push({ type: 'seek', positionMs: target });
  } else if (p.phase === 'ready' && !p.buffering && p.msSinceDiscontinuity >= RECONCILE.driftGraceMs) {
    const duration = d.durationMs > 0 ? d.durationMs : p.durationMs;
    const nearEnd = duration > 0 && target >= duration - RECONCILE.endGuardMs;
    if (!nearEnd && Math.abs(p.positionMs - target) > RECONCILE.driftThresholdMs) actions.push({ type: 'seek', positionMs: target });
  }

  if (p.paused === d.playing) actions.push({ type: 'setPaused', paused: !d.playing });
  pushPreload(actions, d, p.preloadedEntryId);
  return { actions, memory };
}
