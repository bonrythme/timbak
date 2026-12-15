export const MEDIA_TYPES = ["image/jpeg", "audio/webm", "audio/mp4", "audio/ogg"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];
export const AUDIO_TYPES: readonly MediaType[] = ["audio/webm", "audio/mp4", "audio/ogg"];

/** Plafonds serveur (ADR-038), identiques aux contraintes de la base. */
export const MAX_PHOTO_BYTES = 1_572_864;
export const MAX_VOCAL_BYTES = 3_145_728;
export const MAX_VOCAL_MS = 120_000;
export const MAX_PHOTO_SIDE = 2000;

/** Type réel d'un fichier par ses premiers octets ; null si ce n'est ni JPEG, ni webm, ni mp4, ni ogg. */
export function sniffMediaType(b: Uint8Array): MediaType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "audio/webm";
  if (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return "audio/mp4";
  if (b.length >= 4 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return "audio/ogg";
  return null;
}

/** Type déclaré ramené à sa partie avant « ; » (« audio/webm;codecs=opus » → « audio/webm »). */
export function normalizeMime(v: string | undefined): string {
  return (v ?? "").split(";")[0]!.trim().toLowerCase();
}

/** Largeur et hauteur lues dans le segment SOF d'un JPEG ; null si absent ou tronqué. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (len < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 > b.length) return null;
      const height = (b[i + 5]! << 8) | b[i + 6]!;
      const width = (b[i + 7]! << 8) | b[i + 8]!;
      return { width, height };
    }
    i += 2 + len;
  }
  return null;
}

const MAX_FUTURE_MS = 10 * 60_000;
const MAX_PAST_MS = 7 * 24 * 3_600_000;

/** Pourquoi une heure de prise est refusée (T3.2 : codes distincts pour l'appareil), ou null si elle est acceptée. */
export function capturedAtProblem(iso: string, now: Date): null | "TROP_ANCIENNE" | "HEURE_FUTURE" | "INVALIDE" {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(iso)) return "INVALIDE";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "INVALIDE";
  const d = t - now.getTime();
  if (d > MAX_FUTURE_MS) return "HEURE_FUTURE";
  if (d < -MAX_PAST_MS) return "TROP_ANCIENNE";
  return null;
}

/** Heure de prise acceptée : au plus 10 min dans le futur et 7 jours dans le passé. */
export function validateCapturedAt(iso: string, now: Date): boolean {
  return capturedAtProblem(iso, now) === null;
}
