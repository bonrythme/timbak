import type { LineNature, PaymentMethod } from "../invoices/constants.js";

/*
 * Livre des recettes du micro-entrepreneur (T2.4, ADR-030) : une ligne par encaissement (paiement noté, recette sans
 * facture) ou par sortie (annulation de paiement, remboursement au client, en négatif). Entiers seulement.
 *
 * Base déclarée : HT si la facture (ou la recette sans facture, 3c) porte la TVA, montant encaissé sinon. Pour qu'une facture payée en plusieurs fois
 * donne au total exactement son HT (et sa part de vente exactement celle de ses lignes), chaque part est calculée sur
 * le cumul encaissé de la facture : part = arrondi(cumul après) − arrondi(cumul avant).
 */

export type LedgerSource = "PAIEMENT" | "RECETTE" | "REMBOURSEMENT";

export interface LedgerInvoice {
  id: string;
  number: string;
  chargesVat: boolean;
  totalHtCents: number;
  totalTtcCents: number;
  /** Poids de chaque nature : somme HT des lignes de la facture (ventes = BIEN, prestations = SERVICE). */
  natureWeights: Record<LineNature, number>;
}

export interface LedgerMovement {
  id: string;
  source: LedgerSource;
  /** Date d'encaissement `AAAA-MM-JJ`. */
  date: string;
  /** Signé : négatif pour une annulation de paiement, un remboursement ou l'annulation d'une recette. */
  amountCents: number;
  method: PaymentMethod;
  invoiceId: string | null;
  /** Nature d'une recette sans facture ; ignorée quand une facture est liée. */
  nature: LineNature | null;
  /** T2.4 3c : taux de TVA d'une recette sans facture (entreprise qui facture la TVA) ; vide en franchise. */
  vatBp?: number | null;
  clientLabel: string | null;
  reference: string | null;
}

export interface LedgerLine extends LedgerMovement {
  /** Base déclarée (HT ou montant en franchise), signée. */
  baseCents: number;
  byNature: Record<LineNature, number>;
}

/** num × a ÷ b arrondi au plus proche, demi vers le haut en valeur absolue (symétrique pour les négatifs). */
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

/** Lignes du livre, dans l'ordre des dates (ordre d'arrivée à date égale). */
export function buildLedger(movements: readonly LedgerMovement[], invoices: ReadonlyMap<string, LedgerInvoice>): LedgerLine[] {
  const ordered = movements.map((m, i) => ({ m, i })).sort((x, y) => (x.m.date === y.m.date ? x.i - y.i : x.m.date < y.m.date ? -1 : 1));
  const cumul = new Map<string, { paid: number; base: number; bien: number }>();
  return ordered.map(({ m }) => {
    const f = m.invoiceId ? invoices.get(m.invoiceId) : undefined;
    if (!f) {
      const nature = m.nature ?? "SERVICE";
      // Recette sans facture avec TVA (3c) : base = HT tiré du montant encaissé TTC, même arrondi que la déclaration.
      const base = m.vatBp ? scale(m.amountCents, 10_000, 10_000 + m.vatBp) : m.amountCents;
      return { ...m, baseCents: base, byNature: { BIEN: nature === "BIEN" ? base : 0, SERVICE: nature === "SERVICE" ? base : 0 } };
    }
    const c = cumul.get(f.id) ?? { paid: 0, base: 0, bien: 0 };
    const paid = c.paid + m.amountCents;
    const base = f.chargesVat ? scale(paid, f.totalHtCents, f.totalTtcCents) : paid;
    const weight = f.natureWeights.BIEN + f.natureWeights.SERVICE;
    const bien = weight === 0 ? 0 : scale(base, f.natureWeights.BIEN, weight);
    const line: LedgerLine = { ...m, baseCents: base - c.base, byNature: { BIEN: bien - c.bien, SERVICE: base - c.base - (bien - c.bien) } };
    cumul.set(f.id, { paid, base, bien });
    return line;
  });
}
