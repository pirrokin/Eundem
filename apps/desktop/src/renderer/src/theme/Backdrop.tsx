/**
 * Calque de fond `.eu-backdrop` (DESIGN §2.3) : pochette floue (2 calques A/B en fondu croisé de 900 ms, calculés
 * une fois par pochette dans un Worker), dégradé de pochette, uni + décor, image ; voile, grain et dérive.
 */
import { useEffect, useRef, useState } from 'react';
import { coverUrl } from '../lib/api';
import { useSalon } from '../state/salon';
import { usePlayer } from '../state/player';
import { effectiveOptions, useTheme } from '../state/theme';
import { GUARD_DARK, GUARD_LIGHT, type LuminanceGuard } from './color';
import { processBackdrop, type BackdropRequest, type BackdropResult } from './backdrop-process';
import BackdropWorker from './backdrop.worker?worker&inline';

/* ------------------------------------------------------------------ Client du Worker */

let worker: Worker | null = null;
let workerFailed = false;
let reqSeq = 0;
const pending = new Map<number, (r: BackdropResult) => void>();
const cache = new Map<string, { url: string; meanL: number }>();
const CACHE_MAX = 8;

function getWorker(): Worker | null {
  if (worker || workerFailed) return worker;
  try {
    if (typeof OffscreenCanvas === 'undefined') throw new Error('OffscreenCanvas indisponible');
    worker = new BackdropWorker();
    worker.onmessage = (e: MessageEvent<BackdropResult>) => {
      pending.get(e.data.id)?.(e.data);
      pending.delete(e.data.id);
    };
    worker.onerror = () => {
      workerFailed = true;
      worker = null;
    };
  } catch {
    workerFailed = true;
    worker = null;
  }
  return worker;
}

/** Fond flouté d'une pochette (URL blob, mise en cache par pochette + garde + flou). */
export async function blurredArtwork(
  coverId: string,
  opts: { blurPx: number; guard: LuminanceGuard },
): Promise<{ url: string; meanL: number } | null> {
  const key = `v2|${coverId}|${opts.blurPx}|${opts.guard.minL}-${opts.guard.maxL}-${opts.guard.maxC}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const req: BackdropRequest = {
    id: ++reqSeq,
    url: coverUrl(coverId, 96),
    width: 480,
    height: 300,
    blur: Math.max(0, opts.blurPx / 3),
    saturate: 1.2,
    guard: opts.guard,
  };
  const w = getWorker();
  const result = w
    ? await new Promise<BackdropResult>((resolve) => {
        pending.set(req.id, resolve);
        w.postMessage(req);
      })
    : await processBackdrop(req);
  if (!result.blob) return null;
  const value = { url: URL.createObjectURL(result.blob), meanL: result.meanL };
  cache.set(key, value);
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value as string;
    const old = cache.get(oldest);
    cache.delete(oldest);
    // Laisse le fondu en cours se terminer avant de libérer l'image.
    if (old) setTimeout(() => URL.revokeObjectURL(old.url), 5000);
  }
  return value;
}

/* ---------------------------------------------------------------------- Composant */

function useEffectiveArtCover(): string | null {
  const follows = useTheme((s) => s.user.backgroundFollows ?? 'page');
  const pageCover = useTheme((s) => s.pageArt?.coverId ?? null);
  const ctx = usePlayer((s) => s.context);
  const localCover = usePlayer((s) => s.current?.track.coverId ?? null);
  const salonCover = useSalon((s) => s.session?.current?.track.coverId ?? null);
  if (follows === 'page' && pageCover) return pageCover;
  return ctx === 'salon' ? salonCover : localCover;
}

export function Backdrop() {
  const mode = useTheme((s) => effectiveOptions(s).background);
  const scheme = useTheme((s) => effectiveOptions(s).colorScheme);
  const userBlur = useTheme((s) => s.user.blur);
  const bgImage = useTheme((s) => (s.user.background === 'image' ? (s.user.backgroundImage ?? null) : null));
  const coverId = useEffectiveArtCover();
  const [layers, setLayers] = useState<{ a: string | null; b: string | null; active: 'a' | 'b' }>({ a: null, b: null, active: 'a' });
  const [bright, setBright] = useState(false);
  const reqRef = useRef(0);

  useEffect(() => {
    if (mode !== 'artwork' || !coverId) {
      if (mode !== 'image') setLayers((l) => (l.a || l.b ? { a: null, b: null, active: 'a' } : l));
      return;
    }
    const my = ++reqRef.current;
    const computed = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--eu-art-blur')) || 64;
    const blurPx = typeof userBlur === 'number' ? userBlur : computed;
    void blurredArtwork(coverId, { blurPx, guard: scheme === 'light' ? GUARD_LIGHT : GUARD_DARK }).then((res) => {
      if (!res || my !== reqRef.current) return;
      setBright(scheme === 'dark' && res.meanL > 0.35);
      setLayers((l) => {
        const cur = l.active === 'a' ? l.a : l.b;
        if (cur === res.url) return l;
        return l.active === 'a' ? { a: l.a, b: res.url, active: 'b' } : { a: res.url, b: l.b, active: 'a' };
      });
    });
  }, [mode, coverId, scheme, userBlur]);

  const showArt = mode === 'artwork';
  return (
    <div className="eu-backdrop" data-mode={mode} data-bright={bright || undefined} aria-hidden="true">
      {showArt && (
        <>
          <div
            className="eu-backdrop__art"
            data-layer="a"
            data-active={layers.active === 'a' && !!layers.a}
            style={layers.a ? { backgroundImage: `url("${layers.a}")` } : undefined}
          />
          <div
            className="eu-backdrop__art"
            data-layer="b"
            data-active={layers.active === 'b' && !!layers.b}
            style={layers.b ? { backgroundImage: `url("${layers.b}")` } : undefined}
          />
        </>
      )}
      {mode === 'image' && bgImage && <div className="eu-backdrop__art" data-layer="image" data-active="true" />}
      <div className="eu-backdrop__gradient" />
      <div className="eu-backdrop__decor" />
      <div className="eu-backdrop__scrim" />
      <div className="eu-backdrop__grain" />
    </div>
  );
}
