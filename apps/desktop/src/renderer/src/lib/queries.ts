/**
 * Données REST via TanStack Query : client unique, clés hiérarchiques, invalidation pilotée par le WebSocket
 * (library.changed / playlists.changed / favorites.changed / profiles.changed), hooks de lecture courants.
 */
import { QueryClient, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { AlbumQuery, ArtistQuery, ID, Paginated, Track, TrackQuery } from '@eundem/shared';
import { api } from './api';
import { ApiError } from './errors';
import { ws } from './ws';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      // Pas de nouvel essai sur une erreur « métier » (4xx) : seulement sur réseau / 5xx.
      retry: (failures, err) => failures < 2 && !(err instanceof ApiError && err.status >= 400 && err.status < 500),
      refetchOnWindowFocus: false,
    },
  },
});

/**
 * Clés : tout ce qui dérive de la bibliothèque est sous ['eu','lib'] (invalidé par library.changed),
 * les playlists sous ['eu','playlists'].
 */
export const qk = {
  all: ['eu'] as const,
  info: () => ['eu', 'info'] as const,
  profiles: () => ['eu', 'profiles'] as const,
  lib: () => ['eu', 'lib'] as const,
  stats: () => ['eu', 'lib', 'stats'] as const,
  home: () => ['eu', 'lib', 'home'] as const,
  search: (q: string) => ['eu', 'lib', 'search', q] as const,
  tracks: (query: TrackQuery) => ['eu', 'lib', 'tracks', query] as const,
  trackPages: (query: Omit<TrackQuery, 'offset'>) => ['eu', 'lib', 'trackPages', query] as const,
  track: (id: ID) => ['eu', 'lib', 'track', id] as const,
  lyrics: (id: ID) => ['eu', 'lib', 'lyrics', id] as const,
  albums: (query: AlbumQuery) => ['eu', 'lib', 'albums', query] as const,
  album: (id: ID) => ['eu', 'lib', 'album', id] as const,
  artists: (query: ArtistQuery) => ['eu', 'lib', 'artists', query] as const,
  artist: (id: ID) => ['eu', 'lib', 'artist', id] as const,
  genres: () => ['eu', 'lib', 'genres'] as const,
  favorites: () => ['eu', 'lib', 'favorites'] as const,
  playlists: () => ['eu', 'playlists'] as const,
  playlistList: () => ['eu', 'playlists', 'list'] as const,
  playlist: (id: ID) => ['eu', 'playlists', 'detail', id] as const,
  zones: () => ['eu', 'zones'] as const,
  serverSettings: () => ['eu', 'serverSettings'] as const,
  scan: () => ['eu', 'scan'] as const,
  devices: () => ['eu', 'devices'] as const,
};

/* ----------------------------------------------------------------- Mises à jour du cache */

function isTrackLike(v: unknown): v is Track {
  return !!v && typeof v === 'object' && 'id' in v && 'durationMs' in v && 'favorite' in v && 'albumId' in v;
}

/** Remplace (sans refetch) les champs d'un morceau partout où il apparaît dans le cache. */
export function patchTrackInCache(trackId: ID, patch: Partial<Track>): void {
  const visit = (value: unknown, depth: number): unknown => {
    if (depth > 6 || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      let changed = false;
      const out = value.map((item) => {
        const next = visit(item, depth + 1);
        if (next !== item) changed = true;
        return next;
      });
      return changed ? out : value;
    }
    if (isTrackLike(value)) return value.id === trackId ? { ...value, ...patch } : value;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const next = visit(v, depth + 1);
      if (next !== v) changed = true;
      out[k] = next;
    }
    return changed ? out : value;
  };
  for (const query of queryClient.getQueryCache().getAll()) {
    const data = query.state.data;
    if (data === undefined) continue;
    const next = visit(data, 0);
    if (next !== data) queryClient.setQueryData(query.queryKey, next);
  }
}

/* ------------------------------------------------------------- Invalidation par le WS */

let currentProfileId: () => string | null = () => null;

