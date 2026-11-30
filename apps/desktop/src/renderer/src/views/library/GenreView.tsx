/** Genre : albums du genre (grille) puis ses morceaux (liste virtualisée) ; Lire / Ajouter au Salon + Aléatoire. */
import { useMemo } from 'react';
import { Link, useParams } from 'react-router';
import { Tags } from 'lucide-react';
import type { QueueContext } from '@eundem/shared';
import { CardGrid, EmptyState, ListPanel, PageHeader, SectionHeader, SkeletonCards, SkeletonRows, TrackList } from '../../components';
import { count, formatDurationText, tracksLabel } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useAllAlbums, useAllTracks } from '../../features/library/queries';
import { AlbumCard, CollectionActions, SelectionBar } from '../../features/library/ui';
import { IncompleteBanner, LoadError } from './common';
import './library.css';

export function GenreView() {
  const { name: raw = '' } = useParams();
  const name = safeDecode(raw);
  const source = useMemo<QueueContext>(() => ({ type: 'genre', id: name, name }), [name]);
  const albums = useAllAlbums({ genre: name, sort: 'year', order: 'desc' });
  const tracks = useAllTracks({ genre: name, sort: 'artist', order: 'asc' });
  const skeleton = useDelayedFlag(albums.isPending || tracks.isPending, 150);
  const duration = tracks.items.reduce((s, t) => s + t.durationMs, 0);
  const empty = !albums.isPending && !tracks.isPending && albums.items.length === 0 && tracks.items.length === 0;

  return (
    <div className="eu-page" data-route="genre">
      <PageHeader
        title={name}
        subtitle={tracks.total > 0 ? `${count(albums.total, 'album', 'albums')} · ${tracksLabel(tracks.total)} · ${formatDurationText(duration)}` : undefined}
        actions={tracks.items.length > 0 ? <CollectionActions tracks={tracks.items} source={source} /> : undefined}
      />
      <p className="eu-genre__back">
        <Link to="/library/genres">Tous les genres</Link>
      </p>
      {(albums.incomplete || tracks.incomplete) && <IncompleteBanner onRetry={() => (albums.incomplete && albums.retryNext(), tracks.incomplete && tracks.retryNext())} />}
      {albums.isError || tracks.isError ? (
        <LoadError error={albums.error ?? tracks.error} onRetry={() => (albums.refetch(), tracks.refetch())} />
      ) : empty ? (
        <EmptyState icon={Tags} title="Aucun morceau dans ce genre" text="Il a peut-être été renommé ou retiré de la bibliothèque." />
      ) : (
        <>
          <section className="eu-artist__section" aria-label="Albums">
            <SectionHeader title="Albums" />
            {albums.isPending ? skeleton && <SkeletonCards count={6} /> : <CardGrid items={albums.items} getKey={(a) => a.id} label={`Albums ${name}`} renderCard={(a) => <AlbumCard album={a} />} />}
          </section>
          <section className="eu-artist__section" aria-label="Morceaux">
            <SectionHeader title="Morceaux" />
            {tracks.isPending ? (
              skeleton && <SkeletonRows rows={8} art />
            ) : (
              <ListPanel footer={`${tracksLabel(tracks.total)} · ${formatDurationText(duration)}`}>
                <TrackList rows={tracks.items} label={`Morceaux ${name}`} columns={['index', 'cover', 'title', 'artist', 'album', 'like', 'duration', 'more']} source={source} scope={`genre:${name}`} />
              </ListPanel>
            )}
          </section>
        </>
      )}
      <SelectionBar scope={`genre:${name}`} source={source} />
    </div>
  );
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
