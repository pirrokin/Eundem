/**
 * Couleurs : conversions sRGB ↔ OKLab / OKLCH, contraste WCAG, accent dynamique borné (DESIGN §2.3).
 * Sans dépendance au DOM : utilisable dans le Worker du fond flouté.
 */
export type RGB = [number, number, number];

export interface OKLCH {
  l: number;
  c: number;
  h: number;
}

export function hexToRgb(hex: string): RGB | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let s = m[1]!;
  if (s.length === 3) s = s.replace(/./g, (ch) => ch + ch);
  const n = parseInt(s, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex([r, g, b]: RGB): string {
  const to = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

export function srgbToOklab([r, g, b]: RGB): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab → sRGB (non borné : peut sortir de [0, 1]). */
export function oklabToSrgbRaw(L: number, a: number, b: number): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

export function rgbToOklch(rgb: RGB): OKLCH {
  const [L, a, b] = srgbToOklab(rgb);
  const c = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

export function hexToOklch(hex: string): OKLCH | null {
  const rgb = hexToRgb(hex);
  return rgb ? rgbToOklch(rgb) : null;
}

const inGamut = ([r, g, b]: RGB) => r >= -1e-4 && r <= 1.0001 && g >= -1e-4 && g <= 1.0001 && b >= -1e-4 && b <= 1.0001;

/** OKLCH → sRGB dans le gamut (réduction de la chroma si besoin). */
export function oklchToRgb({ l, c, h }: OKLCH): RGB {
  const rad = (h * Math.PI) / 180;
  let chroma = c;
  let rgb = oklabToSrgbRaw(l, chroma * Math.cos(rad), chroma * Math.sin(rad));
  for (let i = 0; i < 24 && !inGamut(rgb); i++) {
    chroma *= 0.88;
    rgb = oklabToSrgbRaw(l, chroma * Math.cos(rad), chroma * Math.sin(rad));
  }
  return [Math.min(1, Math.max(0, rgb[0])), Math.min(1, Math.max(0, rgb[1])), Math.min(1, Math.max(0, rgb[2]))];
}

export function oklchToHex(c: OKLCH): string {
  return rgbToHex(oklchToRgb(c));
}

/** Luminance relative WCAG. */
export function luminance([r, g, b]: RGB): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(a: string, b: string): number {
  const ra = hexToRgb(a);
  const rb = hexToRgb(b);
  if (!ra || !rb) return 1;
  const la = luminance(ra);
  const lb = luminance(rb);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Teinte du Salon (violet) en OKLCH : l'accent dynamique s'en écarte. */
export const SALON_HUE = 285;

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export interface DynamicAccent {
  accent: string;
  accentText: string;
  accentSoft: string;
}

/**
 * Accent tiré de la couleur « vibrant » de la pochette (DESIGN §2.3) :
 * sombre L ∈ [.72 ; .84], C ∈ [.08 ; .20] ; clair L ∈ [.48 ; .56] ; C < .04 → null (repli du thème) ;
 * décalé de 40° s'il tombe à moins de 30° de la teinte Salon.
 */
export function dynamicAccentFrom(vibrant: string, scheme: 'dark' | 'light'): DynamicAccent | null {
  const src = hexToOklch(vibrant);
  if (!src || src.c < 0.04) return null;
  let h = src.h;
  const d = hueDistance(h, SALON_HUE);
  if (d < 30) {
    const signed = ((h - SALON_HUE + 540) % 360) - 180;
    h = (h + (signed >= 0 ? 40 : -40) + 360) % 360;
  }
  const c = clamp(src.c, 0.08, 0.2);
  const l = scheme === 'dark' ? clamp(src.l, 0.72, 0.84) : clamp(src.l, 0.48, 0.56);
  const accentRgb = oklchToRgb({ l, c, h });
  const accent = rgbToHex(accentRgb);
  const accentText = scheme === 'dark' ? oklchToHex({ l: Math.max(l, 0.8), c, h }) : oklchToHex({ l: Math.min(l, 0.5), c, h });
  const [r, g, b] = accentRgb.map((v) => Math.round(v * 255));
  return { accent, accentText, accentSoft: `rgb(${r} ${g} ${b} / ${scheme === 'dark' ? 0.18 : 0.1})` };
}

/** Garde de luminance d'un pixel (fond « pochette floue ») : borne L et C en OKLCH. */
export interface LuminanceGuard {
  minL: number;
  maxL: number;
  maxC: number;
}

export const GUARD_DARK: LuminanceGuard = { minL: 0.14, maxL: 0.38, maxC: 0.14 };
export const GUARD_LIGHT: LuminanceGuard = { minL: 0.93, maxL: 0.985, maxC: 0.05 };
export const GUARD_FULLSCREEN: LuminanceGuard = { minL: 0.08, maxL: 0.32, maxC: 0.14 };

/** Meilleure couleur de texte (#111 ou #fff) sur un fond donné (avatars). */
export function readableOn(bg: string): '#111111' | '#ffffff' {
  return contrastRatio(bg, '#111111') >= contrastRatio(bg, '#ffffff') ? '#111111' : '#ffffff';
}
