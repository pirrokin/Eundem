/**
 * Abstraction du lecteur pilotée par le contrôleur (implémentation : MpvPlayer ; faux lecteur dans les tests).
 * Les méthodes mettent à jour l'instantané immédiatement (de façon optimiste) puis envoient la commande ; si elle
 * échoue (promesse rejetée), l'instantané reprend sa valeur d'avant, pour que la réconciliation la renvoie.
 * `stop` et `clearPreload` ne modifient l'instantané qu'une fois la commande confirmée.
 */
import { EventEmitter } from 'node:events';
import type { PlayerPhase } from './reconcile.js';

export type { PlayerPhase };

export interface PlayerEntry {
  entryId: string;
  /** URL absolue du flux. */
  url: string;
}

export interface PlayerSnapshot {
  /** Le lecteur (mpv) est joignable. */
  available: boolean;
  /** Entrée chargée (en cours de chargement ou ouverte). */
  current: PlayerEntry | null;
  /** Entrée préchargée à la suite (enchaînement sans blanc). */
  preloaded: PlayerEntry | null;
  phase: PlayerPhase;
  paused: boolean;
  /** Seek en cours ou attente du cache réseau. */
  buffering: boolean;
  positionMs: number;
  /** Durée vue par le lecteur (0 si inconnue). */
  durationMs: number;
  /** 0..1 */
  volume: number;
  muted: boolean;
  /** Horloge monotone (performance.now()) du dernier chargement / seek / reprise. */
  lastDiscontinuityAt: number;
}

export interface PlayerEndedInfo {
  /** Entrée terminée naturellement (fin de fichier). */
  entryId: string;
  /** Entrée préchargée sur laquelle le lecteur a enchaîné, sinon null. */
  startedNext: string | null;
  /** Dernière position connue avant la fin, et durée vue par le lecteur. */
  positionMs: number;
  durationMs: number;
}

export interface PlayerErrorInfo {
  entryId: string;
  message: string;
}

export type PlayerEvents = {
  /** Le lecteur est (de nouveau) joignable — son état est vierge. */
  available: [];
  /** Le lecteur n'est plus joignable (mpv arrêté, introuvable…). */
  unavailable: [reason: string];
  /** Changement d'état notable (pause, chargement, volume, seek terminé…). */
  change: [];
  /** L'entrée est ouverte et joue (ou est prête, en pause). */
  started: [entryId: string];
  ended: [info: PlayerEndedInfo];
  error: [info: PlayerErrorInfo];
};

export interface LoadOptions {
  positionMs: number;
  paused: boolean;
}

export abstract class PlayerBase extends EventEmitter<PlayerEvents> {
  abstract snapshot(): PlayerSnapshot;
  /** Démarre (ou rejoint) le lecteur ; il se relance tout seul s'il meurt. */
  abstract start(): void;
  abstract close(): Promise<void>;
  /** Remplace ce qui joue par `entry`, à la position donnée. */
  abstract load(entry: PlayerEntry, opts: LoadOptions): Promise<void>;
  /** Ajoute `entry` à la suite de l'entrée courante (enchaînement sans blanc). */
  abstract preload(entry: PlayerEntry): Promise<void>;
  abstract clearPreload(): Promise<void>;
  abstract stop(): Promise<void>;
  abstract seek(positionMs: number): Promise<void>;
  abstract setPaused(paused: boolean): Promise<void>;
  /** 0..1 */
  abstract setVolume(volume: number): Promise<void>;
  abstract setMuted(muted: boolean): Promise<void>;
}
