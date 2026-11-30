/** Genres (rejoint depuis Rechercher › « Parcourir par genre », DESIGN §6.4) : tuiles 2:1 à mosaïque de pochettes. */
import { Link } from 'react-router';
import { Tags } from 'lucide-react';
import type { Genre } from '@eundem/shared';
import { EmptyState, PageHeader, Skeleton } from '../../components';
import { coverUrl } from '../../lib/api';
import { count, tracksLabel } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useGenres } from '../../lib/queries';
import { LoadError } from './common';
import './library.css';

export function GenresView() {
  const { data, isPending, isError, error, refetch } = useGenres();
  const skeleton = useDelayedFlag(isPending, 150);
  return (
    <div className="eu-page" data-route="genres">
      <PageHeader title="Genres" subtitle={data?.length ? count(data.length, 'genre', 'genres') : undefined} />
      {isError ? (
        <LoadError error={error} onRetry={() => void refetch()} />
      ) : isPending ? (
        skeleton && <GenreTilesSkeleton />
      ) : data.length === 0 ? (
        <EmptyState icon={Tags} title="Aucun genre pour l'instant" text="Les genres viennent des étiquettes de tes fichiers audio." />
      ) : (
        <GenreTiles genres={data} />
      )}
    </div>
  );
}

/** Tuiles 2:1 (mosaïque `coverIds`) → /genre/:name. Utilisées aussi par Rechercher. */
export function GenreTiles({ genres, limit }: { genres: Genre[]; limit?: number }) {
  const list = limit ? genres.slice(0, limit) : genres;
  return (
    <ul className="eu-genre-tiles" aria-label="Genres">
      {list.map((g, i) => (
        <li key={g.name}>
          <Link to={`/genre/${encodeURIComponent(g.name)}`} className="eu-genre-tile" data-hue={i % 8}>
            <span className="eu-genre-tile__mosaic" data-count={Math.min(g.coverIds.length, 4)} aria-hidden="true">
              {g.coverIds.slice(0, 4).map((c) => (
                <img key={c} src={coverUrl(c, 300)} alt="" loading="lazy" decoding="async" />
              ))}
            </span>
            <span className="eu-genre-tile__text">
              <span className="eu-genre-tile__name">{g.name}</span>
              <span className="eu-genre-tile__count">
                {tracksLabel(g.trackCount)} · {count(g.albumCount, 'album', 'albums')}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function GenreTilesSkeleton({ n = 8 }: { n?: number }) {
  return (
    <ul className="eu-genre-tiles" aria-busy="true" aria-label="Chargement…">
      {Array.from({ length: n }, (_, i) => (
        <li key={i}>
          <Skeleton className="eu-genre-tile" />
        </li>
      ))}
    </ul>
  );
}
