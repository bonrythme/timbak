import { describe, expect, it } from "vitest";
import { buildLedger, type LedgerInvoice, type LedgerMovement } from "./ledger.js";

const inv = (o: Partial<LedgerInvoice> & { id: string }): LedgerInvoice => ({
  number: `F-2026-${o.id}`,
  chargesVat: false,
  totalHtCents: 10_000,
  totalTtcCents: 10_000,
  natureWeights: { BIEN: 0, SERVICE: 10_000 },
  ...o,
});
let n = 0;
const pay = (invoiceId: string, date: string, amountCents: number, source: LedgerMovement["source"] = "PAIEMENT"): LedgerMovement => ({
  id: `m${n++}`,
  source,
  date,
  amountCents,
  method: "VIREMENT",
  invoiceId,
  nature: null,
  clientLabel: "M. Hoarau",
  reference: null,
});

describe("livre des recettes : base déclarée et répartition vente / prestation", () => {
  it("franchise : la base est le montant encaissé", () => {
    const l = buildLedger([pay("1", "2026-03-02", 6000)], new Map([["1", inv({ id: "1" })]]));
    expect(l).toMatchObject([{ baseCents: 6000, byNature: { BIEN: 0, SERVICE: 6000 } }]);
  });
  it("TVA à 2 taux payée en 3 fois : la somme des parts HT est exactement le HT de la facture", () => {
    const f = inv({ id: "2", chargesVat: true, totalHtCents: 37_801, totalTtcCents: 44_333, natureWeights: { BIEN: 20_000, SERVICE: 17_801 } });
    const l = buildLedger([pay("2", "2026-01-05", 10_001), pay("2", "2026-02-05", 20_003), pay("2", "2026-03-05", 14_329)], new Map([["2", f]]));
    expect(l.reduce((s, x) => s + x.baseCents, 0)).toBe(37_801);
    expect(l.reduce((s, x) => s + x.byNature.BIEN, 0)).toBe(20_000);
    expect(l.reduce((s, x) => s + x.byNature.SERVICE, 0)).toBe(17_801);
  });
  it("annulation de paiement : ligne négative exacte, le cumul revient à zéro", () => {
    const f = inv({ id: "3", chargesVat: true, totalHtCents: 1000, totalTtcCents: 1200, natureWeights: { BIEN: 700, SERVICE: 300 } });
    const l = buildLedger([pay("3", "2026-04-01", 999), pay("3", "2026-04-02", -999)], new Map([["3", f]]));
    expect(l[1]!.baseCents).toBe(-l[0]!.baseCents);
    expect(l[1]!.byNature).toEqual({ BIEN: -l[0]!.byNature.BIEN, SERVICE: -l[0]!.byNature.SERVICE });
  });
  it("remboursement au client : négatif, réparti comme la facture", () => {
    const l = buildLedger([pay("4", "2026-05-01", 5000), pay("4", "2026-05-20", -2000, "REMBOURSEMENT")], new Map([["4", inv({ id: "4", natureWeights: { BIEN: 1, SERVICE: 1 } })]]));
    expect(l[1]).toMatchObject({ baseCents: -2000, byNature: { BIEN: -1000, SERVICE: -1000 } });
  });
  it("recette sans facture : sa nature, son montant", () => {
    const m: LedgerMovement = { ...pay("", "2026-06-01", 2500, "RECETTE"), invoiceId: null, nature: "BIEN" };
    expect(buildLedger([m], new Map())).toMatchObject([{ baseCents: 2500, byNature: { BIEN: 2500, SERVICE: 0 } }]);
  });
  it("ordre chronologique, stable à date égale", () => {
    const a = pay("1", "2026-06-02", 1);
    const b = pay("1", "2026-06-01", 2);
    const c = pay("1", "2026-06-02", 3);
    expect(buildLedger([a, b, c], new Map([["1", inv({ id: "1" })]])).map((x) => x.id)).toEqual([b.id, a.id, c.id]);
  });
  it("propriété : 500 factures mixtes payées en plusieurs fois (acomptes, annulations), vente + prestation = base, au centime", () => {
    let seed = 11;
    const rnd = (k: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % k;
    };
    for (let k = 0; k < 500; k++) {
      const ht = 1 + rnd(5_000_000);
      const vat = rnd(2) === 0;
      const ttc = vat ? ht + Math.floor((ht * [2000, 1000, 550, 850][rnd(4)]!) / 10_000) : ht;
      const bien = rnd(ht + 1);
      const f = inv({ id: "x", chargesVat: vat, totalHtCents: ht, totalTtcCents: ttc, natureWeights: { BIEN: bien, SERVICE: ht - bien } });
      const moves: LedgerMovement[] = [];
      let left = ttc;
      while (left > 0) {
        const a = 1 + rnd(left);
        moves.push(pay("x", "2026-07-01", a));
        if (rnd(4) === 0) moves.push(pay("x", "2026-07-01", -a));
        else left -= a;
      }
      const l = buildLedger(moves, new Map([["x", f]]));
      for (const x of l) expect(x.byNature.BIEN + x.byNature.SERVICE, `facture ${k}`).toBe(x.baseCents);
      expect(l.reduce((s, x) => s + x.baseCents, 0), `facture ${k}`).toBe(ht);
      expect(l.reduce((s, x) => s + x.byNature.BIEN, 0), `facture ${k}`).toBe(bien);
    }
  });
});
