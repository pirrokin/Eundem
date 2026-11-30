/**
 * État d'interface : panneau droit, surcouches (plein écran, kiosque, sélecteur de sortie), menus contextuels,
 * dialogues, toasts, sélection courante, demande d'envoi de fichiers, titre compact de la barre de titre.
 */
import type { ReactNode } from 'react';
import { create } from 'zustand';
import type { LucideIcon } from 'lucide-react';
import type { ProfileRef, Track } from '@eundem/shared';
import { getSettingOr, setSetting, type PanelTab } from '../lib/storage';
import type { AnchorRect, ButtonVariant, MenuAnchor, MenuItem, ToastKind } from '../lib/ui-types';
import { clamp } from '../lib/format';

/* ------------------------------------------------------------------- Toasts */

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastInput {
  message: string;
  /** Seconde ligne (toast de 56 px). */
  description?: string;
  kind?: ToastKind;
  icon?: LucideIcon;
  /** Avatar affiché à gauche (activité du Salon). */
  profile?: ProfileRef | null;
  action?: ToastAction;
  /** Durée (défaut 4 s, 6 s avec action). */
  duration?: number;
  /** Fusion : même clé en moins de 4 s → le toast existant est mis à jour (« Léa a ajouté 3 morceaux »). */
  mergeKey?: string;
  /** Message après fusion (`n` = nombre d'occurrences fusionnées, ≥ 2). */
  merge?: (n: number) => string;
}

export interface Toast extends ToastInput {
  id: string;
  kind: ToastKind;
  count: number;
  createdAt: number;
  updatedAt: number;
}

/* ---------------------------------------------------------------- Dialogues */

export interface DialogAction {
  id: string;
  label: string;
  variant?: ButtonVariant;
  /** Bouton par défaut (focus initial, Entrée). Toujours l'action non destructive. */
  default?: boolean;
  icon?: LucideIcon;
}

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  /** Actions de gauche à droite (« Annuler » est ajouté en premier sauf `cancelLabel: null` ou `cancelPosition: 'end'`). */
  actions: DialogAction[];
  cancelLabel?: string | null;
  /** Place de « Annuler » : avant les actions (défaut) ou après (ex. « Plutôt en suivant · Lire maintenant · Annuler »). */
  cancelPosition?: 'start' | 'end';
  size?: 'sm' | 'md' | 'lg';
}

export interface PromptOptions {
  title: string;
  label: string;
  body?: ReactNode;
  placeholder?: string;
  initialValue?: string;
  confirmLabel: string;
  multiline?: boolean;
  maxLength?: number;
  /** Message d'erreur, ou null si valide. */
  validate?: (value: string) => string | null;
}

export type DialogRequest =
  | ({ kind: 'confirm'; id: string; resolve: (actionId: string | null) => void } & ConfirmOptions)
  | ({ kind: 'prompt'; id: string; resolve: (value: string | null) => void } & PromptOptions)
  | {
      kind: 'custom';
      id: string;
      title?: string;
      /** Nom accessible du dialogue sans titre visible. */
      label?: string;
      size?: 'sm' | 'md' | 'lg';
      render: (close: (value?: unknown) => void) => ReactNode;
      resolve: (value: unknown) => void;
    };

/* ------------------------------------------------------------------- Divers */

export interface MenuRequest {
  id: string;
  items: MenuItem[];
  anchor: MenuAnchor;
  /** Libellé accessible du menu. */
  label?: string;
  /** Élément à refocaliser à la fermeture. */
  returnFocus?: HTMLElement | null;
  onClose?: () => void;
}

export interface CompactTitle {
  title: string;
  coverId?: string | null;
  /** Bouton Lire du titre compact. */
  onPlay?: () => void;
  playLabel?: string;
}

export interface Selection {
  /** Identifie la liste propriétaire (ex. « songs », « album:<id> »). */
  scope: string;
  tracks: Track[];
  /** Clés des lignes sélectionnées (`TrackRow.key`, même ordre que `tracks`) : facultatif, publié par TrackList. */
  keys?: string[];
}

interface UiState {
  panelOpen: boolean;
  panelTab: PanelTab;
  panelWidth: number;
  sidebarWidth: number;
  fullscreen: boolean;
  kiosk: boolean;
  shortcutsHelp: boolean;
  /** Sélecteur « Écouter sur » ouvert, ancré à ce rectangle. */
  outputPicker: AnchorRect | null;
  menu: MenuRequest | null;
  dialogs: DialogRequest[];
  toasts: Toast[];
  selection: Selection | null;
  /** Fichiers déposés à envoyer (consommé par features/upload/UploadPanel). */
  uploadRequest: File[] | null;
  /** Les fichiers déposés sur l'item « Salon » sont ensuite ajoutés à la file du Salon. */
  uploadToSalon: boolean;
  compactTitle: CompactTitle | null;
  /** La vue a défilé de plus de 8 px (barre de titre en verre). */
  scrolled: boolean;
  /** Le héros de la page est sorti de l'écran (titre compact visible). */
  heroHidden: boolean;

