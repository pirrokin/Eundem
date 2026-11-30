/**
 * Album — page de référence (DESIGN §6.6) : héros (« ALBUM » / « COMPILATION »), actions Lire ou « Ajouter au Salon » ▾,
 * Aléatoire, cœur, ⋯ ; « Rechercher dans l'album » (Ctrl+F) et tri ; liste sans vignettes avec intercalaires
 * « DISQUE 2 » ; pied ; étagères « Plus de {artiste} » et « Dans le même style ». Fond et accent suivent la pochette.
 */
import { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Ellipsis, Heart, SearchX } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { AlbumQuery, QueueContext } from '@eundem/shared';
import { Chip, Cover, EmptyState, Hero, IconButton, ListPanel, Select, SearchField, Skeleton, SkeletonRows, TrackList, albumRows, openMenuFromButton } from '../../components';
import type { TrackColumn, TrackRow } from '../../components';
import { formatDate, formatDurationText, quote, sortKey, tracksLabel } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { api } from '../../lib/api';
import { qk, useAlbum, useArtist } from '../../lib/queries';
import { usePlayer } from '../../state/player';
import { toggleFavorite } from '../../state/library';
import { usePageArt } from '../../state/theme';
import { useIsMobile } from '../../state/viewport';
import { showCoverViewer } from '../../features/library/dialogs';
import { albumMenu } from '../../features/library/menus';
import { AlbumCard, CollectionActions, SelectionBar, Shelf, ShelfItem, playCollection, useFilterShortcut } from '../../features/library/ui';
import { NotFound } from './common';
import './library.css';

type AlbumSort = 'album' | 'title';

export function AlbumView() {
  const { id = '' } = useParams();
  const { data: album, isPending, isError, error } = useAlbum(id);
  const salon = usePlayer((s) => s.context === 'salon');
  const mobile = useIsMobile();
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<AlbumSort>('album');
  const filterRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(filterRef);
  usePageArt(album?.coverId, album?.colors);
  const skeleton = useDelayedFlag(isPending, 150);

  const source = useMemo<QueueContext | null>(() => (album ? { type: 'album', id: album.id, name: album.title } : null), [album]);
  const rows = useMemo<TrackRow[]>(() => {
    if (!album) return [];
    const k = sortKey(filter.trim());
    let list = album.tracks;
    if (k) list = list.filter((t) => sortKey(`${t.title} ${t.artist}`).includes(k));
    if (sort === 'title') list = [...list].sort((a, b) => sortKey(a.title).localeCompare(sortKey(b.title), 'fr'));
    if (!k && sort === 'album') return albumRows(list);
    return list.map((t) => ({ key: t.id, track: t, number: t.trackNo }));
  }, [album, filter, sort]);

  if (isError) return <NotFound route="album" error={error} what="Cet album" />;
  if (!album) {
    return (
      <div className="eu-page" data-route="album" aria-busy="true">
        {skeleton && <HeroSkeleton />}
      </div>
    );
  }

  const columns: TrackColumn[] = album.isCompilation ? ['index', 'title', 'artist', 'duration', 'more'] : ['index', 'title', 'duration', 'more'];
  const allFav = album.tracks.length > 0 && album.tracks.every((t) => t.favorite);
  const tracks = album.tracks;
  const minutes = Math.round(album.durationMs / 60000);

  return (
    <div className="eu-page eu-album" data-route="album">
      <Hero
        label={album.isCompilation ? 'COMPILATION' : 'ALBUM'}
        title={album.title}
        subtitle={<Link to={`/artist/${album.artistId}`}>{album.artist}</Link>}
        meta={
          <>
            {album.year && <Chip kind="meta">{album.year}</Chip>}
            <Chip kind="meta">
              {tracksLabel(album.trackCount)} · {formatDurationText(album.durationMs)}
            </Chip>
            {album.genre && (
              <Link to={`/genre/${encodeURIComponent(album.genre)}`} className="eu-album__genre">
                <Chip kind="meta">{album.genre}</Chip>
              </Link>
            )}
          </>
        }
        cover={<Cover coverId={album.coverId} colors={album.colors} size={232} alt={`Pochette de ${quote(album.title)}`} eager transitionName={`eu-art-${album.id}`} />}
        onCoverClick={album.coverId ? () => showCoverViewer(album.coverId, album.title) : undefined}
        compact={{ title: album.title, coverId: album.coverId, onPlay: playCollection(tracks, source!), playLabel: salon ? 'Ajouter au Salon' : 'Lire' }}
        actions={
          <>
            <CollectionActions tracks={tracks} source={source!} size="md" />
            <IconButton
              icon={Heart}
              filled={allFav}
              pressed={allFav}
              size={40}
              shape="circle"
              label={allFav ? "Retirer l'album des favoris" : "Ajouter l'album aux favoris"}
              onClick={() => tracks.forEach((t) => void toggleFavorite(t, !allFav))}
            />
            <IconButton icon={Ellipsis} size={40} shape="circle" label="Plus d'options" aria-haspopup="menu" onClick={(e) => openMenuFromButton(e, albumMenu(album), album.title)} />
          </>
        }
        actionsEnd={
          mobile ? undefined : (
            <>
              <SearchField value={filter} onChange={setFilter} placeholder="Rechercher dans l'album" width={240} inputRef={filterRef} />
              <Select<AlbumSort>
                label="Trier"
                value={sort}
                onChange={setSort}
                options={[
                  { value: 'album', label: "Ordre de l'album" },
                  { value: 'title', label: 'Titre' },
                ]}
              />
            </>
          )
        }
      />
      <ListPanel
        footer={
          <>
            {album.year ? `Sorti en ${album.year} · ` : ''}
            {tracksLabel(album.trackCount)}, {minutes} {minutes > 1 ? 'minutes' : 'minute'} · Ajouté le {formatDate(album.addedAt)}
          </>
        }
      >
        <TrackList
          rows={rows}
          label={`Morceaux de l'album ${album.title}`}
          columns={columns}
          source={source}
          scope={`album:${album.id}`}
          emptyState={<EmptyState icon={SearchX} title={`Aucun résultat pour ${quote(filter.trim())}`} text="Vérifie l'orthographe ou essaie un autre mot." />}
        />
      </ListPanel>
      <SelectionBar scope={`album:${album.id}`} source={source!} />
      <MoreShelves albumId={album.id} artistId={album.artistId} artist={album.artist} genre={album.genre} compilation={album.isCompilation} />
    </div>
  );
}

