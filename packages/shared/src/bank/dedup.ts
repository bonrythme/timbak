import type { BankPeriod, ParsedLine } from "./types.js";

/*
 * Doublons au réimport (T2.4 étape 2, ADR-031, spec § 5.3) :
 * - OFX : l'identifiant de la banque (FITID) fait foi ;
 * - CSV et PDF : empreinte « date + montant + libellé » comptée — si le fichier en a k et le compte déjà m, on
 *   ajoute k − m (deux opérations identiques le même jour restent deux) ;
 * - formats différents sur les mêmes jours (les libellés diffèrent) : jours strictement à l'intérieur de la période
 *   d'un import d'un autre format ignorés ; jours de bord comparés sur date + montant seulement ;
 * - un import retiré ne compte plus.
 */

export type BankFormat = "CSV" | "OFX" | "PDF";

export interface KnownImport {
  format: BankFormat;
  period: BankPeriod;
  withdrawn: boolean;
  lines: readonly ParsedLine[];
}

export type SkipReason = "DEJA_IMPORTEE" | "JOUR_COUVERT";

const normLabel = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

export function fingerprint(l: Pick<ParsedLine, "operationOn" | "amountCents" | "label">): string {
  return `${l.operationOn}|${l.amountCents}|${normLabel(l.label)}`;
}

export function newLines(
  incoming: readonly ParsedLine[],
  format: BankFormat,
  _period: BankPeriod,
  known: readonly KnownImport[],
): { add: ParsedLine[]; skipped: { reason: SkipReason; line: ParsedLine }[] } {
  const active = known.filter((k) => !k.withdrawn);
  const others = active.filter((k) => k.format !== format);
  const knownLines = active.flatMap((k) => k.lines);
  const refs = new Set(knownLines.filter((l) => l.bankRef !== null).map((l) => l.bankRef!));

  // Nombre d'opérations déjà connues par clé de comparaison.
  const counts = new Map<string, number>();
  const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const l of knownLines) {
    bump(`F|${fingerprint(l)}`);
    bump(`E|${l.operationOn}|${l.amountCents}`);
  }

  const add: ParsedLine[] = [];
  const skipped: { reason: SkipReason; line: ParsedLine }[] = [];
  for (const line of incoming) {
    const d = line.operationOn;
    if (others.some((k) => k.period.start < d && d < k.period.end)) {
      skipped.push({ reason: "JOUR_COUVERT", line });
      continue;
    }
    const edge = others.some((k) => d === k.period.start || d === k.period.end);
    if (format === "OFX" && line.bankRef !== null) {
      // Jour de bord d'un import d'un autre format : date + montant d'abord (les identifiants n'y existent pas).
      const e = `E|${d}|${line.amountCents}`;
      const left = edge && !refs.has(line.bankRef) ? (counts.get(e) ?? 0) : 0;
      if (refs.has(line.bankRef) || left > 0) {
        if (left > 0) counts.set(e, left - 1);
        skipped.push({ reason: "DEJA_IMPORTEE", line });
      } else {
        refs.add(line.bankRef);
        add.push(line);
      }
      continue;
    }
    const key = edge ? `E|${d}|${line.amountCents}` : `F|${fingerprint(line)}`;
    const left = counts.get(key) ?? 0;
    if (left > 0) {
      counts.set(key, left - 1);
      skipped.push({ reason: "DEJA_IMPORTEE", line });
    } else add.push(line);
  }
  return { add, skipped };
}
