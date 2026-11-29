/**
 * Menus contextuels accessibles (DESIGN §5.12, §8.1) : `.eu-menu` (role="menu"), sous-menus (120 ms ou →),
 * raccourcis en kbd, retournement automatique (8 px de marge), navigation clavier complète et saisie rapide.
 * Sur mobile (< 720 px) : feuille d'actions `.eu-sheet`. Un seul menu ouvert à la fois (store ui.menu).
 *
 *   openMenu(items, { x, y })                     // clic droit
 *   openMenu(items, { rect, placement })          // bouton ⋯
 *   const handlers = useContextMenu(() => items)  // {...handlers} sur l'élément (clic droit, touche Menu, Maj+F10)
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Check, ChevronLeft, ChevronRight, Circle } from 'lucide-react';
import { rectOf, type AnchorRect, type MenuAction, type MenuAnchor, type MenuItem } from '../lib/ui-types';
import { openMenu, useUi, type MenuRequest } from '../state/ui';
import { useIsMobile } from '../state/viewport';

const MARGIN = 8;

function isAction(item: MenuItem): item is MenuAction {
  return item.kind === undefined || item.kind === 'item';
}

function subItems(item: MenuAction): MenuItem[] | null {
  if (!item.submenu) return null;
  return typeof item.submenu === 'function' ? item.submenu() : item.submenu;
}

function position(anchor: MenuAnchor, w: number, h: number): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left: number;
  let top: number;
  if ('x' in anchor) {
    left = anchor.x + w + MARGIN > vw ? anchor.x - w : anchor.x;
    top = anchor.y + h + MARGIN > vh ? anchor.y - h : anchor.y;
  } else {
    const r = anchor.rect;
    const placement = anchor.placement ?? 'bottom-start';
    if (placement === 'right-start') {
      left = r.left + r.width - 2;
      if (left + w + MARGIN > vw) left = r.left - w + 2;
      top = r.top - 6;
    } else {
      left = placement.endsWith('end') ? r.left + r.width - w : r.left;
      const below = r.top + r.height + 4;
      const above = r.top - h - 4;
      top = placement.startsWith('top') ? (above >= MARGIN ? above : below) : below + h + MARGIN > vh && above >= MARGIN ? above : below;
    }
  }
  left = Math.min(Math.max(MARGIN, left), vw - w - MARGIN);
  top = Math.min(Math.max(MARGIN, top), vh - h - MARGIN);
  return { left, top };
}

/* --------------------------------------------------------------------------- Panneau */

interface PanelProps {
  items: MenuItem[];
  anchor: MenuAnchor;
  label?: string;
  level: number;
  /** Ferme tout le menu. */
  closeAll: () => void;
  /** Ferme ce sous-menu (← / Échap) et rend le focus au parent. */
  closeSelf?: () => void;
}

