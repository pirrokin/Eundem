/**
 * Info-bulles globales `.eu-tooltip` (DESIGN §5.12) : tout élément portant `data-tooltip` (et éventuellement
 * `data-shortcut`, `data-tooltip-placement="right|bottom"`) en affiche une au survol ou au focus clavier,
 * après 500 ms (400 ms dans le rail, 0 si une bulle vient d'être affichée). Aucun composant enveloppe :
 * `<button {...tip('Lecture', 'Espace')}>` (lib/dom).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type Placement = 'top' | 'bottom' | 'right';

interface TipState {
  text: string;
  shortcut: string | null;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  placement: Placement;
}

const DELAY = 500;
const WARM_MS = 800;

export function TooltipHost() {
  const [tip, setTip] = useState<TipState | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const target = useRef<Element | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHide = useRef(0);

  useEffect(() => {
    const clear = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    const hide = () => {
      clear();
      if (target.current) lastHide.current = Date.now();
      target.current = null;
      setTip(null);
    };
    const show = (el: Element) => {
      const text = el.getAttribute('data-tooltip');
      if (!text || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      const wanted = el.getAttribute('data-tooltip-placement');
      setTip({
        text,
        shortcut: el.getAttribute('data-shortcut'),
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
        placement: wanted === 'right' || wanted === 'bottom' ? wanted : 'top',
      });
    };
    const schedule = (el: Element) => {
      if (target.current === el) return;
      clear();
      target.current = el;
      if (Date.now() - lastHide.current < WARM_MS) {
        show(el);
        return;
      }
      setTip(null);
      const delay = el.closest('.eu-sidebar[data-mode="rail"]') ? 400 : DELAY;
      timer.current = setTimeout(() => show(el), delay);
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = e.target instanceof Element ? e.target.closest('[data-tooltip]') : null;
      if (el) schedule(el);
      else if (target.current) hide();
    };
    const onFocus = (e: FocusEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      const el = t?.closest('[data-tooltip]') ?? null;
      if (el && t?.matches(':focus-visible')) schedule(el);
      else if (target.current) hide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && target.current) hide();
    };
    document.addEventListener('pointerover', onOver, true);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('focusin', onFocus, true);
    document.addEventListener('focusout', hide, true);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', hide);
    return () => {
      clear();
      document.removeEventListener('pointerover', onOver, true);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('focusin', onFocus, true);
      document.removeEventListener('focusout', hide, true);
      document.removeEventListener('scroll', hide, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  // Placement après mesure : au-dessus (retourné en dessous si pas la place), centré, borné à 8 px des bords.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const r = tip.rect;
    let left: number;
    let top: number;
    let placement = tip.placement;
    if (placement === 'right') {
      left = r.right + 8;
      top = r.top + r.height / 2 - h / 2;
      if (left + w > window.innerWidth - 8) placement = 'top';
    }
    if (placement === 'top' && r.top - h - 8 < 4) placement = 'bottom';
    if (placement === 'top') {
      left = r.left + r.width / 2 - w / 2;
      top = r.top - h - 6;
    } else if (placement === 'bottom') {
      left = r.left + r.width / 2 - w / 2;
      top = r.bottom + 6;
    } else {
      left = r.right + 8;
      top = r.top + r.height / 2 - h / 2;
    }
    left = Math.min(Math.max(8, left), window.innerWidth - w - 8);
    top = Math.min(Math.max(4, top), window.innerHeight - h - 4);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.dataset.placement = placement;
    el.dataset.ready = 'true';
  }, [tip]);

  if (!tip) return null;
  return (
    <div ref={ref} className="eu-tooltip" role="tooltip" key={`${tip.text}|${tip.rect.left}|${tip.rect.top}`}>
      {tip.text}
      {tip.shortcut && <span className="eu-tooltip__kbd">{tip.shortcut}</span>}
    </div>
  );
}
