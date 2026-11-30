/**
 * Artiste (DESIGN §6.8) : bannière 320 px (mosaïque floue de ses pochettes à 120 %, dégradé vers le fond), nom en
 * `--eu-type-display`, Lire / Ajouter au Salon (10 populaires) + Aléatoire ; « Populaires » (2 colonnes × 5 dès
 * 1400 px, écoutes en `--eu-text-3`), « Albums », « Apparaît sur ». `ArtistDetailPane` sert aussi au maître-détail.
 */
import { useMemo } from 'react';
import { useParams } from 'react-router';
import { Ellipsis } from 'lucide-react';
import type { ArtistDetail, QueueContext } from '@eundem/shared';
import { CardGrid, IconButton, SectionHeader, Skeleton, SkeletonCards, SkeletonRows, TrackList, openMenuFromButton } from '../../components';
import { coverUrl } from '../../lib/api';
import { count, tracksLabel } from '../../lib/format';
import { useDelayedFlag, useElementWidth } from '../../lib/hooks';
import { useArtist } from '../../lib/queries';
import { usePageArt } from '../../state/theme';
import { useIsMobile } from '../../state/viewport';
import { artistMenu } from '../../features/library/menus';
import { AlbumCard, CollectionActions, SelectionBar } from '../../features/library/ui';
import { NotFound } from './common';
import './library.css';

export function ArtistView() {
  const { id = '' } = useParams();
  return (
    <div className="eu-page eu-artist" data-route="artist">
      <ArtistDetailPane id={id} />
    </div>
  );
}

/** Contenu de la page Artiste (bannière + sections) ; `embedded` = colonne droite du maître-détail. */
export function ArtistDetailPane({ id, embedded }: { id: string; embedded?: boolean }) {
  const { data: artist, isPending, isError, error } = useArtist(id);
  usePageArt(embedded ? null : artist?.coverId, embedded ? null : artist?.colors);
  const skeleton = useDelayedFlag(isPending, 150);
  if (isError) return <NotFound route="artist" error={error} what="Cet artiste" />;
  if (!artist) {
    return skeleton ? (
      <div aria-busy="true">
        <div className="eu-artist__banner" data-embedded={embedded || undefined}>
          <div className="eu-artist__banner-info">
            <Skeleton width="40%" height={48} />
          </div>
        </div>
        <SkeletonRows rows={5} art />
        <SkeletonCards count={4} />
      </div>
    ) : null;
  }
  return <ArtistContent artist={artist} embedded={embedded} />;
}

function ArtistContent({ artist, embedded }: { artist: ArtistDetail; embedded?: boolean }) {
  const mobile = useIsMobile();
  const [popRef, popWidth] = useElementWidth<HTMLElement>();
  const source = useMemo<QueueContext>(() => ({ type: 'artist', id: artist.id, name: artist.name }), [artist.id, artist.name]);
  const covers = useMemo(() => {
    const ids = [...artist.albums, ...artist.appearsOn].map((a) => a.coverId).filter((c): c is string => !!c);
    const uniq = [...new Set(ids)];
    return uniq.length ? uniq.slice(0, 4) : artist.coverId ? [artist.coverId] : [];
  }, [artist]);
  const top = artist.topTracks;
  const twoCols = !mobile && popWidth >= 1000 && top.length > 5;
  const popular = mobile ? top.slice(0, 5) : top;
  const scope = `artist:${artist.id}`;

  return (
    <>
      <header className="eu-artist__banner" data-embedded={embedded || undefined}>
        <div className="eu-artist__mosaic" data-count={covers.length} aria-hidden="true">
          {covers.map((c) => (
            <img key={c} src={coverUrl(c, 300)} alt="" decoding="async" />
          ))}
        </div>
        <div className="eu-artist__banner-info">
          <div className="eu-hero__label">ARTISTE</div>
          <h1 className="eu-artist__name">{artist.name}</h1>
          <div className="eu-artist__meta">
            {count(artist.albumCount, 'album', 'albums')} · {tracksLabel(artist.trackCount)}
          </div>
          <div className="eu-artist__actions">
            <CollectionActions tracks={top} source={source} disabled={top.length === 0} disabledReason="Aucun morceau" />
            <IconButton icon={Ellipsis} size={40} shape="circle" label="Plus d'options" aria-haspopup="menu" onClick={(e) => openMenuFromButton(e, artistMenu(artist), artist.name)} />
          </div>
        </div>
      </header>

      {popular.length > 0 && (
        <section ref={popRef} className="eu-artist__section" aria-label="Populaires">
          <SectionHeader title="Populaires" />
          {twoCols ? (
            <div className="eu-artist__popular" data-cols="2">
              <TrackList rows={popular.slice(0, 5)} label={`Morceaux populaires de ${artist.name}`} columns={['index', 'cover', 'title', 'plays', 'duration', 'more']} header={false} source={source} scope={scope} />
              <TrackList
                rows={popular.slice(5, 10).map((t, i) => ({ key: t.id, track: t, number: i + 6 }))}
                label={`Morceaux populaires de ${artist.name} (suite)`}
                columns={['index', 'cover', 'title', 'plays', 'duration', 'more']}
                header={false}
                source={source}
                scope={`${scope}:2`}
              />
            </div>
          ) : (
            <TrackList rows={popular} label={`Morceaux populaires de ${artist.name}`} columns={['index', 'cover', 'title', 'plays', 'duration', 'more']} header={false} source={source} scope={scope} />
          )}
        </section>
      )}

      {artist.albums.length > 0 && (
        <section className="eu-artist__section" aria-label="Albums">
          <SectionHeader title="Albums" />
          <CardGrid static items={artist.albums} getKey={(a) => a.id} label={`Albums de ${artist.name}`} renderCard={(a) => <AlbumCard album={a} subtitle={a.year ? String(a.year) : a.artist} />} />
        </section>
      )}

      {artist.appearsOn.length > 0 && (
        <section className="eu-artist__section" aria-label="Apparaît sur">
          <SectionHeader title="Apparaît sur" />
          <CardGrid static items={artist.appearsOn} getKey={(a) => a.id} label={`${artist.name} apparaît sur`} renderCard={(a) => <AlbumCard album={a} />} />
        </section>
      )}
      <SelectionBar scope={scope} source={source} />
      {twoCols && <SelectionBar scope={`${scope}:2`} source={source} />}
    </>
  );
}
