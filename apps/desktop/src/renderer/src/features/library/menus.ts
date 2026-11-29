/**
 * Bâtisseurs de menus contextuels (morceau, album, artiste, playlist) — VERSION MINIMALE de la fondation
 * (« Lire / Ajouter au Salon »…), à compléter par l'agent des vues bibliothèque selon DESIGN §8.1.
 * Enregistrés comme menus par défaut des composants partagés (lib/menus-registry) via `registerLibraryMenus()`.
 */
import { CirclePlay, Headphones, Heart, ListEnd, ListPlus, ListStart, Play, Shuffle, TriangleAlert } from 'lucide-react';
import type { Album, Artist, Playlist, QueueContext, Track } from '@eundem/shared';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/errors';
import { tracksLabel } from '../../lib/format';
import { registerMenuBuilders, type TrackMenuOptions } from '../../lib/menus-registry';
import { SEPARATOR, type MenuItem } from '../../lib/ui-types';
import { toggleFavorite } from '../../state/library';
import { usePlayer } from '../../state/player';
import { otherListenersCount, salonCan } from '../../state/salon';
import { useSpeaker } from '../../state/speaker';
import { toast } from '../../state/ui';

const player = () => usePlayer.getState();

function n(tracks: Track[]): string {
  return tracks.length > 1 ? ` ${tracksLabel(tracks.length)}` : '';
}

/** Menu d'un ou plusieurs morceaux, selon le contexte actif (DESIGN §8.1). */
export function trackMenu(tracks: Track[], opts: TrackMenuOptions = {}): MenuItem[] {
  if (tracks.length === 0) return [];
  const source = opts.source ?? null;
  const salon = player().context === 'salon';
  const enqueue = salonCan('enqueue');
  const playNow = salonCan('playNow');
  const localBlocked = useSpeaker.getState().enabled;
  const allFav = tracks.every((t) => t.favorite);
  const fav: MenuItem = {
    label: allFav ? 'Retirer des favoris' : 'Ajouter aux favoris',
    icon: Heart,
    shortcut: 'Ctrl+D',
    onSelect: () => tracks.forEach((t) => void toggleFavorite(t, !allFav)),
  };
  if (salon) {
    return [
      { kind: 'label', label: 'SALON', tone: 'salon' },
      {
        label: tracks.length > 1 ? `Ajouter${n(tracks)} au Salon` : 'Ajouter à la file du Salon',
        icon: ListPlus,
        shortcut: 'Entrée',
        default: true,
        tone: 'salon',
        disabled: !enqueue.ok,
        disabledReason: enqueue.reason,
        onSelect: () => player().addToSalon(tracks, { source }),
      },
      {
        label: 'Lire ensuite dans le Salon',
        icon: ListStart,
        shortcut: 'Maj+Entrée',
        disabled: !enqueue.ok,
        disabledReason: enqueue.reason,
        onSelect: () => player().enqueue(tracks, 'next', { source, context: 'salon' }),
      },
      {
        label: 'Lire maintenant pour tout le monde…',
        icon: otherListenersCount() > 0 ? TriangleAlert : CirclePlay,
        tone: otherListenersCount() > 0 ? 'warning' : undefined,
        shortcut: 'Ctrl+Entrée',
        disabled: !playNow.ok,
        disabledReason: playNow.reason,
        onSelect: () => void player().playNowSalon(tracks, 0, { source }),
      },
      SEPARATOR,
      {
        label: 'Écouter en perso',
        icon: Headphones,
        disabled: localBlocked,
        disabledReason: 'Indisponible : Mode Enceinte actif',
        submenu: [
          { label: 'Lire maintenant sur ce PC', icon: Play, onSelect: () => player().playTracks(tracks, 0, { source, context: 'local' }) },
          { label: 'Ajouter à ma file perso', icon: ListEnd, onSelect: () => player().enqueue(tracks, 'last', { source, context: 'local' }) },
        ],
      },
      fav,
    ];
  }
  return [
    {
      label: tracks.length > 1 ? `Lire${n(tracks)}` : 'Lire',
      icon: Play,
      shortcut: 'Entrée',
      default: true,
      disabled: localBlocked,
      disabledReason: 'Indisponible : Mode Enceinte actif',
      onSelect: () => player().playTracks(tracks, 0, { source, context: 'local' }),
    },
    { label: 'Lire ensuite', icon: ListStart, shortcut: 'Maj+Entrée', disabled: localBlocked, onSelect: () => player().enqueue(tracks, 'next', { source, context: 'local' }) },
    { label: 'Lire en dernier', icon: ListEnd, shortcut: 'Alt+Entrée', disabled: localBlocked, onSelect: () => player().enqueue(tracks, 'last', { source, context: 'local' }) },
    SEPARATOR,
    {
      label: tracks.length > 1 ? `Ajouter${n(tracks)} à la file du Salon` : 'Ajouter à la file du Salon',
      icon: ListPlus,
      tone: 'salon',
      shortcut: 'Ctrl+Maj+Entrée',
      disabled: !enqueue.ok,
      disabledReason: enqueue.reason,
      onSelect: () => player().addToSalon(tracks, { source }),
    },
    fav,
  ];
}

