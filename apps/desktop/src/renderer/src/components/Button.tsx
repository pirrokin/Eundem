/**
 * Boutons (DESIGN §5.2) : `.eu-btn[data-variant][data-size]`, `.eu-icon-btn[data-size][data-shape]`, `.eu-play-btn`,
 * `.eu-split-btn`. Un bouton désactivé reste focalisable (aria-disabled) et affiche sa raison en info-bulle.
 */
import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { ChevronDown, LoaderCircle, Pause, Play, type LucideIcon } from 'lucide-react';
import { cx } from '../lib/dom';
import type { ButtonSize, ButtonVariant, MenuItem } from '../lib/ui-types';
import { rectOf } from '../lib/ui-types';
import { openMenu } from '../state/ui';

type NativeButton = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'>;

function tooltipAttrs(tooltip: string | undefined, shortcut: string | undefined): Record<string, string> {
  const a: Record<string, string> = {};
  if (tooltip) a['data-tooltip'] = tooltip;
  if (tooltip && shortcut) a['data-shortcut'] = shortcut;
  return a;
}

function guardClick(disabled: boolean | undefined, onClick: NativeButton['onClick']) {
  return (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    onClick?.(e);
  };
}

/* ------------------------------------------------------------------------------ Button */

export interface ButtonProps extends NativeButton {
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  iconEnd?: LucideIcon;
  /** Remplace l'icône par un indicateur de chargement (aria-busy). */
  loading?: boolean;
  disabled?: boolean;
  /** Raison affichée en info-bulle quand le bouton est désactivé. */
  disabledReason?: string;
  tooltip?: string;
  shortcut?: string;
}

const ICON_SIZE: Record<ButtonSize, number> = { sm: 14, md: 16, lg: 18 };

export function Button({
  ref,
  variant = 'glass',
  size = 'md',
  icon: Icon,
  iconEnd: IconEnd,
  loading,
  disabled,
  disabledReason,
  tooltip,
  shortcut,
  className,
  children,
  onClick,
  type = 'button',
  ...rest
}: ButtonProps) {
  const s = ICON_SIZE[size];
  const tip = disabled && disabledReason ? disabledReason : tooltip;
  return (
    <button
      ref={ref}
      type={type}
      className={cx('eu-btn', className)}
      data-variant={variant}
      data-size={size}
      data-loading={loading || undefined}
      aria-busy={loading || undefined}
      aria-disabled={disabled || undefined}
      onClick={guardClick(disabled || loading, onClick)}
      {...tooltipAttrs(tip, disabled ? undefined : shortcut)}
      {...rest}
    >
      {loading ? (
        <LoaderCircle size={s} aria-hidden="true" />
      ) : Icon ? (
        <Icon size={s} strokeWidth={2} aria-hidden="true" />
      ) : null}
      {children !== undefined && <span className="eu-btn__label">{children}</span>}
      {IconEnd && <IconEnd size={s} strokeWidth={2} aria-hidden="true" />}
    </button>
  );
}

/* -------------------------------------------------------------------------- IconButton */

export interface IconButtonProps extends NativeButton {
  ref?: Ref<HTMLButtonElement>;
  icon: LucideIcon;
  /** Libellé accessible ET info-bulle (obligatoire). */
  label: string;
  shortcut?: string;
  size?: 24 | 28 | 32 | 36 | 40;
  shape?: 'square' | 'circle';
  /** Bascule : aria-pressed + point sous l'icône. */
  pressed?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  /** Icône pleine (Play, Heart…). */
  filled?: boolean;
  /** Petit repère sur l'icône (« 1 » de Répéter ce morceau). */
  badge?: ReactNode;
  /** false = pas d'info-bulle (ex. déjà portée par un parent). */
  tooltip?: string | false;
  iconSize?: number;
}

const ICON_BTN_ICON: Record<NonNullable<IconButtonProps['size']>, number> = { 24: 14, 28: 16, 32: 18, 36: 18, 40: 20 };

