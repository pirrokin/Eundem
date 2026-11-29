/**
 * Palette d'une pochette (CoverColors) : image réduite à 64×64, k-means k=5, puis dérivation des variantes
 * dominante / saturée / désaturée / sombre (luminance ≤ 0,18) / claire (luminance ≥ 0,85).
 */
import sharp from 'sharp';
import type { CoverColors } from '@eundem/shared';

type RGB = [number, number, number];

export const DARK_MAX_LUMINANCE = 0.18;
export const LIGHT_MIN_LUMINANCE = 0.85;

export async function computeColors(input: Buffer | string): Promise<CoverColors> {
  const { data, info } = await sharp(input, { failOn: 'none' })
    .resize(64, 64, { fit: 'cover' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return paletteFromPixels(data, info.channels);
}

/* ------------------------------------------------------------ outils couleur */

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function channelToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Luminance relative WCAG (0..1). */
export function relativeLuminance([r, g, b]: RGB): number {
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

/** Clarté perçue CIE L* (0..100) à partir d'une luminance relative. */
function lightnessFromLuminance(y: number): number {
  return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y;
}

export function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

export function hslToRgb(h: number, s: number, l: number): RGB {
  const hn = (((h % 360) + 360) % 360) / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [Math.round(hue(hn + 1 / 3) * 255), Math.round(hue(hn) * 255), Math.round(hue(hn - 1 / 3) * 255)];
}

export function toHex([r, g, b]: RGB): string {
  const h = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** Plus grande clarté HSL (≤ start) donnant une luminance ≤ max. */
function darkVariant(h: number, s: number, start: number, max: number): RGB {
  let lo = 0;
  let hi = clamp01(start);
  if (relativeLuminance(hslToRgb(h, s, hi)) <= max) return hslToRgb(h, s, hi);
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (relativeLuminance(hslToRgb(h, s, mid)) <= max) lo = mid;
    else hi = mid;
  }
  // l'arrondi à l'entier peut remonter légèrement la luminance : on vérifie.
  let rgb = hslToRgb(h, s, lo);
  while (relativeLuminance(rgb) > max && lo > 0) {
    lo = Math.max(0, lo - 0.005);
    rgb = hslToRgb(h, s, lo);
  }
  return rgb;
}

/** Plus petite clarté HSL (≥ start) donnant une luminance ≥ min. */
function lightVariant(h: number, s: number, start: number, min: number): RGB {
  let lo = clamp01(start);
  let hi = 1;
  if (relativeLuminance(hslToRgb(h, s, lo)) >= min) return hslToRgb(h, s, lo);
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (relativeLuminance(hslToRgb(h, s, mid)) >= min) hi = mid;
    else lo = mid;
  }
  let rgb = hslToRgb(h, s, hi);
  while (relativeLuminance(rgb) < min && hi < 1) {
    hi = Math.min(1, hi + 0.005);
    rgb = hslToRgb(h, s, hi);
  }
  return rgb;
}

/* ------------------------------------------------------------------ k-means */

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Cluster {
  color: RGB;
  count: number;
}

/** Distance pondérée (approximation perceptuelle « redmean » simplifiée). */
function dist2(px: Float64Array, i: number, c: readonly number[]): number {
  const dr = px[i * 3]! - c[0]!;
  const dg = px[i * 3 + 1]! - c[1]!;
  const db = px[i * 3 + 2]! - c[2]!;
  return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
}

export function kmeans(px: Float64Array, n: number, k: number, iterations = 16): Cluster[] {
  const rand = mulberry32(0x5eed);
  const centers: number[][] = [];
  const first = Math.floor(rand() * n);
  centers.push([px[first * 3]!, px[first * 3 + 1]!, px[first * 3 + 2]!]);
  const nearest = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
  while (centers.length < k) {
    const last = centers[centers.length - 1]!;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const d = dist2(px, i, last);
      if (d < nearest[i]!) nearest[i] = d;
      sum += nearest[i]!;
    }
    if (sum <= 0) break; // moins de k couleurs distinctes
    let target = rand() * sum;
    let idx = 0;
    for (; idx < n - 1; idx++) {
      target -= nearest[idx]!;
      if (target <= 0) break;
    }
    centers.push([px[idx * 3]!, px[idx * 3 + 1]!, px[idx * 3 + 2]!]);
  }

  const assign = new Int32Array(n).fill(-1);
  for (let it = 0; it < iterations; it++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestD = Number.POSITIVE_INFINITY;
      for (let j = 0; j < centers.length; j++) {
        const d = dist2(px, i, centers[j]!);
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      if (assign[i] !== best) {
        assign[i] = best;
        changed = true;
      }
    }
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const s = sums[assign[i]];
      s[0] += px[i * 3];
      s[1] += px[i * 3 + 1];
      s[2] += px[i * 3 + 2];
      s[3] += 1;
    }
    sums.forEach((s, j) => {
      if (s[3] > 0) centers[j] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
    });
    if (!changed) break;
  }

  const counts = new Array<number>(centers.length).fill(0);
  for (let i = 0; i < n; i++) counts[assign[i]] += 1;
  return centers
    .map((c, j) => ({ color: [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])] as RGB, count: counts[j] }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);
}

