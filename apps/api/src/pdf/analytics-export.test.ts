import { computeAnalytics, INSIGHTS_FORBIDDEN, parsePeriod, type AnalyticsFacts } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { analyticsCsv, analyticsPdf, type AnalyticsExport } from "./analytics-export.js";
import { pdfTexts } from "./pdf-text.test-helper.js";

const DEC = parsePeriod("2026-12-01", "2026-12-31")!;
const facts: AnalyticsFacts = {
  docs: [
    { id: "a", number: "F-2026-0001", kind: "FACTURE", creditedKind: null, issuedOn: "2026-12-05", totalHtCents: 100_000, totalVatCents: 20_000, totalTtcCents: 120_000, clientKey: "c1", clientName: "=Garage; Rivière", isBalance: false },
    { id: "b", number: "A-2026-0001", kind: "AVOIR", creditedKind: "FACTURE", issuedOn: "2026-12-08", totalHtCents: 10_000, totalVatCents: 2_000, totalTtcCents: 12_000, clientKey: "c1", clientName: "Garage Rivière", isBalance: false },
  ],
  lines: [
    { docId: "a", catalogItemId: "r", itemLabel: "Radiateur", itemUnit: "PIECE", label: "Radiateur", nature: "BIEN", unit: "PIECE", qtyMilli: 2_000, lineTotalCents: 60_000, purchasePriceHtCents: 12_345, costFrozen: true, currentPurchaseCents: 12_345 },
    { docId: "a", catalogItemId: null, itemLabel: null, itemUnit: null, label: "Pose", nature: "SERVICE", unit: "HEURE", qtyMilli: 1_000, lineTotalCents: 40_000, purchasePriceHtCents: null, costFrozen: true, currentPurchaseCents: null },
  ],
  movements: [],
  ledgerInvoices: new Map(),
  quotes: [],
  paid: [],
};
const exp = (f = facts): AnalyticsExport => ({
  company: { legalName: "PLOMBERIE DU LAGON", siret: "73282932000074" },
  figures: computeAnalytics(f, DEC, "2027-01-10"),
  docs: f.docs,
  chargesVat: true,
});
const forbidden = (t: string) => INSIGHTS_FORBIDDEN.filter((w) => new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, "iu").test(t.replace("ni un bilan comptable, ni un conseil fiscal", "")));

describe("export de l'analyse", () => {
  it("tableur : sections, pièces de la période, sans prix d'achat unitaire ni formule", () => {
    const csv = analyticsCsv(exp());
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain("Analyse d'activité;Décembre 2026");
    expect(csv).toContain("Ventes HT;900,00");
    expect(csv).toContain("F-2026-0001;05/12/2026;'=Garage Rivière;Facture;1000,00;200,00;1200,00");
    expect(csv).toContain("A-2026-0001;08/12/2026;Garage Rivière;Avoir;-100,00;-20,00;-120,00");
    expect(csv).toContain("Radiateur;Bien;600,00;353,10;");
    expect(csv).toContain("Lignes sans article du catalogue;Prestation;400,00;;prix d'achat non renseigné");
    expect(csv).not.toContain("123,45");
    expect(csv).toContain("Ce n'est ni un bilan comptable, ni un conseil fiscal.");
    expect(forbidden(csv)).toEqual([]);
  });

  it("PDF : valide, mêmes contenus", async () => {
    const pdf = await analyticsPdf(exp(), new Date("2027-01-10T08:00:00Z"));
    expect(Buffer.from(pdf).subarray(0, 4).toString()).toBe("%PDF");
    const text = pdfTexts(pdf).join(" ");
    expect(text).toContain("Analyse d'activité — Décembre 2026");
    expect(text).toContain("F-2026-0001");
    expect(text).toContain("prix d'achat non renseigné");
    expect(text).not.toContain("123,45");
    expect(forbidden(text)).toEqual([]);
  });

  it("période vide : fichiers valides", async () => {
    const empty = { ...facts, docs: [], lines: [] };
    expect(analyticsCsv(exp(empty))).toContain("Aucune pièce sur cette période.");
    expect(Buffer.from(await analyticsPdf(exp(empty), new Date())).subarray(0, 4).toString()).toBe("%PDF");
  });
});
