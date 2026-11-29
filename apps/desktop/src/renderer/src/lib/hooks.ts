/** Hooks utilitaires partagés. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type RefCallback } from 'react';

/** Élément qui défile pour la vue courante (`.eu-main`) : sert aux listes et grilles virtualisées. */
export const ScrollElementContext = createContext<HTMLElement | null>(null);

export function useScrollElement(): HTMLElement | null {
  return useContext(ScrollElementContext);
}

/* --------------------------------------------------------------- Variables CSS en px */

const rootListeners = new Set<() => void>();
let rootVersion = 0;
if (typeof MutationObserver !== 'undefined') {
  new MutationObserver(() => {
    rootVersion++;
    for (const cb of [...rootListeners]) cb();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-density', 'data-theme', 'style', 'data-viewport'] });
}

function subscribeRoot(cb: () => void): () => void {
  rootListeners.add(cb);
  return () => rootListeners.delete(cb);
}

/** Valeur numérique (px) d'une variable CSS de :root, relue quand la densité / le thème changent. */
export function useCssVarPx(name: string, fallback: number): number {
  useSyncExternalStore(subscribeRoot, () => rootVersion);
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const v = parseFloat(raw);
  return Number.isFinite(v) ? v : fallback;
}

/** Largeur de la boîte de contenu (même mesure que ResizeObserver contentRect.width, fractionnaire). */
function contentWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  const extra =
    parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
  return Math.max(0, el.getBoundingClientRect().width - (Number.isFinite(extra) ? extra : 0));
}

/**
 * Largeur (boîte de contenu) d'un élément suivie par ResizeObserver. Le ref retourné est stable : le passer tel quel,
 * ou dans un ref callback mémoïsé (useCallback), sinon l'observateur est recréé à chaque rendu.
 */
export function useElementWidth<T extends HTMLElement>(): [RefCallback<T>, number] {
  const [width, setWidth] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const setRef = useCallback((el: T | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    const update = (w: number) => setWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
    update(contentWidth(el));
    ro.current = new ResizeObserver((entries) => update(entries[0]?.contentRect.width ?? contentWidth(el)));
    ro.current.observe(el);
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return [setRef, width];
}

/** Valeur « retardée » (anti-rebond). */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Valeur après un délai d'affichage (ex. squelettes après 150 ms). */
export function useDelayedFlag(on: boolean, ms: number): boolean {
  const [v, setV] = useState(false);
  useEffect(() => {
    if (!on) {
      setV(false);
      return;
    }
    const t = setTimeout(() => setV(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return v;
}
