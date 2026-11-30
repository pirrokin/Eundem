/**
 * Thème : thème actif, réglages de l'éditeur (couche eu.user), thèmes des mods et thèmes perso, pochette de la page.
 * L'application au DOM (attributs data-* de <html>, variables) est faite par theme/apply.ts.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { DEFAULT_THEME_ID, MOD_ID_PATTERN, type CoverColors, type ThemeDefinition, type ThemeOptions } from '@eundem/shared';
import { bridge } from '../lib/env';
import { getSettingOr, setSetting, type UserThemeSettings } from '../lib/storage';
import { BUILTIN_THEMES, builtinTheme } from '../theme/builtin';

export interface ArtSource {
  coverId: string | null;
  colors: CoverColors | null;
}

interface RegisteredTheme {
  def: ThemeDefinition;
  /** Qui l'a enregistré (« mod:<id> », « custom »). */
  source: string;
}

interface ThemeState {
  themeId: string;
  user: UserThemeSettings;
  registered: RegisteredTheme[];
  /** Pochette de la page affichée (Album, Playlist, Artiste) ; null ailleurs. */
  pageArt: ArtSource | null;

  setTheme(id: string): void;
  setUser(patch: Partial<UserThemeSettings>): void;
  resetUser(): void;
  /** Enregistre un thème (mods, thèmes perso). Retourne la fonction de retrait. */
  registerTheme(def: ThemeDefinition, source: string): () => void;
  /** Enregistre un thème perso (desktop : écrit comme mod via bridge.mods.saveTheme ; web : localStorage). */
  saveCustomTheme(def: ThemeDefinition): Promise<void>;
  removeCustomTheme(id: string): void;
  setPageArt(art: ArtSource | null): void;
}

/** Valide un thème venant d'un mod ou d'un import (identifiant, clés et valeurs de variables). */
export function sanitizeTheme(def: ThemeDefinition): ThemeDefinition | null {
  if (!def || typeof def !== 'object' || typeof def.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(def.id)) return null;
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(def.vars ?? {})) {
    if (!/^[a-z0-9-]{1,64}$/.test(k) || typeof v !== 'string' || /[;{}<>]/.test(v)) continue;
    vars[k] = v.trim();
  }
  const o: Partial<ThemeOptions> = def.options ?? {};
  const options: ThemeOptions = {
    colorScheme: o.colorScheme === 'light' ? 'light' : 'dark',
    background: ['artwork', 'gradient', 'solid', 'image'].includes(o.background as string) ? (o.background as ThemeOptions['background']) : 'solid',
    backgroundValue: typeof o.backgroundValue === 'string' && !/[;{}<>]/.test(o.backgroundValue) ? o.backgroundValue : null,
    sidebar: o.sidebar === 'rail' ? 'rail' : 'full',
    playerPosition: o.playerPosition === 'top' ? 'top' : 'bottom',
    density: o.density === 'compact' ? 'compact' : 'comfortable',
    dynamicAccent: o.dynamicAccent === true,
  };
  return {
    id: def.id,
    name: typeof def.name === 'string' && def.name.trim() ? def.name.trim().slice(0, 60) : def.id,
    author: typeof def.author === 'string' ? def.author : undefined,
    description: typeof def.description === 'string' ? def.description : undefined,
    options,
    vars,
    css: typeof def.css === 'string' ? def.css : undefined,
  };
}

function initialRegistered(): RegisteredTheme[] {
  if (bridge) return [];
  const custom = getSettingOr('theme.custom', []);
  return (Array.isArray(custom) ? custom : [])
    .map((d) => sanitizeTheme(d))
    .filter((d): d is ThemeDefinition => d !== null)
    .map((def) => ({ def, source: 'custom' }));
}

