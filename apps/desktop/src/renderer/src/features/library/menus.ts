/**
 * Menus contextuels de la bibliothèque (DESIGN §8.1) : morceau(x) en Perso / Salon, album, artiste, playlist.
 * Enregistrés comme menus par défaut des composants partagés (lib/menus-registry) via `registerLibraryMenus()`.
 * Une entrée non autorisée reste visible, désactivée, avec sa raison ; libellés au pluriel pour une sélection.
 */
import {
  CirclePlay,
  Copy,
  Disc3,
  FileDown,
  Headphones,
  Heart,
  HeartOff,
  Info,
  ListEnd,
  ListMinus,
  ListMusic,
  ListPlus,
  ListStart,
  MicVocal,
  Pencil,
  Play,
  Plus,
  Search,
  Shuffle,
  Text,
  Trash2,
  TriangleAlert,
  UserRound,
  Users,
  CopyPlus,
} from 'lucide-react';
import type { Album, Artist, Playlist, PlaylistDetail, QueueContext, Track } from '@eundem/shared';
import { showTrackInfo } from '../../app/shortcuts';
import { unlockAdminInteractive } from '../../app/adminCode';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/errors';
import { quote, tracksLabel } from '../../lib/format';
import { registerMenuBuilders, type TrackMenuOptions } from '../../lib/menus-registry';
import { getCurrentPath, navigate } from '../../lib/navigation';
import { qk, queryClient } from '../../lib/queries';
import { SEPARATOR, type MenuItem } from '../../lib/ui-types';
import { addToPlaylist, canEditPlaylist, createPlaylistInteractive, toggleFavorite } from '../../state/library';
import { usePlayer } from '../../state/player';
import { currentProfile, isAdminNow, useProfiles } from '../../state/profiles';
import { otherListenersCount, salonCan } from '../../state/salon';
import { useSpeaker } from '../../state/speaker';
import { confirmDialog, confirmSimple, promptDialog, toast, useUi } from '../../state/ui';
import { copyLink, exportM3U, pickPlaylist, showLyricsDialog } from './dialogs';

const player = () => usePlayer.getState();
const SPEAKER_REASON = 'Indisponible : Mode Enceinte actif';
const NOT_ADMIN_REASON = 'Réservé aux admins';

function localBlocked(): boolean {
  return useSpeaker.getState().enabled;
}

/* ----------------------------------------------------------------- Droits admin */

/** Admin déverrouillé, ou profil admin qui peut se déverrouiller ; sinon raison. */
function adminState(): { ok: boolean; reason?: string } {
  if (isAdminNow() || currentProfile()?.isAdmin) return { ok: true };
  return { ok: false, reason: NOT_ADMIN_REASON };
}

async function ensureAdmin(): Promise<boolean> {
  if (isAdminNow()) return true;
  const me = currentProfile();
  return me?.isAdmin ? unlockAdminInteractive(me) : false;
}

/** Propriétaire de la playlist ou admin (renommer, description, collaborative, supprimer). */
export function canManagePlaylist(p: Playlist): { ok: boolean; reason?: string } {
  const me = useProfiles.getState().currentId;
  if (!p.owner || p.owner.id === me || isAdminNow()) return { ok: true };
  return { ok: false, reason: `Réservé à ${p.owner.name} et aux admins` };
}

/* --------------------------------------------------------------- Playlists (sous-menu) */

function cachedPlaylists(): Playlist[] {
  return queryClient.getQueryData<Playlist[]>(qk.playlistList()) ?? [];
}

