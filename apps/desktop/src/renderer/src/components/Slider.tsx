/**
 * Curseur `.eu-slider` (progression, volume) — DESIGN §5.3 : piste 4 px (6 au survol), poignée 12 px au survol / focus /
 * glisser, zone de clic 24 px, bulle de valeur au-dessus du pointeur. role="slider" + aria-valuetext.
 * La valeur affichée suit `value` sauf pendant un glisser (valeur locale), pour ne pas « sauter » à 4 Hz.
 */
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { cx } from '../lib/dom';

export interface SliderProps {
  value: number;
  max: number;
  min?: number;
  /** Pas clavier (défaut 1 % de l'étendue). */
  step?: number;
  /** Pendant le glisser (et au clavier). */
  onChange?: (value: number) => void;
  /** Au relâchement (ou à chaque pas clavier). */
  onCommit?: (value: number) => void;
  label: string;
  valueText?: (value: number) => string;
  /** Texte de la bulle au-dessus du pointeur (ex. temps). */
  bubble?: (value: number) => string;
  disabled?: boolean;
  disabledReason?: string;
  kind?: 'progress' | 'volume';
  className?: string;
  style?: CSSProperties;
}

export function Slider({
  value,
  max,
  min = 0,
  step,
  onChange,
  onCommit,
  label,
  valueText,
  bubble,
  disabled,
  disabledReason,
  kind = 'progress',
  className,
  style,
}: SliderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const span = Math.max(1e-9, max - min);
  const shown = drag ?? value;
  const ratio = Math.min(1, Math.max(0, (shown - min) / span));
  const stepSize = step ?? span / 100;

  const valueAt = (clientX: number): number => {
    const el = ref.current;
    if (!el) return value;
    const r = el.getBoundingClientRect();
    const k = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
    return min + k * span;
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    const v = valueAt(e.clientX);
    setDrag(v);
    onChange?.(v);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const v = valueAt(e.clientX);
    if (bubble) setHover(v);
    if (drag !== null) {
      setDrag(v);
      onChange?.(v);
    }
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (drag === null) return;
    const v = valueAt(e.clientX);
    setDrag(null);
    onCommit?.(v);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    let v: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = value + stepSize;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = value - stepSize;
    else if (e.key === 'PageUp') v = value + span / 10;
    else if (e.key === 'PageDown') v = value - span / 10;
    else if (e.key === 'Home') v = min;
    else if (e.key === 'End') v = max;
    if (v === null || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    const clamped = Math.min(max, Math.max(min, v));
    onChange?.(clamped);
    onCommit?.(clamped);
  };

  const hoverRatio = hover !== null ? Math.min(1, Math.max(0, (hover - min) / span)) : null;
  return (
    <div
      ref={ref}
      className={cx('eu-slider', className)}
      data-kind={kind}
      data-dragging={drag !== null || undefined}
      role="slider"
      // Désactivé : reste focalisable (aria-disabled) pour que la raison soit lisible au clavier (DESIGN §5.1, §7.5).
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      // Étendue courte (volume 0–1) : valeur décimale exacte ; sinon entier (ms).
      aria-valuenow={span <= 10 ? Number(shown.toFixed(3)) : Math.round(shown)}
      aria-valuetext={valueText?.(shown)}
      aria-disabled={disabled || undefined}
      data-tooltip={disabled && disabledReason ? disabledReason : undefined}
      style={{ ...style, ['--eu-slider-value' as string]: ratio }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
      onPointerLeave={() => setHover(null)}
      onKeyDown={onKeyDown}
    >
      <div className="eu-slider__track">
        <div className="eu-slider__fill" />
      </div>
      {!disabled && <div className="eu-slider__thumb" />}
      {bubble && (hoverRatio !== null || drag !== null) && !disabled && (
        <div className="eu-slider__bubble" style={{ ['--eu-bubble-x' as string]: drag !== null ? ratio : hoverRatio }}>
          {bubble(drag ?? hover ?? value)}
        </div>
      )}
    </div>
  );
}
