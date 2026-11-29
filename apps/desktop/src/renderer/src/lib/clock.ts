/**
 * Horloge synchronisée avec le serveur (protocole WS : ping/pong).
 * offset = serverTime − (clientTime + rtt / 2), on garde la mesure au plus petit RTT parmi les 30 dernières.
 */
interface Sample {
  rtt: number;
  offset: number;
}

const WINDOW = 30;
let samples: Sample[] = [];
let offset = 0;
let bestRtt = Number.POSITIVE_INFINITY;
let seeded = false;

/** Heure serveur estimée (ms epoch). */
export function serverNow(): number {
  return Date.now() + offset;
}

export function clockOffset(): number {
  return offset;
}

export function clockRtt(): number {
  return Number.isFinite(bestRtt) ? bestRtt : 0;
}

/** Première estimation grossière (message `welcome`) tant qu'aucun pong n'est arrivé. */
export function seedClock(serverTime: number): void {
  if (samples.length > 0 || seeded) return;
  seeded = true;
  offset = serverTime - Date.now();
}

export function recordPong(clientTime: number, serverTime: number, receivedAt = Date.now()): void {
  const rtt = Math.max(0, receivedAt - clientTime);
  const sample: Sample = { rtt, offset: serverTime - (clientTime + rtt / 2) };
  samples.push(sample);
  if (samples.length > WINDOW) samples = samples.slice(-WINDOW);
  let best = samples[0]!;
  for (const s of samples) if (s.rtt < best.rtt) best = s;
  offset = best.offset;
  bestRtt = best.rtt;
}

/** Remise à zéro (changement de serveur). */
export function resetClock(): void {
  samples = [];
  offset = 0;
  bestRtt = Number.POSITIVE_INFINITY;
  seeded = false;
}