  openPanel(tab?: PanelTab): void;
  closePanel(): void;
  togglePanel(tab: PanelTab): void;
  setPanelWidth(px: number): void;
  setSidebarWidth(px: number): void;
  setFullscreen(on: boolean): void;
  setKiosk(on: boolean): void;
  setShortcutsHelp(on: boolean): void;
  openOutputPicker(anchor: AnchorRect | null): void;
  closeOutputPicker(): void;
  openMenu(req: Omit<MenuRequest, 'id'>): void;
  closeMenu(): void;
  setSelection(sel: Selection | null): void;
  requestUpload(files: File[], opts?: { toSalon?: boolean }): void;
  clearUploadRequest(): void;
  setCompactTitle(t: CompactTitle | null): void;
  setScrolled(v: boolean): void;
  setHeroHidden(v: boolean): void;
}

let seq = 0;
const nextId = (p: string) => `${p}${++seq}`;

export const useUi = create<UiState>()((set, get) => ({
  panelOpen: getSettingOr('ui.panelOpen', false),
  panelTab: getSettingOr('ui.panelTab', 'queue'),
  panelWidth: clamp(getSettingOr('ui.panelWidth', 340), 300, 420),
  sidebarWidth: clamp(getSettingOr('ui.sidebarWidth', 240), 200, 320),
  fullscreen: false,
  kiosk: false,
  shortcutsHelp: false,
  outputPicker: null,
  menu: null,
  dialogs: [],
  toasts: [],
  selection: null,
  uploadRequest: null,
  uploadToSalon: false,
  compactTitle: null,
  scrolled: false,
  heroHidden: false,

  openPanel(tab) {
    const panelTab = tab ?? get().panelTab;
    set({ panelOpen: true, panelTab });
    setSetting('ui.panelOpen', true);
    setSetting('ui.panelTab', panelTab);
  },
  closePanel() {
    set({ panelOpen: false });
    setSetting('ui.panelOpen', false);
  },
  togglePanel(tab) {
    const s = get();
    if (s.panelOpen && s.panelTab === tab) s.closePanel();
    else s.openPanel(tab);
  },
  setPanelWidth(px) {
    const w = clamp(Math.round(px), 300, 420);
    set({ panelWidth: w });
    setSetting('ui.panelWidth', w);
  },
  setSidebarWidth(px) {
    const w = clamp(Math.round(px), 200, 320);
    set({ sidebarWidth: w });
    setSetting('ui.sidebarWidth', w);
  },
  setFullscreen(on) {
    set({ fullscreen: on });
  },
  setKiosk(on) {
    set({ kiosk: on, fullscreen: on ? false : get().fullscreen });
  },
  setShortcutsHelp(on) {
    set({ shortcutsHelp: on });
  },
  openOutputPicker(anchor) {
    set({ outputPicker: anchor ?? { left: window.innerWidth / 2 - 170, top: 56, width: 340, height: 0 }, menu: null });
  },
  closeOutputPicker() {
    set({ outputPicker: null });
  },
  openMenu(req) {
    const prev = get().menu;
    prev?.onClose?.();
    set({ menu: { ...req, id: nextId('m') } });
  },
  closeMenu() {
    const m = get().menu;
    if (!m) return;
    set({ menu: null });
    m.onClose?.();
  },
  setSelection(sel) {
    set({ selection: sel && sel.tracks.length > 0 ? sel : null });
  },
  requestUpload(files, opts) {
    if (files.length === 0) return;
    set({ uploadRequest: files, uploadToSalon: opts?.toSalon ?? false });
  },
  clearUploadRequest() {
    set({ uploadRequest: null, uploadToSalon: false });
  },
  setCompactTitle(t) {
    set({ compactTitle: t });
  },
  setScrolled(v) {
    if (get().scrolled !== v) set({ scrolled: v });
  },
  setHeroHidden(v) {
    if (get().heroHidden !== v) set({ heroHidden: v });
  },
}));

/* ----------------------------------------------------------------- Toasts : API */

const MERGE_WINDOW_MS = 4000;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const paused = new Set<string>();

function durationOf(t: Toast): number {
  return t.duration ?? (t.action ? 6000 : 4000);
}

function arm(id: string): void {
  const existing = timers.get(id);
  if (existing) clearTimeout(existing);
  const t = useUi.getState().toasts.find((x) => x.id === id);
  if (!t || paused.has(id)) return;
  timers.set(
    id,
    setTimeout(() => dismissToast(id), durationOf(t)),
  );
}

/** Dernière action annulable (toast « Annuler ») : Ctrl+Z la déclenche dans les 10 s. */
let lastUndo: { run: () => void; at: number; toastId: string } | null = null;

export function undoLastAction(): boolean {
  if (!lastUndo || Date.now() - lastUndo.at > 10_000) return false;
  const u = lastUndo;
  lastUndo = null;
  dismissToast(u.toastId);
  u.run();
  return true;
}

