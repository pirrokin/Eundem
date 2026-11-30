/**
 * Requêtes « tout charger » des vues bibliothèque : le serveur pagine par 500 au plus ; ces hooks enchaînent les pages
 * en arrière-plan (la première s'affiche tout de suite) et restent sous ['eu','lib',…] pour l'invalidation WS.
 * Une page suivante en échec arrête l'enchaînement (`incomplete`, relance manuelle par `retryNext`) ; un changement de
 * tri ou de filtre garde la liste précédente affichée le temps de la nouvelle réponse (pas de clignotement, §12.5).
 */
import { useEffect, useMemo } from 'react';
import { useInfiniteQuery, type Query } from '@tanstack/react-query';
import type { Album, AlbumQuery, Artist, ArtistQuery, Paginated, Track, TrackQuery } from '@eundem/shared';
import { api } from '../../lib/api';
import { qk } from '../../lib/queries';

const PAGE = 500;

function nextOffset<T>(last: Paginated<T>): number | undefined {
  return last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined;
}

/**
 * placeholderData : garde les pages précédentes seulement si la nouvelle requête ne diffère que par le tri ou le filtre
 * texte (pas d'albums d'un autre genre affichés en passant d'un genre à l'autre).
 */
function keepWhenResorted<D>(query: object) {
  const scope = (o: object) => JSON.stringify(Object.entries(o).filter(([k, v]) => k !== 'sort' && k !== 'order' && k !== 'q' && v !== undefined).sort(([a], [b]) => a.localeCompare(b)));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (prev: D | undefined, prevQuery: Query<any, any, any, any> | undefined): D | undefined => {
    const prevParams = prevQuery?.queryKey[3];
    return prev !== undefined && prevParams && typeof prevParams === 'object' && scope(prevParams) === scope(query) ? prev : undefined;
  };
}

export interface AllResult<T> {
  items: T[];
  total: number;
  isPending: boolean;
  /** Échec de la première page (rien à afficher). */
  isError: boolean;
  error: unknown;
  refetch: () => void;
  /** Une page suivante a échoué : la liste est partielle. */
  incomplete: boolean;
  /** Relance le chargement des pages restantes. */
  retryNext: () => void;
}

function useAutoPages<T>(q: {
  data?: { pages: Paginated<T>[] };
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  isPlaceholderData: boolean;
  fetchNextPage: () => unknown;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}): AllResult<T> {
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, isPlaceholderData, fetchNextPage } = q;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError && !isPlaceholderData) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, isPlaceholderData, fetchNextPage]);
  const pages = q.data?.pages;
  const items = useMemo(() => pages?.flatMap((p) => p.items) ?? [], [pages]);
  return {
    items,
    total: pages?.[0]?.total ?? 0,
    isPending: q.isPending,
    isError: q.isError && !pages?.length,
    error: q.error,
    refetch: () => void q.refetch(),
    incomplete: isFetchNextPageError,
    retryNext: () => void fetchNextPage(),
  };
}

export function useAllAlbums(query: Omit<AlbumQuery, 'offset' | 'limit'>): AllResult<Album> {
  const q = useInfiniteQuery({
    queryKey: ['eu', 'lib', 'albumPages', query],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.albums.list({ ...query, limit: PAGE, offset: pageParam }, signal),
    getNextPageParam: (last: Paginated<Album>) => nextOffset(last),
    placeholderData: keepWhenResorted(query),
  });
  return useAutoPages<Album>(q);
}

export function useAllArtists(query: Omit<ArtistQuery, 'offset' | 'limit'>): AllResult<Artist> {
  const q = useInfiniteQuery({
    queryKey: ['eu', 'lib', 'artistPages', query],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.artists.list({ ...query, limit: PAGE, offset: pageParam }, signal),
    getNextPageParam: (last: Paginated<Artist>) => nextOffset(last),
  });
  return useAutoPages<Artist>(q);
}

/** Même clé que `useTrackPages` (lib/queries) : cache partagé, avec la liste précédente gardée pendant un nouveau tri. */
export function useAllTracks(query: Omit<TrackQuery, 'offset' | 'limit'>): AllResult<Track> {
  const q = useInfiniteQuery({
    queryKey: qk.trackPages({ ...query, limit: PAGE }),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.tracks.list({ ...query, limit: PAGE, offset: pageParam }, signal),
    getNextPageParam: (last: Paginated<Track>) => nextOffset(last),
    placeholderData: keepWhenResorted({ ...query, limit: PAGE }),
  });
  return useAutoPages<Track>(q);
}
