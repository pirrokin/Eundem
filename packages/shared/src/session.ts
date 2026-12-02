/**
 * Le « Salon » : LA session de lecture commune, détenue par le serveur (source de vérité unique).
 * Tous les clients en reçoivent l'état complet à chaque changement et envoient des commandes.
 * Un seul appareil de sortie (output) joue réellement le son : un PC en « Mode Enceinte »,
 * un agent sans écran (mpv) ou une enceinte Chromecast pilotée par le serveur.
 */
import type { ID, ProfileRef, Track } from './domain.js';

/* ------------------------------------------------------------------- File */

/** D'où vient un ajout (pour afficher « Depuis l'album X »). */
export interface QueueContext {
  type: 'album' | 'playlist' | 'artist' | 'search' | 'library' | 'favorites' | 'genre' | 'home';
  id?: ID;
  name?: string;
}

export interface QueueEntry {
  /** Unique par insertion (une même piste peut être en file plusieurs fois). */
  id: ID;
  track: Track;
  /** null pour la lecture automatique. */
  addedBy: ProfileRef | null;
  addedAt: number;
  origin: 'user' | 'autoplay';
  context: QueueContext | null;
}

/* ----------------------------------------------------------------- Sorties */

export type OutputKind =
  /** Une instance Eundem (PC Windows ou page web) en « Mode Enceinte ». */
  | 'client'
  /** L'agent sans écran (mpv) sur un serveur / Raspberry Pi. */
  | 'agent'
  /** Une enceinte Chromecast pilotée directement par le serveur. */
  | 'cast';

export interface OutputDevice {
  /** 'client:<deviceId>' | 'agent:<deviceId>' | 'cast:<uuid>' — stable dans le temps. */
  id: ID;
  kind: OutputKind;
  /** Nom affiché, ex. « PC du salon · Hisense » ou « JBL Link Music EF06 ». */
  name: string;
  online: boolean;
  /** IP de l'enceinte (cast) ou de l'appareil hôte. */
  host: string | null;
  model: string | null;
  platform: string | null;
  /** Profil connecté sur l'appareil hôte (client/agent). */
  owner: ProfileRef | null;
  supportsVolume: boolean;
  volume: number | null;
  lastSeenAt: number;
}

/* --------------------------------------------------------------- Lecture */

export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'error';

/** État de la sortie choisie du point de vue du serveur. */
export type OutputState =
  /** Aucune sortie choisie. */
  | 'none'
  /** Sortie choisie mais injoignable / déconnectée (ex. PC hôte éteint). */
  | 'offline'
  | 'connecting'
  | 'ready'
  /** Enceinte Cast occupée par une autre appli (ex. quelqu'un caste YouTube dessus). */
  | 'busy';

export interface PlaybackState {
  status: PlaybackStatus;
  /** Position (ms) valable à l'instant positionUpdatedAt (horloge serveur). */
  positionMs: number;
  positionUpdatedAt: number;
  durationMs: number;
  /** 0..1 */
  volume: number;
  muted: boolean;
  error: string | null;
}

/**
 * Position courante estimée par un client :
 * status === 'playing' ? positionMs + (serverNow - positionUpdatedAt) : positionMs (borné à durationMs).
 * serverNow = Date.now() + offset d'horloge (voir ping/pong du protocole).
 */
export function estimatePositionMs(p: PlaybackState, serverNow: number): number {
  const base = p.status === 'playing' ? p.positionMs + Math.max(0, serverNow - p.positionUpdatedAt) : p.positionMs;
  return Math.max(0, p.durationMs > 0 ? Math.min(base, p.durationMs) : base);
}

/* ------------------------------------------------------------- Réglages */

export type Who = 'everyone' | 'admins';
export type WhoOwn = 'everyone' | 'own' | 'admins';

export interface SessionPermissions {
  /** Lecture/pause/seek/suivant/précédent/volume. */
  playback: Who;
  /** « Lire maintenant » et « jump » : interrompent le morceau en cours. */
  playNow: Who;
  /** Ajouter à la file. */
  enqueue: Who;
  /** Réordonner : tout le monde, seulement ses propres ajouts, ou admins. */
  reorder: WhoOwn;
  /** Retirer de la file. */
  remove: WhoOwn;
  /** Vider la file. */
  clear: Who;
  /** Changer la sortie (enceinte). */
  output: Who;
}

export interface SessionSettings {
  repeat: 'off' | 'all' | 'one';
  /** Quand la file est vide, continuer avec des morceaux proches (genre/artiste) de la bibliothèque. */
  autoplay: boolean;
  /** File équitable : les ajouts « en dernier » alternent entre les personnes (tour par tour). */
  fairQueue: boolean;
  /** Fondu enchaîné appliqué par les sorties client/agent (0 = enchaînement direct). */
  crossfadeMs: number;
  permissions: SessionPermissions;
  voteSkip: {
    enabled: boolean;
    /** Proportion des auditeurs (profils distincts connectés) nécessaire, 0..1. */
    threshold: number;
  };
}

