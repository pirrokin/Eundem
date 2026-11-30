/**
 * Files réordonnables `.eu-queue` / `.eu-queue-item` (DESIGN §5.10, §6.2, §8.2) :
 *  - `SalonQueueList` : file commune du Salon (« ajouté par », rondes `.eu-fair-round` de la file équitable, entrées
 *    de la lecture auto sous « ENSUITE, EN LECTURE AUTO », poignées selon le droit `reorder`, Alt+↑/↓, Suppr = retirer
 *    avec « Annuler », double-clic / Entrée = « Passer à ce morceau… », menu contextuel §8.1) ;
 *  - `LocalQueueSection` : sections de la file perso (« Ensuite », « À suivre depuis… »).
 * Réordonnancement à la souris par @dnd-kit (FLIP 200 ms), annonce `aria-live` « Déplacé en position 3 sur 12 ».
 * Listes virtualisées (§12.5, overscan 8) dans le premier ancêtre qui défile (vue, panneau droit, plein écran) ;
 * la ligne focalisée et celle qu'on glisse restent toujours rendues.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowUpToLine, Disc3, GripVertical, ListMusic, ListX, Mic2, MoreHorizontal, Play, Sparkles, ListPlus } from 'lucide-react';
import type { QueueEntry, Track } from '@eundem/shared';
import { IconButton } from '../../components/Button';
import { Cover } from '../../components/Cover';
import { EmptyState, Equalizer } from '../../components/Feedback';
import { openMenuFromButton, useContextMenu } from '../../components/Menu';
import { cx } from '../../lib/dom';
import { useCssVarPx } from '../../lib/hooks';
import { formatDuration, NBSP, NNBSP } from '../../lib/format';
import { navigate } from '../../lib/navigation';
import { SEPARATOR, type MenuItem } from '../../lib/ui-types';
import { usePlayer, type LocalItem } from '../../state/player';
import { useProfiles } from '../../state/profiles';
import { salonCan, useSalon } from '../../state/salon';
import { AddedBy, entryWho, fairRounds, moveSalonEntry, playlistSubmenu, removeSalonEntries, salonEntryMenu, useContributorHighlight } from './common';

/* ----------------------------------------------------------------------------- Ligne générique */

interface RowProps {
  id: string;
  index: number;
  track: Track;
  focused: boolean;
  canDrag: boolean;
  dragReason?: string;
  attrs?: Record<string, string | boolean | undefined>;
  addedBy?: ReactNode;
  playing?: 'true' | 'paused';
  tone?: 'salon';
  menu: () => MenuItem[];
  onActivate: () => void;
  onRemove?: () => void;
  onMove?: (delta: -1 | 1) => void;
  onFocusIndex: (i: number, focus?: boolean) => void;
  count: number;
}

function QueueRow(props: RowProps) {
  const { id, index, track, focused, canDrag, attrs, addedBy, menu, onActivate, onRemove, onMove, onFocusIndex, count } = props;
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id, disabled: !canDrag });
  const ctx = useContextMenu(menu, track.title);
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (canDrag && onMove) onMove(e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        onFocusIndex(Math.min(count - 1, index + 1), true);
        return;
      case 'ArrowUp':
        e.preventDefault();
        onFocusIndex(Math.max(0, index - 1), true);
        return;
      case 'Home':
        e.preventDefault();
        onFocusIndex(0, true);
        return;
      case 'End':
        e.preventDefault();
        onFocusIndex(count - 1, true);
        return;
      case 'Enter':
        e.preventDefault();
        onActivate();
        return;
      case 'Delete':
        e.preventDefault();
        onRemove?.();
        return;
    }
    ctx.onKeyDown(e);
  };
  return (
    <div
      ref={setNodeRef}
      className="eu-queue-item"
      role="listitem"
      tabIndex={focused ? 0 : -1}
      style={style}
      data-dragging={isDragging || undefined}
      data-playing={props.playing}
      data-qi={index}
      aria-label={`${track.title}, ${track.artist}`}
      onFocus={(e) => e.target === e.currentTarget && onFocusIndex(index)}
      onDoubleClick={onActivate}
      onContextMenu={ctx.onContextMenu}
      onKeyDown={onKeyDown}
      {...attrs}
    >
      {canDrag ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          className="eu-queue-item__grip"
          aria-label={`Déplacer ${track.title} (Alt+↑ / Alt+↓)`}
          {...attributes}
          {...listeners}
          tabIndex={-1}
        >
          <GripVertical size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : (
        <span className="eu-queue-item__grip" data-hidden="true" data-tooltip={props.dragReason} aria-hidden="true" />
      )}
      <span className="eu-queue-item__cover">
        <Cover coverId={track.coverId} colors={track.colors} size={40} radius="xs" />
        {props.playing && <Equalizer playing={props.playing === 'true'} tone={props.tone} />}
      </span>
      <span className="eu-queue-item__meta">
        <span className="eu-queue-item__title">{track.title}</span>
        <span className="eu-queue-item__artist">{track.artist}</span>
      </span>
      {addedBy}
      <span className="eu-queue-item__duration">{formatDuration(track.durationMs)}</span>
      <IconButton
        icon={MoreHorizontal}
        label="Plus d'actions"
        size={28}
        tabIndex={-1}
        className="eu-queue-item__more"
        onClick={(e) => openMenuFromButton(e, menu(), track.title)}
      />
    </div>
  );
}

