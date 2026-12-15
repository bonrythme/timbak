import { describe, expect, it } from "vitest";
import { computeAnalytics, lineCost } from "./compute.js";
import type { AnalyticsFacts, FactDoc, FactLine } from "./facts.js";
import { parsePeriod } from "./period.js";
import type { LedgerMovement } from "../micro/ledger.js";

const DEC = parsePeriod("2026-12-01", "2026-12-31")!;
const doc = (o: Partial<FactDoc> & Pick<FactDoc, "id">): FactDoc => ({
  number: o.id,
  kind: "FACTURE",
  creditedKind: null,
  issuedOn: "2026-12-05",
  totalHtCents: 0,
  totalVatCents: 0,
  totalTtcCents: 0,
  clientKey: "c1",
  clientName: "Garage Rivière",
  isBalance: false,
  ...o,
});
const ln = (o: Partial<FactLine> & Pick<FactLine, "docId">): FactLine => ({
  catalogItemId: null,
  itemLabel: null,
  itemUnit: null,
  label: "Pose",
  nature: "SERVICE",
  unit: "HEURE",
  qtyMilli: 1_000,
  lineTotalCents: 10_000,
  purchasePriceHtCents: null,
  costFrozen: true,
  currentPurchaseCents: null,
  ...o,
});
const mv = (o: Partial<LedgerMovement> & Pick<LedgerMovement, "date" | "amountCents">): LedgerMovement => ({
  id: crypto.randomUUID(),
  source: "PAIEMENT",
  method: "VIREMENT",
  invoiceId: null,
  nature: null,
  clientLabel: null,
  reference: null,
  ...o,
});
const facts = (o: Partial<AnalyticsFacts> = {}): AnalyticsFacts => ({ docs: [], lines: [], movements: [], ledgerInvoices: new Map(), quotes: [], paid: [], ...o });
const TODAY = "2027-01-10";

describe("coût d'une ligne", () => {
  const radiateur = { catalogItemId: "r", itemLabel: "Radiateur", itemUnit: "PIECE" as const, unit: "PIECE" as const, nature: "BIEN" as const };
  it("figée avec prix : prix × quantité", () => {
    expect(lineCost(ln({ docId: "f", ...radiateur, qtyMilli: 2_500, purchasePriceHtCents: 1_200 }), 1)).toEqual({ cents: 3_000, estimated: false });
  });
  it("figée sans prix : aucun coût, même si le catalogue a un prix aujourd'hui", () => {
    expect(lineCost(ln({ docId: "f", ...radiateur, currentPurchaseCents: 900 }), 1)).toEqual({ none: "NON_RENSEIGNE" });
  });
  it("non figée : prix actuel du catalogue, estimée, arrondi au centime", () => {
    expect(lineCost(ln({ docId: "f", ...radiateur, costFrozen: false, qtyMilli: 1_333, currentPurchaseCents: 900 }), 1)).toEqual({ cents: 1_200, estimated: true });
  });
  it("non figée, unité différente : pas comparable", () => {
    expect(lineCost(ln({ docId: "f", ...radiateur, unit: "FORFAIT", costFrozen: false, currentPurchaseCents: 900 }), 1)).toEqual({ none: "UNITE_DIFFERENTE" });
  });
  it("prix 0 : coût 0 ; ligne d'avoir : coût négatif", () => {
    expect(lineCost(ln({ docId: "f", ...radiateur, purchasePriceHtCents: 0 }), 1)).toEqual({ cents: 0, estimated: false });
    expect(lineCost(ln({ docId: "a", ...radiateur, costFrozen: false, qtyMilli: 2_000, currentPurchaseCents: 900 }), -1)).toEqual({ cents: -1_800, estimated: true });
  });
});