export const DEFAULT_SESSION_SETTINGS: SessionSettings = {
  repeat: 'off',
  autoplay: true,
  fairQueue: false,
  crossfadeMs: 0,
  permissions: {
    playback: 'everyone',
    playNow: 'everyone',
    enqueue: 'everyone',
    reorder: 'everyone',
    remove: 'everyone',
    clear: 'admins',
    output: 'everyone',
  },
  voteSkip: { enabled: false, threshold: 0.5 },
};

/* -------------------------------------------------------------- Présence */

export type ClientPlatform = 'windows' | 'mac' | 'linux' | 'web' | 'mobile' | 'agent';

/** Contexte d'écoute d'un appareil : écoute perso (privée) ou Salon (file commune). */
export type ListenContext = 'local' | 'salon';

export interface Listener {
  clientId: ID;
  profile: ProfileRef | null;
  deviceName: string;
  platform: ClientPlatform;
  connectedAt: number;
  /** Cet appareil est la sortie active (il joue le son). */
  isOutput: boolean;
  /**
   * Contexte de l'appareil : « salon » = il suit le Salon (compte parmi « à l'écoute dans le Salon » et pour le vote),
   * « local » = en écoute perso (affiché « en ligne ailleurs », sans détail de ce qu'il écoute).
   */
  context: ListenContext;
}

/* -------------------------------------------------------------- État */

export interface SessionState {
  /** Incrémenté à chaque changement ; permet d'ignorer les états périmés. */
  version: number;
  current: QueueEntry | null;
  /** Morceaux à venir, dans l'ordre. */
  queue: QueueEntry[];
  /** Déjà joués, du plus récent au plus ancien (max 50). */
  history: QueueEntry[];
  playback: PlaybackState;
  outputId: ID | null;
  outputState: OutputState;
  settings: SessionSettings;
  listeners: Listener[];
  /** Profils ayant voté pour passer le morceau en cours. */
  skipVotes: ID[];
  /** Nombre de votes nécessaires (0 si vote désactivé). */
  skipVotesNeeded: number;
}

/* -------------------------------------------------------------- Commandes */

export type EnqueuePosition = 'next' | 'last';

export type SessionCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'toggle' }
  | { type: 'next' }
  /** Revient au début si > 3 s écoulées, sinon au morceau précédent de l'historique. */
  | { type: 'previous' }
  | { type: 'seek'; positionMs: number }
  | { type: 'volume'; volume: number }
  | { type: 'mute'; muted: boolean }
  /** N'interrompt jamais le morceau en cours. Si rien ne joue, démarre la lecture. */
  | { type: 'enqueue'; trackIds: ID[]; position: EnqueuePosition; context?: QueueContext }
  /** Interrompt le morceau en cours : trackIds[startIndex] joue tout de suite, le reste passe juste après. */
  | { type: 'playNow'; trackIds: ID[]; startIndex?: number; context?: QueueContext }
  | { type: 'remove'; entryIds: ID[] }
  | { type: 'move'; entryId: ID; toIndex: number }
  /** Vide la file à venir (ne coupe pas le morceau en cours). */
  | { type: 'clear' }
  /**
   * Met fin à la lecture : le morceau en cours part dans l'historique, la lecture automatique est retirée de la file
   * (les ajouts des gens restent), et l'enceinte est libérée (Cast : appli fermée). Permission playback.
   */
  | { type: 'stop' }
  /** Joue tout de suite une entrée de la file (celles d'avant restent en file). Permission playNow. */
  | { type: 'jump'; entryId: ID }
  /** Mélange une fois la file à venir. */
  | { type: 'shuffleQueue' }
  /** Les permissions et voteSkip exigent un admin. */
  | { type: 'settings'; patch: SessionSettingsPatch }
  | { type: 'output'; outputId: ID | null }
  /** Vote (ou retire son vote) pour passer le morceau en cours. */
  | { type: 'voteSkip'; vote: boolean };

export type SessionSettingsPatch = Partial<Omit<SessionSettings, 'permissions' | 'voteSkip'>> & {
  permissions?: Partial<SessionPermissions>;
  voteSkip?: Partial<SessionSettings['voteSkip']>;
};

/* -------------------------------------------------------------- Événements */

export type SessionEventType =
  | 'added'
  | 'removed'
  | 'moved'
  | 'cleared'
  | 'skipped'
  | 'playNow'
  | 'played'
  | 'paused'
  | 'stopped'
  | 'resumed'
  | 'seeked'
  | 'output'
  | 'outputLost'
  | 'outputBack'
  | 'joined'
  | 'left'
  | 'vote'
  | 'settings'
  | 'reaction';

/** Fil d'activité du Salon (« Léa a ajouté 3 titres »). Les 100 derniers sont gardés en mémoire. */
export interface SessionEvent {
  id: ID;
  at: number;
  type: SessionEventType;
  actor: ProfileRef | null;
  /** Phrase française prête à afficher, ex. « Léa a ajouté « Titre » ». */
  text: string;
  trackIds?: ID[];
  emoji?: string;
}

/** Réactions proposées dans l'interface (le serveur accepte n'importe quel emoji court). */
export const REACTIONS = ['🔥', '❤️', '😂', '🕺', '👏', '😴'] as const;
