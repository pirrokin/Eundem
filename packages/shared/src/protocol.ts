/**
 * Protocole WebSocket d'Eundem — ws(s)://<serveur>/api/ws, messages JSON, champ discriminant « t ».
 *
 * Cycle de vie :
 *  1. le client envoie `hello` ; le serveur répond `welcome` (état complet du Salon, sorties, événements récents) ;
 *  2. le client envoie `ping` toutes les 10 s (et 5 fois au démarrage) → `pong` sert à estimer le décalage d'horloge :
 *     offset = serverTime - (clientTime + rtt / 2) ; garder la mesure au plus petit rtt ;
 *  3. commandes : `cmd` (avec id) → `ack` (ok ou erreur) puis `session` diffusé à tous ;
 *  4. un client peut se proposer comme sortie (`output.register`) ; s'il est la sortie choisie, il reçoit `output.sync`
 *     (état désiré, idempotent) et renvoie `output.status` / `output.ended`.
 * Reconnexion côté client : backoff 0,5 s → 10 s max ; renvoyer `hello` (+ `output.register` si Mode Enceinte actif).
 */
import type { Profile, ProfileRef, ScanStatus, LibraryStats, Track, ID } from './domain.js';
import type {
  ClientPlatform,
  ListenContext,
  OutputDevice,
  PlaybackStatus,
  SessionCommand,
  SessionEvent,
  SessionState,
} from './session.js';

export const PROTOCOL_VERSION = 1;
export const WS_PATH = '/api/ws';

/* ============================================================ Client → serveur */

export interface HelloMessage {
  t: 'hello';
  protocol: number;
  /** Identifiant stable de l'appareil (généré une fois, conservé localement). Sert d'id de sortie : 'client:<deviceId>'. */
  deviceId: string;
  profileId: ID | null;
  /** Nom lisible de l'appareil, ex. « PC de Kinam ». */
  deviceName: string;
  platform: ClientPlatform;
  app: 'desktop' | 'web' | 'agent';
  appVersion: string;
  /** Jeton admin (POST /api/admin/unlock) : donne les droits « admins » dans le Salon. */
  adminToken: string | null;
  /** Contexte d'écoute au moment de la connexion (défaut « salon »). Ensuite : message `context`. */
  context?: ListenContext;
}

/** L'appareil change de contexte (Écoute perso ↔ Salon) : sert à la présence et au seuil du vote pour passer. */
export interface ContextMessage {
  t: 'context';
  context: ListenContext;
}

export interface PingMessage {
  t: 'ping';
  id: number;
  clientTime: number;
}

export interface CommandMessage {
  t: 'cmd';
  /** Identifiant de requête choisi par le client, renvoyé dans `ack`. */
  id: string;
  cmd: SessionCommand;
}

export interface SetProfileMessage {
  t: 'profile';
  profileId: ID | null;
  adminToken: string | null;
}

/** Ce client se propose comme sortie (Mode Enceinte activé). */
export interface OutputRegisterMessage {
  t: 'output.register';
  /** Nom de sortie affiché, ex. « Hisense (PC du salon) ». */
  name: string;
  supportsVolume: boolean;
}

export interface OutputUnregisterMessage {
  t: 'output.unregister';
}

/** Rapport de la sortie active : à chaque changement d'état et toutes les 2 s pendant la lecture. */
export interface OutputStatusMessage {
  t: 'output.status';
  /**
   * Dernier `seq` de output.sync appliqué. Pour `state: 'error'`, c'est le seq du dernier sync REÇU (l'état qui n'a pas
   * pu être appliqué), sinon le serveur ignorerait le rapport comme périmé.
   */
  seq: number;
  entryId: ID | null;
  state: PlaybackStatus;
  positionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  error: string | null;
  /**
   * Nature de l'erreur (si `state: 'error'`) : 'track' = ce morceau est illisible (le serveur passe au suivant) ;
   * 'output' = la sortie elle-même est en panne (lecteur absent, enceinte déconnectée avec `error: 'sink-lost'`) :
   * le serveur NE passe PAS les morceaux, il met le Salon en pause. Absent = 'track'.
   */
  errorKind?: 'track' | 'output' | null;
}

/**
 * Le morceau `entryId` s'est terminé naturellement. Si la sortie a déjà enchaîné sur le morceau préchargé
 * (`sync.next`), elle l'indique dans `startedNext` : le serveur avance sans recharger.
 */