/* ------------------------------------------------------------------ palette */

const FALLBACK: CoverColors = {
  dominant: '#3a3a3c',
  vibrant: '#8e8e93',
  muted: '#48484a',
  dark: '#1c1c1e',
  light: '#e5e5ea',
  isDark: true,
};

export function paletteFromPixels(data: Uint8Array, channels = 3): CoverColors {
  const ch = Math.max(1, channels);
  const n = Math.floor(data.length / ch);
  if (n === 0) return { ...FALLBACK };
  const px = new Float64Array(n * 3);
  let lightnessSum = 0;
  for (let i = 0; i < n; i++) {
    const o = i * ch;
    const r = data[o]!;
    const g = ch >= 3 ? data[o + 1]! : r;
    const b = ch >= 3 ? data[o + 2]! : r;
    px[i * 3] = r;
    px[i * 3 + 1] = g;
    px[i * 3 + 2] = b;
    lightnessSum += lightnessFromLuminance(relativeLuminance([r, g, b]));
  }
  const clusters = kmeans(px, n, 5);
  const dominant = clusters[0]!.color;
  const [dh, ds, dl] = rgbToHsl(dominant);

  // Saturée la plus marquante : saturation × clarté moyenne × (un peu de) représentativité.
  let vibrantSource = dominant;
  let bestScore = -1;
  for (const c of clusters) {
    const share = c.count / n;
    if (share < 0.01) continue;
    const [, s, l] = rgbToHsl(c.color);
    const lightFit = 1 - Math.min(1, Math.abs(l - 0.5) / 0.5);
    const score = s * (0.35 + 0.65 * lightFit) * share ** 0.25;
    if (score > bestScore) {
      bestScore = score;
      vibrantSource = c.color;
    }
  }
  const [vh, vs, vl] = rgbToHsl(vibrantSource);
  const vibrant =
    vs < 0.12
      ? hslToRgb(vh, vs, Math.min(0.68, Math.max(0.45, vl)))
      : hslToRgb(vh, Math.max(vs, 0.55), Math.min(0.62, Math.max(0.42, vl)));

  const muted = hslToRgb(dh, Math.min(ds * 0.6, 0.35), Math.min(0.6, Math.max(0.32, dl)));

  // Variantes lisibles : teinte de la dominante (ou de la saturée si la dominante est grise).
  const tintH = ds < 0.12 && vs >= 0.12 ? vh : dh;
  const tintS = ds < 0.12 && vs >= 0.12 ? Math.min(vs, 0.45) : ds;
  const dark = darkVariant(tintH, Math.min(tintS, 0.7), Math.min(dl, 0.42), DARK_MAX_LUMINANCE - 0.005);
  const light = lightVariant(tintH, Math.min(tintS, 0.6), Math.max(dl, 0.82), LIGHT_MIN_LUMINANCE + 0.005);

  return {
    dominant: toHex(dominant),
    vibrant: toHex(vibrant),
    muted: toHex(muted),
    dark: toHex(dark),
    light: toHex(light),
    isDark: lightnessSum / n < 50,
  };
}
