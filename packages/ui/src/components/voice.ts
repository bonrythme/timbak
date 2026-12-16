/** Logique pure du lecteur vocal (T4.4, ADR-050) : compteur, onde, déplacement. */

/** Secondes en « m:ss » (`0:05`, `1:02`, `10:00`) ; une valeur non finie ou négative donne `0:00`. */
export function formatClock(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Onde en `bars` barres : pour chaque tranche, le plus grand écart absolu, rapporté au plus fort de tout le vocal (0..1).
 * Toujours `bars` valeurs, même avec moins d'échantillons que de barres ; silence → zéros.
 */
export function peaks(samples: Float32Array, bars: number): number[] {
  const out = new Array<number>(bars).fill(0);
  if (samples.length === 0) return out;
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * samples.length) / bars);
    const to = Math.max(from + 1, Math.floor(((b + 1) * samples.length) / bars));
    let max = 0;
    for (let i = from; i < to && i < samples.length; i++) max = Math.max(max, Math.abs(samples[i]!));
    out[b] = max;
  }
  const top = Math.max(...out);
  return top > 0 ? out.map((v) => v / top) : out;
}

/** Nouvelle position après un déplacement de `delta` secondes, entre 0 et la durée. */
export function clampSeek(current: number, delta: number, duration: number): number {
  return Math.min(Math.max(current + delta, 0), Math.max(duration, 0));
}

/** « 0:12 sur 0:45 » (lecteurs d'écran). */
export function progressText(current: number, duration: number): string {
  return `${formatClock(current)} sur ${formatClock(duration)}`;
}
