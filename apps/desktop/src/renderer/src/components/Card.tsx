/**
 * Cartes `.eu-card[data-kind]` (DESIGN §5.8) et grille virtualisée par rangées `.eu-grid` (§12.5).
 * Le bouton de lecture suit le contexte : Perso = Play « Lire » ; Salon = ListPlus « Ajouter « titre » au Salon ».
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Ellipsis, ListPlus, Play } from 'lucide-react';
import { cx } from '../lib/dom';
import { quote } from '../lib/format';
import { useCssVarPx, useElementWidth, useScrollElement } from '../lib/hooks';
import { rectOf, type MenuItem } from '../lib/ui-types';
import { usePlayer } from '../state/player';
import { openMenu } from '../state/ui';

export interface CardProps {
  kind: 'album' | 'artist' | 'playlist' | 'generated';
  title: string;
  subtitle?: ReactNode;
  /** Pochette (<Cover/>, <CoverMosaic/>, <GeneratedCover/>). */
  cover: ReactNode;
  /** Navigation au clic. */
  to?: string;
  onOpen?: () => void;
  /** Lecture (Perso) ou ajout au Salon (Salon) : l'appelant appelle playTracks / addToSalon. */
  onPlay?: () => void;
  menu?: () => MenuItem[];
  /** Badge sur la pochette (avatar du propriétaire, « Nouveau »…). */
  badge?: ReactNode;
  /** Carte du morceau / de l'album en cours. */
  current?: boolean;
  className?: string;
}

export function Card({ kind, title, subtitle, cover, to, onOpen, onPlay, menu, badge, current, className }: CardProps) {
  const navigate = useNavigate();
  const salon = usePlayer((s) => s.context === 'salon');
  const open = () => {
    if (onOpen) onOpen();
    else if (to) navigate(to);
  };
  const showMenu = (e: MouseEvent<HTMLElement>, atPointer: boolean) => {
    if (!menu) return;
    const items = menu();
    if (items.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu(items, atPointer ? { x: e.clientX, y: e.clientY } : { rect: rectOf(e.currentTarget), placement: 'bottom-end' }, {
      returnFocus: e.currentTarget,
    });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.ctrlKey || e.shiftKey || e.altKey) onPlay?.();
      else open();
    } else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && menu) {
      const items = menu();
      if (items.length) {
        e.preventDefault();
        openMenu(items, { rect: rectOf(e.currentTarget), placement: 'bottom-start' }, { returnFocus: e.currentTarget });
      }
    }
  };
  return (
    <div
      className={cx('eu-card', className)}
      data-kind={kind}
      data-current={current || undefined}
      role="link"
      tabIndex={0}
      aria-label={title}
      onClick={open}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => showMenu(e, true)}
    >
      <div className="eu-card__cover">
        {cover}
        {badge && <div className="eu-card__badge">{badge}</div>}
        {onPlay && (
          <button
            type="button"
            className="eu-card__play"
            data-context={salon ? 'salon' : 'local'}
            tabIndex={-1}
            aria-label={salon ? `Ajouter ${quote(title)} au Salon` : `Lire ${quote(title)}`}
            data-tooltip={salon ? 'Ajouter au Salon' : 'Lire'}
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
          >
            {salon ? <ListPlus size={20} strokeWidth={2} aria-hidden="true" /> : <Play size={18} fill="currentColor" strokeWidth={0} aria-hidden="true" />}
          </button>
        )}
        {menu && (
          <button
            type="button"
            className="eu-card__more"
            tabIndex={-1}
            aria-label={`Plus d'options pour ${quote(title)}`}
            aria-haspopup="menu"
            data-tooltip="Plus d'options"
            onClick={(e) => showMenu(e, false)}
          >
            <Ellipsis size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="eu-card__title">{title}</div>
      {subtitle !== undefined && <div className="eu-card__subtitle">{subtitle}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------------- Grille */

export interface CardGridProps<T> {
  items: ReadonlyArray<T>;
  getKey: (item: T) => string;
  renderCard: (item: T, index: number) => ReactNode;
  /** Nom accessible de la grille. */
  label: string;
  /** Largeur minimale d'une carte (défaut --eu-card-min). */
  minWidth?: number;
  /** Hauteur du texte sous la pochette (titre + sous-titre). */
  textHeight?: number;
  /** Ne pas virtualiser (étagères, petites grilles). */
  static?: boolean;
  className?: string;
}

/** Grille de cartes virtualisée par rangées dans le défilement de la vue. */
export function CardGrid<T>({ items, getKey, renderCard, label, minWidth, textHeight = 52, static: isStatic, className }: CardGridProps<T>) {
  const scrollEl = useScrollElement();
  const [measureRef, width] = useElementWidth<HTMLDivElement>();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const cardMin = useCssVarPx('--eu-card-min', 176);
  const gap = useCssVarPx('--eu-grid-gap', 24);
  const min = minWidth ?? cardMin;
  const cols = Math.max(1, Math.floor((width + gap) / (min + gap)));
  const cardW = width > 0 ? (width - gap * (cols - 1)) / cols : min;
  const rowH = Math.round(cardW + textHeight + gap);
  const rowCount = Math.ceil(items.length / cols);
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
  }, [scrollEl, items.length]);

  const virtualizer = useVirtualizer({
    count: isStatic ? 0 : rowCount,
    getScrollElement: () => scrollEl,
    estimateSize: () => rowH,
    overscan: 3,
    scrollMargin,
  });
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [rowH, cols, virtualizer]);

  const style = useMemo(() => ({ ['--eu-grid-cols' as string]: cols, ['--eu-grid-gap-px' as string]: `${gap}px` }), [cols, gap]);
  // Ref stable : un ref callback en ligne serait rappelé (null puis l'élément) à chaque rendu, recréant l'observateur.
  const setGridRef = useCallback(
    (el: HTMLDivElement | null) => {
      measureRef(el);
      bodyRef.current = el;
    },
    [measureRef],
  );

  if (isStatic) {
    return (
      <div ref={measureRef} className={cx('eu-grid', className)} role="list" aria-label={label}>
        {items.map((item, i) => (
          <div key={getKey(item)} role="listitem" className="eu-grid__cell">
            {renderCard(item, i)}
          </div>
        ))}
      </div>
    );
  }

  const offset = virtualizer.options.scrollMargin;
  return (
    <div
      ref={setGridRef}
      className={cx('eu-grid', className)}
      data-virtual="true"
      role="list"
      aria-label={label}
      style={{ ...style, height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((vr) => (
        <div key={vr.key} className="eu-grid__row" style={{ transform: `translateY(${vr.start - offset}px)` }}>
          {items.slice(vr.index * cols, vr.index * cols + cols).map((item, j) => (
            <div key={getKey(item)} role="listitem" className="eu-grid__cell">
              {renderCard(item, vr.index * cols + j)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