/** Premier ancêtre qui défile (`.eu-main`, corps du panneau droit, colonne du plein écran). */
function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return p;
  }
  return null;
}

/**
 * Virtualisation + focus « roving » (une seule tabulation par liste) d'une file.
 *  `keys[i]` : clé de la ligne virtuelle i ; `sep(i)` : intercalaire (tour, lecture auto) ;
 *  `itemOf(n)` : ligne virtuelle de la n-ième entrée.
 */
function useVirtualQueue(keys: string[], sep: (i: number) => boolean, count: number, itemOf: (n: number) => number | undefined) {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [focusIdx, setFocusIdx] = useState(0);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const idx = Math.min(focusIdx, Math.max(0, count - 1));
  const rowH = useCssVarPx('--eu-row-h-art', 56);

  // Sans dépendances : la liste peut n'apparaître qu'après coup (file vide, session pas encore reçue).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || (scrollEl?.isConnected && scrollEl.contains(list))) return;
    const el = findScrollParent(list);
    if (el !== scrollEl) setScrollEl(el);
  });
  // Décalage de la liste dans son défileur (contenu au-dessus : carte « En cours », autre section…).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !scrollEl) return;
    const measure = () => {
      const m = list.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
      setScrollMargin((prev) => (Math.abs(prev - m) < 0.5 ? prev : m));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scrollEl);
    if (scrollEl.firstElementChild) ro.observe(scrollEl.firstElementChild);
    return () => ro.disconnect();
  }, [scrollEl, keys.length]);

  const focusItem = itemOf(idx);
  const dragItem = dragKey ? keys.indexOf(dragKey) : -1;
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      for (const k of [focusItem, dragItem]) if (k !== undefined && k >= 0 && k < range.count && !indexes.includes(k)) indexes.push(k);
      return indexes.sort((a, b) => a - b);
    },
    [focusItem, dragItem],
  );
  const virtualizer = useVirtualizer({
    count: keys.length,
    getScrollElement: () => scrollEl,
    estimateSize: (i) => (sep(i) ? 40 : rowH + 2),
    overscan: 8,
    scrollMargin,
    getItemKey: (i) => keys[i] ?? i,
    rangeExtractor,
  });

  const onFocusIndex = useCallback(
    (i: number, focus?: boolean) => {
      setFocusIdx(i);
      if (!focus) return;
      const item = itemOf(i);
      if (item !== undefined) virtualizer.scrollToIndex(item, { align: 'auto' });
      // La ligne peut n'être rendue qu'une ou deux images plus tard (défilement virtuel).
      let tries = 4;
      const tryFocus = () => {
        const el = listRef.current?.querySelector<HTMLElement>(`.eu-queue-item[data-qi="${i}"]`);
        if (el) el.focus({ preventScroll: true });
        else if (tries-- > 0) requestAnimationFrame(tryFocus);
      };
      requestAnimationFrame(tryFocus);
    },
    [itemOf, virtualizer],
  );

  const onDragStart = useCallback((e: DragStartEvent) => setDragKey(String(e.active.id)), []);
  const onDragDone = useCallback(() => setDragKey(null), []);
  return { listRef, virtualizer, idx, onFocusIndex, onDragStart, onDragDone };
}

