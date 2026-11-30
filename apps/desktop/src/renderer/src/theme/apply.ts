/**
 * Application du thème au document :
 *  - attributs data-* de <html> (thème, options effectives, verre, mouvement, plateforme, viewport, fenêtre) ;
 *  - réglages de l'éditeur dans <style id="eu-user-theme"> (@layer eu.user) ;
 *  - thèmes des mods / perso compilés dans <style id="eu-mod-themes"> (@layer eu.themes) ;
 *  - variables runtime --eu-art-* (pochette de la page ou du morceau en cours, fondu 900 ms via @property) ;
 *  - accent dynamique borné (OKLCH, décalage anti-Salon) dans <style id="eu-runtime-accent">.
 */
import type { CoverColors, ThemeDefinition } from '@eundem/shared';
import { coverUrl } from '../lib/api';
import { bridge, isDesktop, prefersReducedMotion, prefersReducedTransparency } from '../lib/env';
import { setSetting } from '../lib/storage';
import { usePlayer } from '../state/player';
import { useSalon } from '../state/salon';
import { allThemes, effectiveOptions, resolveTheme, useTheme, type ArtSource } from '../state/theme';
import { useViewport } from '../state/viewport';
import { useUi } from '../state/ui';
import { builtinTheme } from './builtin';
import { dynamicAccentFrom, readableOn } from './color';

const root = document.documentElement;

function styleEl(id: string): HTMLStyleElement {
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = id;
    document.head.append(el);
  }
  return el;
}

function setAttr(name: string, value: string): void {
  if (root.getAttribute(name) !== value) root.setAttribute(name, value);
}

/* --------------------------------------------------------------------- Pochette effective */

/** Pochette qui pilote le fond et l'accent : celle de la page si « le fond suit la page », sinon le morceau en cours. */
export function effectiveArt(): ArtSource | null {
  const theme = useTheme.getState();
  const follows = theme.user.backgroundFollows ?? 'page';
  if (follows === 'page' && theme.pageArt) return theme.pageArt;
  return nowPlayingArt();
}

export function nowPlayingArt(): ArtSource | null {
  const player = usePlayer.getState();
  const track = player.context === 'salon' ? useSalon.getState().session?.current?.track : player.current?.track;
  return track ? { coverId: track.coverId, colors: track.colors } : null;
}

/* ------------------------------------------------------------------------- Compilation CSS */

/** Compile un thème en CSS (sélecteur racine + portée d'aperçu `[data-theme-scope]`). */
export function compileTheme(def: ThemeDefinition): string {
  const sel = `:root[data-theme="${def.id}"], [data-theme-scope="${def.id}"]`;
  const decls = Object.entries(def.vars)
    .map(([k, v]) => `  --eu-${k}: ${v};`)
    .join('\n');
  const scheme = `  color-scheme: ${def.options.colorScheme};`;
  return `${sel} {\n${scheme}\n${decls}\n}\n${def.css ?? ''}`;
}

function fontStack(kind: 'text' | 'display', value: string | undefined): string | null {
  if (!value) return null;
  if (kind === 'text') {
    if (value === 'inter') return null;
    if (value === 'system') return '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
    return `"${value.replace(/"/g, '')}", "Archivo", system-ui, sans-serif`;
  }
  // 'inter' (titres en largeur normale) et 'bricolage' (anciens réglages) gardent la police du thème.
  if (value === 'inter' || value === 'bricolage') return null;
  return `"${value.replace(/"/g, '')}", "Archivo", system-ui, sans-serif`;
}