export function IconButton({
  ref,
  icon: Icon,
  label,
  shortcut,
  size = 32,
  shape = 'square',
  pressed,
  disabled,
  disabledReason,
  filled,
  badge,
  tooltip,
  iconSize,
  className,
  onClick,
  type = 'button',
  ...rest
}: IconButtonProps) {
  const tip = tooltip === false ? undefined : disabled && disabledReason ? disabledReason : (tooltip ?? label);
  return (
    <button
      ref={ref}
      type={type}
      className={cx('eu-icon-btn', className)}
      data-size={size}
      data-shape={shape}
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={disabled || undefined}
      onClick={guardClick(disabled, onClick)}
      {...tooltipAttrs(tip, disabled ? undefined : shortcut)}
      {...rest}
    >
      <Icon
        size={iconSize ?? ICON_BTN_ICON[size]}
        strokeWidth={1.75}
        fill={filled ? 'currentColor' : 'none'}
        aria-hidden="true"
      />
      {badge !== undefined && <span className="eu-icon-btn__badge">{badge}</span>}
    </button>
  );
}

/* -------------------------------------------------------------------------- PlayButton */

export interface PlayButtonProps extends NativeButton {
  ref?: Ref<HTMLButtonElement>;
  playing: boolean;
  /** 40 (barre), 44 (cartes), 56 (mobile), 64 (plein écran). */
  size?: 32 | 40 | 44 | 56 | 64;
  state?: 'buffering' | 'loading' | null;
  label?: string;
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  /** Icône de remplacement (ex. ListPlus « Ajouter au Salon » sur une carte en contexte Salon). */
  icon?: LucideIcon;
}

export function PlayButton({
  ref,
  playing,
  size = 40,
  state,
  label,
  shortcut,
  disabled,
  disabledReason,
  icon,
  className,
  onClick,
  type = 'button',
  ...rest
}: PlayButtonProps) {
  const Icon = icon ?? (playing ? Pause : Play);
  const text = label ?? (playing ? 'Pause' : 'Lecture');
  const iconPx = Math.round(size * 0.42);
  return (
    <button
      ref={ref}
      type={type}
      className={cx('eu-play-btn', className)}
      data-size={size}
      data-state={state ?? (playing ? 'playing' : 'paused')}
      aria-label={text}
      aria-disabled={disabled || undefined}
      onClick={guardClick(disabled, onClick)}
      {...tooltipAttrs(disabled && disabledReason ? disabledReason : text, disabled ? undefined : shortcut)}
      {...rest}
    >
      <Icon
        size={iconPx}
        strokeWidth={icon ? 2 : 0}
        fill={icon ? 'none' : 'currentColor'}
        aria-hidden="true"
        className={!icon && !playing ? 'eu-play-btn__play' : undefined}
      />
    </button>
  );
}

/* ------------------------------------------------------------------------- SplitButton */

export interface SplitButtonProps {
  label: string;
  icon?: LucideIcon;
  variant?: ButtonVariant;
  size?: ButtonSize;
  onClick: () => void;
  /** Entrées du menu du chevron (construites à l'ouverture). */
  menu: () => MenuItem[];
  menuLabel?: string;
  disabled?: boolean;
  disabledReason?: string;
  shortcut?: string;
  className?: string;
}

export function SplitButton({
  label,
  icon,
  variant = 'salon',
  size = 'md',
  onClick,
  menu,
  menuLabel = "Plus d'options",
  disabled,
  disabledReason,
  shortcut,
  className,
}: SplitButtonProps) {
  return (
    <div className={cx('eu-split-btn', className)} data-variant={variant} data-size={size} role="group" aria-label={label}>
      <Button
        variant={variant}
        size={size}
        icon={icon}
        onClick={onClick}
        disabled={disabled}
        disabledReason={disabledReason}
        shortcut={shortcut}
        className="eu-split-btn__main"
      >
        {label}
      </Button>
      <button
        type="button"
        className="eu-split-btn__toggle"
        aria-label={menuLabel}
        aria-haspopup="menu"
        data-tooltip={menuLabel}
        onClick={(e) => openMenu(menu(), { rect: rectOf(e.currentTarget), placement: 'bottom-end' }, { label: menuLabel, returnFocus: e.currentTarget })}
      >
        <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
