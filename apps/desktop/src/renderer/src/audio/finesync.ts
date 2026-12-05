/**
 * Recalage fin de « Écouter aussi ici » — logique PURE.
 * La réconciliation (audio/reconcile.ts) ne corrige qu'au-delà de 1,5 s, par un saut. Ici on mesure l'écart plusieurs
 * fois par seconde et on le résorbe sans coupure, en jouant un peu plus vite ou un peu plus lentement (±2 % au plus) :
 *  - écart lissé (les rapports de position de l'enceinte arrivent avec un peu de bruit) ;
 *  - petit écart → rien (zone morte, avec hystérésis pour ne pas osciller autour du seuil) ;
 *  - écart moyen → vitesse proportionnelle, calculée pour le résorber en `horizonMs` ;
 *  - gros écart → saut direct, deux fois de suite au plus (si le saut ne suffit pas, la vitesse prend le relais).
 * Écart = position entendue ici − position de l'enceinte (positif : on est en avance).
 */
export const FINE_SYNC = {
  tickMs: 250,
  /** Pas de mesure juste après un chargement, un saut ou une reprise. */
  graceMs: 1500,
  /** On commence à corriger au-delà de… */
  engageMs: 25,
  /** …et on s'arrête en dessous de. */
  deadbandMs: 10,
  /** Au-delà : saut plutôt que vitesse. */
  seekMs: 300,
  horizonMs: 4000,
  maxRate: 0.02,
  smoothing: 0.35,
  /** Une mesure qui s'écarte autant de la moyenne est un vrai changement, pas du bruit : on repart d'elle. */
  jumpMs: 150,
  maxSeeks: 2,
};

export interface FineSyncState {
  /** Écart lissé (ms), null tant qu'aucune mesure. */
  ema: number | null;
  correcting: boolean;
  /** Sauts faits d'affilée sans être revenu dans la zone calme. */
  seeks: number;
}

export const FINE_IDLE: FineSyncState = Object.freeze({ ema: null, correcting: false, seeks: 0 });

/**
 * Mesure suspendue. `forget` (pause, autre morceau) oublie tout ; sinon (mise en tampon, délai après un saut) on garde
 * le compte des sauts, qui ne retombe à zéro qu'une fois revenu près de la cible.
 */
export function fineRest(prev: FineSyncState, forget: boolean): FineSyncState {
  return forget || prev.seeks === 0 ? FINE_IDLE : { ema: null, correcting: false, seeks: prev.seeks };
}

export interface FineSyncResult {
  /** Vitesse de lecture à appliquer (1 = normale). */
  rate: number;
  /** Vrai : sauter directement à la position de l'enceinte. */
  seek: boolean;
  state: FineSyncState;
}

export function fineSync(driftMs: number, prev: FineSyncState): FineSyncResult {
  if (!Number.isFinite(driftMs)) return { rate: 1, seek: false, state: { ...FINE_IDLE, seeks: prev.seeks } };
  const F = FINE_SYNC;
  const ema = prev.ema === null || Math.abs(driftMs - prev.ema) > F.jumpMs ? driftMs : prev.ema + F.smoothing * (driftMs - prev.ema);
  const size = Math.abs(ema);

  if (size > F.seekMs && prev.seeks < F.maxSeeks) {
    return { rate: 1, seek: true, state: { ema: null, correcting: false, seeks: prev.seeks + 1 } };
  }
  const correcting = size > (prev.correcting ? F.deadbandMs : F.engageMs);
  const seeks = size <= F.engageMs ? 0 : prev.seeks;
  if (!correcting) return { rate: 1, seek: false, state: { ema, correcting: false, seeks } };
  // En avance (écart positif) → ralentir ; en retard → accélérer.
  const delta = Math.max(-F.maxRate, Math.min(F.maxRate, ema / F.horizonMs));
  return { rate: 1 - delta, seek: false, state: { ema, correcting: true, seeks } };
}