function MenuPanel({ items, anchor, label, level, closeAll, closeSelf }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ index: number; rect: AnchorRect; items: MenuItem[] } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typeahead = useRef({ text: '', at: 0 });

  const actionable = items.map((it, i) => (isAction(it) && !it.disabled ? i : -1)).filter((i) => i >= 0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos(position(anchor, r.width, r.height));
  }, [anchor, items]);

  useEffect(() => {
    if (!pos) return;
    const first = actionable[0] ?? -1;
    setActive(first);
    requestAnimationFrame(() => {
      const target = first >= 0 ? ref.current?.querySelector<HTMLElement>(`[data-index="${first}"]`) : ref.current;
      target?.focus({ preventScroll: true });
    });
  }, [pos !== null]);

  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);

  const focusIndex = (i: number) => {
    setActive(i);
    ref.current?.querySelector<HTMLElement>(`[data-index="${i}"]`)?.focus({ preventScroll: true });
  };

  const openSub = (i: number) => {
    const item = items[i];
    if (!item || !isAction(item) || item.disabled) return;
    const list = subItems(item);
    const el = ref.current?.querySelector<HTMLElement>(`[data-index="${i}"]`);
    if (!list || !el) return;
    setSub({ index: i, rect: rectOf(el), items: list });
  };

  const activate = (i: number) => {
    const item = items[i];
    if (!item || !isAction(item) || item.disabled) return;
    if (item.submenu) {
      openSub(i);
      return;
    }
    closeAll();
    // Après la fermeture (le focus est déjà revenu à l'élément d'origine).
    setTimeout(() => item.onSelect?.(), 0);
  };

  const move = (delta: number) => {
    if (actionable.length === 0) return;
    const pos = actionable.indexOf(active);
    const next = actionable[(pos + delta + actionable.length) % actionable.length] ?? actionable[0]!;
    focusIndex(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (sub) return; // le sous-menu gère son clavier
    e.stopPropagation();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        move(-1);
        break;
      case 'Home':
        e.preventDefault();
        if (actionable[0] !== undefined) focusIndex(actionable[0]);
        break;
      case 'End':
        e.preventDefault();
        if (actionable.length) focusIndex(actionable[actionable.length - 1]!);
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (active >= 0) openSub(active);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        closeSelf?.();
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (active >= 0) activate(active);
        break;
      case 'Escape':
        e.preventDefault();
        if (closeSelf) closeSelf();
        else closeAll();
        break;
      case 'Tab':
        e.preventDefault();
        closeAll();
        break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const now = Date.now();
          const ta = typeahead.current;
          ta.text = now - ta.at > 500 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase();
          ta.at = now;
          const start = actionable.indexOf(active);
          const ordered = [...actionable.slice(start + 1), ...actionable.slice(0, start + 1)];
          const hit = ordered.find((i) => (items[i] as MenuAction).label.toLowerCase().startsWith(ta.text));
          if (hit !== undefined) focusIndex(hit);
        }
    }
  };

  const onItemEnter = (i: number) => {
    setActive(i);
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    const item = items[i];
    hoverTimer.current = setTimeout(() => {
      if (item && isAction(item) && item.submenu && !item.disabled) openSub(i);
      else setSub(null);
    }, 120);
    ref.current?.querySelector<HTMLElement>(`[data-index="${i}"]`)?.focus({ preventScroll: true });
  };

  return (
    <>
      <div
        ref={ref}
        className="eu-menu"
        role="menu"
        aria-label={label}
        data-level={level}
        tabIndex={-1}
        style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999, visibility: 'hidden' }}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map((item, i) => {
          if (item.kind === 'separator') return <div key={i} className="eu-menu__separator" role="separator" />;
          if (item.kind === 'label')
            return (
              <div key={i} className="eu-menu__label" role="presentation" data-tone={item.tone}>
                {item.label}
              </div>
            );
          const Icon = item.icon;
          const role = item.checked === undefined ? 'menuitem' : item.radio ? 'menuitemradio' : 'menuitemcheckbox';
          const hasSub = !!item.submenu;
          return (
            <div
              key={i}
              className="eu-menu__item"
              role={role}
              tabIndex={i === active ? 0 : -1}
              data-index={i}
              data-default={item.default || undefined}
              data-danger={item.danger || undefined}
              data-tone={item.tone}
              data-active={i === active || undefined}
              aria-checked={item.checked}
              aria-disabled={item.disabled || undefined}
              aria-haspopup={hasSub ? 'menu' : undefined}
              aria-expanded={hasSub ? sub?.index === i : undefined}
              data-tooltip={item.disabled && item.disabledReason ? item.disabledReason : undefined}
              data-tooltip-placement="right"
              onPointerEnter={() => onItemEnter(i)}
              onClick={(e) => {
                e.stopPropagation();
                activate(i);
              }}
            >
              <span className="eu-menu__icon" aria-hidden="true">
                {item.checked !== undefined && !Icon ? (
                  item.checked ? (
                    item.radio ? <Circle size={8} fill="currentColor" strokeWidth={0} /> : <Check size={16} strokeWidth={2} />
                  ) : null
                ) : Icon ? (
                  <Icon size={16} strokeWidth={1.75} />
                ) : null}
              </span>
              <span className="eu-menu__text">{item.label}</span>
              {item.checked !== undefined && Icon && item.checked && (
                <Check className="eu-menu__check" size={14} strokeWidth={2.25} aria-hidden="true" />
              )}
              {item.shortcut && <kbd className="eu-menu__kbd">{item.shortcut}</kbd>}
              {hasSub && <ChevronRight className="eu-menu__chevron" size={14} strokeWidth={2} aria-hidden="true" />}
            </div>
          );
        })}
      </div>
      {sub && (
        <MenuPanel
          key={`${sub.index}`}
          items={sub.items}
          anchor={{ rect: sub.rect, placement: 'right-start' }}
          level={level + 1}
          label={(items[sub.index] as MenuAction).label}
          closeAll={closeAll}
          closeSelf={() => {
            const i = sub.index;
            setSub(null);
            focusIndex(i);
          }}
        />
      )}
    </>
  );
}

