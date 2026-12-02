/**
 * Liste de morceaux virtualisée `.eu-track-list` (role="grid") — DESIGN §5.7, §8.3, §12.3 :
 * colonnes configurables, en-tête collant triable (aria-sort), intercalaires « DISQUE 2 », multi-sélection Ctrl/Maj,
 * navigation clavier (roving tabindex, ↑/↓, Début/Fin, PgPréc/PgSuiv, saisie rapide, Maj+↑/↓, Ctrl+A, Échap, Suppr),
 * Entrée = geste par défaut du contexte (Maj+Entrée ensuite, Alt+Entrée en dernier, Ctrl+Entrée maintenant,
 * Ctrl+Maj+Entrée au Salon), états data-playing / data-in-salon / data-unavailable / aria-selected / data-dragging,
 * glisser vers les playlists et le Salon, menu contextuel (prop `menu`, sinon menu par défaut enregistré).
 * Le défilement est celui de la vue (`.eu-main`, ScrollElementContext) : la liste s'insère sous un héros.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Clock, Ellipsis, FileX2, Heart, ListChecks, ListPlus, Play } from 'lucide-react';
import type { ProfileRef, QueueContext, QueueEntry, Track } from '@eundem/shared';
import { endTrackDrag, startTrackDrag } from '../lib/dnd';
import { cx } from '../lib/dom';
import { formatDateSmart, formatDuration, formatNumber, quote, sortKey } from '../lib/format';
import { useCssVarPx, useScrollElement } from '../lib/hooks';
import { defaultTrackMenu } from '../lib/menus-registry';
import { rectOf, type MenuItem } from '../lib/ui-types';
import { toggleFavorite } from '../state/library';
import { usePlayer, usePlayingTrackId } from '../state/player';
import { useProfiles } from '../state/profiles';
import { useSalonTrackIndex } from '../state/salon';
import { openMenu, useUi } from '../state/ui';
import { useViewport } from '../state/viewport';
import { Avatar } from './Avatar';
import { Cover } from './Cover';
import { Equalizer } from './Feedback';

export type TrackColumn =
  | 'index'
  | 'cover'
  | 'title'
  | 'artist'
  | 'album'
  | 'genre'
  | 'year'
  | 'plays'
  | 'addedBy'
  | 'addedAt'
  | 'like'
  | 'duration'
  | 'more';

export interface TrackRow {
  /** Clé unique de la ligne (entryId pour une playlist, id du morceau sinon). */
  key: string;
  track: Track;
  addedBy?: ProfileRef | null;
  addedAt?: number;
  /** Numéro affiché (n° de piste…) ; défaut : position + 1. */
  number?: number | null;
  /** Intercalaire affiché avant la ligne (« DISQUE 2 »). */
  divider?: string;
}

export type TrackSortState = { column: TrackColumn; direction: 'asc' | 'desc' } | null;

export interface TrackListProps {
  rows: ReadonlyArray<TrackRow> | ReadonlyArray<Track>;
  /** Nom accessible de la grille (« Morceaux de l'album Gestalt »). */
  label: string;
  columns?: TrackColumn[];
  /** Source des lectures (album, playlist…). */
  source?: QueueContext | null;
  /** Portée de la sélection publiée dans le store ui (barre de sélection). */
  scope?: string;
  header?: boolean;
  sort?: TrackSortState;
  sortable?: TrackColumn[];
  onSortChange?: (column: TrackColumn) => void;
  /** Remplace le geste par défaut (Entrée, double-clic). */
  onActivate?: (rows: TrackRow[], index: number) => void;
  /** Menu contextuel des morceaux (sélection ou ligne). */
  menu?: (tracks: Track[], rows: TrackRow[]) => MenuItem[];
  /** Suppr (retirer d'une playlist, de la file). */
  onRemove?: (rows: TrackRow[]) => void;
  /** Alt+↑ / Alt+↓. */
  onMove?: (row: TrackRow, delta: -1 | 1) => void;
  draggableRows?: boolean;
  emptyState?: ReactNode;
  /** Attributs supplémentaires d'une ligne (data-mine…). */
  rowAttributes?: (row: TrackRow) => Record<string, string | boolean | undefined>;
  className?: string;
}

