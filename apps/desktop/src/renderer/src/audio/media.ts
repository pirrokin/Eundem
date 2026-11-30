/**
 * Intégration système de la lecture :
 *  - touches multimédia / boutons de miniature / menu de notification (bridge.media.onCommand), routées vers
 *    « ma lecture perso » (défaut) ou « le contexte actif » (réglage player.mediaKeys) ; en Mode Enceinte → Salon ;
 *  - bridge.media.setNowPlaying (titre de fenêtre « Titre — Artiste », miniatures, info-bulle de notification) ;
 *  - navigator.mediaSession (volet du volume Windows / SMTC, écran de verrouillage) : mêmes règles de routage que les
 *    touches multimédia ; métadonnées et état du morceau que ces commandes pilotent (le Salon en Mode Enceinte, où ce
 *    sont les <audio> du Mode Enceinte qui jouent, ou avec « le contexte actif » en contexte Salon).
 */
import type { MediaCommand } from '../../../shared/bridge';
import type { Track } from '@eundem/shared';
import { coverUrl } from '../lib/api';
import { bridge } from '../lib/env';
import { getSettingOr, subscribeSetting } from '../lib/storage';
import { localTransport, usePlayer } from '../state/player';
import { tickPlaybackTime } from '../state/position';
import { salonPositionMs, useSalon } from '../state/salon';
import { useSpeaker } from '../state/speaker';
import { localEngine } from './local';

function runLocal(cmd: MediaCommand): void {
  switch (cmd) {
    case 'play':
      localTransport.play();
      break;
    case 'pause':
    case 'stop':
      localTransport.pause();
      break;
    case 'toggle':
      localTransport.toggle();
      break;
    case 'next':
      localTransport.next();
      break;
    case 'previous':
      localTransport.previous();
      break;
  }
}

function runActive(cmd: MediaCommand): void {
  const p = usePlayer.getState();
  switch (cmd) {
    case 'play':
      p.play();
      break;
    case 'pause':
    case 'stop':
      p.pause();
      break;
    case 'toggle':
      p.toggle();
      break;
    case 'next':
      p.next();
      break;
    case 'previous':
      p.previous();
      break;
  }
}

/** Les commandes média pilotent-elles le contexte actif (sinon : « ma lecture perso ») ? */
function routesToActive(): boolean {
  const target = getSettingOr('player.mediaKeys', 'local');
  const speaker = useSpeaker.getState().enabled;
  const p = usePlayer.getState();
  return speaker || target === 'active' || (p.context === 'salon' && !p.current);
}

/** Lecture que pilotent les commandes média (et donc décrite au système). */
function mediaSource(): 'local' | 'salon' {
  return routesToActive() && usePlayer.getState().context === 'salon' ? 'salon' : 'local';
}

export function handleMediaCommand(cmd: MediaCommand): void {
  if (routesToActive()) runActive(cmd);
  else runLocal(cmd);
}

function seekMedia(ms: number): void {
  if (routesToActive()) {
    usePlayer.getState().seek(ms);
    return;
  }
  localEngine.seek(ms);
  tickPlaybackTime();
}

/* ------------------------------------------------------------------------- Now playing */

let lastNowPlaying = '';

function updateNowPlaying(): void {
  if (!bridge) return;
  const p = usePlayer.getState();
  const session = useSalon.getState().session;
  const salon = p.context === 'salon';
  const track = salon ? (session?.current?.track ?? null) : (p.current?.track ?? null);
  const status = salon ? session?.playback.status : p.status;
  const info = {
    playing: status === 'playing' || status === 'buffering',
    title: track?.title ?? null,
    artist: track?.artist ?? null,
    context: p.context,
    canPrevious: !!track,
    canNext: salon ? (session?.queue.length ?? 0) > 0 : p.upNext.length + p.queue.length > 0,
  };
  const key = JSON.stringify(info);
  if (key === lastNowPlaying) return;
  lastNowPlaying = key;
  bridge.media.setNowPlaying(info);
}

/* -------------------------------------------------------------------------- MediaSession */

let lastSessionTrack = '';

function sessionState(): { track: Track | null; playing: boolean; positionMs: number; durationMs: number } {
  if (mediaSource() === 'salon') {
    const session = useSalon.getState().session;
    const st = session?.playback.status;
    return {
      track: session?.current?.track ?? null,
      // Aucune sortie : rien ne joue réellement (même règle que playerView).
      playing: session?.outputState !== 'none' && (st === 'playing' || st === 'buffering' || st === 'loading'),
      positionMs: salonPositionMs(session),
      durationMs: session?.playback.durationMs ?? 0,
    };
  }
  const p = usePlayer.getState();
  return {
    track: p.current?.track ?? null,
    playing: p.status === 'playing' || p.status === 'buffering',
    positionMs: localEngine.positionMs(),
    durationMs: localEngine.durationMs(),
  };
}

function updateMediaSession(): void {
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
  if (!ms) return;
  const { track, playing, positionMs, durationMs } = sessionState();
  if (!track) {
    if (lastSessionTrack) {
      ms.metadata = null;
      ms.playbackState = 'none';
      lastSessionTrack = '';
    }
    return;
  }
  const key = `${mediaSource()}:${track.id}`;
  if (key !== lastSessionTrack) {
    lastSessionTrack = key;
    ms.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: track.coverId
        ? ([96, 300, 600] as const).map((s) => ({ src: coverUrl(track.coverId!, s), sizes: `${s}x${s}`, type: 'image/webp' }))
        : [],
    });
  }
  ms.playbackState = playing ? 'playing' : 'paused';
  if (durationMs > 0 && typeof ms.setPositionState === 'function') {
    try {
      ms.setPositionState({ duration: durationMs / 1000, position: Math.min(durationMs, positionMs) / 1000, playbackRate: 1 });
    } catch {
      /* positions incohérentes pendant un chargement */
    }
  }
}

function installMediaSessionHandlers(): void {
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
  if (!ms) return;
  const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
    try {
      ms.setActionHandler(action, handler);
    } catch {
      /* action non prise en charge */
    }
  };
  // Mêmes règles que les touches multimédia (réglage player.mediaKeys, Mode Enceinte → Salon).
  set('play', () => handleMediaCommand('play'));
  set('pause', () => handleMediaCommand('pause'));
  set('previoustrack', () => handleMediaCommand('previous'));
  set('nexttrack', () => handleMediaCommand('next'));
  set('seekto', (d) => {
    if (typeof d.seekTime === 'number') seekMedia(d.seekTime * 1000);
  });
  set('seekbackward', (d) => seekMedia(Math.max(0, sessionState().positionMs - (d.seekOffset ?? 10) * 1000)));
  set('seekforward', (d) => seekMedia(sessionState().positionMs + (d.seekOffset ?? 10) * 1000));
}

/** Branche touches multimédia, now playing et Media Session (appelé une fois). */
export function initMediaIntegration(): () => void {
  installMediaSessionHandlers();
  const offs: Array<() => void> = [];
  if (bridge) offs.push(bridge.media.onCommand(handleMediaCommand));
  const update = () => {
    updateNowPlaying();
    updateMediaSession();
  };
  offs.push(usePlayer.subscribe(update), useSalon.subscribe(update), useSpeaker.subscribe(update), subscribeSetting('player.mediaKeys', update));
  update();
  return () => offs.forEach((off) => off());
}
