/**
 * Types d'interface partagés entre stores et composants (menus, ancrages, variantes de boutons).
 * Fichier sans dépendance d'exécution : les stores peuvent l'importer sans cycle.
 */
import type { LucideIcon } from 'lucide-react';

export type ButtonVariant = 'primary' | 'salon' | 'glass' | 'ghost' | 'accent' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

/** Rectangle d'ancrage (DOMRect sérialisable). */
export interface AnchorRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function rectOf(el: Element): AnchorRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/** Où ouvrir un menu : au pointeur (clic droit) ou sous/à côté d'un élément. */
export type MenuAnchor =
  | { x: number; y: number }
  | { rect: AnchorRect; placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start' };

export interface MenuAction {
  kind?: 'item';
  /** Identifiant stable (tests, mods). */
  id?: string;
  label: string;
  icon?: LucideIcon;
  /** Raccourci affiché à droite (« Maj+Entrée »). */
  shortcut?: string;
  onSelect?: () => void;
  disabled?: boolean;
  /** Raison affichée en info-bulle quand l'entrée est désactivée (permission, hôte hors ligne…). */
  disabledReason?: string;
  danger?: boolean;
  /** Action par défaut (libellé en gras, icône accent). */
  default?: boolean;
  /** Case cochée (menuitemcheckbox) ; undefined = entrée simple. */
  checked?: boolean;
  /** Bouton radio (menuitemradio) quand `checked` est défini. */
  radio?: boolean;
  /** Sous-menu (ouvert après 120 ms ou →). */
  submenu?: MenuItem[] | (() => MenuItem[]);
  /** Couleur de l'icône : Salon (violet) ou avertissement (TriangleAlert). */
  tone?: 'salon' | 'warning';
}

export interface MenuSeparator {
  kind: 'separator';
}

export interface MenuLabel {
  kind: 'label';
  label: string;
  tone?: 'salon';
}

export type MenuItem = MenuAction | MenuSeparator | MenuLabel;

export const SEPARATOR: MenuSeparator = { kind: 'separator' };

export type ToastKind = 'activity' | 'success' | 'warning' | 'error' | 'info';
