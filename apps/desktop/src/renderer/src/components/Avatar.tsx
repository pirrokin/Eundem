/**
 * Avatars (DESIGN §5.13, §5.11) : `.eu-avatar[data-size]` (photo du profil, sinon initiale sur sa couleur ; icône pour
 * la lecture automatique) et
 * `.eu-avatar-stack` (chevauchement -6 px, 3 max + « +N »).
 */
import { useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { Lock, type LucideIcon } from 'lucide-react';
import { coverSizeFor, coverUrl } from '../lib/api';
import { cx } from '../lib/dom';
import { initialOf } from '../lib/format';
import { readableOn } from '../theme/color';

export type AvatarSize = 16 | 18 | 20 | 24 | 28 | 32 | 36 | 40 | 64 | 72 | 96;

export interface AvatarProps {
  profile: { name: string; color: string; avatarId?: string | null } | null | undefined;
  /** Icône à la place de l'initiale (ex. Sparkles pour la lecture automatique). */
  icon?: LucideIcon;
  size?: AvatarSize;
  /** Cadenas (profil admin). */
  admin?: boolean;
  /** Badge en bas à droite (ex. icône Speaker de l'hôte). */
  badge?: ReactNode;
  /** Info-bulle (ex. « Ajouté par Léa »). */
  title?: string;
  /** Décoratif (dans un bouton ou une ligne déjà nommés par le prénom) : masqué aux lecteurs d'écran. */
  decorative?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function Avatar({ profile, size = 24, icon: Icon, admin, badge, title, decorative, className, style }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const photo = profile?.avatarId && broken !== profile.avatarId ? profile.avatarId : null;
  const color = profile?.color && /^#[0-9a-f]{6}$/i.test(profile.color) ? profile.color : '#8395a7';
  const label = profile?.name ?? "Quelqu'un";
  return (
    <span
      className={cx('eu-avatar', className)}
      data-size={size}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : (title ?? label)}
      aria-hidden={decorative || undefined}
      data-tooltip={title}
      style={{ ...style, ['--eu-avatar-bg' as string]: color, ['--eu-avatar-fg' as string]: readableOn(color) }}
    >
      {photo ? (
        <img className="eu-avatar__photo" src={coverUrl(photo, coverSizeFor(size))} alt="" draggable={false} onError={() => setBroken(photo)} />
      ) : Icon ? (
        <Icon className="eu-avatar__icon" size={Math.round(size * 0.55)} strokeWidth={2} aria-hidden="true" />
      ) : (
        <span className="eu-avatar__initial" aria-hidden="true">
          {initialOf(label)}
        </span>
      )}
      {admin && (
        <span className="eu-avatar__badge" data-kind="admin" aria-hidden="true">
          {/* DESIGN §5.13 : cadenas 12 px (badge de 16 px au moins) */}
          <Lock size={12} strokeWidth={2.25} />
        </span>
      )}
      {badge && !admin && <span className="eu-avatar__badge">{badge}</span>}
    </span>
  );
}

export interface AvatarStackProps {
  profiles: ReadonlyArray<{ id: string; name: string; color: string; avatarId?: string | null }>;
  size?: 20 | 24 | 32;
  max?: number;
  /** Clic → popover de présence. */
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  label?: string;
  className?: string;
}

export function AvatarStack({ profiles, size = 24, max = 3, onClick, label, className }: AvatarStackProps) {
  if (profiles.length === 0) return null;
  const shown = profiles.slice(0, max);
  const extra = profiles.length - shown.length;
  const names = profiles.map((p) => p.name).join(', ');
  const content = (
    <>
      {shown.map((p) => (
        <Avatar key={p.id} profile={p} size={size} className="eu-avatar-stack__item" />
      ))}
      {extra > 0 && (
        <span className="eu-avatar-stack__more" data-size={size}>
          +{extra}
        </span>
      )}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={cx('eu-avatar-stack', className)} data-size={size} aria-label={label ?? names} data-tooltip={names} onClick={onClick}>
        {content}
      </button>
    );
  }
  return (
    <span className={cx('eu-avatar-stack', className)} data-size={size} role="img" aria-label={label ?? names} data-tooltip={names}>
      {content}
    </span>
  );
}