/** « Ajouter à une playlist › » : Nouvelle playlist… · 5 playlists récentes · Rechercher une playlist… (au-delà de 8). */
export function playlistSubmenu(load: () => Promise<Track[]> | Track[], excludeId?: string): () => MenuItem[] {
  void queryClient.prefetchQuery({ queryKey: qk.playlistList(), queryFn: () => api.playlists.list() });
  const run = (fn: (tracks: Track[]) => void | Promise<unknown>) => () => {
    Promise.resolve(load()).then(
      (tracks) => (tracks.length ? void fn(tracks) : toast({ message: 'Aucun morceau à ajouter.', kind: 'info' })),
      (err: unknown) => toast({ message: errorMessage(err), kind: 'error' }),
    );
  };
  return () => {
    const all = cachedPlaylists().filter((p) => p.id !== excludeId);
    const editable = all.filter((p) => canEditPlaylist(p).ok);
    const recent = [...editable].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, editable.length > 8 ? 5 : 8);
    const items: MenuItem[] = [
      {
        label: 'Nouvelle playlist…',
        icon: Plus,
        shortcut: 'Ctrl+N',
        onSelect: run(async (tracks) => {
          const pl = await createPlaylistInteractive(tracks);
          if (pl) void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
        }),
      },
    ];
    if (recent.length) items.push(SEPARATOR);
    for (const p of recent) {
      items.push({ label: p.name, icon: p.isCollaborative ? Users : ListMusic, onSelect: run((tracks) => addToPlaylist(p, tracks)) });
    }
    if (editable.length > 8) {
      items.push(SEPARATOR, {
        label: 'Rechercher une playlist…',
        icon: Search,
        onSelect: run(async (tracks) => {
          const p = await pickPlaylist(all);
          if (p) await addToPlaylist(p, tracks);
        }),
      });
    }
    if (editable.length === 0 && all.length > 0) {
      items.push({ kind: 'label', label: 'Aucune autre playlist modifiable' });
    }
    return items;
  };
}

/* -------------------------------------------------------------------- Suppression */

async function deleteTracks(tracks: Track[], label: string): Promise<void> {
  const ok = await confirmSimple({
    title: tracks.length === 1 ? `Supprimer ${quote(tracks[0]!.title)} de la bibliothèque ?` : `Supprimer ${label} de la bibliothèque ?`,
    body: tracks.length === 1 ? 'Le fichier sera effacé du serveur. Cette action est définitive.' : 'Les fichiers seront effacés du serveur. Cette action est définitive.',
    confirmLabel: 'Supprimer',
    danger: true,
  });
  if (!ok || !(await ensureAdmin())) return;
  let failed = 0;
  for (const t of tracks) {
    try {
      await api.tracks.remove(t.id);
    } catch (err) {
      failed++;
      if (failed === 1) toast({ message: errorMessage(err), kind: 'error' });
    }
  }
  void queryClient.invalidateQueries({ queryKey: qk.lib() });
  void queryClient.invalidateQueries({ queryKey: qk.playlists() });
  const done = tracks.length - failed;
  if (done > 0) toast({ message: done === 1 ? 'Morceau supprimé de la bibliothèque' : `${tracksLabel(done)} supprimés de la bibliothèque`, kind: 'success' });
}

function deleteItem(load: () => Promise<Track[]> | Track[], label: string): MenuItem {
  const admin = adminState();
  return {
    label: 'Supprimer de la bibliothèque…',
    icon: Trash2,
    danger: true,
    disabled: !admin.ok,
    disabledReason: admin.reason,
    onSelect: () => {
      Promise.resolve(load()).then(
        (tracks) => void deleteTracks(tracks, label),
        (err: unknown) => toast({ message: errorMessage(err), kind: 'error' }),
      );
    },
  };
}

/* ------------------------------------------------------------------------ Morceaux */

