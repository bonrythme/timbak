const SIREN = /^\d{9}$/;

/** SIREN : 9 chiffres et clé de Luhn. */
export function sirenValid(siren: string): boolean {
  if (!SIREN.test(siren)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(siren[8 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Numéro de TVA intracommunautaire français calculé à partir du SIREN : FR + clé + SIREN, clé = (12 + 3 × (SIREN mod 97)) mod 97.
 * Seulement une proposition : il n'est imprimé qu'après confirmation du dirigeant (conception T2.3 §7).
 */
export function proposedVatNumber(siren: string): string {
  if (!SIREN.test(siren)) throw new RangeError("SIREN invalide");
  const key = (12 + 3 * (Number(siren) % 97)) % 97;
  return `FR${String(key).padStart(2, "0")}${siren}`;
}