export interface OutputEndedMessage {
  t: 'output.ended';
  /** seq du dernier output.sync reçu ; un ended antérieur à un changement d'entrée ou à un seek est ignoré (la sortie le renverra). */
  seq: number;
  entryId: ID;
  startedNext: ID | null;
}

/** Enceintes Chromecast vues par mDNS côté client (le serveur, derrière un NAT, ne les voit pas toujours). */
export interface DevicesReportMessage {
  t: 'devices.report';
  devices: CastDeviceReport[];
}

export interface CastDeviceReport {
  /** Identifiant Cast : les 32 chiffres hexadécimaux du TXT « id » de _googlecast._tcp (sinon le rapport est ignoré). */
  uuid: string;
  name: string;
  host: string;
  port: number;
  model: string | null;
}

export interface ReactMessage {
  t: 'react';
  emoji: string;
}

export type ClientMessage =
  | HelloMessage
  | PingMessage
  | CommandMessage
  | SetProfileMessage
  | ContextMessage
  | OutputRegisterMessage
  | OutputUnregisterMessage
  | OutputStatusMessage
  | OutputEndedMessage
  | DevicesReportMessage
  | ReactMessage;

/* ============================================================ Serveur → client */

export interface WelcomeMessage {
  t: 'welcome';
  protocol: number;
  serverVersion: string;
  serverTime: number;
  /** Identifiant de connexion attribué par le serveur. */
  clientId: string;
  profile: Profile | null;
  session: SessionState;
  devices: OutputDevice[];
  /** 50 derniers événements du Salon, du plus ancien au plus récent (ceux encore en attente arrivent juste après en `event`). */
  events: SessionEvent[];
  libraryStats: LibraryStats;
}

export interface PongMessage {
  t: 'pong';
  id: number;
  clientTime: number;
  serverTime: number;
}

export interface AckMessage {
  t: 'ack';
  id: string;
  ok: boolean;
  error?: { code: string; message: string };
}

/** État complet du Salon, diffusé à chaque changement (et toutes les 15 s pendant la lecture). */
export interface SessionMessage {
  t: 'session';
  state: SessionState;
}

export interface EventMessage {
  t: 'event';
  event: SessionEvent;
}

export interface DevicesMessage {
  t: 'devices';
  devices: OutputDevice[];
}

export interface ReactionMessage {
  t: 'reaction';
  emoji: string;
  profile: ProfileRef | null;
  at: number;
}

export interface LibraryChangedMessage {
  t: 'library.changed';
  reason: 'scan' | 'upload' | 'delete' | 'zones';
  stats: LibraryStats;
}

export interface ScanMessage {
  t: 'scan';
  status: ScanStatus;
}

export interface PlaylistsChangedMessage {
  t: 'playlists.changed';
  /** Absent = plusieurs playlists ont changé. */
  playlistId?: ID;
  deleted?: boolean;
}

export interface FavoritesChangedMessage {
  t: 'favorites.changed';
  profileId: ID;
  trackId: ID;
  favorite: boolean;
}

export interface ProfilesChangedMessage {
  t: 'profiles.changed';
}

/**
 * État désiré envoyé à la sortie active (client ou agent). Idempotent : la sortie compare avec ce qu'elle joue.
 *  - entryId différent → charger `url` et se placer à la position désirée ;
 *  - `seekSeq` différent du dernier appliqué → se replacer à la position désirée (seek explicite) ;
 *  - `playing` → lecture/pause ; `volume`/`muted` → appliquer.
 * Position désirée à l'instant T (horloge serveur) : positionMs + (playing ? T - at : 0).
 */
export interface OutputSyncMessage {
  t: 'output.sync';
  seq: number;
  entryId: ID | null;
  track: Track | null;
  /** URL de flux. Relative (/api/tracks/…/stream) pour les clients, absolue pour l'agent. */
  url: string | null;
  playing: boolean;
  positionMs: number;
  at: number;
  seekSeq: number;
  volume: number;
  muted: boolean;
  /** Indice de préchargement pour enchaîner sans blanc. */
  next: { entryId: ID; track: Track; url: string } | null;
  crossfadeMs: number;
}

export interface ErrorMessage {
  t: 'error';
  code: string;
  message: string;
}

export type ServerMessage =
  | WelcomeMessage
  | PongMessage
  | AckMessage
  | SessionMessage
  | EventMessage
  | DevicesMessage
  | ReactionMessage
  | LibraryChangedMessage
  | ScanMessage
  | PlaylistsChangedMessage
  | FavoritesChangedMessage
  | ProfilesChangedMessage
  | OutputSyncMessage
  | ErrorMessage;
