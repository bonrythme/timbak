/** Une opération lue dans un relevé : positif = entrée d'argent, négatif = sortie. Montant en centimes. */
export interface ParsedLine {
  operationOn: string;
  label: string;
  amountCents: number;
  /** Identifiant donné par la banque (OFX), sinon null. */
  bankRef: string | null;
}

export type LineError = "DATE_ILLISIBLE" | "MONTANT_ILLISIBLE" | "MONTANT_NUL";

export interface ParseError {
  /** Ligne du fichier (à partir de 0) ou rang de l'opération (OFX). */
  row: number;
  reason: LineError;
}

export interface BankBalance {
  cents: number;
  on: string;
}

export interface BankPeriod {
  start: string;
  end: string;
}

/** Libellé gardé : retours à la ligne et caractères de contrôle remplacés, espaces simplifiés, 300 caractères au plus. */
export function cleanLabel(text: string): string {
  const s = text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
    .trim();
  return s === "" ? "Sans libellé" : s;
}

/** Période d'une liste d'opérations : date la plus ancienne et la plus récente (les banques exportent dans les deux sens). */
export function periodOf(lines: readonly { operationOn: string }[]): BankPeriod | null {
  if (lines.length === 0) return null;
  let start = lines[0]!.operationOn;
  let end = start;
  for (const l of lines) {
    if (l.operationOn < start) start = l.operationOn;
    if (l.operationOn > end) end = l.operationOn;
  }
  return { start, end };
}