/** Noir ou blanc, selon ce qui se lit le mieux sur une couleur CSS (#rrggbb ou rgb(…)). */
function contrastOn(color: string): string {
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  const hexColor = m ? `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : color;
  return /^#[0-9a-f]{6}$/i.test(hexColor) ? readableOn(hexColor) : 'var(--eu-accent-contrast)';
}

/** Part de transparence effective de la fenêtre (appli Windows seulement, 0–0,4). */
function windowAlpha(v: number | undefined): number {
  return bridge?.canTranslucent && typeof v === 'number' && Number.isFinite(v) ? Math.min(0.4, Math.max(0, v)) : 0;
}

let lastTranslucent: boolean | null = null;

function compileUser(): string {
  const u = useTheme.getState().user;
  const decls: string[] = [];
  if (u.accent && !u.dynamicAccent) {
    decls.push(`--eu-accent: ${u.accent};`, `--eu-accent-text: ${u.accent};`, `--eu-accent-soft: color-mix(in srgb, ${u.accent} 18%, transparent);`);
    // Texte posé sur l'accent choisi : noir ou blanc selon le meilleur contraste (correction auto, DESIGN §6.15).
    if (/^#[0-9a-f]{6}$/i.test(u.accent)) decls.push(`--eu-accent-contrast: ${readableOn(u.accent)};`);
  }
  const hex = (v: string | undefined): v is string => !!v && /^#[0-9a-f]{6}$/i.test(v);
  if (u.palette === 'single') {
    // Une seule couleur : le Salon n'a plus de teinte à lui, il suit l'accent (qui peut suivre la pochette).
    decls.push('--eu-salon: var(--eu-accent);', '--eu-salon-contrast: var(--eu-accent-contrast);', '--eu-salon-soft: var(--eu-accent-soft);');
  } else if (hex(u.salon)) {
    decls.push(`--eu-salon: ${u.salon};`, `--eu-salon-contrast: ${readableOn(u.salon)};`, `--eu-salon-soft: color-mix(in srgb, ${u.salon} 15%, transparent);`);
  }
  if (hex(u.buttons)) decls.push(`--eu-btn-primary-bg: ${u.buttons};`, `--eu-btn-primary-fg: ${readableOn(u.buttons)};`);
  else if (u.palette === 'single') decls.push('--eu-btn-primary-bg: var(--eu-accent);', '--eu-btn-primary-fg: var(--eu-accent-contrast);');
  const alpha = windowAlpha(u.windowAlpha);
  if (alpha > 0) decls.push(`--eu-window-alpha: ${alpha};`);
  if (typeof u.glass === 'number') decls.push(`--eu-glass: ${Math.min(1, Math.max(0, u.glass))};`);
  if (typeof u.radiusK === 'number') decls.push(`--eu-radius-k: ${Math.min(1.5, Math.max(0, u.radiusK))};`);
  if (typeof u.blur === 'number') decls.push(`--eu-art-blur: ${Math.min(120, Math.max(0, u.blur))}px;`);
  if (typeof u.dim === 'number') decls.push(`--eu-art-dim: ${Math.min(0.8, Math.max(0, u.dim))};`);
  const text = fontStack('text', u.fontText);
  if (text) decls.push(`--eu-font-text: ${text};`);
  const display = fontStack('display', u.fontDisplay);
  if (display) decls.push(`--eu-font-display: ${display};`);
  // « Titres en largeur normale » (valeur historique 'inter') : même police, sans l'élargissement.
  if (u.fontDisplay === 'inter') decls.push('--eu-display-stretch: normal;');
  if (u.background === 'image' && u.backgroundImage && !/["\\]/.test(u.backgroundImage)) {
    decls.push(`--eu-bg-image: url("${u.backgroundImage}");`);
  }
  if (decls.length === 0) return '';
  return `@layer eu.user {\n:root {\n  ${decls.join('\n  ')}\n}\n}`;
}

/* --------------------------------------------------------------------------- Application */

let lastArtKey = '';

function applyArt(): void {
  const art = effectiveArt();
  const c: CoverColors | null = art?.colors ?? null;
  const key = `${art?.coverId ?? ''}|${c?.dominant ?? ''}`;
  if (key === lastArtKey) return;
  lastArtKey = key;
  const style = root.style;
  if (c) {
    style.setProperty('--eu-art-dominant', c.dominant);
    style.setProperty('--eu-art-vibrant', c.vibrant);
    style.setProperty('--eu-art-muted', c.muted);
    style.setProperty('--eu-art-dark', c.dark);
    style.setProperty('--eu-art-light', c.light);
    root.dataset.artDark = String(c.isDark);
  } else {
    for (const k of ['dominant', 'vibrant', 'muted', 'dark', 'light']) style.removeProperty(`--eu-art-${k}`);
    delete root.dataset.artDark;
  }
  if (art?.coverId) style.setProperty('--eu-art-url', `url("${coverUrl(art.coverId, 600)}")`);
  else style.removeProperty('--eu-art-url');
  applyAccent();
}

function applyAccent(): void {
  const opts = effectiveOptions();
  const art = effectiveArt();
  const el = styleEl('eu-runtime-accent');
  const vibrant = art?.colors?.vibrant;
  const acc = opts.dynamicAccent && vibrant ? dynamicAccentFrom(vibrant, opts.colorScheme) : null;
  const css = acc
    ? `@layer eu.themes {\n:root:root[data-dynamic-accent="true"] {\n  --eu-accent: ${acc.accent};\n  --eu-accent-text: ${acc.accentText};\n  --eu-accent-soft: ${acc.accentSoft};\n  --eu-accent-contrast: ${contrastOn(acc.accent)};\n}\n}`
    : '';
  if (el.textContent !== css) el.textContent = css;
}

let lastModThemesCss = '';

function applyThemes(): void {
  const s = useTheme.getState();
  const theme = resolveTheme(s);
  const opts = effectiveOptions(s);
  const vp = useViewport.getState();
  setAttr('data-theme', theme.id);
  setAttr('data-color-scheme', opts.colorScheme);
  setAttr('data-background', opts.background);
  setAttr('data-dynamic-accent', String(opts.dynamicAccent));
  setAttr('data-density', opts.density);
  setAttr('data-sidebar', vp.railForced || vp.viewport !== 'desktop' ? 'rail' : opts.sidebar);
  setAttr('data-player-position', vp.width < 960 ? 'bottom' : opts.playerPosition);
  setAttr('data-viewport', vp.viewport);
  setAttr('data-platform', isDesktop ? 'electron' : 'web');
  // Fond « Dégradé » : base `backgroundValue` du thème (ex. Émeraude), sous les taches de couleur de la pochette.
  if (opts.background === 'gradient' && opts.backgroundValue) root.style.setProperty('--eu-bg-value', opts.backgroundValue);
  else root.style.removeProperty('--eu-bg-value');

  const u = s.user;
  const motion = u.motion === 'reduced' || ((u.motion ?? 'system') === 'system' && prefersReducedMotion()) ? 'reduced' : 'full';
  setAttr('data-motion', motion);
  setAttr('data-bg-motion', u.backgroundMotion === false ? 'off' : 'on');
  setAttr('data-lyrics-blur', u.lyricsBlur === false ? 'off' : 'on');
  // Fenêtre translucide : le processus principal active le matériau, la page laisse passer le fond.
  const translucent = windowAlpha(u.windowAlpha) > 0;
  setAttr('data-translucent', String(translucent));
  // Le fond posé en ligne au démarrage (applyEarlyTheme, anti-flash) masquerait le bureau : on le retire.
  if (translucent) document.body.style.backgroundColor = 'transparent';
  else if (document.body.style.backgroundColor === 'transparent') document.body.style.backgroundColor = '';
  if (bridge && translucent !== lastTranslucent) {
    lastTranslucent = translucent;
    bridge.window.setTranslucent(translucent);
  }

  // Thèmes des mods et perso (couche eu.themes, après les thèmes intégrés).
  const modCss = s.registered.length ? `@layer eu.themes {\n${s.registered.map((r) => compileTheme(r.def)).join('\n')}\n}` : '';
  if (modCss !== lastModThemesCss) {
    lastModThemesCss = modCss;
    styleEl('eu-mod-themes').textContent = modCss;
  }
  const userCss = compileUser();
  const userEl = styleEl('eu-user-theme');
  if (userEl.textContent !== userCss) userEl.textContent = userCss;

  // Verre : coupé si intensité < .05, économie d'effets ou préférence système.
  requestAnimationFrame(() => {
    const glass = parseFloat(getComputedStyle(root).getPropertyValue('--eu-glass')) || 0;
    setAttr('data-glass', glass < 0.05 || u.saveEffects || prefersReducedTransparency() ? 'off' : 'on');
    const bg = getComputedStyle(root).getPropertyValue('--eu-bg').trim();
    if (bg) {
      setSetting('theme.lastBg', bg);
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
    }
  });
  applyAccent();
}

/** Fenêtre cachée par le processus principal (zone de notification, réduite) : WindowState.visible === false. */
let hiddenByMain = false;

/** La fenêtre est-elle masquée (onglet caché, ou fenêtre Electron cachée / réduite) ? */
export function isWindowHidden(): boolean {
  return document.visibilityState === 'hidden' || hiddenByMain;
}

/** Fond de fenêtre connu avant le premier rendu (évite le flash) : valeur du thème intégré si possible. */
export function applyEarlyTheme(): void {
  const s = useTheme.getState();
  const t = builtinTheme(s.themeId);
  setAttr('data-theme', resolveTheme(s).id);
  setAttr('data-color-scheme', effectiveOptions(s).colorScheme);
  if (t?.vars.bg) document.body.style.backgroundColor = t.vars.bg;
}

/** Démarre l'application du thème (une fois). */
export function initThemeRuntime(): () => void {
  applyThemes();
  applyArt();
  const offs = [
    useTheme.subscribe((cur, prev) => {
      if (cur.themeId !== prev.themeId || cur.user !== prev.user || cur.registered !== prev.registered) applyThemes();
      if (cur.pageArt !== prev.pageArt || cur.user !== prev.user) applyArt();
    }),
    useViewport.subscribe((cur, prev) => {
      if (cur.viewport !== prev.viewport || cur.railForced !== prev.railForced || cur.width !== prev.width) applyThemes();
    }),
    usePlayer.subscribe((cur, prev) => {
      if (cur.context !== prev.context || cur.current !== prev.current) applyArt();
    }),
    useSalon.subscribe((cur, prev) => {
      if (cur.session?.current?.track.id !== prev.session?.current?.track.id) applyArt();
    }),
    useUi.subscribe((cur, prev) => {
      if (cur.fullscreen !== prev.fullscreen) root.dataset.fullscreen = String(cur.fullscreen);
    }),
  ];
  const mqMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const mqTransp = matchMedia('(prefers-reduced-transparency: reduce)');
  const onMq = () => applyThemes();
  mqMotion.addEventListener('change', onMq);
  mqTransp.addEventListener('change', onMq);

  // État de la fenêtre : normal | maximized | fullscreen | hidden (animations en pause si masquée).
  // Electron (backgroundThrottling: false) : document.visibilityState reste « visible » fenêtre cachée dans la zone de
  // notification ou réduite ; seul WindowState.visible le dit (cas de l'hôte en Mode Enceinte, caché des heures).
  let winState: 'normal' | 'maximized' | 'fullscreen' = 'normal';
  const applyWindow = () => setAttr('data-window', isWindowHidden() ? 'hidden' : winState);
  const onVis = () => applyWindow();
  document.addEventListener('visibilitychange', onVis);
  let offWin: (() => void) | null = null;
  if (bridge) {
    const set = (s: { maximized: boolean; fullScreen: boolean; visible?: boolean }) => {
      winState = s.fullScreen ? 'fullscreen' : s.maximized ? 'maximized' : 'normal';
      hiddenByMain = s.visible === false;
      applyWindow();
    };
    void bridge.window.getState().then(set, () => undefined);
    offWin = bridge.window.onStateChange(set);
  } else {
    const onFs = () => {
      winState = document.fullscreenElement ? 'fullscreen' : 'normal';
      applyWindow();
    };
    document.addEventListener('fullscreenchange', onFs);
    offWin = () => document.removeEventListener('fullscreenchange', onFs);
  }
  applyWindow();

  return () => {
    offs.forEach((off) => off());
    mqMotion.removeEventListener('change', onMq);
    mqTransp.removeEventListener('change', onMq);
    document.removeEventListener('visibilitychange', onVis);
    offWin?.();
  };
}

/** Thèmes proposés dans Réglages › Apparence. */
export function themeChoices(): ThemeDefinition[] {
  return allThemes();
}
