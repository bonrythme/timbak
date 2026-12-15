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

/**
 * Limiteur borné (page publique de dépôt, ADR-042) : nombre de clés plafonné, les clés les moins récemment vues sont
 * chassées en premier. Une avalanche d'adresses différentes ne fait pas grossir la mémoire.
 */
export function createBoundedRateLimiter(o: { max: number; windowMs: number; maxKeys: number; now: () => number }): { hit(key: string): boolean; size(): number } {
  const hits = new Map<string, number[]>();
  return {
    hit(key) {
      const t = o.now();
      const recent = (hits.get(key) ?? []).filter((x) => x > t - o.windowMs);
      recent.push(t);
      // Réinsérée en dernier : l'ordre de la table suit la dernière visite.
      hits.delete(key);
      hits.set(key, recent.length > o.max + 1 ? recent.slice(-(o.max + 1)) : recent);
      while (hits.size > o.maxKeys) hits.delete(hits.keys().next().value as string);
      return recent.length <= o.max;
    },
    size: () => hits.size,
  };
}
