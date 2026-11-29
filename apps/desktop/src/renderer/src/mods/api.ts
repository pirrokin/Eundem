/**
 * Construction de l'API passée aux scripts de mods (`EundemModAPI`, packages/shared/src/mods.ts).
 * Tout ce qu'un mod enregistre (abonnements, styles, variables, thèmes, items de barre latérale) est suivi et retiré
 * à la désactivation ou au rechargement. Un mod agit avec les droits du profil courant (aucun contournement du Salon).
 */
import type { EundemModAPI, ThemeDefinition } from '@eundem/shared';
import { localEngine } from '../audio/local';
import { appVersion } from '../lib/env';
import { navigate } from '../lib/navigation';
import { getSettingOr, setSetting } from '../lib/storage';
import { useMods } from '../state/mods';
import { usePlayer } from '../state/player';
import { useTheme } from '../state/theme';
import { toast } from '../state/ui';
import { modPlayerState, onModEvent } from './events';

/** Variables exposées par getVars() (DESIGN §11.4, sans le préfixe). */
const EXPOSED_VARS = [
  'accent', 'accent-text', 'accent-contrast', 'accent-soft', 'glass', 'radius-k', 'font-text', 'font-display', 'font-mono',
  'label-tracking', 'art-dim', 'art-blur', 'art-tint', 'art-tint-amount', 'bg', 'bg-elevated', 'tint-rgb', 'border',
  'border-strong', 'text-1', 'text-2', 'text-3', 'text-4', 'glass-rgb', 'overlay-rgb', 'chrome-bg', 'panel-bg',
  'overlay-bg', 'btn-primary-bg', 'btn-primary-fg', 'salon', 'salon-contrast', 'salon-soft', 'danger', 'warning',
  'success', 'focus', 'focus-halo', 'scrim', 'slider-fill', 'art-dominant', 'art-vibrant', 'art-muted', 'art-dark',
  'art-light',
];

export function addModStyle(modId: string, css: string, kind = 'style'): HTMLStyleElement {
  const el = document.createElement('style');
  el.dataset.euMod = modId;
  el.dataset.euModKind = kind;
  el.textContent = `@layer eu.mods {\n${css}\n}`;
  document.head.append(el);
  return el;
}

export function createModApi(modId: string, track: (cleanup: () => void) => void): EundemModAPI {
  const player = () => usePlayer.getState();
  return {
    version: appVersion,
    modId,
    on(event, cb) {
      const off = onModEvent(event, cb);
      track(off);
      return off;
    },
    player: {
      play: () => player().play(),
      pause: () => player().pause(),
      toggle: () => player().toggle(),
      next: () => player().next(),
      previous: () => player().previous(),
      getState: () => modPlayerState(),
    },
    theme: {
      setVars(vars) {
        const decls = Object.entries(vars)
          .filter(([k, v]) => /^[a-z0-9-]{1,64}$/.test(k) && typeof v === 'string' && !/[;{}<>]/.test(v))
          .map(([k, v]) => `--eu-${k}: ${v};`)
          .join(' ');
        const el = addModStyle(modId, `:root { ${decls} }`, 'vars');
        const off = () => el.remove();
        track(off);
        return off;
      },
      getVars() {
        const cs = getComputedStyle(document.documentElement);
        const out: Record<string, string> = {};
        for (const k of EXPOSED_VARS) out[k] = cs.getPropertyValue(`--eu-${k}`).trim();
        return out;
      },
      registerTheme(theme: ThemeDefinition) {
        const off = useTheme.getState().registerTheme(theme, `mod:${modId}`);
        track(off);
        return off;
      },
    },
    ui: {
      addStyle(css) {
        const el = addModStyle(modId, css);
        const off = () => el.remove();
        track(off);
        return off;
      },
      toast(message, kind = 'info') {
        toast({ message: String(message), kind: kind === 'error' ? 'error' : kind === 'success' ? 'success' : 'info' });
      },
      addSidebarItem(item) {
        const entry = { ...item, modId, id: `${modId}:${item.id}` };
        useMods.setState((s) => ({ sidebarItems: [...s.sidebarItems.filter((i) => i.id !== entry.id), entry] }));
        const off = () => useMods.setState((s) => ({ sidebarItems: s.sidebarItems.filter((i) => i.id !== entry.id) }));
        track(off);
        return off;
      },
      navigate(path) {
        navigate(String(path));
      },
    },
    audio: {
      getAnalyser() {
        return player().context === 'local' ? localEngine.getAnalyser() : null;
      },
    },
    storage: {
      get<T = unknown>(key: string): T | undefined {
        return getSettingOr('mods.storage', {})[modId]?.[key] as T | undefined;
      },
      set(key, value) {
        const all = getSettingOr('mods.storage', {});
        setSetting('mods.storage', { ...all, [modId]: { ...(all[modId] ?? {}), [key]: value } });
      },
    },
  };
}