export const useTheme = create<ThemeState>()((set, get) => ({
  themeId: getSettingOr('theme.id', DEFAULT_THEME_ID),
  user: getSettingOr('theme.user', {}),
  registered: initialRegistered(),
  pageArt: null,

  setTheme(id) {
    set({ themeId: id });
    setSetting('theme.id', id);
  },

  setUser(patch) {
    const user = { ...get().user, ...patch };
    for (const [k, v] of Object.entries(user)) if (v === undefined) delete (user as Record<string, unknown>)[k];
    set({ user });
    setSetting('theme.user', user);
  },

  resetUser() {
    // La transparence de la fenêtre n'appartient pas au thème : elle survit à la remise à zéro des retouches.
    const { windowAlpha } = get().user;
    const user: UserThemeSettings = windowAlpha ? { windowAlpha } : {};
    set({ user });
    setSetting('theme.user', user);
  },

  registerTheme(def, source) {
    const clean = sanitizeTheme(def);
    if (!clean || builtinTheme(clean.id)) return () => undefined;
    const entry: RegisteredTheme = { def: clean, source };
    set((s) => ({ registered: [...s.registered.filter((r) => r.def.id !== clean.id), entry] }));
    return () => set((s) => ({ registered: s.registered.filter((r) => r !== entry) }));
  },

  async saveCustomTheme(def) {
    const clean = sanitizeTheme(def);
    if (!clean) throw new Error('Thème invalide (identifiant : lettres minuscules, chiffres et tirets).');
    if (bridge) {
      if (!MOD_ID_PATTERN.test(clean.id)) throw new Error('Identifiant de thème invalide.');
      await bridge.mods.saveTheme(clean);
      // Le rechargement à chaud des mods l'enregistrera comme thème de mod.
      get().registerTheme(clean, `mod:${clean.id}`);
      return;
    }
    const others = getSettingOr('theme.custom', []).filter((t) => t.id !== clean.id);
    setSetting('theme.custom', [...others, clean]);
    get().registerTheme(clean, 'custom');
  },

  removeCustomTheme(id) {
    if (!bridge) setSetting('theme.custom', getSettingOr('theme.custom', []).filter((t) => t.id !== id));
    set((s) => ({ registered: s.registered.filter((r) => !(r.def.id === id && r.source === 'custom')) }));
    if (get().themeId === id) get().setTheme(DEFAULT_THEME_ID);
  },

  setPageArt(art) {
    const cur = get().pageArt;
    if (cur?.coverId === art?.coverId && cur?.colors === art?.colors) return;
    set({ pageArt: art });
  },
}));

/** Tous les thèmes disponibles : intégrés, puis mods et perso. */
export function allThemes(s: Pick<ThemeState, 'registered'> = useTheme.getState()): ThemeDefinition[] {
  return [...BUILTIN_THEMES, ...s.registered.map((r) => r.def)];
}

/** Thème actif (repli sur Verre si l'identifiant n'existe plus). */
export function resolveTheme(s: Pick<ThemeState, 'themeId' | 'registered'> = useTheme.getState()): ThemeDefinition {
  return builtinTheme(s.themeId) ?? s.registered.find((r) => r.def.id === s.themeId)?.def ?? builtinTheme(DEFAULT_THEME_ID)!;
}

/** Options effectives : celles du thème, surchargées par les réglages de l'éditeur. */
export function effectiveOptions(s: Pick<ThemeState, 'themeId' | 'registered' | 'user'> = useTheme.getState()): ThemeOptions {
  const t = resolveTheme(s);
  const u = s.user;
  return {
    ...t.options,
    ...(u.background ? { background: u.background } : {}),
    ...(u.background === 'image' && u.backgroundImage ? { backgroundValue: u.backgroundImage } : {}),
    ...(u.sidebar ? { sidebar: u.sidebar } : {}),
    ...(u.playerPosition ? { playerPosition: u.playerPosition } : {}),
    ...(u.density ? { density: u.density } : {}),
    ...(u.dynamicAccent !== undefined ? { dynamicAccent: u.dynamicAccent } : {}),
  };
}

/**
 * Le fond et l'accent suivent la pochette de la page (Album, Playlist, Artiste) tant que la vue est montée :
 * `usePageArt(album?.coverId, album?.colors)`.
 */
export function usePageArt(coverId: string | null | undefined, colors: CoverColors | null | undefined): void {
  useEffect(() => {
    if (!coverId && !colors) return;
    useTheme.getState().setPageArt({ coverId: coverId ?? null, colors: colors ?? null });
    return () => {
      const cur = useTheme.getState().pageArt;
      if (cur?.coverId === (coverId ?? null)) useTheme.getState().setPageArt(null);
    };
  }, [coverId, colors]);
}
