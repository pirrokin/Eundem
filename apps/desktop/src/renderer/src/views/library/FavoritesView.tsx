/**
 * Favoris (DESIGN §6.12) : propres à chaque profil ; héros à pochette générée `favorites` ; liste façon Morceaux
 * triée par date du cœur (plus récent d'abord, ordre du serveur) ; « Tout lire » / « Tout ajouter au Salon ».
 */
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Heart, SearchX } from 'lucide-react';
import type { QueueContext } from '@eundem/shared';
import { Chip, EmptyState, GeneratedCover, Hero, ListPanel, SearchField, TrackList } from '../../components';
import { formatDurationText, quote, sortKey, tracksLabel } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useFavorites } from '../../lib/queries';
import { usePlayer } from '../../state/player';
import { useCurrentProfile } from '../../state/profiles';
import { useIsMobile } from '../../state/viewport';
import { CollectionActions, SelectionBar, playCollection, useFilterShortcut } from '../../features/library/ui';
import { HeroSkeleton } from './AlbumView';
import { LoadError } from './common';
import './library.css';

const SOURCE: QueueContext = { type: 'favorites', name: 'Favoris' };

export function FavoritesView() {
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const me = useCurrentProfile();
  const salon = usePlayer((s) => s.context === 'salon');
  const { data, isPending, isError, error, refetch } = useFavorites();
  const skeleton = useDelayedFlag(isPending, 150);
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(filterRef);
  const tracks = useMemo(() => data ?? [], [data]);
  const shown = useMemo(() => {
    const k = sortKey(filter.trim());
    return k ? tracks.filter((t) => sortKey(`${t.title} ${t.artist} ${t.album}`).includes(k)) : tracks;
  }, [tracks, filter]);
  const duration = tracks.reduce((s, t) => s + t.durationMs, 0);

  if (isError) {
    return (
      <div className="eu-page" data-route="favorites">
        <LoadError error={error} onRetry={() => void refetch()} />
      </div>
    );
  }
  if (isPending) {
    return (
      <div className="eu-page" data-route="favorites" aria-busy="true">
        {skeleton && <HeroSkeleton />}
      </div>
    );
  }

  return (
    <div className="eu-page" data-route="favorites">
      <Hero
        label="PLAYLIST"
        title="Favoris"
        subtitle={me ? <span className="eu-favorites__owner">Les cœurs de {me.name}</span> : undefined}
        meta={
          tracks.length > 0 ? (
            <Chip kind="meta">
              {tracksLabel(tracks.length)} · {formatDurationText(duration)}
            </Chip>
          ) : undefined
        }
        cover={<GeneratedCover kind="favorites" radius="hero" />}
        compact={{ title: 'Favoris', onPlay: playCollection(tracks, SOURCE), playLabel: salon ? 'Tout ajouter au Salon' : 'Tout lire' }}
        actions={tracks.length > 0 ? <CollectionActions tracks={tracks} source={SOURCE} playLabel="Tout lire" salonLabel="Tout ajouter au Salon" size="md" /> : undefined}
        actionsEnd={tracks.length > 0 && !mobile ? <SearchField value={filter} onChange={setFilter} placeholder="Filtrer les favoris" width={220} inputRef={filterRef} /> : undefined}
      />
      {tracks.length === 0 ? (
        <EmptyState
          icon={Heart}
          title="Aucun favori pour l'instant"
          text="Clique sur le cœur d'un morceau pour le retrouver ici."
          action={{ label: 'Parcourir les albums', onClick: () => navigate('/library/albums') }}
        />
      ) : (
        <ListPanel footer={`${tracksLabel(tracks.length)} · ${formatDurationText(duration)}`}>
          <TrackList
            rows={shown}
            label="Favoris"
            columns={['index', 'cover', 'title', 'album', 'like', 'duration', 'more']}
            source={SOURCE}
            scope="favorites"
            emptyState={<EmptyState icon={SearchX} title={`Aucun résultat pour ${quote(filter.trim())}`} text="Vérifie l'orthographe ou essaie un autre mot." />}
          />
        </ListPanel>
      )}
      <SelectionBar scope="favorites" source={SOURCE} />
    </div>
  );
}
