/**
 * Exécution des mods (DESIGN §11.5, packages/shared/src/mods.ts) :
 *  - CSS injecté en <style data-eu-mod="<id>"> dans @layer eu.mods ;
 *  - thème des mods « theme » enregistré (id du thème = id du mod) ;
 *  - script chargé en module `blob:` puis appelé avec EundemModAPI (`export default (api) => cleanup`) ;
 *  - nettoyage complet à la désactivation et au rechargement à chaud (bridge.mods.onChange) ;
 *  - chargements d'un même mod sérialisés (deux sauvegardes rapprochées ne laissent pas d'effets en double) ;
 *  - confirmation explicite avant d'exécuter un script (DESIGN §11.5) : donnée à l'activation (enableMod) et mémorisée
 *    par mod (réglage `mods.scriptConfirmed`) ; un mod qui gagne un script par édition sur disque est désactivé et
 *    l'activation est reproposée ; un script qui plante est désactivé et signalé ;
 *  - web : pas de scripts, CSS perso stocké localement ; mode sans échec (Maj au lancement, ?safe=1).
 */
import type { ModInfo } from '@eundem/shared';
import { bridge } from '../lib/env';
import { errorMessage } from '../lib/errors';
import { NNBSP, quote } from '../lib/format';
import { getSettingOr, setSetting } from '../lib/storage';
import { useMods } from '../state/mods';
import { useTheme } from '../state/theme';
import { confirmDialog, customDialog, toast } from '../state/ui';
import { addModStyle, createModApi } from './api';
import { initModEvents } from './events';

interface LoadedMod {
  id: string;
  updatedAt: number;
  cleanups: Array<() => void>;
}

const loaded = new Map<string, LoadedMod>();
/** File d'attente des chargements par mod : un chargement attend la fin du précédent. */
const loadQueue = new Map<string, Promise<void>>();

/* -------------------------------------------------------- Scripts confirmés */

function scriptConfirmed(id: string): boolean {
  return getSettingOr('mods.scriptConfirmed', {})[id] === true;
}

function setScriptConfirmed(id: string, on: boolean): void {
  const cur = { ...getSettingOr('mods.scriptConfirmed', {}) };
  if (on) cur[id] = true;
  else delete cur[id];
  setSetting('mods.scriptConfirmed', cur);
}

/** Dialogue « Activer « X » ? » (DESIGN §10.5) ; résout true si confirmé. */
async function confirmScript(info: ModInfo): Promise<boolean> {
  const r = await confirmDialog({
    title: `Activer ${quote(info.manifest.name)}${NNBSP}?`,
    body: "Ce mod contient du code qui s'exécutera dans l'appli. N'active que des mods de confiance.",
    actions: [{ id: 'ok', label: 'Activer', variant: 'accent' }],
  });
  return r === 'ok';
}

function runCleanups(mod: LoadedMod): void {
  for (const fn of mod.cleanups.reverse()) {
    try {
      fn();
    } catch (err) {
      console.error(`[eundem] mod ${mod.id} : nettoyage en erreur`, err);
    }
  }
  mod.cleanups = [];
  document.querySelectorAll(`style[data-eu-mod="${CSS.escape(mod.id)}"]`).forEach((el) => el.remove());
}

function unload(id: string): void {
  const mod = loaded.get(id);
  if (!mod) return;
  runCleanups(mod);
  loaded.delete(id);
}

