/** Attente croissante entre deux tentatives : min, min×2, min×4… plafonnée à max (0,5 s → 10 s par défaut). */
export class Backoff {
  private attempt = 0;
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly factor: number;

  constructor(minMs = 500, maxMs = 10_000, factor = 2) {
    this.minMs = Math.max(1, minMs);
    this.maxMs = Math.max(this.minMs, maxMs);
    this.factor = Math.max(1, factor);
  }

  /** Délai avant la prochaine tentative (et passe à la suivante). */
  next(): number {
    const delay = Math.min(this.maxMs, this.minMs * this.factor ** this.attempt);
    if (delay < this.maxMs) this.attempt++;
    return delay;
  }

  reset(): void {
    this.attempt = 0;
  }
}
