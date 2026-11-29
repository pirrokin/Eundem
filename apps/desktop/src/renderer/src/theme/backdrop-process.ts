/**
 * Calcul du fond « pochette floue » (DESIGN §2.3) : pochette 96 px dessinée une fois dans un canvas 320×200,
 * flou (--eu-art-blur / 4) + saturate(1.4), garde de luminance OKLCH par pixel. Exécuté dans un Worker
 * (OffscreenCanvas) ou, à défaut, sur le fil principal.
 */
import { oklabToSrgbRaw, srgbToOklab, type LuminanceGuard } from './color';

export interface BackdropRequest {
  id: number;
  url: string;
  width: number;
  height: number;
  /** Flou en px du canvas (déjà divisé par 4). */
  blur: number;
  saturate: number;
  guard: LuminanceGuard;
}

export interface BackdropResult {
  id: number;
  blob: Blob | null;
  /** Luminance OKLCH moyenne après garde (voile renforcé au-delà de .35 en sombre). */
  meanL: number;
  error?: string;
}

type Canvas2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function makeCanvas(w: number, h: number): { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: Canvas2D } {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D indisponible');
    return { canvas, ctx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D indisponible');
  return { canvas, ctx };
}

/** Garde de luminance appliquée en place sur des pixels RGBA. Retourne L moyen. */
export function guardPixels(data: Uint8ClampedArray, guard: LuminanceGuard): number {
  let sumL = 0;
  const n = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const [L, a, b] = srgbToOklab([data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255]);
    const l = Math.min(guard.maxL, Math.max(guard.minL, L));
    const c = Math.hypot(a, b);
    const k = c > guard.maxC && c > 0 ? guard.maxC / c : 1;
    const rgb = oklabToSrgbRaw(l, a * k, b * k);
    data[i] = Math.round(Math.min(1, Math.max(0, rgb[0])) * 255);
    data[i + 1] = Math.round(Math.min(1, Math.max(0, rgb[1])) * 255);
    data[i + 2] = Math.round(Math.min(1, Math.max(0, rgb[2])) * 255);
    data[i + 3] = 255;
    sumL += l;
  }
  return n > 0 ? sumL / n : 0;
}

export async function processBackdrop(req: BackdropRequest): Promise<BackdropResult> {
  try {
    const res = await fetch(req.url, { mode: 'cors' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bitmap = await createImageBitmap(await res.blob());
    const { canvas, ctx } = makeCanvas(req.width, req.height);
    // Débord de la taille du flou pour éviter des bords transparents.
    const pad = req.blur * 2;
    const scale = Math.max((req.width + pad * 2) / bitmap.width, (req.height + pad * 2) / bitmap.height);
    const dw = bitmap.width * scale;
    const dh = bitmap.height * scale;
    ctx.filter = `blur(${req.blur}px) saturate(${req.saturate})`;
    ctx.drawImage(bitmap, (req.width - dw) / 2, (req.height - dh) / 2, dw, dh);
    ctx.filter = 'none';
    bitmap.close();
    const img = ctx.getImageData(0, 0, req.width, req.height);
    const meanL = guardPixels(img.data, req.guard);
    ctx.putImageData(img, 0, 0);
    const blob =
      'convertToBlob' in canvas
        ? await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })
        : await new Promise<Blob | null>((resolve) => (canvas as HTMLCanvasElement).toBlob(resolve, 'image/webp', 0.9));
    return { id: req.id, blob, meanL };
  } catch (err) {
    return { id: req.id, blob: null, meanL: 0, error: err instanceof Error ? err.message : String(err) };
  }
}
