/**
 * Champs et contrôles (DESIGN §5.3) : chips, contrôle segmenté, champ de recherche, interrupteur, liste déroulante, kbd.
 */
import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { Check, ChevronDown, Search, X, type LucideIcon } from 'lucide-react';
import { cx } from '../lib/dom';
import { NNBSP } from '../lib/format';
import { rectOf, type ButtonSize } from '../lib/ui-types';
import { openMenu } from '../state/ui';

/* -------------------------------------------------------------------------------- Kbd */

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="eu-kbd">{children}</kbd>;
}

/* ------------------------------------------------------------------------------- Chip */

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressed?: boolean;
  selected?: boolean;
  icon?: LucideIcon;
  /** 'meta' : non interactif (« 14 morceaux · 40 min 27 s »). */
  kind?: 'meta';
  /** Bouton ✕ (recherches récentes). */
  onRemove?: () => void;
  removeLabel?: string;
}

export function Chip({ pressed, selected, icon: Icon, kind, onRemove, removeLabel, className, children, type = 'button', ...rest }: ChipProps) {
  if (kind === 'meta') {
    return (
      <span className={cx('eu-chip', className)} data-kind="meta">
        {Icon && <Icon size={12} strokeWidth={2} aria-hidden="true" />}
        {children}
      </span>
    );
  }
  const chip = (
    <button
      type={type}
      className={cx('eu-chip', className)}
      aria-pressed={pressed}
      aria-selected={selected}
      data-removable={onRemove ? true : undefined}
      {...rest}
    >
      {Icon && <Icon size={14} strokeWidth={2} aria-hidden="true" />}
      {children}
    </button>
  );
  if (!onRemove) return chip;
  return (
    <span className="eu-chip-group">
      {chip}
      <button type="button" className="eu-chip__remove" aria-label={removeLabel ?? 'Retirer'} data-tooltip={removeLabel ?? 'Retirer'} onClick={onRemove}>
        <X size={12} strokeWidth={2.25} aria-hidden="true" />
      </button>
    </span>
  );
}

/* ------------------------------------------------------------------------- Segmented */

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  disabledReason?: string;
}

export interface SegmentedProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** Nom accessible du groupe. */
  label: string;
  /** Rend des onglets (role="tablist") plutôt qu'un groupe radio. */
  asTabs?: boolean;
  /** Icônes seules (libellé en info-bulle). */
  iconOnly?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

