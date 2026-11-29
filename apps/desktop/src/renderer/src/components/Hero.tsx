/**
 * Héros `.eu-hero` (DESIGN §5.9) et panneau de liste `.eu-list-panel`.
 * Le héros publie le titre compact de la barre de titre quand il sort de l'écran (IntersectionObserver).
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { cx } from '../lib/dom';
import { useScrollElement } from '../lib/hooks';
import { useUi, type CompactTitle } from '../state/ui';

export interface HeroProps {
  /** « ALBUM », « PLAYLIST », « COMPILATION »… */
  label: string;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Chips meta (« 2026 » · « 14 morceaux · 40 min 27 s »). */
  meta?: ReactNode;
  cover: ReactNode;
  onCoverClick?: () => void;
  /** Lire / Ajouter au Salon, Aléatoire, cœur, ⋯ */
  actions?: ReactNode;
  /** À droite : recherche dans l'album, tri. */
  actionsEnd?: ReactNode;
  /** Titre compact affiché dans la barre de titre quand le héros n'est plus visible. */
  compact?: CompactTitle;
  className?: string;
}

export function Hero({ label, title, subtitle, meta, cover, onCoverClick, actions, actionsEnd, compact, className }: HeroProps) {
  const ref = useRef<HTMLElement>(null);
  const scrollEl = useScrollElement();
  const compactRef = useRef(compact);
  compactRef.current = compact;

  useEffect(() => {
    const el = ref.current;
    if (!el || !scrollEl) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        const hidden = !!entry && !entry.isIntersecting;
        useUi.getState().setHeroHidden(hidden);
      },
      { root: scrollEl, rootMargin: '-56px 0px 0px 0px', threshold: 0 },
    );
    const target = el.querySelector('.eu-hero__actions') ?? el;
    io.observe(target);
    return () => {
      io.disconnect();
      useUi.getState().setHeroHidden(false);
    };
  }, [scrollEl]);

  const compactKey = compact ? `${compact.title}|${compact.coverId ?? ''}` : '';
  useEffect(() => {
    const c = compactRef.current;
    if (c) useUi.getState().setCompactTitle({ ...c, onPlay: c.onPlay ? () => compactRef.current?.onPlay?.() : undefined });
    return () => useUi.getState().setCompactTitle(null);
  }, [compactKey]);

  return (
    <header ref={ref} className={cx('eu-hero', className)}>
      <div
        className="eu-hero__cover"
        role={onCoverClick ? 'button' : undefined}
        tabIndex={onCoverClick ? 0 : undefined}
        onClick={onCoverClick}
        onKeyDown={(e) => {
          if (onCoverClick && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onCoverClick();
          }
        }}
      >
        {cover}
      </div>
      <div className="eu-hero__info">
        <div className="eu-hero__label">{label}</div>
        <h1 className="eu-hero__title">{title}</h1>
        {subtitle && <div className="eu-hero__subtitle">{subtitle}</div>}
        {meta && <div className="eu-hero__meta">{meta}</div>}
      </div>
      {(actions || actionsEnd) && (
        <div className="eu-hero__actions">
          <div className="eu-hero__actions-start">{actions}</div>
          {actionsEnd && <div className="eu-hero__actions-end">{actionsEnd}</div>}
        </div>
      )}
    </header>
  );
}

export interface ListPanelProps {
  children: ReactNode;
  /** Pied « 14 morceaux · 40 min 27 s ». */
  footer?: ReactNode;
  className?: string;
}

export function ListPanel({ children, footer, className }: ListPanelProps) {
  return (
    <section className={cx('eu-list-panel', className)}>
      {children}
      {footer && <footer className="eu-list-panel__footer">{footer}</footer>}
    </section>
  );
}

/** En-tête de vue `.eu-page-header` (titre `--eu-type-page` + actions à droite). */
export function PageHeader({ title, subtitle, actions, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={cx('eu-page-header', className)}>
      <div className="eu-page-header__titles">
        <h1 className="eu-page-title">{title}</h1>
        {subtitle && <span className="eu-page-header__subtitle">{subtitle}</span>}
      </div>
      {actions && <div className="eu-page-header__actions">{actions}</div>}
    </header>
  );
}

/** Titre de section `--eu-type-heading` + lien « Tout afficher » à droite. */
export function SectionHeader({ title, action }: { title: ReactNode; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="eu-section-header">
      <h2 className="eu-section-title">{title}</h2>
      {action && (
        <button type="button" className="eu-section-header__link" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
