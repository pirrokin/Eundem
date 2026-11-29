/**
 * Menus par défaut des composants partagés (liste de morceaux, cartes) : les bâtisseurs de features/library/menus.ts
 * s'enregistrent ici au démarrage, pour que les composants restent indépendants des fonctionnalités.
 */
import type { Album, Artist, Playlist, QueueContext, Track } from '@eundem/shared';
import type { MenuItem } from './ui-types';

export interface TrackMenuOptions {
  /** Source (album, playlist…) pour l'historique et « À suivre depuis ». */
  source?: QueueContext | null;
  /** Playlist modifiable affichée : ajoute « Retirer de la playlist ». */
  playlistId?: string;
  /** Identifiants d'entrées de playlist correspondant aux morceaux (pour le retrait). */
  entryIds?: string[];
}

export interface MenuBuilders {
  track: (tracks: Track[], opts?: TrackMenuOptions) => MenuItem[];
  album: (album: Album) => MenuItem[];
  artist: (artist: Artist) => MenuItem[];
  playlist: (playlist: Playlist) => MenuItem[];
}

let builders: Partial<MenuBuilders> = {};

export function registerMenuBuilders(b: Partial<MenuBuilders>): void {
  builders = { ...builders, ...b };
}

export function defaultTrackMenu(tracks: Track[], opts?: TrackMenuOptions): MenuItem[] {
  return builders.track ? builders.track(tracks, opts) : [];
}

export function defaultAlbumMenu(album: Album): MenuItem[] {
  return builders.album ? builders.album(album) : [];
}

export function defaultArtistMenu(artist: Artist): MenuItem[] {
  return builders.artist ? builders.artist(artist) : [];
}

export function defaultPlaylistMenu(playlist: Playlist): MenuItem[] {
  return builders.playlist ? builders.playlist(playlist) : [];
}
