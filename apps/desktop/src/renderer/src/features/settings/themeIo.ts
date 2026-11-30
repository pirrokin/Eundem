/**
 * Thèmes perso : construction d'un `ThemeDefinition` à partir du thème actif et des réglages de l'éditeur, export en
 * fichier JSON, import (validation par `sanitizeTheme`). Format décrit dans DESIGN §11.5 et docs/MODDING.md.
 */
import type { ThemeDefinition } from '@eundem/shared';
import { allThemes, effectiveOptions, resolveTheme, sanitizeTheme, useTheme } from '../../state/theme';

/** Couleurs du thème actif recopiées dans un thème dupliqué (sans elles, un thème de mod repart des couleurs de Verre). */
const COPIED_VARS = [
  'bg', 'bg-elevated', 'tint-rgb', 'fill-a1', 'fill-a2', 'fill-a3', 'fill-a4', 'border', 'border-strong',
  'text-1', 'text-2', 'text-3', 'text-4', 'glass-rgb', 'overlay-rgb', 'glass', 'btn-primary-bg', 'btn-primary-fg',
  'salon', 'salon-contrast', 'salon-soft', 'danger', 'warning', 'success', 'focus', 'focus-halo', 'scrim',
  'art-tint', 'art-tint-amount', 'art-dim', 'art-blur', 'radius-k', 'font-text', 'font-display', 'label-tracking',
  'slider-fill', 'accent-contrast', 'warning-contrast', 'overlay-border', 'display-weight',
];
const ACCENT_VARS = ['accent', 'accent-text', 'accent-soft'];

/** « Mon thème 2 » → « mon-theme-2 ». */
export function slugify(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return /^[a-z0-9][a-z0-9-]{1,47}$/.test(base) ? base : `theme-${Date.now().toString(36)}`;
}

/** `id` s'il est libre, sinon `id-2`, `id-3`… (jamais l'identifiant d'un thème intégré, de mod ou perso). */
export function freeThemeId(id: string): string {
  const taken = new Set(allThemes().map((t) => t.id));
  if (!taken.has(id)) return id;
  for (let n = 2; ; n++) {
    const candidate = `${id.slice(0, 44)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Thème construit à partir de ce qui est affiché maintenant (thème actif + éditeur). */
export function snapshotTheme(name: string, id = slugify(name)): ThemeDefinition {
  // L'image de fond (data URL, souvent plusieurs Mo) n'entre pas dans le thème : elle reste dans la couche de
  // l'éditeur sur cet appareil, et le thème retombe sur « Pochette floue ».
  const s = useTheme.getState();
  const base = resolveTheme(s);
  const options = effectiveOptions(s);
  const cs = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  // Palette « une seule couleur » : le Salon et les boutons suivent l'accent ; les figer copierait la couleur du moment.
  const linked = s.user.palette === 'single' ? ['salon', 'salon-contrast', 'salon-soft', 'btn-primary-bg', 'btn-primary-fg'] : [];
  const copied = COPIED_VARS.filter((k) => !linked.includes(k));
  const keys = options.dynamicAccent ? copied.filter((k) => k !== 'accent-contrast') : [...copied, ...ACCENT_VARS];
  for (const k of keys) {
    const v = cs.getPropertyValue(`--eu-${k}`).trim();
    if (v && !/[;{}<>]/.test(v)) vars[k] = v;
  }
  return {
    id,
    name: name.trim() || 'Mon thème',
    author: undefined,
    description: `Dérivé de ${base.name}.`,
    options: options.background === 'image' ? { ...options, background: 'artwork', backgroundValue: null } : options,
    vars,
    css: base.css,
  };
}

export function downloadTheme(def: ThemeDefinition): void {
  const blob = new Blob([`${JSON.stringify(def, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${def.id}.eundem-theme.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Lit un thème JSON (ThemeDefinition, ou manifeste de mod « theme ») depuis un fichier choisi ou déposé. */
export async function parseThemeFile(file: File): Promise<ThemeDefinition> {
  try {
    const raw = JSON.parse(await file.text()) as Record<string, unknown>;
    // Manifeste de mod de type thème : { id, name, kind: 'theme', theme: {…} }.
    const candidate = raw && raw['kind'] === 'theme' && raw['theme'] ? { ...(raw['theme'] as object), id: raw['id'] } : raw;
    const def = sanitizeTheme(candidate as unknown as ThemeDefinition);
    if (!def) throw new Error("Ce fichier n'est pas un thème Eundem valide.");
    return def;
  } catch (err) {
    throw err instanceof SyntaxError ? new Error("Ce fichier n'est pas un JSON valide.") : err;
  }
}

/** Ouvre le sélecteur de fichier et lit un thème JSON. */
export function pickThemeFile(): Promise<ThemeDefinition | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      parseThemeFile(file).then(resolve, reject);
    };
    input.click();
  });
}
