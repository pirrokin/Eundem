/**
 * Retours visuels : égaliseur « en cours », état vide, squelettes, bandeau.
 */
import type { CSSProperties, ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert, type LucideIcon } from 'lucide-react';
import { cx } from '../lib/dom';
import { Button } from './Button';
import type { ButtonVariant } from '../lib/ui-types';

/* --------------------------------------------------------------------------- Égaliseur */

/** 3 barres animées (accent ; Salon en contexte Salon), figées à 40/80/60 % en pause. */
export function Equalizer({ playing, tone, className }: { playing: boolean; tone?: 'salon'; className?: string }) {
  return (
    <span className={cx('eu-eq', className)} data-state={playing ? 'playing' : 'paused'} data-tone={tone} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/* --------------------------------------------------------------------------- État vide */

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  text?: ReactNode;
  action?: { label: string; onClick: () => void; icon?: LucideIcon; variant?: ButtonVariant };
  className?: string;
}

export function EmptyState({ icon: Icon, title, text, action, className }: EmptyStateProps) {
  return (
    <div className={cx('eu-empty', className)}>
      <span className="eu-empty__icon" aria-hidden="true">
        <Icon size={28} strokeWidth={1.75} />
      </span>
      <h2 className="eu-empty__title">{title}</h2>
      {text && <p className="eu-empty__text">{text}</p>}
      {action && (
        <Button variant={action.variant ?? 'primary'} icon={action.icon} onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------- Squelette */

/** Bloc de chargement (affiché seulement après 150 ms d'attente, reflet 1200 ms). */
export function Skeleton({ width, height, radius, className, style }: { width?: number | string; height?: number | string; radius?: number | string; className?: string; style?: CSSProperties }) {
  return <span className={cx('eu-skeleton', className)} style={{ width, height, borderRadius: radius, ...style }} aria-hidden="true" />;
}

/** Lignes de chargement d'une liste de morceaux. */
export function SkeletonRows({ rows = 8, art = false }: { rows?: number; art?: boolean }) {
  return (
    <div className="eu-skeleton-rows" aria-busy="true" aria-label="Chargement…">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="eu-skeleton-rows__row" data-art={art || undefined}>
          {art && <Skeleton width="var(--eu-thumb)" height="var(--eu-thumb)" radius="var(--eu-r-xs)" />}
          <Skeleton width={`${40 + ((i * 37) % 35)}%`} height={12} />
          <Skeleton width={36} height={12} />
        </div>
      ))}
    </div>
  );
}

/** Grille de cartes de chargement. */
export function SkeletonCards({ count = 8 }: { count?: number }) {
  return (
    <div className="eu-grid eu-skeleton-cards" aria-busy="true" aria-label="Chargement…">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="eu-skeleton-cards__card">
          <Skeleton className="eu-skeleton-cards__cover" />
          <Skeleton width="70%" height={12} />
          <Skeleton width="45%" height={10} />
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------------------ Bandeau */

const BANNER_ICONS = { info: Info, warning: TriangleAlert, error: CircleAlert } as const;

/**
 * Bandeau `.eu-banner[data-kind]` (DESIGN §5.13). Le message (`children`) est annoncé une fois (role="status", ou
 * "alert" pour une panne, §12.3) ; `detail` (ex. compte à rebours « · nouvelle tentative dans 5 s ») s'affiche à la
 * suite, hors de la région annoncée, pour ne pas être répété à chaque mise à jour.
 */
export function Banner({
  kind = 'info',
  children,
  detail,
  action,
  className,
}: {
  kind?: 'info' | 'warning' | 'error';
  children: ReactNode;
  detail?: ReactNode;
  action?: { label: string; onClick: () => void };
  className?: string;
}) {
  const Icon = BANNER_ICONS[kind];
  return (
    <div className={cx('eu-banner', className)} data-kind={kind}>
      <Icon size={16} strokeWidth={2} aria-hidden="true" />
      <span className="eu-banner__text">
        <span role={kind === 'info' ? 'status' : 'alert'}>{children}</span>
        {detail}
      </span>
      {action && (
        <Button variant="ghost" size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
