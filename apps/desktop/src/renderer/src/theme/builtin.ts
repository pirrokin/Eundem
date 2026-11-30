/**
 * Les 5 thèmes intégrés (DESIGN §2.2). Leurs variables CSS vivent dans styles/themes.css (@layer eu.themes,
 * `:root[data-theme="…"]` et `[data-theme-scope="…"]` pour les aperçus) ; ici : nom, options de mise en page, et les
 * quelques couleurs utiles hors CSS (fond de fenêtre au démarrage, carte de thème).
 */
import type { BuiltinThemeId, ThemeDefinition } from '@eundem/shared';

export interface BuiltinTheme extends ThemeDefinition {
  id: BuiltinThemeId;
}

export const BUILTIN_THEMES: readonly BuiltinTheme[] = [
  {
    id: 'verre',
    name: 'Verre',
    description: 'Très sombre, verre discret, couleur tirée de la pochette.',
    options: {
      colorScheme: 'dark',
      background: 'artwork',
      backgroundValue: null,
      sidebar: 'full',
      playerPosition: 'bottom',
      density: 'comfortable',
      dynamicAccent: true,
    },
    vars: { bg: '#050506', accent: '#f4f3ef', salon: '#ff8a3d' },
  },
  {
    id: 'pomme',
    name: 'Pomme',
    description: 'Clair, façon Apple Music, barre de lecture en haut.',
    options: {
      colorScheme: 'light',
      background: 'gradient',
      backgroundValue: null,
      sidebar: 'full',
      playerPosition: 'top',
      density: 'comfortable',
      dynamicAccent: false,
    },
    vars: { bg: '#f5f5f7', accent: '#d70f2c', salon: '#b45309' },
  },
  {
    id: 'emeraude',
    name: 'Émeraude',
    description: 'Sombre, accent vert.',
    options: {
      colorScheme: 'dark',
      background: 'gradient',
      backgroundValue: 'radial-gradient(120% 80% at 20% 0%, #0f3d27 0%, #07110d 60%)',
      sidebar: 'full',
      playerPosition: 'bottom',
      density: 'comfortable',
      dynamicAccent: false,
    },
    vars: { bg: '#07110d', accent: '#3ddc97', salon: '#ff8a3d' },
  },
  {
    id: 'oled',
    name: 'OLED',
    description: 'Noir pur, sans verre ni ombre.',
    options: {
      colorScheme: 'dark',
      background: 'solid',
      backgroundValue: null,
      sidebar: 'rail',
      playerPosition: 'bottom',
      density: 'comfortable',
      dynamicAccent: false,
    },
    vars: { bg: '#000000', accent: '#ff5c93', salon: '#ff8a3d' },
  },
  {
    id: 'nocturne',
    name: 'Nocturne',
    description: 'Charte maison : fond uni, halo braise et grille.',
    options: {
      colorScheme: 'dark',
      background: 'solid',
      backgroundValue: null,
      sidebar: 'full',
      playerPosition: 'bottom',
      density: 'comfortable',
      dynamicAccent: false,
    },
    vars: { bg: '#0a0a0c', accent: '#ff7a45', salon: '#7fd4ff' },
  },
];

export function builtinTheme(id: string): BuiltinTheme | undefined {
  return BUILTIN_THEMES.find((t) => t.id === id);
}