/** Charge des morceaux puis applique une action (album, artiste, playlist). */
function withTracks(load: () => Promise<Track[]>, run: (tracks: Track[]) => void): () => void {
  return () => {
    load().then(
      (tracks) => (tracks.length ? run(tracks) : toast({ message: 'Aucun morceau à lire.', kind: 'info' })),
      (err: unknown) => toast({ message: errorMessage(err), kind: 'error' }),
    );
  };
}

function collectionMenu(load: () => Promise<Track[]>, source: QueueContext): MenuItem[] {
  const salon = player().context === 'salon';
  const enqueue = salonCan('enqueue');
  return [
    {
      label: salon ? 'Ajouter au Salon' : 'Lire',
      icon: salon ? ListPlus : Play,
      default: true,
      tone: salon ? 'salon' : undefined,
      disabled: salon && !enqueue.ok,
      disabledReason: enqueue.reason,
      onSelect: withTracks(load, (t) => player().playTracks(t, 0, { source })),
    },
    { label: 'Aléatoire', icon: Shuffle, onSelect: withTracks(load, (t) => player().playTracks(t, 0, { source, shuffle: true })) },
    { label: 'Lire ensuite', icon: ListStart, onSelect: withTracks(load, (t) => player().enqueue(t, 'next', { source })) },
    { label: 'Lire en dernier', icon: ListEnd, onSelect: withTracks(load, (t) => player().enqueue(t, 'last', { source })) },
    ...(salon
      ? []
      : [
          SEPARATOR,
          {
            label: 'Ajouter à la file du Salon',
            icon: ListPlus,
            tone: 'salon' as const,
            disabled: !enqueue.ok,
            disabledReason: enqueue.reason,
            onSelect: withTracks(load, (t) => player().addToSalon(t, { source })),
          },
        ]),
  ];
}

export function albumMenu(album: Album): MenuItem[] {
  return collectionMenu(async () => (await api.albums.get(album.id)).tracks, { type: 'album', id: album.id, name: album.title });
}

export function artistMenu(artist: Artist): MenuItem[] {
  return collectionMenu(async () => (await api.artists.get(artist.id)).topTracks, { type: 'artist', id: artist.id, name: artist.name });
}

export function playlistMenu(playlist: Playlist): MenuItem[] {
  return collectionMenu(async () => (await api.playlists.get(playlist.id)).entries.map((e) => e.track), {
    type: 'playlist',
    id: playlist.id,
    name: playlist.name,
  });
}

/** Enregistre ces bâtisseurs comme menus par défaut des composants partagés (appelé au démarrage). */
export function registerLibraryMenus(): void {
  registerMenuBuilders({ track: trackMenu, album: albumMenu, artist: artistMenu, playlist: playlistMenu });
}
