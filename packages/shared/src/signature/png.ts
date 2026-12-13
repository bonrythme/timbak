/** Signature du dirigeant : PNG uniquement, 200 Ko au plus (ADR-016, ADR-021). */
export const SIGNATURE_MAX_BYTES = 204_800;
export const SIGNATURE_SOURCES = ["DRAWN", "PHOTO"] as const;
export type SignatureSource = (typeof SIGNATURE_SOURCES)[number];

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = [0x49, 0x48, 0x44, 0x52];
/** Bloc de fin d'image : un fichier tronqué ne l'a pas. */
const IEND = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
/** En-tête (8) + IHDR (25) + au moins un bloc de données (12) + IEND (12). */
const MIN_BYTES = 57;
/** Profondeurs permises par type de couleur (norme PNG). */
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const WIDTH = { min: 50, max: 2000 };
const HEIGHT = { min: 20, max: 1000 };

export type PngCheck = { ok: true; width: number; height: number } | { ok: false; reason: "NOT_PNG" | "TOO_BIG" | "BAD_SIZE" };

/** Vérifie la structure PNG (en-tête, IHDR, fin d'image) et les dimensions, sans décoder l'image (aucune bibliothèque). */
export function checkSignaturePng(bytes: Uint8Array): PngCheck {
  if (bytes.length < MIN_BYTES || PNG_MAGIC.some((b, i) => bytes[i] !== b)) return { ok: false, reason: "NOT_PNG" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || IHDR.some((b, i) => bytes[12 + i] !== b)) return { ok: false, reason: "NOT_PNG" };
  const [depth, color, compression, filter, interlace] = [bytes[24]!, bytes[25]!, bytes[26]!, bytes[27]!, bytes[28]!];
  if (!DEPTHS[color]?.includes(depth) || compression !== 0 || filter !== 0 || interlace > 1) return { ok: false, reason: "NOT_PNG" };
  if (IEND.some((b, i) => bytes[bytes.length - 12 + i] !== b)) return { ok: false, reason: "NOT_PNG" };
  if (bytes.length > SIGNATURE_MAX_BYTES) return { ok: false, reason: "TOO_BIG" };
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < WIDTH.min || width > WIDTH.max || height < HEIGHT.min || height > HEIGHT.max) return { ok: false, reason: "BAD_SIZE" };
  return { ok: true, width, height };
}