function MoreShelves({ albumId, artistId, artist, genre, compilation }: { albumId: string; artistId: string; artist: string; genre: string | null; compilation: boolean }) {
  const { data: detail } = useArtist(compilation ? null : artistId);
  const sameQuery: AlbumQuery = { genre: genre ?? undefined, limit: 24, sort: 'added', order: 'desc' };
  // Pas de genre : pas de requête (l'étagère « Dans le même style » n'est pas affichée).
  const { data: same } = useQuery({ queryKey: qk.albums(sameQuery), queryFn: ({ signal }) => api.albums.list(sameQuery, signal), enabled: !!genre });
  const more = (detail?.albums ?? []).filter((a) => a.id !== albumId);
  const style = genre ? (same?.items ?? []).filter((a) => a.id !== albumId && a.artistId !== artistId).slice(0, 12) : [];
  return (
    <div className="eu-album__more">
      {more.length > 0 && (
        <Shelf title={`Plus de ${artist}`} label={`Plus de ${artist}`}>
          {more.map((a) => (
            <ShelfItem key={a.id}>
              <AlbumCard album={a} subtitle={a.year ? String(a.year) : a.artist} />
            </ShelfItem>
          ))}
        </Shelf>
      )}
      {style.length > 0 && (
        <Shelf title="Dans le même style" label="Dans le même style">
          {style.map((a) => (
            <ShelfItem key={a.id}>
              <AlbumCard album={a} />
            </ShelfItem>
          ))}
        </Shelf>
      )}
    </div>
  );
}

export function HeroSkeleton() {
  return (
    <>
      <div className="eu-hero eu-hero-skeleton" aria-hidden="true">
        <div className="eu-hero__cover">
          <Skeleton className="eu-hero-skeleton__cover" />
        </div>
        <div className="eu-hero__info">
          <Skeleton width={60} height={11} />
          <Skeleton width="50%" height={36} />
          <Skeleton width="25%" height={18} />
        </div>
      </div>
      <SkeletonRows rows={8} />
    </>
  );
}