/** Affiche un toast (fusion automatique si `mergeKey`). Retourne son identifiant. */
export function toast(input: ToastInput | string): string {
  const t: ToastInput = typeof input === 'string' ? { message: input } : input;
  const id = showToast(t);
  if (t.action?.label === 'Annuler') lastUndo = { run: t.action.onClick, at: Date.now(), toastId: id };
  return id;
}

function showToast(t: ToastInput): string {
  const now = Date.now();
  const state = useUi.getState();
  if (t.mergeKey) {
    const existing = state.toasts.find((x) => x.mergeKey === t.mergeKey && now - x.updatedAt < MERGE_WINDOW_MS);
    if (existing) {
      const n = existing.count + 1;
      const merged: Toast = {
        ...existing,
        ...t,
        id: existing.id,
        kind: t.kind ?? existing.kind,
        count: n,
        createdAt: existing.createdAt,
        updatedAt: now,
        message: t.merge ? t.merge(n) : t.message,
      };
      useUi.setState({ toasts: state.toasts.map((x) => (x.id === existing.id ? merged : x)) });
      arm(existing.id);
      return existing.id;
    }
  }
  const id = nextId('t');
  const full: Toast = { ...t, id, kind: t.kind ?? 'info', count: 1, createdAt: now, updatedAt: now };
  // 3 visibles au plus : le plus ancien s'en va.
  const toasts = [...state.toasts, full].slice(-3);
  useUi.setState({ toasts });
  arm(id);
  return id;
}

export function dismissToast(id: string): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  paused.delete(id);
  useUi.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

/** Pause au survol (et reprise). */
export function pauseToast(id: string, on: boolean): void {
  if (on) {
    paused.add(id);
    const timer = timers.get(id);
    if (timer) clearTimeout(timer);
  } else {
    paused.delete(id);
    arm(id);
  }
}

/** Toast d'erreur à partir de n'importe quelle exception (message français). */
export function toastError(err: unknown, fallback = 'Action impossible.'): void {
  const message = err instanceof Error && err.message ? err.message : fallback;
  toast({ message, kind: 'error' });
}

/* ---------------------------------------------------------------- Dialogues : API */

function pushDialog(d: DialogRequest): void {
  useUi.setState((s) => ({ dialogs: [...s.dialogs, d] }));
}

export function closeDialog(id: string): void {
  useUi.setState((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) }));
}

/**
 * Dialogue de confirmation. Résout l'id de l'action choisie, ou null (Annuler, Échap). L'action `default` (toujours
 * la plus sûre) reçoit le focus initial (Entrée) ; sans action par défaut, c'est « Annuler ».
 * Exemple (DESIGN §10.5) : `await confirmDialog({ title, body, cancelPosition: 'end', actions: [{ id: 'next', label:
 * 'Plutôt en suivant', variant: 'accent', default: true }, { id: 'now', label: 'Lire maintenant', variant: 'glass' }] })`.
 */
export function confirmDialog(opts: ConfirmOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const id = nextId('d');
    pushDialog({
      kind: 'confirm',
      id,
      ...opts,
      resolve: (v) => {
        closeDialog(id);
        resolve(v);
      },
    });
  });
}

/** Confirmation simple « Annuler / {confirmLabel} » → true si confirmé. */
export async function confirmSimple(opts: {
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
}): Promise<boolean> {
  const r = await confirmDialog({
    title: opts.title,
    body: opts.body,
    actions: [{ id: 'ok', label: opts.confirmLabel, variant: opts.danger ? 'danger' : 'accent', default: !opts.danger }],
  });
  return r === 'ok';
}

/** Saisie d'un texte (nom de playlist…) → la valeur, ou null si annulé. */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const id = nextId('d');
    pushDialog({
      kind: 'prompt',
      id,
      ...opts,
      resolve: (v) => {
        closeDialog(id);
        resolve(v);
      },
    });
  });
}

/**
 * Dialogue au contenu libre (rendu dans `.eu-dialog`). Focus initial : mettre `data-autofocus` sur l'élément voulu
 * (pas `autoFocus`, appliqué par React avant l'ouverture du <dialog>). `label` : nom accessible sans `title`.
 */
export function customDialog<T = unknown>(opts: {
  title?: string;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  render: (close: (value?: T) => void) => ReactNode;
}): Promise<T | undefined> {
  return new Promise((resolve) => {
    const id = nextId('d');
    pushDialog({
      kind: 'custom',
      id,
      title: opts.title,
      label: opts.label,
      size: opts.size,
      render: opts.render as (close: (value?: unknown) => void) => ReactNode,
      resolve: (v) => {
        closeDialog(id);
        resolve(v as T | undefined);
      },
    });
  });
}

/** Ouvre un menu contextuel (raccourci de `useUi.getState().openMenu`). */
export function openMenu(items: MenuItem[], anchor: MenuAnchor, opts?: { label?: string; returnFocus?: HTMLElement | null }): void {
  useUi.getState().openMenu({ items, anchor, label: opts?.label, returnFocus: opts?.returnFocus ?? (document.activeElement as HTMLElement | null) });
}