/** Branche l'invalidation sur les messages du serveur (appelé une fois au démarrage). */
export function initQuerySync(getProfileId: () => string | null): () => void {
  currentProfileId = getProfileId;
  const offs = [
    ws.on('library.changed', () => {
      void queryClient.invalidateQueries({ queryKey: qk.lib() });
      void queryClient.invalidateQueries({ queryKey: qk.zones() });
      void queryClient.invalidateQueries({ queryKey: qk.playlists() });
    }),
    ws.on('playlists.changed', (m) => {
      void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
      if (m.playlistId) {
        if (m.deleted) queryClient.removeQueries({ queryKey: qk.playlist(m.playlistId) });
        else void queryClient.invalidateQueries({ queryKey: qk.playlist(m.playlistId) });
      } else {
        void queryClient.invalidateQueries({ queryKey: ['eu', 'playlists', 'detail'] });
      }
      void queryClient.invalidateQueries({ queryKey: ['eu', 'lib', 'search'] });
    }),
    ws.on('favorites.changed', (m) => {
      if (m.profileId !== currentProfileId()) return;
      patchTrackInCache(m.trackId, { favorite: m.favorite });
      void queryClient.invalidateQueries({ queryKey: qk.favorites() });
      void queryClient.invalidateQueries({ queryKey: qk.home() });
    }),
    ws.on('profiles.changed', () => {
      void queryClient.invalidateQueries({ queryKey: qk.profiles() });
    }),
    ws.on('devices', (m) => {
      queryClient.setQueryData(qk.devices(), m.devices);
    }),
    ws.on('scan', (m) => {
      queryClient.setQueryData(qk.scan(), m.status);
    }),
    ws.on('welcome', () => {
      // Après une reconnexion, ce qui a pu changer pendant la coupure est rechargé.
      void queryClient.invalidateQueries({ queryKey: qk.all });
    }),
  ];
  return () => offs.forEach((off) => off());
}

/* ----------------------------------------------------------------------------- Hooks */

export function useServerInfoQuery() {
  return useQuery({ queryKey: qk.info(), queryFn: () => api.info(), staleTime: 30_000 });
}

export function useHome() {
  return useQuery({ queryKey: qk.home(), queryFn: () => api.home() });
}

export function useLibraryStats() {
  return useQuery({ queryKey: qk.stats(), queryFn: () => api.library.stats() });
}

export function useSearchQuery(q: string) {
  const query = q.trim();
  return useQuery({
    queryKey: qk.search(query),
    queryFn: ({ signal }) => api.search(query, 40, signal),
    enabled: query.length > 0,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
}

export function useTracks(query: TrackQuery, enabled = true) {
  return useQuery({ queryKey: qk.tracks(query), queryFn: ({ signal }) => api.tracks.list(query, signal), enabled });
}

/** Pages de 500 morceaux (vue Morceaux, Favoris…) : `data.pages.flatMap(p => p.items)`. */
export function useTrackPages(query: Omit<TrackQuery, 'offset' | 'limit'>, pageSize = 500) {
  return useInfiniteQuery({
    queryKey: qk.trackPages({ ...query, limit: pageSize }),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.tracks.list({ ...query, limit: pageSize, offset: pageParam }, signal),
    getNextPageParam: (last: Paginated<Track>) =>
      last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined,
  });
}

export function useTrack(id: ID | null | undefined) {
  return useQuery({ queryKey: qk.track(id ?? ''), queryFn: () => api.tracks.get(id!), enabled: !!id });
}

export function useLyrics(id: ID | null | undefined) {
  return useQuery({
    queryKey: qk.lyrics(id ?? ''),
    queryFn: () => api.tracks.lyrics(id!),
    enabled: !!id,
    staleTime: 10 * 60_000,
  });
}

export function useAlbums(query: AlbumQuery) {
  return useQuery({ queryKey: qk.albums(query), queryFn: ({ signal }) => api.albums.list(query, signal) });
}

export function useAlbum(id: ID | null | undefined) {
  return useQuery({ queryKey: qk.album(id ?? ''), queryFn: () => api.albums.get(id!), enabled: !!id });
}

export function useArtists(query: ArtistQuery) {
  return useQuery({ queryKey: qk.artists(query), queryFn: ({ signal }) => api.artists.list(query, signal) });
}

export function useArtist(id: ID | null | undefined) {
  return useQuery({ queryKey: qk.artist(id ?? ''), queryFn: () => api.artists.get(id!), enabled: !!id });
}

export function useGenres() {
  return useQuery({ queryKey: qk.genres(), queryFn: () => api.genres() });
}

export function useFavorites() {
  return useQuery({ queryKey: qk.favorites(), queryFn: () => api.favorites.list() });
}

export function usePlaylists() {
  return useQuery({ queryKey: qk.playlistList(), queryFn: () => api.playlists.list() });
}

export function usePlaylist(id: ID | null | undefined) {
  return useQuery({ queryKey: qk.playlist(id ?? ''), queryFn: () => api.playlists.get(id!), enabled: !!id });
}

export function useZones(enabled = true) {
  return useQuery({ queryKey: qk.zones(), queryFn: () => api.zones.list(), enabled });
}

export function useServerSettings() {
  return useQuery({ queryKey: qk.serverSettings(), queryFn: () => api.settings.get() });
}

export function useDevices() {
  return useQuery({ queryKey: qk.devices(), queryFn: () => api.devices.list(), staleTime: 10_000 });
}

export function useScanStatus() {
  return useQuery({ queryKey: qk.scan(), queryFn: () => api.library.scanStatus(), staleTime: 5_000 });
}
