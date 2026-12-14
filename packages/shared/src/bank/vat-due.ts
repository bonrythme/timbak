import type { LineNature } from "../invoices/constants.js";

/*
 * TVA à reverser, « au plus » (T2.4 étape 2, ADR-031, spec § 4.3) : TVA des ventes seulement, celle des achats n'est
 * pas connue avant l'étape 3. Biens : à la date de la facture (avoirs retirés). Prestations : à l'encaissement, part de
 * TVA calculée sur le cumul encaissé de la facture (comme la part HT du livre des recettes) ; à la facture avec
 * l'option « TVA sur les débits ». Factures d'acompte comprises, à leur date ou à leur encaissement.
 */

export interface VatDocument {
  id: string;
  kind: "FACTURE" | "ACOMPTE" | "AVOIR";
  issuedOn: string;
  /** Montants positifs, avoirs compris (le sens vient de `kind`). */
  totalTtcCents: number;
  vatCents: number;
  /** Somme HT des lignes par nature (répartit la TVA entre biens et prestations). */
  natureWeights: Record<LineNature, number>;
}
export interface VatPayment {
  invoiceId: string;
  date: string;
  /** Signé : négatif pour une annulation ou un remboursement. */
  amountCents: number;
}

/** num × a ÷ b arrondi au plus proche, demi vers le haut en valeur absolue. */
function scale(num: number, a: number, b: number): number {
  if (b === 0) return 0;
  const n = BigInt(num) * BigInt(a);
  const d = BigInt(b);
  const neg = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  const q = (2n * an + ad) / (2n * ad);
  return Number(neg ? -q : q);
}

function split(d: VatDocument): { bien: number; service: number } {
  const bien = scale(d.vatCents, d.natureWeights.BIEN, d.natureWeights.BIEN + d.natureWeights.SERVICE);
  return { bien, service: d.vatCents - bien };
}

/**
 * TVA des ventes après `after` (date « TVA payée jusqu'au », exclue ; null = depuis la première facture) et jusqu'à
 * `until` inclus (date du solde). Jamais négative.
 */
export function vatDue(docs: readonly VatDocument[], payments: readonly VatPayment[], settings: { vatOnDebits: boolean }, after: string | null, until: string): number {
  const inWindow = (date: string) => (after === null || date > after) && date <= until;
  let total = 0;
  const cashBasis = new Map<string, { ttc: number; service: number }>();
  for (const d of docs) {
    const { bien, service } = split(d);
    const sign = d.kind === "AVOIR" ? -1 : 1;
    if (inWindow(d.issuedOn)) total += sign * (bien + (settings.vatOnDebits ? service : 0));
    if (!settings.vatOnDebits && d.kind !== "AVOIR") cashBasis.set(d.id, { ttc: d.totalTtcCents, service });
  }
  if (!settings.vatOnDebits) {
    const ordered = payments.map((p, i) => ({ p, i })).sort((x, y) => (x.p.date === y.p.date ? x.i - y.i : x.p.date < y.p.date ? -1 : 1));
    const cumul = new Map<string, { paid: number; vat: number }>();
    for (const { p } of ordered) {
      const f = cashBasis.get(p.invoiceId);
      if (!f) continue;
      const c = cumul.get(p.invoiceId) ?? { paid: 0, vat: 0 };
      const paid = c.paid + p.amountCents;
      const vat = scale(paid, f.service, f.ttc);
      if (inWindow(p.date)) total += vat - c.vat;
      cumul.set(p.invoiceId, { paid, vat });
    }
  }
  return Math.max(0, total);
}