/** Ligne virtuelle positionnée (mesurée : sa hauteur réelle remplace l'estimation). */
function VirtualRow({ start, index, measure, children }: { start: number; index: number; measure: (el: Element | null) => void; children: ReactNode }) {
  return (
    <div ref={measure} data-index={index} className="eu-queue__vrow" role="none" style={{ transform: `translateY(${start}px)` }}>
      {children}
    </div>
  );
}

function useSensorsForQueue() {
  return useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
}

/* ----------------------------------------------------------------------------- File du Salon */

export interface SalonQueueListProps {
  variant: 'page' | 'panel';
}

type SalonRow =
  | { kind: 'round'; key: string; round: number; names: string[] }
  | { kind: 'autoplay'; key: string }
  | {
      kind: 'entry';
      key: string;
      entry: QueueEntry;
      index: number;
      round: number | null;
    };

export function SalonQueueList({ variant }: SalonQueueListProps) {
  const session = useSalon((s) => s.session);
  const me = useProfiles((s) => s.currentId);
  const myColor = useProfiles((s) => s.profiles.find((p) => p.id === s.currentId)?.color ?? null);
  useProfiles((s) => s.admin?.token);
  const highlight = useContributorHighlight();
  const [pending, setPending] = useState<{
    version: number;
    ids: string[];
  } | null>(null);
  const [announce, setAnnounce] = useState('');
  const sensors = useSensorsForQueue();

  const queue = useMemo(() => {
    const q = session?.queue ?? [];
    if (!pending || !session || session.version !== pending.version) return q;
    const byId = new Map(q.map((e) => [e.id, e]));
    return pending.ids.map((id) => byId.get(id)).filter((e): e is QueueEntry => !!e);
  }, [session, pending]);

  const rows = useMemo<SalonRow[]>(() => {
    if (!session) return [];
    const fair = session.settings.fairQueue;
    const rounds = fair ? fairRounds({ current: session.current, queue }) : new Map<string, number>();
    const out: SalonRow[] = [];
    // Index de la première entrée de la lecture auto qui n'est suivie que d'entrées de la lecture auto.
    let tailStart = queue.length;
    for (let i = queue.length - 1; i >= 0 && queue[i]!.origin === 'autoplay'; i--) tailStart = i;
    let lastRound: number | null = null;
    queue.forEach((entry, index) => {
      if (index === tailStart) out.push({ kind: 'autoplay', key: 'autoplay' });
      const round = rounds.get(entry.id) ?? null;
      if (fair && round !== null && round !== lastRound && index < tailStart) {
        const names: string[] = [];
        for (let j = index; j < tailStart; j++) {
          const r = rounds.get(queue[j]!.id);
          if (r === undefined) continue;
          if (r !== round) break;
          const n = entryWho(queue[j]!, me);
          if (!names.includes(n)) names.push(n);
        }
        out.push({ kind: 'round', key: `round-${index}`, round, names });
        lastRound = round;
      }
      out.push({ kind: 'entry', key: entry.id, entry, index, round });
    });
    return out;
  }, [session, queue, me]);

  const rowKeys = useMemo(() => rows.map((r) => r.key), [rows]);
  const itemOfEntry = useMemo(() => {
    const m: number[] = [];
    rows.forEach((r, i) => {
      if (r.kind === 'entry') m[r.index] = i;
    });
    return m;
  }, [rows]);
  const isSep = useCallback((i: number) => rows[i]?.kind !== 'entry', [rows]);
  const itemOf = useCallback((n: number) => itemOfEntry[n], [itemOfEntry]);
  const { listRef, virtualizer, idx, onFocusIndex, onDragStart, onDragDone } = useVirtualQueue(rowKeys, isSep, queue.length, itemOf);

  const doMove = useCallback(
    (entry: QueueEntry, toIndex: number) => {
      if (!session) return;
      const from = queue.findIndex((e) => e.id === entry.id);
      if (from < 0 || toIndex === from || toIndex < 0 || toIndex >= queue.length) return;
      const ids = queue.map((e) => e.id);
      ids.splice(from, 1);
      ids.splice(toIndex, 0, entry.id);
      const pend = { version: session.version, ids };
      setPending(pend);
      // Refus ou échec : on revient à l'ordre du serveur.
      void moveSalonEntry(entry, toIndex).then((ok) => {
        if (!ok) setPending((p) => (p === pend ? null : p));
      });
      // Le focus « roving » suit la ligne déplacée (Alt+↑/↓).
      onFocusIndex(toIndex, document.activeElement?.closest('.eu-queue-item') != null);
      setAnnounce(`Déplacé en position ${toIndex + 1} sur ${queue.length}`);
    },
    [queue, session, onFocusIndex],
  );

  const onDragEnd = (e: DragEndEvent) => {
    onDragDone();
    if (!e.over || e.active.id === e.over.id) return;
    const entry = queue.find((q) => q.id === e.active.id);
    const to = queue.findIndex((q) => q.id === e.over!.id);
    if (entry && to >= 0) doMove(entry, to);
  };

  if (!session) return null;
  if (queue.length === 0) {
    return (
      <EmptyState
        icon={ListMusic}
        title="La file du Salon est vide"
        text="Ajoute un morceau : il passera dès que celui en cours sera fini."
        action={
          variant === 'page'
            ? {
                label: 'Parcourir la bibliothèque',
                onClick: () => navigate('/library/albums'),
                variant: 'salon',
              }
            : undefined
        }
        className="eu-queue__empty"
      />
    );
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={onDragDone}>
      <SortableContext items={rowKeys.filter((_, i) => !isSep(i))} strategy={verticalListSortingStrategy}>
        <div
          ref={listRef}
          className="eu-queue"
          role="list"
          aria-label="File du Salon"
          data-variant={variant}
          data-virtual="true"
          data-highlight={highlight ?? undefined}
          style={{
            height: virtualizer.getTotalSize(),
            ...(myColor ? { ['--eu-mine-color' as string]: myColor } : {}),
          }}
        >
          {virtualizer.getVirtualItems().map((vi) => (
            <VirtualRow key={vi.key} index={vi.index} start={vi.start - virtualizer.options.scrollMargin} measure={virtualizer.measureElement}>
              {renderRow(rows[vi.index]!)}
            </VirtualRow>
          ))}
          <span className="eu-queue__live" aria-live="polite">
            {announce}
          </span>
        </div>
      </SortableContext>
    </DndContext>
  );

  function renderRow(row: SalonRow): ReactNode {
    if (row.kind === 'round') {
      return (
        <div key={row.key} className="eu-fair-round" data-round={row.round} role="presentation">
          <span className="eu-fair-round__label">
            Tour {row.round}
            {row.names.length > 0 && <span className="eu-fair-round__names"> · {row.names.join(', ')}</span>}
          </span>
        </div>
      );
    }
    if (row.kind === 'autoplay') {
      return (
        <div key={row.key} className="eu-queue__section" role="presentation">
          <Sparkles size={12} strokeWidth={2} aria-hidden="true" /> ENSUITE, EN LECTURE AUTO
        </div>
      );
    }
    const { entry, index } = row;
    const reorder = salonCan('reorder', entry);
    const mine = !!me && entry.addedBy?.id === me && entry.origin === 'user';
    return (
      <QueueRow
        key={row.key}
        id={entry.id}
        index={index}
        count={queue.length}
        track={entry.track}
        focused={index === idx}
        canDrag={reorder.ok}
        dragReason={reorder.reason}
        tone="salon"
        attrs={{
          'data-mine': mine || undefined,
          'data-origin': entry.origin,
          'data-added-by': entry.addedBy?.id,
          'data-round': row.round !== null ? String(row.round) : undefined,
          'data-highlighted': highlight && entry.addedBy?.id === highlight ? 'true' : undefined,
        }}
        addedBy={<AddedBy entry={entry} />}
        menu={() => salonEntryMenu(entry, index, queue.length)}
        onActivate={() => void usePlayer.getState().jumpSalon(entry)}
        onRemove={() => void removeSalonEntries([entry])}
        onMove={(d) => doMove(entry, index + d)}
        onFocusIndex={onFocusIndex}
      />
    );
  }
}

