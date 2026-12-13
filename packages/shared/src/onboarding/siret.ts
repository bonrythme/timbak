/** SIREN des établissements de La Poste : leur SIRET suit une règle de contrôle à part (INSEE). */
const LA_POSTE_SIREN = "356000000";

/** Contrôle d'un SIRET de 14 chiffres : clé de Luhn, ou règle propre à La Poste (somme des chiffres multiple de 5). */
export function isValidSiret(siret: string): boolean {
  if (!/^\d{14}$/.test(siret) || /^0+$/.test(siret)) return false;
  const digits = [...siret].map(Number);
  if (siret.startsWith(LA_POSTE_SIREN)) return digits.reduce((a, b) => a + b, 0) % 5 === 0;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    // En partant de la droite, un chiffre sur deux est doublé (positions paires depuis la gauche sur 14 chiffres).
    let d = digits[i]!;
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Retire les espaces ; `null` si le résultat n'est pas un SIRET valide. */
export function normalizeSiret(input: string): string | null {
  const s = input.replace(/\s+/g, "");
  return isValidSiret(s) ? s : null;
}
