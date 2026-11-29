/**
 * Événements exposés aux mods (`api.on(...)`, ModEvents du paquet partagé), émis depuis les stores.
 */
import type { ModEvents } from '@eundem/shared';
import { coverUrl } from '../lib/api';
import { onRouteChange } from '../lib/navigation';
import { usePlayer } from '../state/player';
import { getPlaybackTime } from '../state/position';
import { useSalon } from '../state/salon';
import { useTheme } from '../state/theme';

type Listener<K extends keyof ModEvents> = (payload: ModEvents[K]) => void;
const listeners: { [K in keyof ModEvents]?: Set<Listener<K>> } = {};

export function onModEvent<K extends keyof ModEvents>(event: K, cb: Listener<K>): () => void {
  let set = listeners[event] as Set<Listener<K>> | undefined;
  if (!set) {
    set = new Set();
    (listeners as Record<string, Set<Listener<K>>>)[event] = set;
  }
  set.add(cb);
  return () => set.delete(cb);
}

export function emitModEvent<K extends keyof ModEvents>(event: K, payload: ModEvents[K]): void {
  const set = listeners[event] as Set<Listener<K>> | undefined;
  if (!set) return;
  for (const cb of [...set]) {
    try {
      cb(payload);
    } catch (err) {
      console.error(`[eundem] mod : abonné « ${event} » en erreur`, err);
    }
  }
}

/** État courant exposé à `api.player.getState()`. */
export function modPlayerState(): ModEvents['playstate'] & ModEvents['trackchange'] {
  const p = usePlayer.getState();
  const salon = p.context === 'salon';
  const session = useSalon.getState().session;
  const track = salon ? (session?.current?.track ?? null) : (p.current?.track ?? null);
  const status = salon ? session?.playback.status : p.status;
  const time = getPlaybackTime(p.context);
  return {
    trackId: track?.id ?? null,
    title: track?.title ?? null,
    artist: track?.artist ?? null,
    coverUrl: track?.coverId ? coverUrl(track.coverId, 600) : null,
    playing: status === 'playing' || status === 'buffering',
    positionMs: time.positionMs,
    durationMs: time.durationMs || (track?.durationMs ?? 0),
    context: p.context,
  };
}

/** Branche l'émission des événements sur les stores (appelé une fois). */
export function initModEvents(): () => void {
  let lastTrack: string | null = null;
  let lastPlaying: boolean | null = null;
  let lastContext: string | null = null;
  let lastQueue = '';
  const check = () => {
    const st = modPlayerState();
    if (st.trackId !== lastTrack) {
      lastTrack = st.trackId;
      emitModEvent('trackchange', { trackId: st.trackId, title: st.title, artist: st.artist, coverUrl: st.coverUrl });
    }
    if (st.playing !== lastPlaying || st.context !== lastContext) {
      lastPlaying = st.playing;
      lastContext = st.context;
      emitModEvent('playstate', { playing: st.playing, positionMs: st.positionMs, durationMs: st.durationMs, context: st.context });
    }
    const p = usePlayer.getState();
    const length = p.context === 'salon' ? (useSalon.getState().session?.queue.length ?? 0) : p.upNext.length + p.queue.length;
    const qKey = `${p.context}|${length}`;
    if (qKey !== lastQueue) {
      lastQueue = qKey;
      emitModEvent('queuechange', { context: p.context, length });
    }
  };
  const offs = [
    usePlayer.subscribe(check),
    useSalon.subscribe(check),
    useTheme.subscribe((cur, prev) => {
      if (cur.themeId !== prev.themeId) emitModEvent('themechange', { themeId: cur.themeId });
    }),
    onRouteChange((path) => emitModEvent('route', { path })),
  ];
  return () => offs.forEach((off) => off());
}
