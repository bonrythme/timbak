import { z } from "zod";

/** Email comparable : sans espaces autour, en minuscules. */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Lettres et chiffres sans ambiguïté à la lecture (ni I, L, O, 0, 1). */
export const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 8;

const PAIRING_RE = new RegExp(`^[${PAIRING_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);

/** Code d'accès salarié tel que saisi → forme canonique (8 caractères), ou `null` s'il ne peut pas être valide. */
export function normalizePairingCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, "");
  return PAIRING_RE.test(code) ? code : null;
}

/** Forme affichée : `XXXX-XXXX`. */
export function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export const emailSchema = z
  .string()
  .max(254)
  .transform(normalizeEmail)
  .pipe(z.email());

/** Code de connexion du dirigeant : exactement 6 chiffres (espaces tolérés à la saisie). */
export const loginCodeSchema = z
  .string()
  .transform((s) => s.replace(/\s/g, ""))
  .pipe(z.string().regex(/^\d{6}$/));
