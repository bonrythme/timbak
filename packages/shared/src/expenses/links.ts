import { addDays } from "../dates/local-date.js";

/*
 * T2.6 étape 2 (ADR-037) — proposer le document qu'une sortie bancaire paie : TTC égal au centime, sortie entre
 * 5 jours avant la facture et 60 jours après son échéance (± 5 jours pour un frais saisi), jamais un avoir.
 * Une proposition n'est faite que si elle est unique dans les deux sens.
 */
export interface LinkDoc {
  key: string;
  kind: "RECUE" | "SAISIE";
  on: string;
  dueOn: string | null;
  ttcCents: number;
  isCreditNote: boolean;
}

export function linkCandidates<D extends LinkDoc>(outflow: { amountCents: number; on: string }, docs: readonly D[]): D[] {
  return docs.filter((d) => {
    if (d.isCreditNote || Math.abs(d.ttcCents) !== Math.abs(outflow.amountCents)) return false;
    const from = addDays(d.on, -5);
    const to = d.kind === "SAISIE" ? addDays(d.on, 5) : addDays(d.dueOn && d.dueOn > d.on ? d.dueOn : d.on, 60);
    return outflow.on >= from && outflow.on <= to;
  });
}

export function uniqueProposals(outflows: readonly { id: string; amountCents: number; on: string }[], docs: readonly LinkDoc[]): Map<string, string> {
  const byOutflow = new Map<string, string[]>();
  const byDoc = new Map<string, number>();
  for (const o of outflows) {
    const keys = linkCandidates(o, docs).map((d) => d.key);
    byOutflow.set(o.id, keys);
    for (const k of keys) byDoc.set(k, (byDoc.get(k) ?? 0) + 1);
  }
  const res = new Map<string, string>();
  for (const [id, keys] of byOutflow) if (keys.length === 1 && byDoc.get(keys[0]!) === 1) res.set(id, keys[0]!);
  return res;
}
