import { EventEmitter } from 'node:events';
import type { LibraryStats, ScanStatus } from '@eundem/shared';

/** Événements internes du serveur (la passerelle WebSocket les relaie aux clients). */
export interface BusEvents {
  'library.changed': { reason: 'scan' | 'upload' | 'delete' | 'zones'; stats: LibraryStats };
  'scan.progress': ScanStatus;
  'playlists.changed': { playlistId?: string; deleted?: boolean };
  'favorites.changed': { profileId: string; trackId: string; favorite: boolean };
  'profiles.changed': Record<string, never>;
  /** Des pistes ont disparu de la bibliothèque (fichier supprimé, zone retirée) : le Salon doit les retirer de sa file. */
  'tracks.removed': { trackIds: string[] };
}

export interface EventBus {
  emit<K extends keyof BusEvents>(event: K, payload: BusEvents[K]): void;
  on<K extends keyof BusEvents>(event: K, listener: (payload: BusEvents[K]) => void): () => void;
}

export function createBus(): EventBus {
  const ee = new EventEmitter();
  ee.setMaxListeners(100);
  return {
    emit(event, payload) {
      ee.emit(event, payload);
    },
    on(event, listener) {
      ee.on(event, listener as (p: unknown) => void);
      return () => ee.off(event, listener as (p: unknown) => void);
    },
  };
}
