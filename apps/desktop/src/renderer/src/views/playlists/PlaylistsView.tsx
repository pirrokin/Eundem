/**
 * Playlists (DESIGN §6.10) : grille façon Liner ; 1re tuile « Nouvelle playlist » (pointillés, Plus), puis « Favoris »
 * (pochette générée), puis les playlists (mosaïque 2×2, avatar du propriétaire en badge, Users si collaborative).
 * Chips « Toutes · Les miennes · Famille · Collaboratives ». Mobile : liste de 64 px.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Ellipsis, ListMusic, Plus, Users } from 'lucide-react';
import type { Playlist } from '@eundem/shared';
import { Card, CardGrid, Chip, CoverMosaic, EmptyState, GeneratedCover, IconButton, PageHeader, SkeletonCards, SkeletonRows, openMenuFromButton } from '../../components';
import { count, quote, tracksLabel } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useFavorites, usePlaylists } from '../../lib/queries';
import { createPlaylistInteractive } from '../../state/library';
import { useProfiles } from '../../state/profiles';
import { useIsMobile } from '../../state/viewport';
import { playlistMenu } from '../../features/library/menus';
import { PlaylistCard, playCollection } from '../../features/library/ui';
import { LoadError } from '../library/common';
import './playlists.css';

type Filter = 'all' | 'mine' | 'family' | 'collab';
type Tile = { kind: 'new' } | { kind: 'favorites' } | { kind: 'playlist'; playlist: Playlist };

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'Toutes' },
  { value: 'mine', label: 'Les miennes' },
  { value: 'family', label: 'Famille' },
  { value: 'collab', label: 'Collaboratives' },
];

async function createAndOpen(navigate: (to: string) => void) {
  const pl = await createPlaylistInteractive();
  if (pl) navigate(`/playlist/${pl.id}`);
}

export function PlaylistsView() {
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const me = useProfiles((s) => s.currentId);
  const [filter, setFilter] = useState<Filter>('all');
  const { data, isPending, isError, error, refetch } = usePlaylists();
  const favorites = useFavorites().data;
  const skeleton = useDelayedFlag(isPending, 150);

  const list = useMemo(() => {
    const all = data ?? [];
    switch (filter) {
      case 'mine':
        return all.filter((p) => p.owner?.id === me);
      case 'family':
        return all.filter((p) => p.owner && p.owner.id !== me);
      case 'collab':
        return all.filter((p) => p.isCollaborative);
      default:
        return all;
    }
  }, [data, filter, me]);
  const tiles = useMemo<Tile[]>(
    () => [...(filter === 'all' || filter === 'mine' ? [{ kind: 'new' } as Tile, { kind: 'favorites' } as Tile] : []), ...list.map((p) => ({ kind: 'playlist', playlist: p }) as Tile)],
    [list, filter],
  );
  const favTracks = favorites ?? [];

  const chips = (
    <div className="eu-playlists__chips" role="group" aria-label="Filtrer les playlists">
      {FILTERS.map((f) => (
        <Chip key={f.value} pressed={filter === f.value} onClick={() => setFilter(f.value)}>
          {f.label}
        </Chip>
      ))}
    </div>
  );

  let body;
  if (isError && !data) body = <LoadError error={error} onRetry={() => void refetch()} />;
  else if (isPending) body = skeleton ? mobile ? <SkeletonRows rows={6} art /> : <SkeletonCards count={8} /> : null;
  else if (mobile) {
    body = (
      <ul className="eu-playlists__list" aria-label="Playlists">
        <li>
          <button type="button" className="eu-playlists__row" onClick={() => void createAndOpen(navigate)}>
            <span className="eu-playlists__row-cover eu-playlists__new-cover">
              <Plus size={22} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span className="eu-playlists__row-text">
              <span className="eu-playlists__row-name">Nouvelle playlist</span>
            </span>
          </button>
        </li>
        <li>
          <Link to="/library/favorites" className="eu-playlists__row">
            <span className="eu-playlists__row-cover">
              <GeneratedCover kind="favorites" radius="xs" />
            </span>
            <span className="eu-playlists__row-text">
              <span className="eu-playlists__row-name">Favoris</span>
              <span className="eu-playlists__row-sub">{tracksLabel(favTracks.length)}</span>
            </span>
          </Link>
        </li>
        {list.map((p) => (
          <li key={p.id} className="eu-playlists__item">
            <Link to={`/playlist/${p.id}`} className="eu-playlists__row" onContextMenu={(e) => (e.preventDefault(), openMenuFromButton(e, playlistMenu(p), p.name))}>
              <span className="eu-playlists__row-cover">
                <CoverMosaic coverIds={p.coverIds} size={48} radius="xs" />
              </span>
              <span className="eu-playlists__row-text">
                <span className="eu-playlists__row-name">
                  {p.name} {p.isCollaborative && <Users size={12} strokeWidth={2} aria-label="Collaborative" />}
                </span>
                <span className="eu-playlists__row-sub">
                  {p.owner ? `par ${p.owner.name} · ` : ''}
                  {tracksLabel(p.trackCount)}
                </span>
              </span>
            </Link>
            <IconButton icon={Ellipsis} size={36} label={`Plus d'options pour ${quote(p.name)}`} aria-haspopup="menu" onClick={(e) => openMenuFromButton(e, playlistMenu(p), p.name)} />
          </li>
        ))}
      </ul>
    );
  } else {
    body = (
      <CardGrid<Tile>
        items={tiles}
        getKey={(t) => (t.kind === 'playlist' ? t.playlist.id : t.kind)}
        label="Playlists"
        static={tiles.length <= 40}
        renderCard={(t) =>
          t.kind === 'new' ? (
            <button type="button" className="eu-playlists__new" onClick={() => void createAndOpen(navigate)} data-shortcut="Ctrl+N" data-tooltip="Nouvelle playlist">
              <span className="eu-playlists__new-cover">
                <Plus size={32} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <span className="eu-card__title">Nouvelle playlist</span>
              <span className="eu-card__subtitle">Ctrl+N</span>
            </button>
          ) : t.kind === 'favorites' ? (
            <Card
              kind="generated"
              title="Favoris"
              subtitle={me ? `${tracksLabel(favTracks.length)}` : undefined}
              cover={<GeneratedCover kind="favorites" />}
              to="/library/favorites"
              onPlay={favTracks.length ? playCollection(favTracks, { type: 'favorites', name: 'Favoris' }) : undefined}
            />
          ) : (
            <PlaylistCard playlist={t.playlist} />
          )
        }
      />
    );
  }

  const none = !isPending && !isError && list.length === 0 && filter !== 'all' && filter !== 'mine';
  return (
    <div className="eu-page" data-route="playlists">
      <PageHeader title="Playlists" subtitle={data?.length ? count(data.length, 'playlist', 'playlists') : undefined} actions={!mobile ? chips : undefined} />
      {mobile && chips}
      {none ? (
        <EmptyState
          icon={filter === 'collab' ? Users : ListMusic}
          title={filter === 'collab' ? 'Aucune playlist collaborative' : 'Aucune playlist de la famille'}
          text={filter === 'collab' ? 'Rends une playlist collaborative depuis son menu ⋯ : tout le monde pourra y ajouter des morceaux.' : 'Les playlists des autres profils apparaîtront ici.'}
          action={{ label: 'Voir toutes les playlists', onClick: () => setFilter('all'), variant: 'glass' }}
        />
      ) : (
        body
      )}
    </div>
  );
}

