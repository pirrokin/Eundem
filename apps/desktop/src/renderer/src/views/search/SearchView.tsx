/**
 * Recherche (DESIGN §6.4) : champ 44 px (focus auto, Ctrl+K), requête FTS serveur avec anti-rebond de 150 ms.
 * Avant saisie : « Recherches récentes » (chips ✕, 10 max) et « Parcourir par genre » (→ /library/genres).
 * Résultats : chips Tout · Morceaux · Albums · Artistes · Playlists ; « Meilleur résultat » + 4 morceaux ; étagères.
 * En Salon, chaque ligne garde un bouton + « Ajouter au Salon » visible. ↓ du champ vers les résultats, Échap revient.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { Clock, ListPlus, Play, SearchX } from 'lucide-react';
import type { Album, Artist, Playlist, QueueContext, SearchResults, Track } from '@eundem/shared';
import { Button, CardGrid, Chip, Cover, CoverMosaic, EmptyState, SearchField, SectionHeader, SkeletonRows, TrackList } from '../../components';
import { quote, sortKey } from '../../lib/format';
import { useDebounced, useDelayedFlag } from '../../lib/hooks';
import { useGenres, useSearchQuery } from '../../lib/queries';
import { useSetting } from '../../lib/storage';
import { usePlayer } from '../../state/player';
import { useSalonCan } from '../../state/salon';
import { useSpeaker } from '../../state/speaker';
import { useIsMobile } from '../../state/viewport';
import {
  AlbumCard,
  ArtistCard,
  PlaylistCard,
  SPEAKER_REASON,
  SelectionBar,
  Shelf,
  ShelfItem,
  loadAlbumTracks,
  loadArtistTracks,
  loadPlaylistTracks,
  playCollection,
} from '../../features/library/ui';
import { GenreTiles, GenreTilesSkeleton } from '../library/GenresView';
import './search.css';

type Filter = 'all' | 'tracks' | 'albums' | 'artists' | 'playlists';
type Best = { kind: 'artist'; item: Artist } | { kind: 'album'; item: Album } | { kind: 'track'; item: Track } | { kind: 'playlist'; item: Playlist };

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'Tout' },
  { value: 'tracks', label: 'Morceaux' },
  { value: 'albums', label: 'Albums' },
  { value: 'artists', label: 'Artistes' },
  { value: 'playlists', label: 'Playlists' },
];

/** Dernière saisie, gardée le temps de la session (retour arrière depuis un résultat). */
let lastQuery = '';

