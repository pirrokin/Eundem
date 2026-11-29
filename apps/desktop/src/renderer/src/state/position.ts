/**
 * Position de lecture à 4 Hz, hors des stores principaux (aucun re-rendu global) :
 *  - perso : lue sur le moteur local ;
 *  - Salon : estimée depuis l'ancre de position du serveur et l'horloge synchronisée.
 * `usePlaybackTime('salon' | 'local')` pour un composant ; `subscribePlaybackTime` pour écrire une variable CSS.
 */
import { useSyncExternalStore } from 'react';
import { estimatePositionMs } from '@eundem/shared';
import { localEngine } from '../audio/local';
import { serverNow } from '../lib/clock';
import { useSalon } from './salon';

export interface PlaybackTime {
  positionMs: number;
  durationMs: number;
}

interface TimeSnapshot {
  local: PlaybackTime;
  salon: PlaybackTime;
}

const ZERO: PlaybackTime = { positionMs: 0, durationMs: 0 };
let snapshot: TimeSnapshot = { local: ZERO, salon: ZERO };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function compute(): TimeSnapshot {
  const session = useSalon.getState().session;
  const salon: PlaybackTime = session?.current
    ? { positionMs: estimatePositionMs(session.playback, serverNow()), durationMs: session.playback.durationMs || session.current.track.durationMs }
    : ZERO;
  const local: PlaybackTime = localEngine.currentItem
    ? { positionMs: localEngine.positionMs(), durationMs: localEngine.durationMs() }
    : ZERO;
  return { local, salon };
}

function same(a: PlaybackTime, b: PlaybackTime): boolean {
  return Math.abs(a.positionMs - b.positionMs) < 1 && a.durationMs === b.durationMs;
}

/** Recalcule tout de suite (après un seek, un changement d'état du Salon). */
export function tickPlaybackTime(): void {
  const next = compute();
  if (same(next.local, snapshot.local) && same(next.salon, snapshot.salon)) return;
  snapshot = {
    local: same(next.local, snapshot.local) ? snapshot.local : next.local,
    salon: same(next.salon, snapshot.salon) ? snapshot.salon : next.salon,
  };
  for (const cb of [...listeners]) cb();
}

export function subscribePlaybackTime(cb: () => void): () => void {
  listeners.add(cb);
  if (!timer) timer = setInterval(tickPlaybackTime, 250);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function getPlaybackTime(context: 'local' | 'salon'): PlaybackTime {
  return snapshot[context];
}

export function usePlaybackTime(context: 'local' | 'salon'): PlaybackTime {
  return useSyncExternalStore(subscribePlaybackTime, () => snapshot[context]);
}

localEngine.on((e) => {
  if (e.type === 'time' || e.type === 'state') tickPlaybackTime();
});
useSalon.subscribe((s, prev) => {
  if (s.session !== prev.session) tickPlaybackTime();
});