const COLUMN_WIDTH: Record<TrackColumn, string> = {
  index: '40px',
  cover: 'var(--eu-thumb)',
  title: 'minmax(0, 4fr)',
  artist: 'minmax(0, 3fr)',
  album: 'minmax(0, 3fr)',
  genre: 'minmax(0, 2fr)',
  year: '64px',
  plays: '72px',
  addedBy: '28px',
  addedAt: '112px',
  like: '32px',
  duration: '56px',
  more: '32px',
};

const COLUMN_LABEL: Record<TrackColumn, string> = {
  index: '#',
  cover: '',
  title: 'Titre',
  artist: 'Artiste',
  album: 'Album',
  genre: 'Genre',
  year: 'Année',
  plays: 'Écoutes',
  addedBy: '',
  addedAt: 'Ajouté le',
  like: '',
  duration: 'Durée',
  more: '',
};

const DEFAULT_COLUMNS: TrackColumn[] = ['index', 'title', 'artist', 'album', 'like', 'duration', 'more'];

type Item = { type: 'divider'; label: string; key: string } | { type: 'row'; row: number; key: string };

function toRows(rows: TrackListProps['rows']): TrackRow[] {
  if (rows.length === 0) return [];
  const first = rows[0]!;
  if ('track' in first) return rows as TrackRow[];
  return (rows as ReadonlyArray<Track>).map((t) => ({ key: t.id, track: t }));
}

/* ----------------------------------------------------------------------------- Ligne */

interface RowCallbacks {
  click(i: number, e: MouseEvent): void;
  doubleClick(i: number): void;
  contextMenu(i: number, e: MouseEvent): void;
  play(i: number): void;
  like(i: number): void;
  more(i: number, e: MouseEvent<HTMLButtonElement>): void;
  dragStart(i: number, e: DragEvent): void;
  dragEnd(): void;
  focus(i: number): void;
}

interface RowViewProps {
  row: TrackRow;
  index: number;
  columns: TrackColumn[];
  twoLine: boolean;
  selected: boolean;
  focused: boolean;
  playing: 'true' | 'paused' | undefined;
  inSalon: QueueEntry | undefined;
  unavailable: boolean;
  salon: boolean;
  dragging: boolean;
  draggable: boolean;
  me: string | null;
  /** Position (px, déjà décalée de la marge de défilement) et hauteur de la ligne virtuelle. */
  top: number;
  height: number;
  ariaRowIndex: number;
  extra?: Record<string, string | boolean | undefined>;
  cb: RowCallbacks;
}

type RowAttributes = Record<string, string | boolean | undefined> | undefined;

function sameAttributes(a: RowAttributes, b: RowAttributes): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => a[k] === b[k]);
}

/** Les attributs supplémentaires (`rowAttributes`) sont recréés à chaque rendu : comparés par contenu. */
function sameRowProps(a: RowViewProps, b: RowViewProps): boolean {
  for (const k of Object.keys(a) as Array<keyof RowViewProps>) {
    if (k === 'extra') continue;
    if (a[k] !== b[k]) return false;
  }
  return sameAttributes(a.extra, b.extra);
}