/* --------------------------------------------------------------- Feuille d'actions (mobile) */

function ActionSheet({ req, close }: { req: MenuRequest; close: () => void }) {
  const [stack, setStack] = useState<Array<{ title: string; items: MenuItem[] }>>([{ title: req.label ?? '', items: req.items }]);
  const top = stack[stack.length - 1]!;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button:not([aria-disabled="true"])')?.focus();
  }, [stack.length]);
  return (
    <div className="eu-sheet-layer" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={ref} className="eu-sheet" data-kind="actions" role="menu" aria-label={top.title || req.label}>
        <div className="eu-sheet__handle" aria-hidden="true" />
        {stack.length > 1 && (
          <button type="button" className="eu-sheet__back" onClick={() => setStack((s) => s.slice(0, -1))}>
            <ChevronLeft size={18} aria-hidden="true" /> {top.title}
          </button>
        )}
        {top.items.map((item, i) => {
          if (item.kind === 'separator') return <div key={i} className="eu-menu__separator" role="separator" />;
          if (item.kind === 'label')
            return (
              <div key={i} className="eu-menu__label" data-tone={item.tone}>
                {item.label}
              </div>
            );
          const Icon = item.icon;
          return (
            <button
              key={i}
              type="button"
              className="eu-sheet__item"
              role="menuitem"
              data-default={item.default || undefined}
              data-danger={item.danger || undefined}
              aria-disabled={item.disabled || undefined}
              onClick={() => {
                if (item.disabled) return;
                const list = subItems(item);
                if (list) {
                  setStack((s) => [...s, { title: item.label, items: list }]);
                  return;
                }
                close();
                setTimeout(() => item.onSelect?.(), 0);
              }}
            >
              <span className="eu-menu__icon">{Icon && <Icon size={20} strokeWidth={1.75} aria-hidden="true" />}</span>
              <span className="eu-menu__text">
                {item.label}
                {item.disabled && item.disabledReason && <small className="eu-sheet__reason">{item.disabledReason}</small>}
              </span>
              {item.checked && <Check size={18} aria-hidden="true" />}
              {item.submenu && <ChevronRight size={18} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------- Hôte */

function MenuRoot({ req }: { req: MenuRequest }) {
  const close = useCallback(() => {
    useUi.getState().closeMenu();
    const back = req.returnFocus;
    if (back && document.contains(back)) back.focus({ preventScroll: true });
  }, [req]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('.eu-menu')) return;
      close();
    };
    const onBlur = () => close();
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.eu-menu')) return;
      close();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [close]);

  return (
    <div className="eu-menu-layer">
      <MenuPanel items={req.items} anchor={req.anchor} label={req.label} level={0} closeAll={close} />
    </div>
  );
}

export function MenuHost() {
  const menu = useUi((s) => s.menu);
  const mobile = useIsMobile();
  if (!menu) return null;
  if (mobile) return <ActionSheet key={menu.id} req={menu} close={() => useUi.getState().closeMenu()} />;
  return <MenuRoot key={menu.id} req={menu} />;
}

/* ------------------------------------------------------------------------------- Hook */

/**
 * Gestionnaires d'ouverture d'un menu contextuel : clic droit, touche Menu, Maj+F10.
 * `build` est appelé à l'ouverture (entrées toujours à jour) ; retourner [] n'ouvre rien.
 */
export function useContextMenu(build: () => MenuItem[], label?: string) {
  const onContextMenu = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const items = build();
      if (items.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      openMenu(items, { x: e.clientX, y: e.clientY }, { label, returnFocus: e.currentTarget });
    },
    [build, label],
  );
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        const items = build();
        if (items.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        openMenu(items, { rect: rectOf(e.currentTarget), placement: 'bottom-start' }, { label, returnFocus: e.currentTarget });
      }
    },
    [build, label],
  );
  return { onContextMenu, onKeyDown };
}

/** Ouvre un menu sous le bouton cliqué (boutons ⋯). */
export function openMenuFromButton(e: MouseEvent<HTMLElement>, items: MenuItem[], label?: string): void {
  openMenu(items, { rect: rectOf(e.currentTarget), placement: 'bottom-end' }, { label, returnFocus: e.currentTarget });
}