/** Retire des entrées d'une playlist (toast + Annuler = réinsertion à la même place). */
export async function removeFromPlaylist(playlistId: string, entryIds: string[]): Promise<void> {
  if (entryIds.length === 0) return;
  const before = queryClient.getQueryData<PlaylistDetail>(qk.playlist(playlistId)) ?? (await api.playlists.get(playlistId).catch(() => null));
  try {
    const detail = await api.playlists.removeEntries(playlistId, { entryIds });
    queryClient.setQueryData(qk.playlist(playlistId), detail);
    void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
    const removed = (before?.entries ?? []).filter((e) => entryIds.includes(e.entryId));
    toast({
      message: entryIds.length === 1 ? 'Retiré de la playlist' : `${tracksLabel(entryIds.length)} retirés de la playlist`,
      kind: 'success',
      action: removed.length
        ? {
            label: 'Annuler',
            onClick: () => {
              void (async () => {
                try {
                  let d: PlaylistDetail | null = null;
                  for (const e of [...removed].sort((a, b) => a.position - b.position)) {
                    d = await api.playlists.addEntries(playlistId, { trackIds: [e.track.id], position: e.position });
                  }
                  if (d) queryClient.setQueryData(qk.playlist(playlistId), d);
                  void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
                } catch (err) {
                  toast({ message: errorMessage(err), kind: 'error' });
                }
              })();
            },
          }
        : undefined,
    });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

function sameValue<T>(tracks: Track[], pick: (t: Track) => T): T | null {
  const first = pick(tracks[0]!);
  return tracks.every((t) => pick(t) === first) ? first : null;
}

/** Entrées communes de fin de menu « morceau » (Perso et Salon). */
function trackTail(tracks: Track[], opts: TrackMenuOptions): MenuItem[] {
  const single = tracks.length === 1 ? tracks[0]! : null;
  const albumId = sameValue(tracks, (t) => t.albumId);
  const artistId = sameValue(tracks, (t) => t.artistId);
  const plural = tracks.length > 1 ? ` ${tracksLabel(tracks.length)}` : '';
  const items: MenuItem[] = [
    SEPARATOR,
    { label: "Aller à l'album", icon: Disc3, disabled: !albumId, disabledReason: 'Morceaux de plusieurs albums', onSelect: () => albumId && navigate(`/album/${albumId}`) },
    { label: "Aller à l'artiste", icon: UserRound, disabled: !artistId, disabledReason: 'Morceaux de plusieurs artistes', onSelect: () => artistId && navigate(`/artist/${artistId}`) },
    {
      label: 'Afficher les paroles',
      icon: MicVocal,
      disabled: !single || !single.hasLyrics,
      disabledReason: single ? 'Pas de paroles pour ce morceau' : 'Un seul morceau à la fois',
      onSelect: () => {
        if (!single) return;
        const ui = useUi.getState();
        const playing = player().context === 'salon' ? null : player().current?.track.id;
        if (playing === single.id) ui.openPanel('lyrics');
        else showLyricsDialog(single);
      },
    },
    { label: 'Infos du morceau', icon: Info, shortcut: 'Ctrl+I', disabled: !single, disabledReason: 'Un seul morceau à la fois', onSelect: () => single && showTrackInfo(single) },
    { label: 'Copier le lien', icon: Copy, disabled: !albumId, disabledReason: 'Morceaux de plusieurs albums', onSelect: () => albumId && void copyLink(`/album/${albumId}`) },
  ];
  const removable = !!opts.playlistId && !!opts.entryIds?.length;
  items.push(SEPARATOR);
  if (removable) {
    items.push({
      label: tracks.length > 1 ? `Retirer${plural} de la playlist` : 'Retirer de la playlist',
      icon: ListMinus,
      shortcut: 'Suppr',
      onSelect: () => void removeFromPlaylist(opts.playlistId!, opts.entryIds!),
    });
  }
  items.push(deleteItem(() => tracks, tracksLabel(tracks.length)));
  return items;
}

/** Menu d'un ou plusieurs morceaux, selon le contexte actif (DESIGN §8.1). */
export function trackMenu(tracks: Track[], opts: TrackMenuOptions = {}): MenuItem[] {
  if (tracks.length === 0) return [];
  const source = opts.source ?? null;
  const salon = player().context === 'salon';
  const enqueue = salonCan('enqueue');
  const playNow = salonCan('playNow');
  const blocked = localBlocked();
  const multi = tracks.length > 1;
  const n = multi ? ` ${tracksLabel(tracks.length)}` : '';
  const allFav = tracks.every((t) => t.favorite);
  const fav: MenuItem = {
    label: allFav ? 'Retirer des favoris' : 'Ajouter aux favoris',
    icon: allFav ? HeartOff : Heart,
    shortcut: 'Ctrl+D',
    onSelect: () => tracks.forEach((t) => void toggleFavorite(t, !allFav)),
  };
  const addTo: MenuItem = { label: 'Ajouter à une playlist', icon: ListPlus, submenu: playlistSubmenu(() => tracks, opts.playlistId) };
  if (salon) {
    const others = otherListenersCount() > 0;
    return [
      { kind: 'label', label: 'SALON', tone: 'salon' },
      {
        label: multi ? `Ajouter${n} au Salon` : 'Ajouter à la file du Salon',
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
        icon: others ? TriangleAlert : CirclePlay,
        tone: others ? 'warning' : undefined,
        shortcut: 'Ctrl+Entrée',
        disabled: !playNow.ok,
        disabledReason: playNow.reason,
        onSelect: () => void player().playNowSalon(tracks, 0, { source }),
      },
      SEPARATOR,
      {
        label: 'Écouter en perso',
        icon: Headphones,
        disabled: blocked,
        disabledReason: SPEAKER_REASON,
        submenu: [
          { label: 'Lire maintenant sur ce PC', icon: Play, onSelect: () => player().playTracks(tracks, 0, { source, context: 'local' }) },
          { label: 'Ajouter à ma file perso', icon: ListEnd, onSelect: () => player().enqueue(tracks, 'last', { source, context: 'local' }) },
        ],
      },
      addTo,
      fav,
      ...trackTail(tracks, opts),
    ];
  }
  return [
    {
      label: multi ? `Lire${n}` : 'Lire',
      icon: Play,
      shortcut: 'Entrée',
      default: true,
      disabled: blocked,
      disabledReason: SPEAKER_REASON,
      onSelect: () => player().playTracks(tracks, 0, { source, context: 'local' }),
    },
    { label: 'Lire ensuite', icon: ListStart, shortcut: 'Maj+Entrée', disabled: blocked, disabledReason: SPEAKER_REASON, onSelect: () => player().enqueue(tracks, 'next', { source, context: 'local' }) },
    { label: 'Lire en dernier', icon: ListEnd, shortcut: 'Alt+Entrée', disabled: blocked, disabledReason: SPEAKER_REASON, onSelect: () => player().enqueue(tracks, 'last', { source, context: 'local' }) },
    SEPARATOR,
    {
      label: multi ? `Ajouter${n} à la file du Salon` : 'Ajouter à la file du Salon',
      icon: ListPlus,
      tone: 'salon',
      shortcut: 'Ctrl+Maj+Entrée',
      disabled: !enqueue.ok,
      disabledReason: enqueue.reason,
      onSelect: () => player().addToSalon(tracks, { source }),
    },
    addTo,
    fav,
    ...trackTail(tracks, opts),
  ];
}

/* --------------------------------------------------------------------- Collections */

/** Charge des morceaux puis applique une action (album, artiste, playlist). */
function withTracks(load: () => Promise<Track[]>, run: (tracks: Track[]) => void): () => void {
  return () => {
    load().then(
      (tracks) => (tracks.length ? run(tracks) : toast({ message: 'Aucun morceau à lire.', kind: 'info' })),
      (err: unknown) => toast({ message: errorMessage(err), kind: 'error' }),
    );
  };
}

interface CollectionOptions {
  /** « Lire maintenant pour tout le monde… » (Salon) — album seulement. */
  playNow?: boolean;
  /** « Lire en dernier » (album, playlist). */
  last?: boolean;
  /** Ajouter à une playlist › (libellé). */
  playlistLabel?: string;
  excludePlaylistId?: string;
}

/** Tête commune des menus album / artiste / playlist : Lire ou Ajouter au Salon · Aléatoire · Lire ensuite… */
function collectionHead(load: () => Promise<Track[]>, source: QueueContext, o: CollectionOptions): MenuItem[] {
  const salon = player().context === 'salon';
  const enqueue = salonCan('enqueue');
  const playNow = salonCan('playNow');
  const blocked = localBlocked();
  const off = salon ? !enqueue.ok : blocked;
  const reason = salon ? enqueue.reason : SPEAKER_REASON;
  const items: MenuItem[] = [
    {
      label: salon ? 'Ajouter au Salon' : 'Lire',
      icon: salon ? ListPlus : Play,
      default: true,
      tone: salon ? 'salon' : undefined,
      disabled: off,
      disabledReason: reason,
      onSelect: withTracks(load, (t) => player().playTracks(t, 0, { source })),
    },
    { label: 'Aléatoire', icon: Shuffle, disabled: off, disabledReason: reason, onSelect: withTracks(load, (t) => player().playTracks(t, 0, { source, shuffle: true })) },
    {
      label: salon ? 'Lire ensuite dans le Salon' : 'Lire ensuite',
      icon: ListStart,
      disabled: off,
      disabledReason: reason,
      onSelect: withTracks(load, (t) => player().enqueue(t, 'next', { source })),
    },
  ];
  if (o.last) {
    items.push({ label: 'Lire en dernier', icon: ListEnd, disabled: off, disabledReason: reason, onSelect: withTracks(load, (t) => player().enqueue(t, 'last', { source })) });
  }
  if (salon && o.playNow) {
    const others = otherListenersCount() > 0;
    items.push({
      label: 'Lire maintenant pour tout le monde…',
      icon: others ? TriangleAlert : CirclePlay,
      tone: others ? 'warning' : undefined,
      disabled: !playNow.ok,
      disabledReason: playNow.reason,
      onSelect: withTracks(load, (t) => void player().playNowSalon(t, 0, { source })),
    });
  }
  items.push(SEPARATOR);
  if (!salon) {
    items.push({
      label: 'Ajouter à la file du Salon',
      icon: ListPlus,
      tone: 'salon',
      disabled: !enqueue.ok,
      disabledReason: enqueue.reason,
      onSelect: withTracks(load, (t) => player().addToSalon(t, { source })),
    });
  }
  if (o.playlistLabel) {
    items.push({ label: o.playlistLabel, icon: ListPlus, submenu: playlistSubmenu(load, o.excludePlaylistId) });
  }
  return items;
}

const albumTracks = (id: string) => async () => (await queryClient.fetchQuery({ queryKey: qk.album(id), queryFn: () => api.albums.get(id) })).tracks;
const artistTracks = (id: string) => async () => (await queryClient.fetchQuery({ queryKey: qk.artist(id), queryFn: () => api.artists.get(id) })).topTracks;
const playlistDetail = (id: string) => () => queryClient.fetchQuery({ queryKey: qk.playlist(id), queryFn: () => api.playlists.get(id), staleTime: 5_000 });
const playlistTracks = (id: string) => async () => (await playlistDetail(id)()).entries.map((e) => e.track);

export function albumMenu(album: Album): MenuItem[] {
  const load = albumTracks(album.id);
  return [
    ...collectionHead(load, { type: 'album', id: album.id, name: album.title }, { playNow: true, last: true, playlistLabel: 'Ajouter à une playlist' }),
    { label: "Aller à l'artiste", icon: UserRound, onSelect: () => navigate(`/artist/${album.artistId}`) },
    { label: 'Copier le lien', icon: Copy, onSelect: () => void copyLink(`/album/${album.id}`) },
    SEPARATOR,
    deleteItem(load, `l'album ${quote(album.title)}`),
  ];
}

export function artistMenu(artist: Artist): MenuItem[] {
  return [
    ...collectionHead(artistTracks(artist.id), { type: 'artist', id: artist.id, name: artist.name }, {}),
    { label: 'Copier le lien', icon: Copy, onSelect: () => void copyLink(`/artist/${artist.id}`) },
  ];
}

/* ----------------------------------------------------------------------- Playlists */

async function patchPlaylist(p: Pick<Playlist, 'id'>, body: { name?: string; description?: string; isCollaborative?: boolean }): Promise<boolean> {
  try {
    const updated = await api.playlists.update(p.id, body);
    queryClient.setQueryData<PlaylistDetail>(qk.playlist(p.id), (old) => (old ? { ...old, ...updated } : old));
    void queryClient.invalidateQueries({ queryKey: qk.playlists() });
    return true;
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
    return false;
  }
}

export async function renamePlaylist(p: Playlist): Promise<void> {
  // Sur la page de la playlist : renommage en ligne (F2).
  if (getCurrentPath() === `/playlist/${p.id}`) {
    window.dispatchEvent(new CustomEvent('eu:rename'));
    return;
  }
  const name = await promptDialog({ title: 'Renommer la playlist', label: 'Nom', initialValue: p.name, confirmLabel: 'Renommer', maxLength: 100 });
  if (name && name.trim() && name.trim() !== p.name) await patchPlaylist(p, { name: name.trim() });
}

export async function editPlaylistDescription(p: Playlist): Promise<void> {
  const description = await promptDialog({
    title: 'Modifier la description',
    label: 'Description',
    initialValue: p.description,
    placeholder: 'Ajouter une description',
    confirmLabel: 'Enregistrer',
    multiline: true,
    maxLength: 300,
  });
  if (description !== null && description !== p.description) await patchPlaylist(p, { description: description.trim() });
}

export async function setPlaylistCollaborative(p: Playlist, on: boolean): Promise<void> {
  if (await patchPlaylist(p, { isCollaborative: on })) {
    toast({ message: on ? `${quote(p.name)} est maintenant collaborative` : `${quote(p.name)} n'est plus collaborative`, kind: 'success' });
  }
}

export async function deletePlaylist(p: Playlist): Promise<boolean> {
  const r = await confirmDialog({
    title: `Supprimer ${quote(p.name)} ?`,
    body: 'Les morceaux restent dans la bibliothèque.',
    actions: [{ id: 'delete', label: 'Supprimer', variant: 'danger' }],
  });
  if (r !== 'delete') return false;
  try {
    await api.playlists.remove(p.id);
    queryClient.removeQueries({ queryKey: qk.playlist(p.id) });
    void queryClient.invalidateQueries({ queryKey: qk.playlists() });
    toast({ message: `Playlist ${quote(p.name)} supprimée`, kind: 'success' });
    if (getCurrentPath() === `/playlist/${p.id}`) navigate('/playlists', { replace: true });
    return true;
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
    return false;
  }
}

async function duplicatePlaylist(p: Playlist): Promise<void> {
  try {
    const detail = await playlistDetail(p.id)();
    const copy = await api.playlists.create({
      name: `${p.name} (copie)`,
      description: p.description,
      trackIds: detail.entries.map((e) => e.track.id),
    });
    void queryClient.invalidateQueries({ queryKey: qk.playlists() });
    toast({ message: `${quote(copy.name)} créée`, kind: 'success', action: { label: 'Ouvrir', onClick: () => navigate(`/playlist/${copy.id}`) } });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

export function playlistMenu(playlist: Playlist): MenuItem[] {
  const load = playlistTracks(playlist.id);
  const manage = canManagePlaylist(playlist);
  return [
    ...collectionHead(load, { type: 'playlist', id: playlist.id, name: playlist.name }, { last: true, playlistLabel: 'Ajouter à une autre playlist', excludePlaylistId: playlist.id }),
    { label: 'Copier le lien', icon: Copy, onSelect: () => void copyLink(`/playlist/${playlist.id}`) },
    SEPARATOR,
    { label: 'Renommer', icon: Pencil, shortcut: 'F2', disabled: !manage.ok, disabledReason: manage.reason, onSelect: () => void renamePlaylist(playlist) },
    { label: 'Modifier la description', icon: Text, disabled: !manage.ok, disabledReason: manage.reason, onSelect: () => void editPlaylistDescription(playlist) },
    {
      label: playlist.isCollaborative ? 'Ne plus rendre collaborative' : 'Rendre collaborative',
      icon: Users,
      disabled: !manage.ok,
      disabledReason: manage.reason,
      onSelect: () => void setPlaylistCollaborative(playlist, !playlist.isCollaborative),
    },
    { label: 'Dupliquer', icon: CopyPlus, onSelect: () => void duplicatePlaylist(playlist) },
    {
      label: 'Exporter en M3U…',
      icon: FileDown,
      onSelect: () => {
        playlistDetail(playlist.id)().then(exportM3U, (err: unknown) => toast({ message: errorMessage(err), kind: 'error' }));
      },
    },
    SEPARATOR,
    { label: 'Supprimer la playlist…', icon: Trash2, danger: true, disabled: !manage.ok, disabledReason: manage.reason, onSelect: () => void deletePlaylist(playlist) },
  ];
}

/** Enregistre ces bâtisseurs comme menus par défaut des composants partagés (appelé au démarrage). */
export function registerLibraryMenus(): void {
  registerMenuBuilders({ track: trackMenu, album: albumMenu, artist: artistMenu, playlist: playlistMenu });
}