const RowView = memo(function RowView({
  row,
  index,
  columns,
  twoLine,
  selected,
  focused,
  playing,
  inSalon,
  unavailable,
  salon,
  dragging,
  draggable,
  me,
  top,
  height,
  ariaRowIndex,
  extra,
  cb,
}: RowViewProps) {
  const t = row.track;
  const addedByName = inSalon ? (inSalon.origin === 'autoplay' ? 'la lecture auto' : inSalon.addedBy?.id === me ? 'toi' : (inSalon.addedBy?.name ?? "quelqu'un")) : null;
  const cell = (c: TrackColumn): ReactNode => {
    switch (c) {
      case 'index':
        return (
          <div key={c} className="eu-track-row__index" role="gridcell">
            {playing ? <Equalizer playing={playing === 'true'} tone={salon ? 'salon' : undefined} /> : <span className="eu-track-row__number">{row.number ?? index + 1}</span>}
            <button
              type="button"
              className="eu-track-row__play"
              tabIndex={-1}
              aria-label={salon ? `Ajouter ${quote(t.title)} au Salon` : `Lire ${quote(t.title)}`}
              data-tooltip={salon ? 'Ajouter au Salon' : 'Lire'}
              onClick={(e) => {
                e.stopPropagation();
                cb.play(index);
              }}
            >
              {salon ? <ListPlus size={16} strokeWidth={2} aria-hidden="true" /> : <Play size={14} fill="currentColor" strokeWidth={0} aria-hidden="true" />}
            </button>
          </div>
        );
      case 'cover':
        return (
          <div key={c} className="eu-track-row__cover" role="gridcell">
            <Cover coverId={t.coverId} colors={t.colors} size={40} radius="xs" />
          </div>
        );
      case 'title':
        return (
          <div key={c} className="eu-track-row__title" role="gridcell">
            <span className="eu-track-row__title-text">
              <span className="eu-track-row__name">{t.title}</span>
              {inSalon && (
                <ListChecks
                  className="eu-track-row__in-salon"
                  size={14}
                  strokeWidth={2}
                  aria-label={`Déjà dans la file du Salon · ajouté par ${addedByName}`}
                  data-tooltip={`Déjà dans la file du Salon · ajouté par ${addedByName}`}
                />
              )}
              {unavailable && (
                <FileX2 className="eu-track-row__unavailable" size={14} strokeWidth={2} aria-label="Fichier introuvable sur le serveur" data-tooltip="Fichier introuvable sur le serveur" />
              )}
            </span>
            {twoLine && <span className="eu-track-row__subtitle">{t.artist}</span>}
          </div>
        );
      case 'artist':
        return (
          <div key={c} className="eu-track-row__artist" role="gridcell">
            {t.artist}
          </div>
        );
      case 'album':
        return (
          <div key={c} className="eu-track-row__album" role="gridcell">
            {t.album}
          </div>
        );
      case 'genre':
        return (
          <div key={c} className="eu-track-row__genre" role="gridcell">
            {t.genre ?? ''}
          </div>
        );
      case 'year':
        return (
          <div key={c} className="eu-track-row__year" role="gridcell">
            {t.year ?? ''}
          </div>
        );
      case 'plays':
        return (
          <div key={c} className="eu-track-row__plays" role="gridcell">
            {t.playCount > 0 ? formatNumber(t.playCount) : ''}
          </div>
        );
      case 'addedBy':
        return (
          <div key={c} className="eu-track-row__added-by" role="gridcell">
            {row.addedBy && <Avatar profile={row.addedBy} size={24} title={`Ajouté par ${row.addedBy.name}`} />}
          </div>
        );
      case 'addedAt':
        return (
          <div key={c} className="eu-track-row__date" role="gridcell">
            {formatDateSmart(row.addedAt ?? t.addedAt)}
          </div>
        );
      case 'like':
        return (
          <div key={c} className="eu-track-row__like" role="gridcell">
            <button
              type="button"
              tabIndex={-1}
              aria-pressed={t.favorite}
              aria-label={t.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
              data-tooltip={t.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
              data-shortcut="Ctrl+D"
              onClick={(e) => {
                e.stopPropagation();
                cb.like(index);
              }}
            >
              <Heart size={16} strokeWidth={1.75} fill={t.favorite ? 'currentColor' : 'none'} aria-hidden="true" />
            </button>
          </div>
        );
      case 'duration':
        return (
          <div key={c} className="eu-track-row__duration" role="gridcell">
            {formatDuration(t.durationMs)}
          </div>
        );
      case 'more':
        return (
          <div key={c} className="eu-track-row__more" role="gridcell">
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Plus d'options pour ${quote(t.title)}`}
              aria-haspopup="menu"
              data-tooltip="Plus d'options"
              onClick={(e) => {
                e.stopPropagation();
                cb.more(index, e);
              }}
            >
              <Ellipsis size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        );
    }
  };
  return (
    <div
      className="eu-track-row"
      role="row"
      aria-rowindex={ariaRowIndex}
      aria-selected={selected}
      tabIndex={focused ? 0 : -1}
      data-row-index={index}
      data-playing={playing}
      data-in-salon={inSalon ? true : undefined}
      data-unavailable={unavailable || undefined}
      data-dragging={dragging || undefined}
      data-two-line={twoLine || undefined}
      draggable={draggable}
      style={{ transform: `translateY(${top}px)`, height }}
      {...extra}
      onClick={(e) => cb.click(index, e)}
      onDoubleClick={() => cb.doubleClick(index)}
      onContextMenu={(e) => cb.contextMenu(index, e)}
      onFocus={() => cb.focus(index)}
      onDragStart={(e) => cb.dragStart(index, e)}
      onDragEnd={cb.dragEnd}
    >
      {columns.map(cell)}
    </div>
  );
}, sameRowProps);

/* ------------------------------------------------------------------------------ Liste */

export function TrackList({
  rows: rowsProp,
  label,
  columns: columnsProp = DEFAULT_COLUMNS,
  source = null,
  scope,
  header = true,
  sort = null,
  sortable = [],
  onSortChange,
  onActivate,
  menu,
  onRemove,
  onMove,
  draggableRows = true,
  emptyState,
  rowAttributes,
  className,
}: TrackListProps) {
  const rows = useMemo(() => toRows(rowsProp), [rowsProp]);
  const scrollEl = useScrollElement();
  const bodyRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const viewport = useViewport((s) => s.viewport);
  const narrow = useViewport((s) => s.railForced);
  const salon = usePlayer((s) => s.context === 'salon');
  const unavailableMap = usePlayer((s) => s.unavailable);
  const playingInfo = usePlayingTrackId();
  const salonIndex = useSalonTrackIndex();
  const me = useProfiles((s) => s.currentId);

  // Colonnes effectives selon la largeur (album masqué < 1100 px, mobile : vignette + titre + ⋯).
  const columns = useMemo<TrackColumn[]>(() => {
    if (viewport === 'mobile') return columnsProp.filter((c) => c === 'cover' || c === 'title' || c === 'more' || (c === 'index' && !columnsProp.includes('cover')));
    return narrow ? columnsProp.filter((c) => c !== 'album' && c !== 'genre' && c !== 'plays') : columnsProp;
  }, [columnsProp, narrow, viewport]);
  const twoLine = columns.includes('cover') && !columns.includes('artist');
  const template = columns.map((c) => COLUMN_WIDTH[c]).join(' ');
  const rowH = useCssVarPx(columns.includes('cover') ? '--eu-row-h-art' : '--eu-row-h', columns.includes('cover') ? 56 : 44);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    rows.forEach((r, i) => {
      if (r.divider) out.push({ type: 'divider', label: r.divider, key: `d:${r.key}` });
      out.push({ type: 'row', row: i, key: r.key });
    });
    return out;
  }, [rows]);
  const itemOfRow = useMemo(() => {
    const m = new Map<number, number>();
    items.forEach((it, idx) => {
      if (it.type === 'row') m.set(it.row, idx);
    });
    return m;
  }, [items]);

  /* --------------------------------------------------------------- Virtualisation */
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !scrollEl) return;
    const measure = () => {
      const m = body.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
      setScrollMargin((prev) => (Math.abs(prev - m) < 0.5 ? prev : m));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scrollEl);
    if (scrollEl.firstElementChild) ro.observe(scrollEl.firstElementChild);
    return () => ro.disconnect();
  }, [scrollEl, rows.length]);

  // Ligne focalisée (roving tabindex) : toujours rendue, même hors de la fenêtre virtuelle, pour que la liste garde son
  // unique arrêt de tabulation et que le focus ne retombe pas sur <body> quand on fait défiler à la molette (§8.3).
  const [focus, setFocus] = useState(0);
  const focusItem = itemOfRow.get(focus);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      if (focusItem === undefined || focusItem >= range.count || indexes.includes(focusItem)) return indexes;
      return [...indexes, focusItem].sort((a, b) => a - b);
    },
    [focusItem],
  );

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollEl,
    estimateSize: (i) => (items[i]?.type === 'divider' ? 32 : rowH),
    overscan: 8,
    scrollMargin,
    getItemKey: (i) => items[i]?.key ?? i,
    rangeExtractor,
  });
  useEffect(() => {
    virtualizer.measure();
  }, [rowH, virtualizer]);

  /* -------------------------------------------------------------------- Sélection */
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [dragKeys, setDragKeys] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef(0);
  const typeahead = useRef({ text: '', at: 0 });

  // La sélection suit les données (lignes disparues retirées).
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const keys = new Set(rows.map((r) => r.key));
      const next = new Set([...prev].filter((k) => keys.has(k)));
      return next.size === prev.size ? prev : next;
    });
    setFocus((f) => Math.min(f, Math.max(0, rows.length - 1)));
  }, [rows]);

  const scopeKey = scope ?? label;
  useEffect(() => {
    const ui = useUi.getState();
    if (selected.size > 0) {
      const sel = rows.filter((r) => selected.has(r.key));
      ui.setSelection({ scope: scopeKey, tracks: sel.map((r) => r.track), keys: sel.map((r) => r.key) });
    }
    else if (ui.selection?.scope === scopeKey) ui.setSelection(null);
  }, [selected, rows, scopeKey]);
  useEffect(
    () => () => {
      const ui = useUi.getState();
      if (ui.selection?.scope === scopeKey) ui.setSelection(null);
    },
    [scopeKey],
  );

  // Dernières valeurs pour des callbacks stables (les lignes mémoïsées ne se re-rendent pas pour rien).
  const live = useRef({ rows, selected, focus, source, menu, onActivate, salon, unavailableMap });
  live.current = { rows, selected, focus, source, menu, onActivate, salon, unavailableMap };

  const selectionRows = useCallback((index: number): TrackRow[] => {
    const { rows, selected } = live.current;
    const row = rows[index];
    if (row && selected.has(row.key) && selected.size > 1) return rows.filter((r) => selected.has(r.key));
    return row ? [row] : [];
  }, []);

  const playable = (list: TrackRow[]) => list.filter((r) => !live.current.unavailableMap[r.track.id]);

  // 'double' = double-clic : comme 'default', sauf en Salon où le morceau passe tout de suite (doubleClickTrack).
  const activate = useCallback((index: number, mode: 'default' | 'double' | 'next' | 'last' | 'now' | 'salon') => {
    const { rows, onActivate, source } = live.current;
    const sel = selectionRows(index);
    const multi = sel.length > 1;
    const p = usePlayer.getState();
    if (mode === 'default' || mode === 'double') {
      if (onActivate) {
        onActivate(multi ? sel : rows, multi ? 0 : index);
        return;
      }
      if (multi) {
        p.playTracks(playable(sel).map((r) => r.track), 0, { source });
        return;
      }
      const list = playable(rows);
      const at = list.findIndex((r) => r.key === rows[index]?.key);
      if (at < 0) return;
      if (mode === 'double') p.doubleClickTrack(list.map((r) => r.track), at, { source });
      else p.activateTrack(list.map((r) => r.track), at, { source });
      return;
    }
    const tracks = playable(sel).map((r) => r.track);
    if (mode === 'next') p.enqueue(tracks, 'next', { source });
    else if (mode === 'last') p.enqueue(tracks, 'last', { source });
    else if (mode === 'now') p.playNow(tracks, { source });
    else p.addToSalon(tracks, { source });
  }, []);

  const menuFor = useCallback((sel: TrackRow[]): MenuItem[] => {
    const tracks = sel.map((r) => r.track);
    return live.current.menu ? live.current.menu(tracks, sel) : defaultTrackMenu(tracks, { source: live.current.source });
  }, []);

  const buildMenu = useCallback((index: number): MenuItem[] => menuFor(selectionRows(index)), [menuFor, selectionRows]);

  const focusRow = useCallback(
    (i: number, opts?: { scroll?: boolean }) => {
      const n = live.current.rows.length;
      if (n === 0) return;
      const idx = Math.max(0, Math.min(n - 1, i));
      setFocus(idx);
      if (opts?.scroll !== false) {
        const item = itemOfRow.get(idx);
        if (item !== undefined) virtualizer.scrollToIndex(item, { align: 'auto' });
      }
      requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-row-index="${idx}"]`)?.focus({ preventScroll: true }));
    },
    [itemOfRow, virtualizer],
  );

  const cb = useMemo<RowCallbacks>(
    () => ({
      click(i, e) {
        const { rows, selected } = live.current;
        const row = rows[i];
        if (!row) return;
        setFocus(i);
        if (e.shiftKey) {
          const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
          setSelected(new Set(rows.slice(a, b + 1).map((r) => r.key)));
        } else if (e.ctrlKey || e.metaKey) {
          const next = new Set(selected);
          if (next.has(row.key)) next.delete(row.key);
          else next.add(row.key);
          setSelected(next);
          anchor.current = i;
        } else {
          setSelected(new Set([row.key]));
          anchor.current = i;
        }
      },
      doubleClick(i) {
        activate(i, 'double');
      },
      contextMenu(i, e) {
        e.preventDefault();
        const { rows, selected } = live.current;
        const row = rows[i];
        if (!row) return;
        let sel: TrackRow[];
        if (selected.has(row.key)) sel = selectionRows(i);
        else {
          setSelected(new Set([row.key]));
          anchor.current = i;
          sel = [row];
        }
        setFocus(i);
        const items = menuFor(sel);
        if (items.length) openMenu(items, { x: e.clientX, y: e.clientY }, { returnFocus: e.currentTarget as HTMLElement });
      },
      play(i) {
        activate(i, 'default');
      },
      like(i) {
        const row = live.current.rows[i];
        if (row) void toggleFavorite(row.track);
      },
      more(i, e) {
        const items = buildMenu(i);
        if (items.length) openMenu(items, { rect: rectOf(e.currentTarget), placement: 'bottom-end' }, { returnFocus: e.currentTarget });
      },
      dragStart(i, e) {
        const sel = selectionRows(i);
        startTrackDrag(e, sel.map((r) => r.track));
        setDragKeys(new Set(sel.map((r) => r.key)));
      },
      dragEnd() {
        endTrackDrag();
        setDragKeys(new Set());
      },
      focus(i) {
        setFocus(i);
      },
    }),
    [activate, buildMenu, menuFor, selectionRows],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = rows.length;
    if (n === 0) return;
    const page = Math.max(1, Math.floor((scrollEl?.clientHeight ?? 600) / rowH) - 1);
    const moveTo = (i: number) => {
      const idx = Math.max(0, Math.min(n - 1, i));
      if (e.shiftKey) {
        const [a, b] = [Math.min(anchor.current, idx), Math.max(anchor.current, idx)];
        setSelected(new Set(rows.slice(a, b + 1).map((r) => r.key)));
      }
      focusRow(idx);
    };
    const ctrl = e.ctrlKey || e.metaKey;
    switch (e.key) {
      case 'ArrowDown':
        if (e.altKey) {
          if (onMove && rows[focus]) onMove(rows[focus]!, 1);
          break;
        }
        moveTo(focus + 1);
        break;
      case 'ArrowUp':
        if (e.altKey) {
          if (onMove && rows[focus]) onMove(rows[focus]!, -1);
          break;
        }
        moveTo(focus - 1);
        break;
      case 'Home':
        moveTo(0);
        break;
      case 'End':
        moveTo(n - 1);
        break;
      case 'PageDown':
        moveTo(focus + page);
        break;
      case 'PageUp':
        moveTo(focus - page);
        break;
      case 'Enter':
        if (ctrl && e.shiftKey) activate(focus, 'salon');
        else if (ctrl) activate(focus, 'now');
        else if (e.shiftKey) activate(focus, 'next');
        else if (e.altKey) activate(focus, 'last');
        else activate(focus, 'default');
        break;
      case 'a':
      case 'A':
        if (!ctrl) return typeAhead(e);
        setSelected(new Set(rows.map((r) => r.key)));
        break;
      case 'd':
      case 'D':
        if (!ctrl) return typeAhead(e);
        for (const r of selectionRows(focus)) void toggleFavorite(r.track);
        break;
      case 'Escape':
        if (selected.size === 0) return;
        setSelected(new Set());
        break;
      case 'Delete':
        if (!onRemove) return;
        onRemove(selectionRows(focus));
        break;
      case 'ContextMenu':
      case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        const el = gridRef.current?.querySelector<HTMLElement>(`[data-row-index="${focus}"]`);
        const items = buildMenu(focus);
        if (el && items.length) openMenu(items, { rect: rectOf(el), placement: 'bottom-start' }, { returnFocus: el });
        break;
      }
      default:
        return typeAhead(e);
    }
    e.preventDefault();
    e.stopPropagation();
  };

  function typeAhead(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.key === ' ') return;
    const now = Date.now();
    const ta = typeahead.current;
    ta.text = now - ta.at > 500 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase();
    ta.at = now;
    const start = ta.text.length === 1 ? focus + 1 : focus;
    for (let k = 0; k < rows.length; k++) {
      const i = (start + k) % rows.length;
      if (sortKey(rows[i]!.track.title).startsWith(ta.text)) {
        focusRow(i);
        break;
      }
    }
    e.preventDefault();
    e.stopPropagation();
  }

  if (rows.length === 0 && emptyState) return <>{emptyState}</>;

  const virtualItems = virtualizer.getVirtualItems();
  const offset = virtualizer.options.scrollMargin;
  return (
    <div
      ref={gridRef}
      className={cx('eu-track-list', className)}
      role="grid"
      aria-label={label}
      aria-rowcount={rows.length + (header ? 1 : 0)}
      aria-multiselectable="true"
      data-context={salon ? 'salon' : 'local'}
      data-scope={scopeKey}
      style={{ ['--eu-track-cols' as string]: template }}
      onKeyDown={onKeyDown}
    >
      {header && viewport !== 'mobile' && (
        <div className="eu-track-list__header" role="row" aria-rowindex={1}>
          {columns.map((c) => {
            const isSortable = sortable.includes(c) && !!onSortChange;
            const dir = sort?.column === c ? sort.direction : null;
            const content =
              c === 'duration' ? (
                <Clock size={14} strokeWidth={2} aria-label="Durée" />
              ) : c === 'like' || c === 'more' || c === 'cover' || c === 'addedBy' ? null : (
                COLUMN_LABEL[c]
              );
            return (
              <div
                key={c}
                className={`eu-track-list__col eu-track-row__${c === 'addedBy' ? 'added-by' : c === 'addedAt' ? 'date' : c}`}
                role="columnheader"
                aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : isSortable ? 'none' : undefined}
              >
                {isSortable ? (
                  <button type="button" className="eu-track-list__sort" onClick={() => onSortChange?.(c)}>
                    {content}
                    {dir && (dir === 'asc' ? <ArrowUp size={12} strokeWidth={2.25} aria-hidden="true" /> : <ArrowDown size={12} strokeWidth={2.25} aria-hidden="true" />)}
                  </button>
                ) : (
                  content
                )}
              </div>
            );
          })}
        </div>
      )}
      <div ref={bodyRef} className="eu-track-list__body" role="rowgroup" style={{ height: virtualizer.getTotalSize() }}>
        {virtualItems.map((vi) => {
          const item = items[vi.index]!;
          const top = vi.start - offset;
          if (item.type === 'divider') {
            return (
              <div key={item.key} className="eu-disc-divider" role="row" style={{ transform: `translateY(${top}px)`, height: vi.size }}>
                <span role="gridcell">{item.label}</span>
              </div>
            );
          }
          const row = rows[item.row]!;
          const isPlaying = playingInfo.trackId === row.track.id ? (playingInfo.playing ? 'true' : 'paused') : undefined;
          return (
            <RowView
              key={item.key}
              row={row}
              index={item.row}
              columns={columns}
              twoLine={twoLine}
              selected={selected.has(row.key)}
              focused={focus === item.row}
              playing={isPlaying}
              inSalon={salonIndex.get(row.track.id)}
              unavailable={!!unavailableMap[row.track.id]}
              salon={salon}
              dragging={dragKeys.has(row.key)}
              draggable={draggableRows && viewport !== 'mobile'}
              me={me}
              top={top}
              height={vi.size}
              ariaRowIndex={item.row + (header ? 2 : 1)}
              extra={rowAttributes?.(row)}
              cb={cb}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Lignes d'un album avec intercalaires « DISQUE 2 » (si plusieurs disques). */
export function albumRows(tracks: ReadonlyArray<Track>): TrackRow[] {
  const discs = new Set(tracks.map((t) => t.discNo ?? 1));
  let lastDisc: number | null = null;
  return tracks.map((t) => {
    const disc = t.discNo ?? 1;
    const divider = discs.size > 1 && disc !== lastDisc ? `Disque ${disc}` : undefined;
    lastDisc = disc;
    return { key: t.id, track: t, number: t.trackNo, divider };
  });
}