describe("analyse d'activité", () => {
  it("vendu : facture + acompte + solde net − avoir ; recette sans facture en HT", () => {
    const f = facts({
      docs: [
        doc({ id: "F1", totalHtCents: 100_000, totalTtcCents: 120_000 }),
        doc({ id: "AC", kind: "ACOMPTE", totalHtCents: 30_000, totalTtcCents: 36_000 }),
        doc({ id: "SO", totalHtCents: 70_000, totalTtcCents: 84_000, isBalance: true }),
        doc({ id: "AV", kind: "AVOIR", creditedKind: "FACTURE", totalHtCents: 20_000, totalTtcCents: 24_000 }),
      ],
      movements: [mv({ source: "RECETTE", date: "2026-12-10", amountCents: 12_000, vatBp: 2_000, nature: "BIEN" })],
    });
    const a = computeAnalytics(f, DEC, TODAY);
    expect(a.sold.htCents).toBe(190_000);
    expect(a.sold.ttcCents).toBe(228_000);
    expect(a.cashedTtcCents).toBe(12_000);
    expect(a.clients.withoutInvoiceHtCents).toBe(10_000);
  });

  it("comparaison : nouveau, puis variation en points de base", () => {
    const a = computeAnalytics(facts({ docs: [doc({ id: "F", totalHtCents: 10_000 })] }), DEC, TODAY);
    expect(a.sold.change).toEqual({ kind: "NOUVEAU" });
    const b = computeAnalytics(facts({ docs: [doc({ id: "F", totalHtCents: 11_234 }), doc({ id: "N", issuedOn: "2026-11-20", totalHtCents: 10_000 })] }), DEC, TODAY);
    expect(b.sold.change).toEqual({ kind: "BP", bp: 1_234 });
    expect(computeAnalytics(facts(), DEC, TODAY).sold.change).toBeNull();
  });

  it("mois en cours comparé aux mêmes jours", () => {
    const f = facts({ docs: [doc({ id: "F", issuedOn: "2026-12-03", totalHtCents: 10_000 }), doc({ id: "N1", issuedOn: "2026-11-14", totalHtCents: 5_000 }), doc({ id: "N2", issuedOn: "2026-11-15", totalHtCents: 9_000 })] });
    const a = computeAnalytics(f, DEC, "2026-12-14");
    expect(a.sold.comparison).toEqual({ kind: "MOIS", start: "2026-11-01", end: "2026-11-14" });
    expect(a.sold.previousHtCents).toBe(5_000);
  });

  it("encaissé : paiements nets des annulations et remboursements, TTC", () => {
    const f = facts({ movements: [mv({ date: "2026-12-02", amountCents: 50_000 }), mv({ date: "2026-12-03", amountCents: -50_000 }), mv({ date: "2026-12-04", amountCents: 30_000 }), mv({ source: "REMBOURSEMENT", date: "2026-12-05", amountCents: -5_000 }), mv({ date: "2026-11-30", amountCents: 99_999 })] });
    expect(computeAnalytics(f, DEC, TODAY).cashedTtcCents).toBe(25_000);
  });

  it("clients : nom de la copie figée, part des 3 premiers, alerte au-delà de 50 %", () => {
    const f = facts({
      docs: [
        doc({ id: "a", clientKey: "c1", clientName: "Garage Rivière", totalHtCents: 210_000 }),
        doc({ id: "b", clientKey: "c2", clientName: "Mme Payet", totalHtCents: 100_000 }),
        doc({ id: "c", clientKey: "c3", clientName: "M. Hoarau", totalHtCents: 50_000 }),
        doc({ id: "d", clientKey: "c4", clientName: "SARL Bleu", totalHtCents: 120_000 }),
      ],
    });
    const a = computeAnalytics(f, DEC, TODAY);
    expect(a.clients.rows.map((r) => r.name)).toEqual(["Garage Rivière", "SARL Bleu", "Mme Payet", "M. Hoarau"]);
    expect(a.clients.top3ShareBp).toBe(8_958);
    expect(a.clients.concentrationAlert).toBe(true);
    const neg = computeAnalytics(facts({ docs: [doc({ id: "z", kind: "AVOIR", creditedKind: "FACTURE", totalHtCents: 1_000 })] }), DEC, TODAY);
    expect(neg.clients.concentrationAlert).toBe(false);
    expect(neg.clients.rows[0]!.htCents).toBe(-1_000);
  });

  it("alerte de dépendance seulement à partir de 4 clients actifs (retouche du 15/12)", () => {
    const three = facts({
      docs: [
        doc({ id: "a", clientKey: "c1", clientName: "A", totalHtCents: 210_000 }),
        doc({ id: "b", clientKey: "c2", clientName: "B", totalHtCents: 100_000 }),
        doc({ id: "c", clientKey: "c3", clientName: "C", totalHtCents: 50_000 }),
      ],
    });
    expect(computeAnalytics(three, DEC, TODAY).clients.concentrationAlert).toBe(false);
  });

  it("clients : au-delà de 10, le reste sous « Autres »", () => {
    const docs = Array.from({ length: 12 }, (_, i) => doc({ id: `d${i}`, clientKey: `c${i}`, clientName: `Client ${i}`, totalHtCents: 1_000 * (i + 1) }));
    const a = computeAnalytics(facts({ docs }), DEC, TODAY);
    expect(a.clients.rows).toHaveLength(10);
    expect(a.clients.others).toEqual({ count: 2, htCents: 3_000 });
  });

  it("articles : le solde porte les travaux, l'acompte n'a pas d'article ; part couverte ≤ 100 %", () => {
    const f = facts({
      docs: [doc({ id: "AC", kind: "ACOMPTE", issuedOn: "2026-11-10", totalHtCents: 30_000 }), doc({ id: "SO", totalHtCents: 70_000, isBalance: true })],
      lines: [
        ln({ docId: "AC", label: "Acompte", unit: "FORFAIT", lineTotalCents: 30_000 }),
        ln({ docId: "SO", catalogItemId: "r", itemLabel: "Radiateur", itemUnit: "PIECE", unit: "PIECE", nature: "BIEN", lineTotalCents: 60_000, purchasePriceHtCents: 20_000 }),
        ln({ docId: "SO", lineTotalCents: 40_000 }),
      ],
    });
    const dec = computeAnalytics(f, DEC, TODAY);
    expect(dec.items.linesTotalCents).toBe(100_000);
    expect(dec.items.coveredCents).toBe(60_000);
    expect(dec.items.marginCents).toBe(40_000);
    expect(dec.items.marginRateBp).toBe(6_667);
    expect(dec.items.coverageBp).toBe(6_000);
    expect(dec.items.differsFromSold).toBe(true);
    expect(dec.items.rows.map((r) => [r.label, r.marginCents, r.missing])).toEqual([
      ["Radiateur", 40_000, null],
      ["Lignes sans article du catalogue", null, "NON_RENSEIGNE"],
    ]);
    expect(dec.items.top).toEqual({ label: "Radiateur", marginCents: 40_000 });
    const nov = computeAnalytics(f, parsePeriod("2026-11-01", "2026-11-30")!, TODAY);
    expect(nov.items.linesTotalCents).toBe(0);
    expect(nov.sold.htCents).toBe(30_000);
  });

  it("sans aucun prix d'achat : jamais de marge à 100 % ; carte = 1er par ventes", () => {
    const f = facts({ docs: [doc({ id: "F", totalHtCents: 10_000 })], lines: [ln({ docId: "F", catalogItemId: "x", itemLabel: "Pose", itemUnit: "HEURE" })] });
    const a = computeAnalytics(f, DEC, TODAY);
    expect(a.items.marginRateBp).toBeNull();
    expect(a.items.coverageBp).toBe(0);
    expect(a.items.top).toEqual({ label: "Pose", marginCents: null });
  });

  it("avoir seul dans la période : taux de marge null", () => {
    const f = facts({
      docs: [doc({ id: "AV", kind: "AVOIR", creditedKind: "FACTURE", totalHtCents: 3_000 })],
      lines: [ln({ docId: "AV", catalogItemId: "r", itemLabel: "Radiateur", itemUnit: "PIECE", unit: "PIECE", lineTotalCents: 3_000, purchasePriceHtCents: 1_000 })],
    });
    const a = computeAnalytics(f, DEC, TODAY);
    expect(a.items.coveredCents).toBe(-3_000);
    expect(a.items.marginCents).toBe(-2_000);
    expect(a.items.marginRateBp).toBeNull();
  });

  it("prix 0 : marge à 100 % permise ; avoir d'acompte hors articles ; synthèse biens / prestations ; part estimée", () => {
    const f = facts({
      docs: [doc({ id: "F", totalHtCents: 20_000 }), doc({ id: "AA", kind: "AVOIR", creditedKind: "ACOMPTE", totalHtCents: 5_000 })],
      lines: [
        ln({ docId: "F", catalogItemId: "g", itemLabel: "Cadeau", itemUnit: "PIECE", unit: "PIECE", nature: "BIEN", lineTotalCents: 10_000, purchasePriceHtCents: 0 }),
        ln({ docId: "F", catalogItemId: "p", itemLabel: "Pose", itemUnit: "HEURE", costFrozen: false, currentPurchaseCents: 2_000, lineTotalCents: 10_000 }),
        ln({ docId: "AA", label: "Acompte", unit: "FORFAIT", lineTotalCents: 5_000 }),
      ],
    });
    const a = computeAnalytics(f, DEC, TODAY);
    expect(a.items.linesTotalCents).toBe(20_000);
    expect(a.items.marginRateBp).toBe(9_000);
    expect(a.items.estimatedBp).toBe(5_000);
    expect(a.items.byNature).toEqual({ BIEN: { salesCents: 10_000, coveredCents: 10_000, marginCents: 10_000 }, SERVICE: { salesCents: 10_000, coveredCents: 10_000, marginCents: 8_000 } });
  });

  it("devis signés dans la période : remplacés exclus, accepté puis annulé compté accepté, taux caché sous 3", () => {
    const q = (status: "SIGNE" | "ACCEPTE" | "REFUSE" | "REMPLACE" | "ANNULE", acceptedOn: string | null = null) => ({ signedOn: "2026-12-02", status, acceptedOn });
    const a = computeAnalytics(facts({ quotes: [q("ACCEPTE", "2026-12-03"), q("ANNULE", "2026-12-04"), q("REFUSE"), q("SIGNE"), q("REMPLACE"), { signedOn: "2026-11-30", status: "ACCEPTE", acceptedOn: "2026-12-01" }] }), DEC, TODAY);
    expect(a.quotes).toEqual({ signed: 4, accepted: 2, refused: 1, pending: 1, rateBp: 5_000 });
    const b = computeAnalytics(facts({ quotes: [q("ACCEPTE", "2026-12-03"), q("SIGNE")] }), DEC, TODAY);
    expect(b.quotes.rateBp).toBeNull();
  });

  it("délai moyen d'encaissement, arrondi au jour", () => {
    const a = computeAnalytics(facts({ paid: [{ issuedOn: "2026-12-01", lastPaidOn: "2026-12-19" }, { issuedOn: "2026-12-05", lastPaidOn: "2026-12-22" }, { issuedOn: "2026-10-01", lastPaidOn: "2026-11-30" }] }), DEC, TODAY);
    expect(a.collection).toEqual({ avgDays: 18, count: 2 });
    expect(computeAnalytics(facts(), DEC, TODAY).collection).toEqual({ avgDays: null, count: 0 });
  });

  it("12 mois et alerte de baisse (mois fini seulement)", () => {
    const month = (start: string, ht: number) => doc({ id: start, issuedOn: start, totalHtCents: ht });
    const base = [month("2026-09-01", 300_000), month("2026-10-01", 300_000), month("2026-11-01", 300_000)];
    const a = computeAnalytics(facts({ docs: [...base, month("2026-12-01", 200_000)] }), DEC, TODAY);
    expect(a.months).toHaveLength(12);
    expect(a.months[11]).toMatchObject({ period: { start: "2026-12-01" }, soldHtCents: 200_000 });
    expect(a.dropAlert).toBe(true);
    expect(computeAnalytics(facts({ docs: [...base, month("2026-12-01", 210_000)] }), DEC, TODAY).dropAlert).toBe(false);
    expect(computeAnalytics(facts({ docs: [...base, month("2026-12-01", 200_000)] }), DEC, "2026-12-20").dropAlert).toBe(false);
    const small = [month("2026-09-01", 90_000), month("2026-10-01", 90_000), month("2026-11-01", 90_000), month("2026-12-01", 10_000)];
    expect(computeAnalytics(facts({ docs: small }), DEC, TODAY).dropAlert).toBe(false);
    expect(computeAnalytics(facts({ docs: [...base, month("2026-12-01", 200_000)] }), parsePeriod("2026-10-01", "2026-12-31")!, TODAY).dropAlert).toBe(false);
  });
});
