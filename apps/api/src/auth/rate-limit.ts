/**
 * Limiteur en mémoire par clé (ex. adresse réseau). Suffit tant que l'API tourne en une seule instance (V1).
 */
export function createRateLimiter(o: { max: number; windowMs: number; now: () => number }): { hit(key: string): boolean } {
  const hits = new Map<string, number[]>();
  return {
    /** Enregistre un essai ; renvoie `false` si la limite est dépassée. */
    hit(key) {
      const t = o.now();
      const recent = (hits.get(key) ?? []).filter((x) => x > t - o.windowMs);
      recent.push(t);
      hits.set(key, recent);
      if (hits.size > 10_000) {
        for (const [k, v] of hits) if (v.every((x) => x <= t - o.windowMs)) hits.delete(k);
      }
      return recent.length <= o.max;
    },
  };
}
