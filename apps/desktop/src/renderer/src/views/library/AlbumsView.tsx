/**
 * Albums (DESIGN §6.5) : « Albums » + compteur ; tri Ajout récent · Titre · Artiste · Année ; bascule grille / liste ;
 * « Filtrer » 200 px (Ctrl+F) ; grille virtualisée par rangées + index A–Z collant ; liste de lignes 56 px ;
 * saisie au clavier = saut au titre.
 */
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { Ellipsis, LayoutGrid, List, SearchX } from 'lucide-react';
import type { Album } from '@eundem/shared';
import { CardGrid, EmptyState, IconButton, PageHeader, SearchField, Segmented, Select, SkeletonCards, SkeletonRows, openMenuFromButton } from '../../components';
import { count, quote, sortKey, tracksLabel } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useSetting } from '../../lib/storage';
import { useIsMobile } from '../../state/viewport';
import { RowCover } from '../../features/library/dialogs';
import { albumMenu } from '../../features/library/menus';
import { useAllAlbums } from '../../features/library/queries';
import { AlbumCard, AlphaIndex, LibraryEmpty, letterOf, useFilterShortcut } from '../../features/library/ui';
import { VirtualList } from '../../features/library/VirtualList';
import { IncompleteBanner, LoadError, scrollGridTo } from './common';
import './library.css';

type AlbumSort = 'added' | 'title' | 'artist' | 'year';
const ORDER: Record<AlbumSort, 'asc' | 'desc'> = { added: 'desc', title: 'asc', artist: 'asc', year: 'desc' };

export function AlbumsView() {
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const [sort, setSort] = useSetting('library.albumsSort', 'added');
  const [layoutPref, setLayout] = useSetting('library.albumsLayout', 'grid');
  const layout = mobile ? 'grid' : layoutPref;
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ text: '', at: 0 });
  useFilterShortcut(filterRef);
  const { items, total, isPending, isError, error, refetch, incomplete, retryNext } = useAllAlbums({ sort, order: ORDER[sort] });
  const skeleton = useDelayedFlag(isPending, 150);

  const shown = useMemo(() => {
    const k = sortKey(filter.trim());
    return k ? items.filter((a) => sortKey(`${a.title} ${a.artist}`).includes(k)) : items;
  }, [items, filter]);
  const letterKey = sort === 'artist' ? (a: Album) => a.artist : (a: Album) => a.title;
  const indexable = sort === 'title' || sort === 'artist';
  const present = useMemo(() => new Set(indexable ? shown.map((a) => letterOf(letterKey(a))) : []), [shown, indexable, sort]); // eslint-disable-line react-hooks/exhaustive-deps

  const jumpTo = (i: number) => {
    const a = shown[i];
    if (!a) return;
    if (layout === 'grid') scrollGridTo(gridRef.current?.querySelector('.eu-grid'), i, shown.length, a.title);
  };
  const jumpLetter = (l: string) => jumpTo(shown.findIndex((a) => letterOf(letterKey(a)) === l));

  // Saisie au clavier dans la grille : saut au titre (500 ms).
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.key === ' ') return;
    if ((e.target as HTMLElement).closest('input, textarea')) return;
    const now = Date.now();
    const ta = typeahead.current;
    ta.text = now - ta.at > 500 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase();
    ta.at = now;
    const i = shown.findIndex((a) => sortKey(a.title).startsWith(ta.text));
    if (i >= 0) {
      e.preventDefault();
      jumpTo(i);
    }
  };

  const header = (
    <PageHeader
      title="Albums"
      subtitle={total > 0 ? count(total, 'album', 'albums') : undefined}
      actions={
        <>
          <Select<AlbumSort>
            label="Trier"
            value={sort}
            onChange={setSort}
            size="md"
            options={[
              { value: 'added', label: 'Ajout récent' },
              { value: 'title', label: 'Titre' },
              { value: 'artist', label: 'Artiste' },
              { value: 'year', label: 'Année' },
            ]}
          />
          {!mobile && (
            <Segmented
              label="Affichage"
              iconOnly
              value={layout}
              onChange={setLayout}
              options={[
                { value: 'grid', label: 'Grille', icon: LayoutGrid },
                { value: 'list', label: 'Liste', icon: List },
              ]}
            />
          )}
          {!mobile && <SearchField value={filter} onChange={setFilter} placeholder="Filtrer" label="Filtrer les albums" shortcutHint="Ctrl F" width={200} inputRef={filterRef} />}
        </>
      }
    />
  );

  let body;
  if (isError) body = <LoadError error={error} onRetry={refetch} />;
  else if (isPending) body = skeleton ? layout === 'grid' ? <SkeletonCards count={12} /> : <SkeletonRows rows={10} art /> : null;
  else if (items.length === 0) body = <LibraryEmpty />;
  else if (shown.length === 0) body = <EmptyState icon={SearchX} title={`Aucun résultat pour ${quote(filter.trim())}`} text="Vérifie l'orthographe ou essaie un autre mot." />;
  else if (layout === 'grid') {
    body = (
      <div className="eu-lib-indexed" ref={gridRef} onKeyDown={onGridKey}>
        <CardGrid items={shown} getKey={(a) => a.id} label="Albums" renderCard={(a) => <AlbumCard album={a} />} />
        {indexable && !mobile && <AlphaIndex present={present} onJump={jumpLetter} />}
      </div>
    );
  } else {
    body = (
      <div className="eu-lib-list" data-kind="albums">
        <div className="eu-lib-list__header" aria-hidden="true">
          <span />
          <span>Titre</span>
          <span>Artiste</span>
          <span>Année</span>
          <span>Morceaux</span>
          <span />
        </div>
        <VirtualList
          items={shown}
          getKey={(a) => a.id}
          getText={(a) => a.title}
          rowHeight={56}
          label="Albums"
          onActivate={(a) => navigate(`/album/${a.id}`)}
          menu={albumMenu}
          menuLabel={(a) => a.title}
          renderRow={(a) => (
            <div className="eu-lib-list__row">
              <RowCover coverId={a.coverId} colors={a.colors} />
              <span className="eu-lib-list__title">{a.title}</span>
              <span className="eu-lib-list__cell">{a.artist}</span>
              <span className="eu-lib-list__cell eu-lib-list__num">{a.year ?? ''}</span>
              <span className="eu-lib-list__cell eu-lib-list__num">{tracksLabel(a.trackCount)}</span>
              <IconButton
                icon={Ellipsis}
                size={28}
                label={`Plus d'options pour ${quote(a.title)}`}
                tabIndex={-1}
                aria-haspopup="menu"
                onClick={(e) => {
                  e.stopPropagation();
                  openMenuFromButton(e, albumMenu(a), a.title);
                }}
              />
            </div>
          )}
        />
      </div>
    );
  }

  return (
    <div className="eu-page" data-route="albums">
      {header}
      {incomplete && <IncompleteBanner onRetry={retryNext} />}
      {body}
    </div>
  );
}
