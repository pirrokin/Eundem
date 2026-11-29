/** Limiteur à fenêtre glissante, en mémoire (ex. 5 tentatives de déverrouillage par minute et par adresse). */
export interface RateLimiter {
  /** Compte une tentative ; renvoie 0 si elle est autorisée, sinon le délai d'attente en ms. */
  hit(key: string, now?: number): number;
  reset(key: string): void;
}

export function createRateLimiter(opts: { windowMs: number; max: number }): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    hit(key, now = Date.now()) {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < opts.windowMs);
      if (recent.length >= opts.max) {
        hits.set(key, recent);
        return Math.max(1, opts.windowMs - (now - recent[0]!));
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 1000) {
        for (const [k, list] of hits) if (!list.some((t) => now - t < opts.windowMs)) hits.delete(k);
      }
      return 0;
    },
    reset(key) {
      hits.delete(key);
    },
  };
}
