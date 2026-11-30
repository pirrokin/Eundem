/**
 * Morceaux (DESIGN §6.9) : « Morceaux » + « 10 482 morceaux · 28 j 4 h » ; « Filtrer les morceaux » 240 px (filtre
 * serveur `q`, Ctrl+F) ; « Colonnes » ; tableau virtualisé, en-tête collant, colonnes triables (aria-sort), tri par
 * défaut « Ajouté le » décroissant ; multi-sélection → `.eu-selection-bar`.
 */
import { useMemo, useRef, useState } from 'react';
import { Columns3, SearchX } from 'lucide-react';
import type { QueueContext, TrackSort } from '@eundem/shared';
import { Button, EmptyState, PageHeader, SearchField, SkeletonRows, TrackList, openMenuFromButton } from '../../components';
import type { TrackColumn, TrackSortState } from '../../components';
import { formatDurationText, quote, tracksLabel } from '../../lib/format';
import { useDebounced, useDelayedFlag } from '../../lib/hooks';
import { useLibraryStats } from '../../lib/queries';
import { useSetting } from '../../lib/storage';
import type { MenuItem } from '../../lib/ui-types';
import { useAllTracks } from '../../features/library/queries';
import { LibraryEmpty, SelectionBar, useFilterShortcut } from '../../features/library/ui';
import { IncompleteBanner, LoadError } from './common';
import './library.css';

const OPTIONAL: Array<{ col: TrackColumn; label: string }> = [
  { col: 'artist', label: 'Artiste' },
  { col: 'album', label: 'Album' },
  { col: 'genre', label: 'Genre' },
  { col: 'year', label: 'Année' },
  { col: 'duration', label: 'Durée' },
  { col: 'plays', label: 'Écoutes' },
  { col: 'addedAt', label: 'Ajouté le' },
];
const DEFAULT_OPTIONAL = ['artist', 'album', 'genre', 'year', 'duration', 'plays', 'addedAt'];
const SORT_OF: Partial<Record<TrackColumn, TrackSort>> = { title: 'title', artist: 'artist', album: 'album', addedAt: 'added', duration: 'duration', plays: 'plays', year: 'year' };
const DEFAULT_DIR: Partial<Record<TrackColumn, 'asc' | 'desc'>> = { addedAt: 'desc', plays: 'desc', year: 'desc' };
const SOURCE: QueueContext = { type: 'library', name: 'Morceaux' };

export function SongsView() {
  const [filter, setFilter] = useState('');
  const q = useDebounced(filter.trim(), 200);
  const [sort, setSort] = useState<NonNullable<TrackSortState>>({ column: 'addedAt', direction: 'desc' });
  const [optional, setOptional] = useSetting('library.songsColumns', DEFAULT_OPTIONAL);
  const filterRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(filterRef);
  const stats = useLibraryStats().data;
  const { items, total, isPending, isError, error, refetch, incomplete, retryNext } = useAllTracks({ sort: SORT_OF[sort.column] ?? 'added', order: sort.direction, q: q || undefined });
  const skeleton = useDelayedFlag(isPending, 150);

  const columns = useMemo<TrackColumn[]>(() => ['index', 'cover', 'title', ...OPTIONAL.filter((o) => optional.includes(o.col)).map((o) => o.col), 'like', 'more'], [optional]);
  const onSortChange = (column: TrackColumn) =>
    setSort((s) => (s.column === column ? { column, direction: s.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: DEFAULT_DIR[column] ?? 'asc' }));

  const columnsMenu = (): MenuItem[] =>
    OPTIONAL.map((o) => ({
      label: o.label,
      checked: optional.includes(o.col),
      onSelect: () => setOptional(optional.includes(o.col) ? optional.filter((c) => c !== o.col) : [...optional, o.col]),
    }));

  const subtitle = stats ? `${tracksLabel(stats.tracks)} · ${formatDurationText(stats.durationMs)}` : undefined;
  let body;
  if (isError) body = <LoadError error={error} onRetry={refetch} />;
  else if (isPending) body = skeleton ? <SkeletonRows rows={12} art /> : null;
  else if (items.length === 0 && !q) body = <LibraryEmpty />;
  else {
    body = (
      <TrackList
        rows={items}
        label="Tous les morceaux"
        columns={columns}
        source={SOURCE}
        scope="songs"
        sort={sort}
        sortable={Object.keys(SORT_OF) as TrackColumn[]}
        onSortChange={onSortChange}
        emptyState={<EmptyState icon={SearchX} title={`Aucun résultat pour ${quote(q)}`} text="Vérifie l'orthographe ou essaie un autre mot." />}
      />
    );
  }

  return (
    <div className="eu-page" data-route="songs">
      <PageHeader
        title="Morceaux"
        subtitle={q && !isPending ? `${tracksLabel(total)} sur ${tracksLabel(stats?.tracks ?? total).replace(/ morceaux?$/, '')}` : subtitle}
        actions={
          <>
            <SearchField value={filter} onChange={setFilter} placeholder="Filtrer les morceaux" shortcutHint="Ctrl F" width={240} inputRef={filterRef} />
            <Button variant="glass" icon={Columns3} aria-haspopup="menu" onClick={(e) => openMenuFromButton(e, columnsMenu(), 'Colonnes')}>
              Colonnes
            </Button>
          </>
        }
      />
      {incomplete && <IncompleteBanner onRetry={retryNext} />}
      {body}
      <SelectionBar scope="songs" source={SOURCE} />
    </div>
  );
}
