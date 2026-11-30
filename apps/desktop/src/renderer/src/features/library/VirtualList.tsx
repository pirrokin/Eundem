/**
 * Liste virtualisée simple (lignes de hauteur fixe) dans le défilement de la vue `.eu-main` — ou dans son propre
 * conteneur (`ownScroll`, colonne maître des Artistes). Roving tabindex : ↑/↓, Début/Fin, PgPréc/PgSuiv, saisie rapide ;
 * menu contextuel (`menu`) au clic droit, à la touche Menu et à Maj+F10 (DESIGN §8.1).
 */
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { sortKey } from '../../lib/format';
import { useScrollElement } from '../../lib/hooks';
import { rectOf, type MenuItem } from '../../lib/ui-types';
import { openMenu } from '../../state/ui';

export interface VirtualListProps<T> {
  items: ReadonlyArray<T>;
  getKey: (item: T) => string;
  /** Texte de saisie rapide (titre, nom). */
  getText: (item: T) => string;
  rowHeight: number;
  label: string;
  renderRow: (item: T, index: number, state: { focused: boolean }) => ReactNode;
  onActivate?: (item: T, index: number) => void;
  /** Appelé quand le focus clavier change de ligne. */
  onFocusChange?: (item: T, index: number) => void;
  /** Ligne courante (aria-selected). */
  selectedKey?: string | null;
  ownScroll?: boolean;
  className?: string;
  /** Menu contextuel d'une ligne (clic droit, touche Menu, Maj+F10). */
  menu?: (item: T) => MenuItem[];
  /** Nom accessible du menu. */
  menuLabel?: (item: T) => string;
}

export function VirtualList<T>({ items, getKey, getText, rowHeight, label, renderRow, onActivate, onFocusChange, selectedKey, ownScroll, className, menu, menuLabel }: VirtualListProps<T>) {
  const pageScroll = useScrollElement();
  const ownRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [focusRaw, setFocus] = useState(0);
  // Toujours dans les bornes (la liste peut rétrécir sous un filtre) : une ligne garde tabIndex=0.
  const focus = Math.max(0, Math.min(focusRaw, items.length - 1));
  const typeahead = useRef({ text: '', at: 0 });
  const scrollEl = ownScroll ? ownRef.current : pageScroll;

  useLayoutEffect(() => {
    if (ownScroll) return;
    const body = bodyRef.current;
    if (!body || !pageScroll) return;
    const measure = () => {
      const m = body.getBoundingClientRect().top - pageScroll.getBoundingClientRect().top + pageScroll.scrollTop;
      setScrollMargin((prev) => (Math.abs(prev - m) < 0.5 ? prev : m));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(pageScroll);
    if (pageScroll.firstElementChild) ro.observe(pageScroll.firstElementChild);
    return () => ro.disconnect();
  }, [pageScroll, ownScroll, items.length]);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => (ownScroll ? ownRef.current : pageScroll),
    estimateSize: () => rowHeight,
    overscan: 8,
    scrollMargin: ownScroll ? 0 : scrollMargin,
    getItemKey: (i) => (items[i] ? getKey(items[i]!) : i),
  });

  const focusRow = useCallback(
    (i: number) => {
      const n = items.length;
      if (n === 0) return;
      const idx = Math.max(0, Math.min(n - 1, i));
      setFocus(idx);
      virtualizer.scrollToIndex(idx, { align: 'auto' });
      onFocusChange?.(items[idx]!, idx);
      requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>(`[data-index="${idx}"]`)?.focus({ preventScroll: true }));
    },
    [items, virtualizer, onFocusChange],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const page = Math.max(1, Math.floor((scrollEl?.clientHeight ?? 600) / rowHeight) - 1);
    switch (e.key) {
      case 'ArrowDown':
        focusRow(focus + 1);
        break;
      case 'ArrowUp':
        focusRow(focus - 1);
        break;
      case 'Home':
        focusRow(0);
        break;
      case 'End':
        focusRow(items.length - 1);
        break;
      case 'PageDown':
        focusRow(focus + page);
        break;
      case 'PageUp':
        focusRow(focus - page);
        break;
      case 'Enter':
        if (items[focus]) onActivate?.(items[focus]!, focus);
        break;
      case 'ContextMenu':
      case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        const item = items[focus];
        const el = bodyRef.current?.querySelector<HTMLElement>(`[data-index="${focus}"]`);
        const entries = item && menu ? menu(item) : [];
        if (!item || !el || entries.length === 0) return;
        e.stopPropagation();
        openMenu(entries, { rect: rectOf(el), placement: 'bottom-start' }, { label: menuLabel?.(item), returnFocus: el });
        break;
      }
      default: {
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.key === ' ') return;
        const now = Date.now();
        const ta = typeahead.current;
        ta.text = now - ta.at > 500 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase();
        ta.at = now;
        const start = ta.text.length === 1 ? focus + 1 : focus;
        for (let k = 0; k < items.length; k++) {
          const i = (start + k) % items.length;
          if (sortKey(getText(items[i]!)).startsWith(ta.text)) {
            focusRow(i);
            break;
          }
        }
      }
    }
    e.preventDefault();
  };

  const offset = ownScroll ? 0 : virtualizer.options.scrollMargin;
  const body = (
    <div
      ref={bodyRef}
      className="eu-vlist__body"
      role="listbox"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((vi) => {
        const item = items[vi.index]!;
        const key = getKey(item);
        return (
          <div
            key={vi.key}
            className="eu-vlist__row"
            role="option"
            data-index={vi.index}
            aria-selected={selectedKey ? selectedKey === key : undefined}
            tabIndex={focus === vi.index ? 0 : -1}
            style={{ transform: `translateY(${vi.start - offset}px)`, height: rowHeight }}
            onFocus={() => setFocus(vi.index)}
            onClick={() => {
              setFocus(vi.index);
              onActivate?.(item, vi.index);
            }}
            onContextMenu={
              menu
                ? (e: MouseEvent<HTMLDivElement>) => {
                    const entries = menu(item);
                    if (entries.length === 0) return;
                    e.preventDefault();
                    setFocus(vi.index);
                    openMenu(entries, { x: e.clientX, y: e.clientY }, { label: menuLabel?.(item), returnFocus: e.currentTarget });
                  }
                : undefined
            }
          >
            {renderRow(item, vi.index, { focused: focus === vi.index })}
          </div>
        );
      })}
    </div>
  );
  return ownScroll ? (
    <div ref={ownRef} className={['eu-vlist', className].filter(Boolean).join(' ')} data-own-scroll="true">
      {body}
    </div>
  ) : (
    <div className={['eu-vlist', className].filter(Boolean).join(' ')}>{body}</div>
  );
}
