/**
 * Sélecteur « Écouter sur » `.eu-output-picker` — PLACEHOLDER de la fondation, à remplacer par l'agent des vues Salon.
 * Ouvert par la pastille de contexte et le bouton de sortie (Ctrl+Maj+O) : `useUi().outputPicker` = rectangle d'ancrage.
 * Contrat : `<OutputPicker anchor={rect} onClose={…} />`, popover 340 px ancré sous `anchor` (DESIGN §7.3).
 */
import { useEffect } from 'react';
import type { AnchorRect } from '../../lib/ui-types';

export interface OutputPickerProps {
  anchor: AnchorRect;
  onClose: () => void;
}

export function OutputPicker({ anchor, onClose }: OutputPickerProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.eu-output-picker')) onClose();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose]);
  const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - 170), window.innerWidth - 348);
  return (
    <div className="eu-output-picker" role="dialog" aria-label="Écouter sur" style={{ left, top: anchor.top + anchor.height + 8 }}>
      <div className="eu-menu__label">ÉCOUTER SUR</div>
    </div>
  );
}