/** Pied de la file : « 12 morceaux · 41 min · ta part : 3 ». */
export function SalonQueueFooter() {
  const session = useSalon((s) => s.session);
  const me = useProfiles((s) => s.currentId);
  if (!session || session.queue.length === 0) return null;
  const total = session.queue.reduce((acc, e) => acc + e.track.durationMs, 0);
  const mine = session.queue.filter((e) => e.origin === 'user' && e.addedBy?.id === me).length;
  const n = session.queue.length;
  const minutes = Math.max(1, Math.round(total / 60_000));
  const duration = minutes >= 60 ? `${Math.floor(minutes / 60)}${NBSP}h${NBSP}${minutes % 60}${NBSP}min` : `${minutes}${NBSP}min`;
  return (
    <p className="eu-queue__footer">
      {n} {n > 1 ? 'morceaux' : 'morceau'} · {duration} · ta part{NNBSP}: {mine}
    </p>
  );
}

/* -------------------------------------------------------------------------------- File perso */

function localItemMenu(item: LocalItem): MenuItem[] {
  const p = usePlayer.getState();
  return [
    {
      label: 'Lire ce morceau',
      icon: Play,
      default: true,
      onSelect: () => p.playLocalItem(item.uid),
    },
    {
      label: 'Mettre en premier',
      icon: ArrowUpToLine,
      onSelect: () => p.moveLocalItem(item.uid, 0, 'upNext'),
    },
    {
      label: 'Retirer de la file',
      icon: ListX,
      shortcut: 'Suppr',
      onSelect: () => p.removeLocalItems([item.uid]),
    },
    SEPARATOR,
    {
      label: 'Ajouter à une playlist',
      icon: ListPlus,
      submenu: playlistSubmenu([item.track]),
    },
    {
      label: "Aller à l'album",
      icon: Disc3,
      onSelect: () => navigate(`/album/${item.track.albumId}`),
    },
    {
      label: "Aller à l'artiste",
      icon: Mic2,
      onSelect: () => navigate(`/artist/${item.track.artistId}`),
    },
  ];
}

