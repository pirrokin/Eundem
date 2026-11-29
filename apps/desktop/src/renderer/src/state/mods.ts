/**
 * Mods : liste (desktop, bridge.mods), erreurs d'exécution, éléments ajoutés à la barre latérale, mode sans échec,
 * rechargement à chaud, CSS perso (web). Le chargement réel est fait par mods/runtime.ts.
 */
import { create } from 'zustand';
import type { ModInfo } from '@eundem/shared';
import { bridge, safeModeFromUrl } from '../lib/env';
import { getSettingOr, setSetting } from '../lib/storage';

export interface ModSidebarItem {
  modId: string;
  id: string;
  label: string;
  /** Nom d'icône lucide (« sparkles ») ; voir components/icons. */
  icon?: string;
  onClick: () => void;
}

interface ModsState {
  available: boolean;
  mods: ModInfo[];
  /** Erreurs d'exécution des scripts (le mod a été désactivé). */
  errors: Record<string, string>;
  sidebarItems: ModSidebarItem[];
  safeMode: boolean;
  hotReload: boolean;
  webCss: string;
  setHotReload(on: boolean): void;
  setWebCss(css: string): void;
}

export const useMods = create<ModsState>()((set) => ({
  available: bridge !== null,
  mods: [],
  errors: {},
  sidebarItems: [],
  safeMode: safeModeFromUrl,
  hotReload: getSettingOr('mods.hotReload', true),
  webCss: getSettingOr('mods.webCss', ''),
  setHotReload(on) {
    set({ hotReload: on });
    setSetting('mods.hotReload', on);
  },
  setWebCss(css) {
    set({ webCss: css });
    setSetting('mods.webCss', css);
  },
}));
