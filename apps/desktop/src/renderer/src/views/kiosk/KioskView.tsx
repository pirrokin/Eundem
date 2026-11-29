/**
 * Écran de l'hôte en Mode Enceinte (kiosque) — PLACEHOLDER de la fondation, à remplacer par l'agent des vues Salon.
 * Rendu en surcouche quand `useUi().kiosk` est vrai ; Échap revient à l'appli (raccourci global) sans arrêter le Salon.
 */
import { useUi } from '../../state/ui';

export function KioskView() {
  return (
    <div className="eu-kiosk" role="dialog" aria-label="Mode Enceinte">
      <div className="eu-kiosk__placeholder">
        <h1 className="eu-page-title">Mode Enceinte</h1>
        <button type="button" className="eu-btn" data-variant="glass" data-size="md" onClick={() => useUi.getState().setKiosk(false)}>
          <span className="eu-btn__label">Revenir à l'appli</span>
        </button>
      </div>
    </div>
  );
}
