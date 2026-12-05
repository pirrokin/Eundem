/** Recalage fin d'« Écouter aussi ici » (renderer/src/audio/finesync.ts) : logique pure. */
import { describe, expect, it } from 'vitest';
import { FINE_IDLE, FINE_SYNC, fineRest, fineSync, type FineSyncState } from '../../renderer/src/audio/finesync';

/** Simule une lecture : l'écart évolue selon la vitesse appliquée, mesuré tous les tickMs. */
function simulate(startDrift: number, seconds: number): { drift: number; seeks: number; rates: number[] } {
  let drift = startDrift;
  let state: FineSyncState = FINE_IDLE;
  let seeks = 0;
  const rates: number[] = [];
  for (let t = 0; t < seconds * 1000; t += FINE_SYNC.tickMs) {
    const r = fineSync(drift, state);
    state = r.state;
    if (r.seek) {
      seeks++;
      drift = 40; // un saut retombe près de la cible, pas pile dessus
      continue;
    }
    rates.push(r.rate);
    drift += (r.rate - 1) * FINE_SYNC.tickMs;
  }
  return { drift, seeks, rates };
}

describe('fineSync', () => {
  it('ne touche à rien quand l’écart est négligeable', () => {
    const r = fineSync(8, FINE_IDLE);
    expect(r).toMatchObject({ rate: 1, seek: false });
    expect(simulate(15, 5).rates.every((x) => x === 1)).toBe(true);
  });

  it('ralentit quand on est en avance, accélère quand on est en retard', () => {
    expect(fineSync(120, FINE_IDLE).rate).toBeLessThan(1);
    expect(fineSync(-120, FINE_IDLE).rate).toBeGreaterThan(1);
  });

  it('ne dépasse jamais ±2 %', () => {
    for (const d of [-299, -200, 200, 299]) {
      const { rate } = fineSync(d, FINE_IDLE);
      expect(Math.abs(rate - 1)).toBeLessThanOrEqual(FINE_SYNC.maxRate + 1e-9);
    }
  });

  it('résorbe un écart moyen sans saut, dans les deux sens', () => {
    for (const start of [200, -200, 60, -60]) {
      const end = simulate(start, 30);
      expect(end.seeks).toBe(0);
      expect(Math.abs(end.drift)).toBeLessThanOrEqual(FINE_SYNC.engageMs);
    }
  });

  it('saute pour un gros écart, puis finit à la vitesse', () => {
    const end = simulate(900, 20);
    expect(end.seeks).toBe(1);
    expect(Math.abs(end.drift)).toBeLessThanOrEqual(FINE_SYNC.engageMs);
  });

  it('ne saute pas en boucle si le saut ne suffit pas', () => {
    let state: FineSyncState = FINE_IDLE;
    let seeks = 0;
    for (let i = 0; i < 40; i++) {
      const r = fineSync(800, state); // l'écart ne bouge pas malgré les sauts
      state = r.state;
      if (r.seek) seeks++;
    }
    expect(seeks).toBe(FINE_SYNC.maxSeeks);
    expect(fineSync(800, state).rate).toBeCloseTo(1 - FINE_SYNC.maxRate);
  });

  it('ne saute pas en boucle non plus quand chaque saut est suivi d’un délai d’attente', () => {
    let state: FineSyncState = FINE_IDLE;
    let seeks = 0;
    for (let i = 0; i < 30; i++) {
      const r = fineSync(800, state);
      state = r.state;
      if (r.seek) seeks++;
      // Après chaque mesure : quelques ticks de mise en tampon / de grâce, comme dans le lecteur.
      for (let k = 0; k < 6; k++) state = fineRest(state, false);
    }
    expect(seeks).toBe(FINE_SYNC.maxSeeks);
    expect(fineRest(state, true)).toEqual(FINE_IDLE);
  });

  it('s’arrête dans la zone morte et ne repart qu’au-delà du seuil (hystérésis)', () => {
    const on: FineSyncState = { ema: 18, correcting: true, seeks: 0 };
    expect(fineSync(18, on).rate).not.toBe(1);
    const off: FineSyncState = { ema: 18, correcting: false, seeks: 0 };
    expect(fineSync(18, off).rate).toBe(1);
    expect(fineSync(5, { ema: 5, correcting: true, seeks: 0 }).rate).toBe(1);
  });

  it('lisse le bruit de mesure mais suit un vrai changement', () => {
    const noisy = fineSync(60, { ema: 20, correcting: false, seeks: 0 });
    expect(noisy.state.ema).toBeCloseTo(34);
    const jump = fineSync(260, { ema: 20, correcting: false, seeks: 0 });
    expect(jump.state.ema).toBe(260);
  });

  it('ignore une mesure invalide', () => {
    expect(fineSync(Number.NaN, FINE_IDLE)).toMatchObject({ rate: 1, seek: false });
  });
});
