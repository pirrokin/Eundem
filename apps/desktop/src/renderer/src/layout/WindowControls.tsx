/**
 * Contrôles de fenêtre `.eu-window-controls` (desktop seulement, DESIGN §4) : îlot de verre 3 × (40×32), à 8 px du
 * haut et de la droite ; icônes 16 px, trait 1,75. Fermer délègue tout au processus principal (bridge.window.close) :
 * « fermer = réduire » (forcé en Mode Enceinte, état annoncé par bridge.speaker.setState) ou, sans icône de
 * notification, la confirmation « Quitter Eundem ? » de §10.5 (QuitGuard) — pas de second dialogue côté renderer.
 */
import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { bridge } from '../lib/env';

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    void bridge.window.getState().then((s) => setMaximized(s.maximized), () => undefined);
    return bridge.window.onStateChange((s) => setMaximized(s.maximized));
  }, []);
  if (!bridge) return null;
  const b = bridge;

  return (
    <div className="eu-window-controls" role="group" aria-label="Fenêtre">
      <button type="button" className="eu-window-btn" data-action="minimize" aria-label="Réduire" data-tooltip="Réduire" data-tooltip-placement="bottom" onClick={() => b.window.minimize()}>
        <Minus size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="eu-window-btn"
        data-action="maximize"
        aria-label={maximized ? 'Restaurer' : 'Agrandir'}
        data-tooltip={maximized ? 'Restaurer' : 'Agrandir'}
        data-tooltip-placement="bottom"
        onClick={() => b.window.toggleMaximize()}
      >
        {maximized ? <Copy size={16} strokeWidth={1.75} aria-hidden="true" /> : <Square size={16} strokeWidth={1.75} aria-hidden="true" />}
      </button>
      <button type="button" className="eu-window-btn" data-action="close" aria-label="Fermer" data-tooltip="Fermer" data-tooltip-placement="bottom" onClick={() => b.window.close()}>
        <X size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