async function runScript(info: ModInfo, source: string, mod: LoadedMod): Promise<void> {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    const module = (await import(/* @vite-ignore */ url)) as { default?: unknown };
    const entry = module.default;
    if (typeof entry !== 'function') return;
    const api = createModApi(info.manifest.id, (fn) => mod.cleanups.push(fn));
    const result = await (entry as (api: unknown) => unknown)(api);
    if (typeof result === 'function') mod.cleanups.push(result as () => void);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Charge (ou recharge) un mod ; les chargements d'un même mod s'enchaînent au lieu de se chevaucher. */
function load(info: ModInfo): Promise<void> {
  const id = info.manifest.id;
  const run = () => loadNow(info);
  const next = (loadQueue.get(id) ?? Promise.resolve()).then(run, run);
  loadQueue.set(id, next);
  void next.finally(() => {
    if (loadQueue.get(id) === next) loadQueue.delete(id);
  });
  return next;
}

/** Script présent mais jamais confirmé (ex. manifeste modifié sur disque) : rien n'est exécuté, le mod est désactivé. */
async function refuseUnconfirmedScript(info: ModInfo): Promise<void> {
  const id = info.manifest.id;
  try {
    useMods.setState({ mods: await bridge!.mods.setEnabled(id, false) });
  } catch {
    /* la liste suivra au prochain rechargement */
  }
  toast({
    message: `Le mod ${quote(info.manifest.name)} contient du code non confirmé : il a été désactivé.`,
    kind: 'warning',
    action: { label: 'Activer…', onClick: () => void enableMod(id) },
  });
}

async function loadNow(info: ModInfo): Promise<void> {
  if (!bridge) return;
  const id = info.manifest.id;
  unload(id);
  const mod: LoadedMod = { id, updatedAt: info.updatedAt, cleanups: [] };
  loaded.set(id, mod);
  // Déchargé (désactivé, supprimé…) pendant une attente : ce chargement ne doit rien laisser derrière lui.
  const stale = () => loaded.get(id) !== mod;
  try {
    const content = await bridge.mods.read(id);
    if (stale()) return;
    if (content.script && info.hasScript && !scriptConfirmed(id)) {
      unload(id);
      await refuseUnconfirmedScript(info);
      return;
    }
    if (content.css.trim()) addModStyle(id, content.css, 'css');
    if (content.manifest.kind === 'theme' && content.manifest.theme) {
      mod.cleanups.push(useTheme.getState().registerTheme({ ...content.manifest.theme, id }, `mod:${id}`));
    }
    if (content.script && info.hasScript) await runScript(info, content.script, mod);
    if (stale()) {
      runCleanups(mod);
      return;
    }
    useMods.setState((s) => {
      if (!(id in s.errors)) return s;
      const errors = { ...s.errors };
      delete errors[id];
      return { errors };
    });
  } catch (err) {
    if (stale()) {
      runCleanups(mod);
      return;
    }
    unload(id);
    const message = errorMessage(err);
    useMods.setState((s) => ({ errors: { ...s.errors, [id]: message } }));
    console.error(`[eundem] mod ${id} en erreur`, err);
    if (info.hasScript) {
      void bridge.mods.setEnabled(id, false).then((mods) => useMods.setState({ mods }), () => undefined);
      toast({
        message: `Le mod ${quote(info.manifest.name)} a planté et a été désactivé.`,
        kind: 'error',
        action: { label: "Voir l'erreur", onClick: () => void showModError(info.manifest.name, message) },
      });
    }
  }
}

function showModError(name: string, message: string): Promise<unknown> {
  return customDialog({
    title: `Erreur du mod ${quote(name)}`,
    render: () => <pre className="eu-mod-error">{message}</pre>,
  });
}

/** Aligne les mods chargés sur la liste (activation, modification sur disque). */
async function sync(mods: ModInfo[], announce: boolean): Promise<void> {
  useMods.setState({ mods });
  const wanted = new Map(mods.filter((m) => m.enabled && !m.error).map((m) => [m.manifest.id, m]));
  for (const id of [...loaded.keys()]) if (!wanted.has(id)) unload(id);
  for (const [id, info] of wanted) {
    const cur = loaded.get(id);
    if (cur && cur.updatedAt === info.updatedAt) continue;
    await load(info);
    if (announce && cur) toast({ message: `Mod ${quote(info.manifest.name)} rechargé`, kind: 'success' });
  }
}

/* --------------------------------------------------------------------------- Actions */

/** Active un mod (confirmation explicite s'il contient un script, DESIGN §10.5). */
export async function enableMod(id: string): Promise<boolean> {
  if (!bridge) return false;
  const info = useMods.getState().mods.find((m) => m.manifest.id === id);
  if (!info) return false;
  if (info.hasScript) {
    if (!(await confirmScript(info))) return false;
    setScriptConfirmed(id, true);
  }
  const mods = await bridge.mods.setEnabled(id, true);
  await sync(mods, false);
  return true;
}

export async function disableMod(id: string): Promise<void> {
  if (!bridge) return;
  const mods = await bridge.mods.setEnabled(id, false);
  await sync(mods, false);
}

/** Recharge un mod (ou tous) depuis le disque. */
export async function reloadMods(id?: string): Promise<void> {
  if (!bridge) return;
  const mods = await bridge.mods.list();
  useMods.setState({ mods });
  const targets = mods.filter((m) => m.enabled && !m.error && (!id || m.manifest.id === id));
  for (const m of targets) await load(m);
  toast({
    message: id && targets[0] ? `Mod ${quote(targets[0].manifest.name)} rechargé` : 'Mods rechargés',
    kind: 'success',
  });
}

export async function installMod(): Promise<void> {
  if (!bridge) return;
  try {
    const info = await bridge.mods.installFromDialog();
    if (info) {
      useMods.setState({ mods: await bridge.mods.list() });
      toast({ message: `Mod ${quote(info.manifest.name)} installé`, kind: 'success' });
    }
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

export async function removeMod(id: string): Promise<void> {
  if (!bridge) return;
  unload(id);
  setScriptConfirmed(id, false);
  await bridge.mods.remove(id);
  useMods.setState({ mods: await bridge.mods.list() });
}

/* ------------------------------------------------------------------------- Démarrage */

let webStyle: HTMLStyleElement | null = null;

function applyWebCss(css: string): void {
  if (!css.trim()) {
    webStyle?.remove();
    webStyle = null;
    return;
  }
  if (!webStyle) webStyle = addModStyle('custom', css, 'css');
  else webStyle.textContent = `@layer eu.mods {\n${css}\n}`;
}

/** Lance les mods (après un court délai : Maj maintenue pendant ce temps = mode sans échec). */
export function initMods(): () => void {
  const offEvents = initModEvents();
  const offs: Array<() => void> = [offEvents];
  let cancelled = false;
  const onKey = (e: KeyboardEvent | MouseEvent) => {
    if (e.shiftKey) useMods.setState({ safeMode: true });
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('mousemove', onKey, true);
  const timer = setTimeout(() => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('mousemove', onKey, true);
    if (cancelled) return;
    if (useMods.getState().safeMode) {
      toast({ message: 'Mode sans échec : mods désactivés.', kind: 'warning' });
      return;
    }
    if (!bridge) {
      applyWebCss(useMods.getState().webCss);
      offs.push(
        useMods.subscribe((cur, prev) => {
          if (cur.webCss !== prev.webCss) applyWebCss(cur.webCss);
        }),
      );
      return;
    }
    void bridge.mods.list().then(
      (mods) => sync(mods, false),
      (err: unknown) => console.error('[eundem] liste des mods indisponible', err),
    );
    offs.push(
      bridge.mods.onChange((mods) => {
        if (useMods.getState().hotReload) void sync(mods, true);
        else useMods.setState({ mods });
      }),
    );
  }, 900);
  return () => {
    cancelled = true;
    clearTimeout(timer);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('mousemove', onKey, true);
    offs.forEach((off) => off());
    for (const id of [...loaded.keys()]) unload(id);
  };
}
