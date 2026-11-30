/**
 * Artistes (DESIGN §6.7) : maître-détail façon Apple Music — colonne gauche 280 px (« Filtrer les artistes », liste
 * virtualisée de 52 px, avatar rond 36 = pochette la plus récente) ; ↑/↓ met à jour le détail après 150 ms ; colonne
 * droite = page Artiste. Bascule « Grille » (cercles de 160 px, index A–Z). Mobile : liste A–Z → page Artiste.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { LayoutGrid, Rows3, SearchX, Users } from 'lucide-react';
import type { Artist } from '@eundem/shared';
import { CardGrid, Cover, EmptyState, PageHeader, SearchField, Segmented, SkeletonCards, SkeletonRows } from '../../components';
import { count, quote, sortKey } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useSetting } from '../../lib/storage';
import { useIsMobile } from '../../state/viewport';
import { useAllArtists } from '../../features/library/queries';
import { AlphaIndex, ArtistCard, LibraryEmpty, letterOf, useFilterShortcut } from '../../features/library/ui';
import { artistMenu } from '../../features/library/menus';
import { VirtualList } from '../../features/library/VirtualList';
import { ArtistDetailPane } from './ArtistView';
import { IncompleteBanner, LoadError, scrollGridTo } from './common';
import './library.css';

export function ArtistsView() {
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const [layoutPref, setLayout] = useSetting('library.artistsLayout', 'list');
  const layout = mobile ? 'list' : layoutPref;
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  useFilterShortcut(filterRef);
  const { items, total, isPending, isError, error, refetch, incomplete, retryNext } = useAllArtists({ sort: 'name' });
  const skeleton = useDelayedFlag(isPending, 150);
  const shown = useMemo(() => {
    const sorted = [...items].sort((a, b) => sortKey(a.name).localeCompare(sortKey(b.name), 'fr'));
    const k = sortKey(filter.trim());
    return k ? sorted.filter((a) => sortKey(a.name).includes(k)) : sorted;
  }, [items, filter]);
  const present = useMemo(() => new Set(shown.map((a) => letterOf(a.name))), [shown]);

  // Détail : sélection immédiate au clic, après 150 ms au clavier.
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setSelected(pending), 150);
    return () => clearTimeout(t);
  }, [pending]);
  const current = selected && shown.some((a) => a.id === selected) ? selected : (shown[0]?.id ?? null);

  const field = <SearchField value={filter} onChange={setFilter} placeholder="Filtrer les artistes" shortcutHint={layout === 'grid' ? 'Ctrl F' : null} inputRef={filterRef} width={layout === 'grid' ? 220 : '100%'} />;
  const toggle = !mobile && (
    <Segmented
      label="Affichage"
      iconOnly
      value={layout}
      onChange={setLayout}
      options={[
        { value: 'list', label: 'Liste', icon: Rows3 },
        { value: 'grid', label: 'Grille', icon: LayoutGrid },
      ]}
    />
  );

  let content;
  if (isError) content = <LoadError error={error} onRetry={refetch} />;
  else if (isPending) content = skeleton ? layout === 'grid' ? <SkeletonCards count={12} /> : <SkeletonRows rows={10} art /> : null;
  else if (items.length === 0) content = <LibraryEmpty />;
  else if (layout === 'grid') {
    content =
      shown.length === 0 ? (
        <NoMatch filter={filter} />
      ) : (
        <div className="eu-lib-indexed" ref={gridRef}>
          <CardGrid items={shown} getKey={(a) => a.id} label="Artistes" minWidth={160} textHeight={48} renderCard={(a) => <ArtistCard artist={a} />} />
          <AlphaIndex
            present={present}
            onJump={(l) => {
              const i = shown.findIndex((a) => letterOf(a.name) === l);
              if (i >= 0) scrollGridTo(gridRef.current?.querySelector('.eu-grid'), i, shown.length, shown[i]!.name);
            }}
          />
        </div>
      );
  } else {
    const list = (
      <VirtualList<Artist>
        items={shown}
        getKey={(a) => a.id}
        getText={(a) => a.name}
        rowHeight={52}
        label="Artistes"
        ownScroll={!mobile}
        selectedKey={mobile ? null : current}
        onActivate={(a) => (mobile ? navigate(`/artist/${a.id}`) : (setPending(null), setSelected(a.id)))}
        onFocusChange={(a) => !mobile && setPending(a.id)}
        menu={artistMenu}
        menuLabel={(a) => a.name}
        renderRow={(a, i) => {
          const letter = letterOf(a.name);
          const head = mobile && (i === 0 || letterOf(shown[i - 1]!.name) !== letter);
          return (
            <div className="eu-artists__row" data-head={head || undefined}>
              {head && <span className="eu-artists__letter" aria-hidden="true">{letter}</span>}
              <span className="eu-artists__avatar">
                <Cover coverId={a.coverId} colors={a.colors} size={36} radius="round" />
              </span>
              <span className="eu-artists__name">{a.name}</span>
            </div>
          );
        }}
      />
    );
    content = mobile ? (
      shown.length === 0 ? <NoMatch filter={filter} /> : list
    ) : (
      <div className="eu-artists">
        <aside className="eu-artists__master" aria-label="Liste des artistes">
          {field}
          {shown.length === 0 ? <NoMatch filter={filter} /> : list}
        </aside>
        <div className="eu-artists__detail">{current ? <ArtistDetailPane key={current} id={current} embedded /> : <EmptyState icon={Users} title="Choisis un artiste" />}</div>
      </div>
    );
  }

  return (
    <div className="eu-page" data-route="artists" data-layout={layout}>
      <PageHeader
        title="Artistes"
        subtitle={total > 0 ? count(total, 'artiste', 'artistes') : undefined}
        actions={
          <>
            {(layout === 'grid' || mobile) && field}
            {toggle}
          </>
        }
      />
      {incomplete && <IncompleteBanner onRetry={retryNext} />}
      {content}
    </div>
  );
}

function NoMatch({ filter }: { filter: string }) {
  return <EmptyState icon={SearchX} title={`Aucun résultat pour ${quote(filter.trim())}`} text="Vérifie l'orthographe ou essaie un autre mot." />;
}
