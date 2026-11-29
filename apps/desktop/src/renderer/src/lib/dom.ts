/** Petits utilitaires DOM / clavier. */

/** La cible est un champ de saisie (les raccourcis sans Échap y sont désactivés). */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file'].includes(type);
  }
  return false;
}

/** Libellé de raccourci pour info-bulles et menus (« Ctrl+Maj+L »). */
export function shortcutLabel(...keys: string[]): string {
  return keys.join('+');
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Attributs d'info-bulle globale (cf. components/Tooltip) : `<button {...tip('Lecture', 'Espace')}>`. */
export function tip(label: string, shortcut?: string): { 'data-tooltip': string; 'data-shortcut'?: string } {
  return shortcut ? { 'data-tooltip': label, 'data-shortcut': shortcut } : { 'data-tooltip': label };
}

export function prefersReducedMotionNow(): boolean {
  return document.documentElement.dataset.motion === 'reduced';
}

/** Copie dans le presse-papiers (avec repli execCommand hors contexte sécurisé). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* repli */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function nextFrame(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => r()));
}
