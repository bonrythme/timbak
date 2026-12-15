import { describe, expect, it } from "vitest";
import { clientTotals } from "./client-totals.js";

const base = { creditedTtcCents: 0, paidCents: 0, dueOn: "2026-12-31" };
describe("totaux de la fiche client", () => {
  it("facturé cette année : avoirs déduits, acompte et solde comptés une fois, autre année ignorée", () => {
    const t = clientTotals(
      [
        { ...base, kind: "ACOMPTE", issuedOn: "2026-03-01", totalTtcCents: 30000, paidCents: 30000 },
        { ...base, kind: "FACTURE", issuedOn: "2026-04-01", totalTtcCents: 70000 },
        { ...base, kind: "AVOIR", issuedOn: "2026-05-01", totalTtcCents: 10000 },
        { ...base, kind: "FACTURE", issuedOn: "2025-12-31", totalTtcCents: 99900, paidCents: 99900 },
      ],
      { year: 2026, today: "2026-12-15" },
    );
    expect(t.invoicedCents).toBe(90000);
  });
  it("reste à payer : factures à payer ou en retard, avoirs et paiements déduits ; rien à rembourser compté", () => {
    const t = clientTotals(
      [
        { ...base, kind: "FACTURE", issuedOn: "2026-04-01", totalTtcCents: 70000, creditedTtcCents: 10000, paidCents: 20000, dueOn: "2026-05-01" },
        { ...base, kind: "FACTURE", issuedOn: "2025-04-01", totalTtcCents: 5000 },
        { ...base, kind: "FACTURE", issuedOn: "2026-06-01", totalTtcCents: 5000, paidCents: 6000 },
        { ...base, kind: "FACTURE", issuedOn: "2026-06-01", totalTtcCents: 5000, creditedTtcCents: 5000 },
      ],
      { year: 2026, today: "2026-12-15" },
    );
    expect(t).toEqual({ invoicedCents: 80000, dueCents: 45000, dueCount: 2 });
  });
});