export function Segmented<T extends string>({ options, value, onChange, label, asTabs, iconOnly, size = 'md', className }: SegmentedProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const active = el.querySelector<HTMLElement>('[data-active="true"]');
      if (!active) return;
      el.style.setProperty('--eu-seg-x', `${active.offsetLeft}px`);
      el.style.setProperty('--eu-seg-w', `${active.offsetWidth}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, options]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const enabled = options.filter((o) => !o.disabled);
    const i = enabled.findIndex((o) => o.value === value);
    const next = enabled[(i + (e.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length];
    if (next) {
      onChange(next.value);
      requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[data-active="true"]')?.focus());
    }
  };

  return (
    <div
      ref={ref}
      className={cx('eu-segmented', className)}
      data-size={size}
      role={asTabs ? 'tablist' : 'radiogroup'}
      aria-label={label}
      onKeyDown={onKey}
    >
      <span className="eu-segmented__indicator" aria-hidden="true" />
      {options.map((o) => {
        const active = o.value === value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            type="button"
            className="eu-segmented__item"
            data-active={active}
            role={asTabs ? 'tab' : 'radio'}
            aria-selected={asTabs ? active : undefined}
            aria-checked={asTabs ? undefined : active}
            aria-disabled={o.disabled || undefined}
            aria-label={iconOnly ? o.label : undefined}
            data-tooltip={o.disabled && o.disabledReason ? o.disabledReason : iconOnly ? o.label : undefined}
            tabIndex={active ? 0 : -1}
            onClick={() => !o.disabled && onChange(o.value)}
          >
            {Icon && <Icon size={16} strokeWidth={1.75} aria-hidden="true" />}
            {!iconOnly && <span>{o.label}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ----------------------------------------------------------------------- SearchField */

export interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Nom accessible (défaut : le placeholder). */
  label?: string;
  /** 'lg' = 44 px (vue Recherche). */
  size?: 'md' | 'lg';
  /** Indication de raccourci masquée au focus (« Ctrl K »). */
  shortcutHint?: string | null;
  onSubmit?: () => void;
  /** Échap sur un champ vide (rendre le focus à la liste). */
  onEscape?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
  width?: number | string;
}

export function SearchField({
  value,
  onChange,
  placeholder = 'Rechercher',
  label,
  size = 'md',
  shortcutHint,
  onSubmit,
  onEscape,
  onKeyDown,
  autoFocus,
  inputRef,
  className,
  width,
}: SearchFieldProps) {
  const local = useRef<HTMLInputElement | null>(null);
  const setRef = (el: HTMLInputElement | null) => {
    local.current = el;
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef) (inputRef as { current: HTMLInputElement | null }).current = el;
  };
  return (
    <div className={cx('eu-search-field', className)} data-size={size} data-filled={value ? true : undefined} style={width !== undefined ? { width } : undefined}>
      <Search className="eu-search-field__icon" size={16} strokeWidth={2} aria-hidden="true" />
      <input
        ref={setRef}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        autoFocus={autoFocus}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (value) onChange('');
            else onEscape?.();
          } else if (e.key === 'Enter') {
            onSubmit?.();
          }
        }}
      />
      {value ? (
        <button
          type="button"
          className="eu-search-field__clear"
          aria-label="Effacer"
          data-tooltip="Effacer"
          onClick={() => {
            onChange('');
            local.current?.focus();
          }}
        >
          <X size={14} strokeWidth={2.25} aria-hidden="true" />
        </button>
      ) : shortcutHint ? (
        <kbd className="eu-kbd eu-search-field__hint" aria-hidden="true">
          {shortcutHint}
        </kbd>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------------------ Switch */

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Nom accessible (si pas de <label> associé). */
  label?: string;
  id?: string;
  disabled?: boolean;
  disabledReason?: string;
}

export function Switch({ checked, onChange, label, id, disabled, disabledReason }: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      className="eu-switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-tooltip={disabled && disabledReason ? disabledReason : undefined}
      onClick={() => !disabled && onChange(!checked)}
    >
      <span className="eu-switch__thumb" aria-hidden="true" />
    </button>
  );
}

/* ------------------------------------------------------------------------------ Select */

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
}

export interface SelectProps<T extends string> {
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  label: string;
  size?: ButtonSize;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
}

export function Select<T extends string>({ value, options, onChange, label, size = 'md', disabled, disabledReason, className }: SelectProps<T>) {
  const current = options.find((o) => o.value === value);
  const Icon = current?.icon;
  return (
    <button
      type="button"
      className={cx('eu-select', 'eu-btn', className)}
      data-variant="glass"
      data-size={size}
      aria-haspopup="menu"
      aria-label={`${label}${NNBSP}: ${current?.label ?? ''}`}
      aria-disabled={disabled || undefined}
      data-tooltip={disabled && disabledReason ? disabledReason : undefined}
      onClick={(e) => {
        if (disabled) return;
        openMenu(
          options.map((o) => ({
            label: o.label,
            icon: o.icon ?? (o.value === value ? Check : undefined),
            checked: o.value === value,
            radio: true,
            onSelect: () => onChange(o.value),
          })),
          { rect: rectOf(e.currentTarget), placement: 'bottom-start' },
          { label, returnFocus: e.currentTarget },
        );
      }}
    >
      {Icon && <Icon size={16} strokeWidth={2} aria-hidden="true" />}
      <span className="eu-btn__label">{current?.label ?? label}</span>
      <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}
