/**
 * Modèle de vue du lecteur pour le CONTEXTE ACTIF (barre de lecture, mini-lecteur, plein écran) :
 * morceau, état, volume, droits du Salon, vote pour passer, état de la sortie.
 */
import { useShallow } from 'zustand/react/shallow';
import type { OutputState, PlaybackStatus, ProfileRef, QueueEntry, Track } from '@eundem/shared';
import { useConnection } from './connection';
import { usePlayer, type RepeatMode } from './player';
import { isAdminNow, useProfiles } from './profiles';
import { ADMIN_ONLY_REASON, useSalon, type Permission } from './salon';

export interface PlayerView {
  context: 'local' | 'salon';
  track: Track | null;
  /** Entrée courante du Salon (ajouté par, réactions). */
  entry: QueueEntry | null;
  addedBy: ProfileRef | null;
  status: PlaybackStatus;
  playing: boolean;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  hasPrevious: boolean;
  hasNext: boolean;
  error: string | null;
  /** Salon : état de la sortie (null en perso). */
  outputState: OutputState | null;
  /**
   * Salon : la sortie ne peut pas jouer (hors ligne, occupée, enceinte déconnectée de l'hôte) → « En attente de
   * l'enceinte », lecture désactivée (DESIGN §5.6). Toujours faux en perso.
   */
  waitingForOutput: boolean;
  /**
   * Message à afficher à la place de l'artiste / dans le chip d'état : « En attente de l'enceinte » (sortie hors ligne)
   * ou « Aucune enceinte dans le Salon » (morceau en cours mais aucune sortie choisie). null sinon.
   */
  outputNotice: string | null;
  /** Salon : un morceau est en cours mais aucune sortie n'est choisie (rien ne peut jouer). */
  noOutput: boolean;
  /** Droit « playback » (toujours vrai en perso). */
  playback: Permission;
  /** « Aléatoire » (perso) / « Mélanger la file » (Salon : droit `reorder` = tout le monde, ou admin, DESIGN §7.4). */
  shuffleAllowed: Permission;
  /** Vote pour passer actif pour moi (non admin) ? */
  vote: { votes: number; needed: number; voted: boolean } | null;
  /** Salon : file vide et rien en cours. */
  queueLength: number;
}

const OK: Permission = { ok: true };

/** Libellé de la sortie du Salon qui ne peut pas jouer (barre de lecture, LCD, mini-lecteur, info-bulles). */
export const OUTPUT_WAITING_LABEL = "En attente de l'enceinte";
/** Libellé du Salon qui a un morceau en cours mais aucune sortie choisie. */
export const NO_OUTPUT_LABEL = 'Aucune enceinte dans le Salon';

/**
 * `forceContext` (facultatif) : modèle d'un contexte donné plutôt que du contexte actif (ex. la vue Salon affiche le
 * Salon même en écoute perso). Les actions de transport de `usePlayer` suivent toujours le contexte actif.
 */
export function usePlayerView(forceContext?: 'local' | 'salon'): PlayerView {
  const local = usePlayer(
    useShallow((s) => ({
      context: s.context,
      current: s.current,
      status: s.status,
      volume: s.volume,
      muted: s.muted,
      shuffle: s.shuffle,
      repeat: s.repeat,
      historyLen: s.history.length,
      nextLen: s.upNext.length + s.queue.length,
      error: s.error,
    })),
  );
  const session = useSalon((s) => s.session);
  const wsOpen = useConnection((s) => s.ws.status === 'open');
  const me = useProfiles((s) => s.currentId);
  useProfiles((s) => s.admin?.token);

  if ((forceContext ?? local.context) === 'local') {
    return {
      context: 'local',
      track: local.current?.track ?? null,
      entry: null,
      addedBy: null,
      status: local.current ? local.status : 'idle',
      playing: local.status === 'playing' || local.status === 'buffering' || local.status === 'loading',
      volume: local.volume,
      muted: local.muted,
      shuffle: local.shuffle,
      repeat: local.repeat,
      hasPrevious: !!local.current,
      hasNext: local.nextLen > 0 || local.repeat === 'all',
      error: local.error,
      outputState: null,
      waitingForOutput: false,
      outputNotice: null,
      noOutput: false,
      playback: OK,
      shuffleAllowed: OK,
      vote: null,
      queueLength: local.nextLen,
    };
  }

  const admin = isAdminNow();
  const rule = session?.settings.permissions.playback ?? 'everyone';
  const offline: Permission | null = !wsOpen || !session ? { ok: false, reason: 'Serveur injoignable' } : null;
  const playback: Permission = offline ?? (admin || rule === 'everyone' ? OK : { ok: false, reason: ADMIN_ONLY_REASON });
  const reorder = session?.settings.permissions.reorder ?? 'everyone';
  const shuffleAllowed: Permission = offline ?? (admin || reorder === 'everyone' ? OK : { ok: false, reason: ADMIN_ONLY_REASON });
  const current = session?.current ?? null;
  const st = session?.playback.status ?? 'idle';
  const outputState = session?.outputState ?? 'none';
  // Enceinte déconnectée de l'hôte (rapport 'sink-lost') : comme une sortie hors ligne, pas une « Lecture impossible ».
  const sinkLost = st === 'error' && session?.playback.error === 'sink-lost';
  const voteOn = !!session?.settings.voteSkip.enabled && !admin;
  const waitingForOutput = outputState === 'offline' || outputState === 'busy' || sinkLost;
  // Aucune sortie : le serveur garde « loading » tant que personne ne joue ; on l'affiche comme une pause expliquée
  // plutôt qu'un chargement sans fin (le bouton Lecture ouvre alors « Écouter sur… »).
  const noOutput = !!current && outputState === 'none';
  return {
    context: 'salon',
    track: current?.track ?? null,
    entry: current,
    addedBy: current?.addedBy ?? null,
    status: !current ? 'idle' : noOutput && st === 'loading' ? 'paused' : st,
    playing: !noOutput && (st === 'playing' || st === 'buffering' || st === 'loading'),
    volume: session?.playback.volume ?? 1,
    muted: session?.playback.muted ?? false,
    shuffle: false,
    repeat: session?.settings.repeat ?? 'off',
    hasPrevious: !!current,
    hasNext: (session?.queue.length ?? 0) > 0 || !!session?.settings.autoplay,
    error: st === 'error' && !sinkLost ? (session?.playback.error ?? 'Lecture impossible.') : null,
    outputState,
    waitingForOutput,
    outputNotice: waitingForOutput ? OUTPUT_WAITING_LABEL : noOutput ? NO_OUTPUT_LABEL : null,
    noOutput,
    playback,
    shuffleAllowed,
    vote: voteOn && session ? { votes: session.skipVotes.length, needed: session.skipVotesNeeded, voted: !!me && session.skipVotes.includes(me) } : null,
    queueLength: session?.queue.length ?? 0,
  };
}