export function LocalQueueSection({ items, section, label }: { items: LocalItem[]; section: 'upNext' | 'queue'; label: string }) {
  const sensors = useSensorsForQueue();
  const keys = useMemo(() => items.map((i) => i.uid), [items]);
  const noSep = useCallback(() => false, []);
  const same = useCallback((n: number) => n, []);
  const { listRef, virtualizer, idx, onFocusIndex, onDragStart, onDragDone } = useVirtualQueue(keys, noSep, items.length, same);
  const [announce, setAnnounce] = useState('');
  const move = (item: LocalItem, to: number) => {
    if (to < 0 || to >= items.length) return;
    usePlayer.getState().moveLocalItem(item.uid, to, section);
    onFocusIndex(to, document.activeElement?.closest('.eu-queue-item') != null);
    setAnnounce(`Déplacé en position ${to + 1} sur ${items.length}`);
  };
  const onDragEnd = (e: DragEndEvent) => {
    onDragDone();
    if (!e.over || e.active.id === e.over.id) return;
    const item = items.find((i) => i.uid === e.active.id);
    const to = items.findIndex((i) => i.uid === e.over!.id);
    if (item && to >= 0) move(item, to);
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={onDragDone}>
      <SortableContext items={keys} strategy={verticalListSortingStrategy}>
        <div
          ref={listRef}
          className="eu-queue"
          role="list"
          aria-label={label}
          data-variant="panel"
          data-virtual="true"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((vi) => {
            const i = vi.index;
            const item = items[i]!;
            return (
              <VirtualRow key={vi.key} index={i} start={vi.start - virtualizer.options.scrollMargin} measure={virtualizer.measureElement}>
                <QueueRow
                  key={item.uid}
                  id={item.uid}
                  index={i}
                  count={items.length}
                  track={item.track}
                  focused={i === idx}
                  canDrag
                  attrs={{
                    'data-origin': item.origin === 'autoplay' ? 'autoplay' : 'user',
                  }}
                  addedBy={
                    item.origin === 'autoplay' ? (
                      <span className={cx('eu-added-by')} data-origin="autoplay">
                        <span className="eu-added-by__auto" aria-hidden="true">
                          <Sparkles size={14} strokeWidth={2} />
                        </span>
                        <span className="eu-added-by__name">Lecture auto</span>
                      </span>
                    ) : undefined
                  }
                  menu={() => localItemMenu(item)}
                  onActivate={() => usePlayer.getState().playLocalItem(item.uid)}
                  onRemove={() => usePlayer.getState().removeLocalItems([item.uid])}
                  onMove={(d) => move(item, i + d)}
                  onFocusIndex={onFocusIndex}
                />
              </VirtualRow>
            );
          })}
          <span className="eu-queue__live" aria-live="polite">
            {announce}
          </span>
        </div>
      </SortableContext>
    </DndContext>
  );
}
