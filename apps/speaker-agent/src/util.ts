/** Petits utilitaires de l'agent (sans dépendance). */

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

/** 500 → « 0,5 s » ; 10000 → « 10 s ». */
export function formatDelay(ms: number): string {
  const s = Math.round(ms / 100) / 10;
  return `${String(s).replace('.', ',')} s`;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Horloge monotone (ms) pour les délais internes (insensible aux changements d'heure système). */
export function monotonicNow(): number {
  return performance.now();
}
