/**
 * Élément de navigation `.eu-nav-item` (DESIGN §5.4) : icône + libellé, aria-current="page" si la route correspond,
 * cible de dépôt (`data-drop="valid|invalid"`), point « en direct » et compteur (item Salon), rail (cases 48×48,
 * info-bulle à droite). Avec `to` : lien (<a href>) ; sans `to` (éléments ajoutés par les mods) : <button>, pour rester
 * focalisable et activable au clavier.
 */
import type { DragEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { LucideIcon } from 'lucide-react';
import { cx } from '../lib/dom';
import { formatNumber } from '../lib/format';

export interface NavItemProps {
  to?: string;
  /** Correspondance exacte de la route (Accueil). */
  end?: boolean;
  /** Préfixes supplémentaires qui rendent l'item actif (ex. « /album/ » pour Albums). */
  matchPrefixes?: string[];
  icon?: LucideIcon;
  /** Visuel à la place de l'icône (mini-mosaïque des playlists). */
  leading?: ReactNode;
  label: string;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  /** Mode rail : libellé masqué, info-bulle à droite. */
  rail?: boolean;
  /** Point « en direct » (pulse pendant la lecture du Salon). */
  live?: boolean | 'idle';
  count?: number;
  drop?: 'valid' | 'invalid' | null;
  /** Couleur de l'anneau de dépôt (Salon : violet). */
  tone?: 'salon';
  /** Variante (`data-kind`) : 'playlist' = ligne de 32 px avec mini-mosaïque (DESIGN §5.4). */
  kind?: 'playlist';
  /** Raison affichée pendant un dépôt interdit / bulle d'action. */
  dropHint?: string | null;
  onDragEnter?: (e: DragEvent<HTMLElement>) => void;
  onDragOver?: (e: DragEvent<HTMLElement>) => void;
  onDragLeave?: (e: DragEvent<HTMLElement>) => void;
  onDrop?: (e: DragEvent<HTMLElement>) => void;
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  trailing?: ReactNode;
  className?: string;
  shortcut?: string;
}

export function NavItem({
  to,
  end,
  matchPrefixes,
  icon: Icon,
  leading,
  label,
  onClick,
  rail,
  live,
  count,
  drop,
  tone,
  kind,
  dropHint,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
  onContextMenu,
  onKeyDown,
  trailing,
  className,
  shortcut,
}: NavItemProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const path = location.pathname;
  const active =
    to !== undefined &&
    (end ? path === to : path === to || path.startsWith(`${to}/`) || (matchPrefixes ?? []).some((p) => path.startsWith(p)));
  const common = {
    className: cx('eu-nav-item', className),
    'aria-label': rail ? label : undefined,
    'data-tooltip': rail ? label : (dropHint ?? undefined),
    'data-shortcut': rail ? shortcut : undefined,
    'data-tooltip-placement': 'right',
    'data-drop': drop ?? undefined,
    'data-tone': tone,
    'data-kind': kind,
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
    onContextMenu,
    onKeyDown,
  };
  const content = (
    <>
      <span className="eu-nav-item__icon" aria-hidden="true">
        {leading ?? (Icon ? <Icon size={rail ? 20 : 18} strokeWidth={1.75} /> : null)}
      </span>
      <span className="eu-nav-item__label">{label}</span>
      {live !== undefined && live !== false && <span className="eu-live-dot" data-live={live === true || undefined} aria-hidden="true" />}
      {count !== undefined && count > 0 && (
        <span className="eu-nav-item__count" aria-label={`${count} à l'écoute`}>
          {formatNumber(count)}
        </span>
      )}
      {trailing}
      {drop && dropHint && !rail && <span className="eu-nav-item__drop-hint">{dropHint}</span>}
    </>
  );
  if (to === undefined) {
    return (
      <button type="button" {...common} onClick={onClick}>
        {content}
      </button>
    );
  }
  return (
    <a
      href={`#${to}`}
      {...common}
      aria-current={active ? 'page' : undefined}
      draggable={false}
      onClick={(e) => {
        if (onClick) onClick(e);
        if (e.defaultPrevented) return;
        e.preventDefault();
        navigate(to);
      }}
    >
      {content}
    </a>
  );
}
