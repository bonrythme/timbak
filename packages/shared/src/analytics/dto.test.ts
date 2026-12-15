import { describe, expect, it } from "vitest";
import { computeAnalytics } from "./compute.js";
import { activityFiguresDtoSchema, analyticsPeriodQuerySchema } from "./dto.js";
import { parsePeriod } from "./period.js";

describe("réponse de l'analyse", () => {
  it("le calcul respecte le schéma de sortie, sans prix d'achat unitaire", () => {
    const f = computeAnalytics(
      {
        docs: [{ id: "a", number: "F-1", kind: "FACTURE", creditedKind: null, issuedOn: "2026-12-05", totalHtCents: 10_000, totalVatCents: 0, totalTtcCents: 10_000, clientKey: "c", clientName: "X", isBalance: false }],
        lines: [{ docId: "a", catalogItemId: "r", itemLabel: "R", itemUnit: "PIECE", label: "R", nature: "BIEN", unit: "PIECE", qtyMilli: 1_000, lineTotalCents: 10_000, purchasePriceHtCents: 4_321, costFrozen: true, currentPurchaseCents: 4_321 }],
        movements: [],
        ledgerInvoices: new Map(),
        quotes: [],
        paid: [],
      },
      parsePeriod("2026-12-01", "2026-12-31")!,
      "2027-01-02",
    );
    const dto = activityFiguresDtoSchema.parse(f);
    expect(JSON.stringify(dto)).not.toContain("4321");
    expect(analyticsPeriodQuerySchema.safeParse({ from: "2026-12-01", to: "x" }).success).toBe(false);
  });
});
