/** T3.2 (ADR-039) — écart entre l'horloge du serveur et celle de l'appareil (positif : l'appareil retarde). */
export function clockOffsetMs(serverTimeIso: string, receivedAtLocalMs: number): number {
  return Date.parse(serverTimeIso) - receivedAtLocalMs;
}

/** Heure locale corrigée de l'écart connu ; écart inconnu (jamais connecté) : heure de l'appareil. */
export function correctedIso(localMs: number, offsetMs: number | null): string {
  return new Date(localMs + (offsetMs ?? 0)).toISOString();
}
