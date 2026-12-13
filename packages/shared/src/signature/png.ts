/** Signature du dirigeant : PNG uniquement, 200 Ko au plus (ADR-016, ADR-021). */
export const SIGNATURE_MAX_BYTES = 204_800;
export const SIGNATURE_SOURCES = ["DRAWN", "PHOTO"] as const;
export type SignatureSource = (typeof SIGNATURE_SOURCES)[number];

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = [0x49, 0x48, 0x44, 0x52];
const WIDTH = { min: 50, max: 2000 };
const HEIGHT = { min: 20, max: 1000 };

export type PngCheck = { ok: true; width: number; height: number } | { ok: false; reason: "NOT_PNG" | "TOO_BIG" | "BAD_SIZE" };

/** Vérifie l'en-tête PNG et les dimensions annoncées, sans décoder l'image (aucune bibliothèque). */
export function checkSignaturePng(bytes: Uint8Array): PngCheck {
  if (bytes.length < 24 || PNG_MAGIC.some((b, i) => bytes[i] !== b)) return { ok: false, reason: "NOT_PNG" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || IHDR.some((b, i) => bytes[12 + i] !== b)) return { ok: false, reason: "NOT_PNG" };
  if (bytes.length > SIGNATURE_MAX_BYTES) return { ok: false, reason: "TOO_BIG" };
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < WIDTH.min || width > WIDTH.max || height < HEIGHT.min || height > HEIGHT.max) return { ok: false, reason: "BAD_SIZE" };
  return { ok: true, width, height };
}
