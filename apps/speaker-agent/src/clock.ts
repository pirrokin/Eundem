/**
 * Estimation du décalage d'horloge avec le serveur (protocole : ping/pong).
 * offset = serverTime - (envoi + rtt / 2) ; on garde la mesure au plus petit rtt parmi les dernières.
 *
 * L'horloge locale est MONOTONE (performance.now()), jamais l'heure système : un Raspberry Pi n'a pas d'horloge
 * matérielle, et NTP peut avancer son heure d'un coup (de plusieurs heures) après le démarrage. Les mesures et
 * l'heure serveur estimée n'en dépendent donc pas.
 * Une mesure ne peut pas mentir (l'heure serveur a été lue entre l'envoi et la réception) : les anciennes mesures
 * incompatibles avec elle datent d'avant un réglage de l'horloge du serveur, elles sont oubliées.
 */
import { monotonicNow } from './util.js';

export interface ClockSample {
  rttMs: number;
  /** Heure serveur − horloge locale monotone. */
  offsetMs: number;
  /** Horloge locale monotone de la mesure. */
  at: number;
}

/** Marge (arrondis, dérive des horloges) au-delà de laquelle deux mesures sont incompatibles. */
export const CLOCK_STEP_TOLERANCE_MS = 250;

/** Compatibles : leurs intervalles d'incertitude (offset ± rtt/2) se recouvrent, à la marge près. */
function compatible(a: ClockSample, b: ClockSample): boolean {
  return Math.abs(a.offsetMs - b.offsetMs) <= (a.rttMs + b.rttMs) / 2 + CLOCK_STEP_TOLERANCE_MS;
}

export class ClockSync {
  private samples: ClockSample[] = [];
  private readonly maxSamples: number;
  /** Horloge locale monotone (ms) : à utiliser pour dater l'envoi et la réception des mesures. */
  readonly localNow: () => number;

  constructor(maxSamples = 8, localNow: () => number = monotonicNow) {
    this.maxSamples = Math.max(1, maxSamples);
    this.localNow = localNow;
  }

  /**
   * @param sentAt      horloge locale (monotone) à l'envoi de la requête (ping, ou hello)
   * @param serverTime  heure serveur contenue dans la réponse
   * @param receivedAt  horloge locale (monotone) à la réception de la réponse
   */
  addSample(sentAt: number, serverTime: number, receivedAt: number): ClockSample | null {
    if (![sentAt, serverTime, receivedAt].every(Number.isFinite)) return null;
    if (receivedAt < sentAt) return null;
    const rttMs = receivedAt - sentAt;
    const sample: ClockSample = { rttMs, offsetMs: serverTime - (sentAt + rttMs / 2), at: receivedAt };
    this.samples = this.samples.filter((s) => compatible(s, sample));
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) this.samples.shift();
    return sample;
  }

  private best(): ClockSample | null {
    let best: ClockSample | null = null;
    for (const s of this.samples) if (!best || s.rttMs <= best.rttMs) best = s;
    return best;
  }

  /**
   * Décalage serveur − horloge locale monotone (ms). Sans aucune mesure (en pratique jamais : le welcome en fournit
   * une), repli sur l'heure système, le serveur étant supposé à l'heure.
   */
  get offsetMs(): number {
    return this.best()?.offsetMs ?? Date.now() - this.localNow();
  }

  get rttMs(): number | null {
    return this.best()?.rttMs ?? null;
  }

  get sampleCount(): number {
    return this.samples.length;
  }

  /** Heure serveur estimée. */
  serverNow(localNow: number = this.localNow()): number {
    return localNow + this.offsetMs;
  }

  reset(): void {
    this.samples = [];
  }
}