export function SearchView() {
  const mobile = useIsMobile();
  const [value, setValue] = useState(lastQuery);
  const [filter, setFilter] = useState<Filter>('all');
  const [recent, setRecent] = useSetting('search.recent', []);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const q = useDebounced(value.trim(), 150);
  const { data, isFetching, isError } = useSearchQuery(q);
  const results = q && data?.query === q ? data : q ? data : undefined;
  const waiting = useDelayedFlag(!!q && !results && isFetching, 150);

  useEffect(() => {
    lastQuery = value;
  }, [value]);
  useEffect(() => {
    if (!value) setFilter('all');
  }, [value]);

  const remember = (term = value.trim()) => {
    if (!term) return;
    const next = [term, ...recent.filter((r) => sortKey(r) !== sortKey(term))].slice(0, 10);
    if (next.join('\n') !== recent.join('\n')) setRecent(next);
  };

  const focusResults = () => {
    const el = resultsRef.current?.querySelector<HTMLElement>('.eu-search__best-link, .eu-track-row[tabindex="0"], .eu-card, button, a[href]');
    el?.focus();
  };
  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && q) {
      e.preventDefault();
      focusResults();
    }
  };
  const onResultsKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      inputRef.current?.focus();
    }
  };

  const total = results ? results.tracks.length + results.albums.length + results.artists.length + results.playlists.length : 0;

  return (
    <div className="eu-page eu-search" data-route="search">
      <div className="eu-search__bar">
        <SearchField
          value={value}
          onChange={setValue}
          size="lg"
          placeholder="Artistes, albums, morceaux…"
          label="Rechercher"
          autoFocus={!mobile}
          inputRef={inputRef}
          onKeyDown={onFieldKey}
          onSubmit={() => {
            remember();
            focusResults();
          }}
        />
      </div>
      {!q ? (
        <Browse recent={recent} onPick={(t) => (setValue(t), inputRef.current?.focus())} onRemove={(t) => setRecent(recent.filter((r) => r !== t))} onClear={() => setRecent([])} />
      ) : isError && !results ? (
        <EmptyState icon={SearchX} title="Recherche impossible" text="Le serveur ne répond pas. Réessaie dans un instant." />
      ) : !results ? (
        waiting && <SkeletonRows rows={8} art />
      ) : total === 0 ? (
        <EmptyState icon={SearchX} title={`Aucun résultat pour ${quote(q)}`} text="Vérifie l'orthographe ou essaie un autre mot." />
      ) : (
        <div ref={resultsRef} className="eu-search__results" onKeyDown={onResultsKey} onClickCapture={() => remember(q)} aria-busy={isFetching || undefined}>
          <div className="eu-search__chips" role="group" aria-label="Type de résultat">
            {FILTERS.map((f) => {
              const n = f.value === 'all' ? total : results[f.value].length;
              return (
                <Chip key={f.value} pressed={filter === f.value} onClick={() => setFilter(f.value)} disabled={n === 0 && f.value !== 'all'}>
                  {f.label}
                </Chip>
              );
            })}
          </div>
          <Results results={results} q={q} filter={filter} />
        </div>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------- Avant saisie */

function Browse({ recent, onPick, onRemove, onClear }: { recent: string[]; onPick: (t: string) => void; onRemove: (t: string) => void; onClear: () => void }) {
  const navigate = useNavigate();
  const { data: genres, isPending } = useGenres();
  const skeleton = useDelayedFlag(isPending, 150);
  return (
    <>
      {recent.length > 0 && (
        <section className="eu-search__section" aria-label="Recherches récentes">
          <SectionHeader title="Recherches récentes" action={{ label: 'Effacer', onClick: onClear }} />
          <div className="eu-search__recent">
            {recent.map((t) => (
              <Chip key={t} icon={Clock} onClick={() => onPick(t)} onRemove={() => onRemove(t)} removeLabel={`Retirer ${quote(t)} des recherches récentes`}>
                {t}
              </Chip>
            ))}
          </div>
        </section>
      )}
      <section className="eu-search__section" aria-label="Parcourir par genre">
        <SectionHeader title="Parcourir par genre" action={genres && genres.length > 8 ? { label: 'Tout afficher', onClick: () => navigate('/library/genres') } : undefined} />
        {isPending ? skeleton && <GenreTilesSkeleton n={8} /> : genres && genres.length > 0 ? <GenreTiles genres={genres} limit={8} /> : <p className="eu-search__muted">Aucun genre pour l'instant.</p>}
        {genres && genres.length > 0 && genres.length <= 8 && (
          <p className="eu-search__more">
            <Link to="/library/genres">Voir tous les genres</Link>
          </p>
        )}
      </section>
    </>
  );
}

/* ---------------------------------------------------------------------- Résultats */

function Results({ results, q, filter }: { results: SearchResults; q: string; filter: Filter }) {
  const source = useMemo<QueueContext>(() => ({ type: 'search', name: q }), [q]);
  const best = useMemo(() => bestOf(results, q), [results, q]);
  const columns = ['index', 'cover', 'title', 'album', 'like', 'duration', 'more'] as const;

  if (filter === 'tracks') {
    return (
      <>
        <TrackList rows={results.tracks} label={`Morceaux pour ${q}`} columns={[...columns]} source={source} scope="search" />
        <SelectionBar scope="search" source={source} />
      </>
    );
  }
  if (filter === 'albums') return <CardGrid items={results.albums} getKey={(a) => a.id} label={`Albums pour ${q}`} renderCard={(a) => <AlbumCard album={a} />} />;
  if (filter === 'artists') return <CardGrid items={results.artists} getKey={(a) => a.id} label={`Artistes pour ${q}`} renderCard={(a) => <ArtistCard artist={a} />} />;
  if (filter === 'playlists') return <CardGrid items={results.playlists} getKey={(p) => p.id} label={`Playlists pour ${q}`} renderCard={(p) => <PlaylistCard playlist={p} />} />;

  const topTracks = results.tracks.slice(0, 4);
  return (
    <>
      <div className="eu-search__top">
        {best && (
          <section className="eu-search__best" aria-label="Meilleur résultat">
            <SectionHeader title="Meilleur résultat" />
            <BestCard best={best} q={q} source={source} tracks={results.tracks} />
          </section>
        )}
        {topTracks.length > 0 && (
          <section className="eu-search__tracks" aria-label="Morceaux">
            <SectionHeader title="Morceaux" />
            <TrackList rows={topTracks} label={`Morceaux pour ${q}`} columns={['index', 'cover', 'title', 'duration', 'more']} header={false} source={source} scope="search-top" draggableRows />
          </section>
        )}
      </div>
      {results.artists.length > 0 && (
        <Shelf title="Artistes" label={`Artistes pour ${q}`}>
          {results.artists.map((a) => (
            <ShelfItem key={a.id}>
              <ArtistCard artist={a} />
            </ShelfItem>
          ))}
        </Shelf>
      )}
      {results.albums.length > 0 && (
        <Shelf title="Albums" label={`Albums pour ${q}`}>
          {results.albums.map((a) => (
            <ShelfItem key={a.id}>
              <AlbumCard album={a} />
            </ShelfItem>
          ))}
        </Shelf>
      )}
      {results.playlists.length > 0 && (
        <Shelf title="Playlists" label={`Playlists pour ${q}`}>
          {results.playlists.map((p) => (
            <ShelfItem key={p.id}>
              <PlaylistCard playlist={p} />
            </ShelfItem>
          ))}
        </Shelf>
      )}
      {results.tracks.length > 4 && (
        <section className="eu-search__section" aria-label="Tous les morceaux">
          <SectionHeader title="Tous les morceaux" />
          <TrackList rows={results.tracks} label={`Tous les morceaux pour ${q}`} columns={[...columns]} source={source} scope="search" />
        </section>
      )}
      <SelectionBar scope="search" source={source} />
      <SelectionBar scope="search-top" source={source} />
    </>
  );
}

function bestOf(r: SearchResults, q: string): Best | null {
  const k = sortKey(q);
  const starts = (s: string) => sortKey(s).startsWith(k);
  const exact = (s: string) => sortKey(s) === k;
  const artist = r.artists.find((a) => exact(a.name)) ?? null;
  if (artist) return { kind: 'artist', item: artist };
  const album = r.albums.find((a) => exact(a.title)) ?? null;
  if (album) return { kind: 'album', item: album };
  const track = r.tracks.find((t) => exact(t.title)) ?? null;
  if (track) return { kind: 'track', item: track };
  const a2 = r.artists.find((a) => starts(a.name));
  if (a2) return { kind: 'artist', item: a2 };
  const al2 = r.albums.find((a) => starts(a.title));
  if (al2) return { kind: 'album', item: al2 };
  if (r.tracks[0]) return { kind: 'track', item: r.tracks[0] };
  if (r.artists[0]) return { kind: 'artist', item: r.artists[0] };
  if (r.albums[0]) return { kind: 'album', item: r.albums[0] };
  if (r.playlists[0]) return { kind: 'playlist', item: r.playlists[0] };
  return null;
}

/** Terme trouvé en 600. */
function Highlight({ text, q }: { text: string; q: string }): ReactNode {
  const i = sortKey(text).indexOf(sortKey(q));
  if (!q || i < 0 || sortKey(text).length !== text.length) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark className="eu-search__hit">{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

function BestCard({ best, q, source, tracks }: { best: Best; q: string; source: QueueContext; tracks: Track[] }) {
  const salon = usePlayer((s) => s.context === 'salon');
  const speaker = useSpeaker((s) => s.enabled);
  const enqueue = useSalonCan('enqueue');
  let name: string, type: string, to: string, cover: ReactNode, play: () => void;
  switch (best.kind) {
    case 'artist':
      name = best.item.name;
      type = 'Artiste';
      to = `/artist/${best.item.id}`;
      cover = <Cover coverId={best.item.coverId} colors={best.item.colors} size={96} radius="round" />;
      play = playCollection(loadArtistTracks(best.item.id), { type: 'artist', id: best.item.id, name });
      break;
    case 'album':
      name = best.item.title;
      type = `Album · ${best.item.artist}`;
      to = `/album/${best.item.id}`;
      cover = <Cover coverId={best.item.coverId} colors={best.item.colors} size={96} radius="sm" />;
      play = playCollection(loadAlbumTracks(best.item.id), { type: 'album', id: best.item.id, name });
      break;
    case 'playlist':
      name = best.item.name;
      type = best.item.owner ? `Playlist · ${best.item.owner.name}` : 'Playlist';
      to = `/playlist/${best.item.id}`;
      cover = <CoverMosaic coverIds={best.item.coverIds} size={96} radius="sm" />;
      play = playCollection(loadPlaylistTracks(best.item.id), { type: 'playlist', id: best.item.id, name });
      break;
    default: {
      const t = best.item;
      name = t.title;
      type = `Morceau · ${t.artist}`;
      to = `/album/${t.albumId}`;
      cover = <Cover coverId={t.coverId} colors={t.colors} size={96} radius="sm" />;
      play = () => {
        const i = tracks.findIndex((x) => x.id === t.id);
        usePlayer.getState().activateTrack(tracks, Math.max(0, i), { source });
      };
    }
  }
  const off = salon ? !enqueue.ok : speaker;
  return (
    // Le nom est le vrai lien (zone cliquable étendue à la carte par ::after) ; le bouton Lire reste frère, hors du lien.
    <div className="eu-search__best-card" data-kind={best.kind}>
      <div className="eu-search__best-cover">{cover}</div>
      <div className="eu-search__best-name">
        <Link
          to={to}
          className="eu-search__best-link"
          aria-label={`${name}, ${type}`}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !(best.kind === 'track' || e.ctrlKey || e.shiftKey)) return;
            e.preventDefault();
            play();
          }}
        >
          <Highlight text={name} q={q} />
        </Link>
      </div>
      <div className="eu-search__best-type">{type}</div>
      <div className="eu-search__best-action">
        {salon ? (
          <Button variant="salon" icon={ListPlus} onClick={play} disabled={off} disabledReason={enqueue.reason} aria-label={`Ajouter ${quote(name)} au Salon`}>
            Ajouter au Salon
          </Button>
        ) : (
          <Button variant="primary" icon={Play} onClick={play} disabled={off} disabledReason={SPEAKER_REASON} aria-label={`Lire ${quote(name)}`}>
            Lire
          </Button>
        )}
      </div>
    </div>
  );
}

