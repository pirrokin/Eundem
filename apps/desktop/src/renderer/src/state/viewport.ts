/**
 * Taille de la fenêtre et points de rupture (DESIGN §4) : mobile < 720, tablette < 960, rail forcé < 1100,
 * panneau droit poussé ≥ 1280, hauteur réduite < 700. Mis à jour au redimensionnement (une fois par image).
 */
import { create } from 'zustand';
import { currentViewport, type Viewport } from '../lib/env';

export interface ViewportState {
  width: number;
  height: number;
  viewport: Viewport;
  /** Barre latérale en rail imposée par la largeur. */
  railForced: boolean;
  /** Panneau droit poussé (la vue rétrécit) plutôt que superposé. */
  panelPushed: boolean;
  /** Largeur ≥ 1440 px : cartes plus grandes. */
  wide: boolean;
  /** Hauteur < 700 px : héros réduit. */
  short: boolean;
}

function compute(): ViewportState {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return {
    width,
    height,
    viewport: currentViewport(width),
    railForced: width < 1100,
    panelPushed: width >= 1280,
    wide: width >= 1440,
    short: height < 700,
  };
}

export const useViewport = create<ViewportState>()(() => compute());

let frame = 0;
window.addEventListener('resize', () => {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const next = compute();
    const cur = useViewport.getState();
    if (
      next.width !== cur.width ||
      next.height !== cur.height
    ) {
      useViewport.setState(next);
    }
  });
});

export function useIsMobile(): boolean {
  return useViewport((s) => s.viewport === 'mobile');
}
