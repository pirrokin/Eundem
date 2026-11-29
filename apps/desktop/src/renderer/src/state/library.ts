/**
 * Actions de bibliothèque partagées : favoris (mise à jour optimiste), ajout à une playlist (toast + Annuler),
 * création de playlist. Utilisées par les menus, la liste de morceaux et les cibles de dépôt.
 */
import type { Playlist, Track } from '@eundem/shared';
import { api } from '../lib/api';
import { errorMessage } from '../lib/errors';
import { quote, tracksLabel } from '../lib/format';
import { patchTrackInCache, qk, queryClient } from '../lib/queries';
import { promptDialog, toast } from './ui';
import { isAdminNow, useProfiles } from './profiles';

/** Ajoute / retire des favoris (optimiste ; rétabli et signalé si le serveur refuse). */
export async function toggleFavorite(track: Track, value = !track.favorite): Promise<void> {
  if (!useProfiles.getState().currentId) {
    toast({ message: 'Choisis un profil pour gérer tes favoris.', kind: 'error' });
    return;
  }
  patchTrackInCache(track.id, { favorite: value });
  try {
    if (value) await api.favorites.add(track.id);
    else await api.favorites.remove(track.id);
    void queryClient.invalidateQueries({ queryKey: qk.favorites() });
  } catch (err) {
    patchTrackInCache(track.id, { favorite: !value });
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

/** Peut-on ajouter des morceaux à cette playlist ? (propriétaire, collaborative ou admin) */
export function canEditPlaylist(p: Playlist): { ok: boolean; reason?: string } {
  const me = useProfiles.getState().currentId;
  if (isAdminNow() || p.isCollaborative || !p.owner || p.owner.id === me) return { ok: true };
  return { ok: false, reason: `Playlist de ${p.owner.name} (non collaborative)` };
}

/** Ajoute des morceaux à la fin d'une playlist : toast « Ajouté à « Soirée » » + Annuler. */
export async function addToPlaylist(playlist: Pick<Playlist, 'id' | 'name'>, tracks: Track[]): Promise<void> {
  if (tracks.length === 0) return;
  try {
    const before = queryClient.getQueryData<{ entries: Array<{ entryId: string }> }>(qk.playlist(playlist.id));
    const detail = await api.playlists.addEntries(playlist.id, { trackIds: tracks.map((t) => t.id) });
    queryClient.setQueryData(qk.playlist(playlist.id), detail);
    void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
    const known = new Set(before?.entries.map((e) => e.entryId) ?? []);
    const added = before ? detail.entries.filter((e) => !known.has(e.entryId)) : detail.entries.slice(-tracks.length);
    toast({
      message: tracks.length === 1 ? `Ajouté à ${quote(playlist.name)}` : `${tracksLabel(tracks.length)} ajoutés à ${quote(playlist.name)}`,
      kind: 'success',
      action: {
        label: 'Annuler',
        onClick: () => {
          void api.playlists
            .removeEntries(playlist.id, { entryIds: added.map((e) => e.entryId) })
            .then((d) => queryClient.setQueryData(qk.playlist(playlist.id), d))
            .catch((err: unknown) => toast({ message: errorMessage(err), kind: 'error' }));
        },
      },
    });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

/** « Nouvelle playlist… » : demande un nom, crée (avec des morceaux éventuels) et renvoie la playlist. */
export async function createPlaylistInteractive(tracks: Track[] = []): Promise<Playlist | null> {
  const name = await promptDialog({
    title: 'Nouvelle playlist',
    label: 'Nom',
    placeholder: 'Ma playlist',
    confirmLabel: 'Créer',
    maxLength: 100,
  });
  if (!name) return null;
  try {
    const detail = await api.playlists.create({ name, trackIds: tracks.map((t) => t.id) });
    void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
    toast({ message: tracks.length ? `${quote(name)} créée avec ${tracksLabel(tracks.length)}` : `Playlist ${quote(name)} créée`, kind: 'success' });
    return detail;
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
    return null;
  }
}
