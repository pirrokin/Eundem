/**
 * Thèmes : un thème = des options de mise en page + des valeurs de variables CSS (--eu-*).
 * La liste canonique des variables et les 5 thèmes intégrés sont définis par le renderer d'après docs/DESIGN.md.
 */

export type BackgroundMode = 'artwork' | 'gradient' | 'solid' | 'image';

export interface ThemeOptions {
  colorScheme: 'dark' | 'light';
  /** Fond de fenêtre : pochette floutée du morceau en cours, dégradé, couleur unie ou image. */
  background: BackgroundMode;
  /** 'gradient' : valeur CSS (linear-gradient…) ; 'image' : URL (data:/file:/https:). */
  backgroundValue: string | null;
  /** Barre latérale complète (Apple Music) ou rail d'icônes (Liner). */
  sidebar: 'full' | 'rail';
  /** Barre de lecture flottante en bas (Liner/Spotify) ou en haut (Apple Music). */
  playerPosition: 'bottom' | 'top';
  density: 'compact' | 'comfortable';
  /** L'accent suit la couleur « vibrant » de la pochette en cours. */
  dynamicAccent: boolean;
}

export interface ThemeDefinition {
  /** [a-z0-9-] ; les thèmes intégrés : verre, pomme, emeraude, oled, nocturne. */
  id: string;
  name: string;
  author?: string;
  description?: string;
  options: ThemeOptions;
  /** Variables CSS, clés SANS le préfixe « --eu- » (ex. { "accent": "#fa2d48", "radius-lg": "18px" }). */
  vars: Record<string, string>;
  /** CSS additionnel facultatif appliqué avec le thème. */
  css?: string;
}

export const BUILTIN_THEME_IDS = ['verre', 'pomme', 'emeraude', 'oled', 'nocturne'] as const;
export type BuiltinThemeId = (typeof BUILTIN_THEME_IDS)[number];
export const DEFAULT_THEME_ID: BuiltinThemeId = 'verre';
