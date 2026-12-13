/** Couleur de l'encre après nettoyage (#1a1a1a). */
const INK = 0x1a;
const MARGIN = 8;

/**
 * Nettoie une photo de signature sur l'appareil : le fond clair devient transparent, le trait devient
 * une encre uniforme, puis l'image est recadrée sur le trait. `null` si aucune signature n'est trouvée
 * (photo vide, ou si sombre que tout serait de l'encre).
 */
export function cleanSignaturePixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { threshold?: number } = {},
): { rgba: Uint8ClampedArray; width: number; height: number } | null {
  const n = width * height;
  if (n === 0 || rgba.length < n * 4) return null;
  const lum = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const l = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
    // Un pixel déjà transparent compte comme du fond.
    lum[i] = rgba[i * 4 + 3]! < 128 ? 255 : l;
    sum += lum[i]!;
  }
  const threshold = opts.threshold ?? Math.min(220, Math.max(90, sum / n - 40));

  let ink = 0;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (lum[y * width + x]! > threshold) continue;
      ink++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  if (ink < n * 0.002 || ink > n * 0.4) return null;

  x0 = Math.max(0, x0 - MARGIN);
  y0 = Math.max(0, y0 - MARGIN);
  x1 = Math.min(width - 1, x1 + MARGIN);
  y1 = Math.min(height - 1, y1 + MARGIN);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (lum[(y + y0) * width + (x + x0)]! <= threshold) out.set([INK, INK, INK, 255], (y * w + x) * 4);
    }
  return { rgba: out, width: w, height: h };
}
