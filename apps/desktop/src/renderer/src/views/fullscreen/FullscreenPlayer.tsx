/**
 * Lecteur plein écran + paroles — PLACEHOLDER de la fondation, à remplacer par l'agent des vues Salon.
 * Rendu en surcouche quand `useUi().fullscreen` est vrai ; Échap le referme (raccourci global).
 */
import { ChevronDown } from 'lucide-react';
import { useUi } from '../../state/ui';

export function FullscreenPlayer() {
  return (
    <div className="eu-fullscreen" role="dialog" aria-label="Lecteur plein écran">
      <div className="eu-fullscreen__top">
        <button type="button" className="eu-icon-btn" data-size="32" aria-label="Réduire le lecteur" data-tooltip="Réduire le lecteur" data-shortcut="Échap" onClick={() => useUi.getState().setFullscreen(false)}>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
      </div>
      <h1 className="eu-page-title eu-fullscreen__placeholder">Plein écran</h1>
    </div>
  );
}
