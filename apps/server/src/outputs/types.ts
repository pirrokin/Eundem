/**
 * Sorties du Salon : abstraction commune « état désiré ».
 * Le moteur publie un DesiredOutputState (OutputSyncMessage sans `t`, URL relatives) ; le pilote de la sortie active
 * le réconcilie (client/agent : message output.sync ; Cast : commandes CASTV2) et remonte état de connexion,
 * statut de lecture et fin de morceau via des OutputSignal.
 */
import type { OutputDevice, OutputKind, OutputState, PlaybackStatus } from '@eundem/shared';
import type { DesiredOutputState } from '../session/engine.js';

export type { DesiredOutputState };

export type DriverState = Exclude<OutputState, 'none'>;

export interface OutputReport {
  seq: number;
  entryId: string | null;
  state: PlaybackStatus;
  positionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  error: string | null;
  /** 'output' : panne de la sortie (pas de saut automatique) ; 'track' ou null : morceau illisible. */
  errorKind?: 'track' | 'output' | null;
}

export interface OutputEndedReport {
  seq: number;
  entryId: string;
  startedNext: string | null;
}

export type OutputSignal =
  /** Connexion de la sortie : prête, en cours, hors ligne, occupée par une autre appli. `resume: false` = départ volontaire. */
  | { type: 'state'; outputId: string; state: DriverState; resume?: boolean }
  /** Statut de lecture (position réelle, chargement, erreur). */
  | { type: 'status'; outputId: string; report: OutputReport }
  /** Volume réel de l'appareil (Cast) : il fait foi pour le Salon. */
  | { type: 'volume'; outputId: string; volume: number; muted: boolean }
  | { type: 'ended'; outputId: string; report: OutputEndedReport }
  /** Pause / lecture déclenchée depuis l'appareil lui-même. */
  | { type: 'remote'; outputId: string; action: 'pause' | 'play' };

/** Lien vers une connexion WebSocket ayant envoyé output.register. */
export interface SocketOutputLink {
  connId: string;
  /** Adresse du serveur telle que la connexion l'a utilisée (ex. http://192.168.1.67:4747). */
  baseUrl: string;
  send(message: unknown): void;
}

export interface SocketOutputInfo {
  kind: Extract<OutputKind, 'client' | 'agent'>;
  deviceId: string;
  name: string;
  supportsVolume: boolean;
  host: string | null;
  platform: string | null;
  owner: OutputDevice['owner'];
}

/** Enceinte Cast connue (kv['outputs.cast']). */
export interface KnownCastDevice {
  /**
   * Identifiant Cast normalisé (32 chiffres hexadécimaux) ou, à défaut d'identification, « ip-<adresse> »
   * (« ip-<adresse>-<port> » pour un port autre que 8009, ex. un groupe d'enceintes).
   */
  uuid: string;
  name: string;
  /** « user » : nom choisi à l'ajout manuel, jamais écrasé par la découverte. Absent = « device ». */
  nameSource?: 'user' | 'device';
  host: string;
  port: number;
  model: string | null;
  addedAt: number;
  lastSeenAt: number;
}
