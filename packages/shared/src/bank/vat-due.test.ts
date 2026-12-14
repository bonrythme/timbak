import { describe, expect, it } from "vitest";
import { vatDue, type VatDocument, type VatPayment } from "./vat-due.js";

// Facture de biens : 1 000 HT + 200 TVA. Facture de prestations : 500 HT + 100 TVA. Mixte : 300 biens + 700 services, TVA 200.
const docs: VatDocument[] = [
  { id: "b", kind: "FACTURE", issuedOn: "2026-03-05", totalTtcCents: 120_000, vatCents: 20_000, natureWeights: { BIEN: 100_000, SERVICE: 0 } },
  { id: "s", kind: "FACTURE", issuedOn: "2026-03-06", totalTtcCents: 60_000, vatCents: 10_000, natureWeights: { BIEN: 0, SERVICE: 50_000 } },
  { id: "m", kind: "FACTURE", issuedOn: "2026-02-20", totalTtcCents: 120_000, vatCents: 20_000, natureWeights: { BIEN: 30_000, SERVICE: 70_000 } },
];
const pay = (invoiceId: string, date: string, amountCents: number): VatPayment => ({ invoiceId, date, amountCents });

describe("TVA à reverser (au plus) : TVA des ventes, celle des achats ignorée", () => {
  it("biens : TVA de la facture à sa date, payée ou non", () => {
    expect(vatDue([docs[0]!], [], { vatOnDebits: false }, null, "2026-03-31")).toBe(20_000);
    expect(vatDue([docs[0]!], [], { vatOnDebits: false }, null, "2026-03-04")).toBe(0);
  });

  it("prestations encaissées en 2 fois : la TVA suit les paiements, et le total tombe juste", () => {
    const p = [pay("s", "2026-03-10", 20_001), pay("s", "2026-04-02", 39_999)];
    expect(vatDue([docs[1]!], p, { vatOnDebits: false }, null, "2026-03-31")).toBe(3_334);
    expect(vatDue([docs[1]!], p, { vatOnDebits: false }, "2026-03-31", "2026-04-30")).toBe(6_666);
    expect(vatDue([docs[1]!], p, { vatOnDebits: false }, null, "2026-04-30")).toBe(10_000);
  });

  it("option « TVA sur les débits » : les prestations comptent à la facture, comme les biens", () => {
    expect(vatDue([docs[1]!], [], { vatOnDebits: true }, null, "2026-03-31")).toBe(10_000);
  });

  it("facture mixte : part des biens à la facture, part des prestations à l'encaissement", () => {
    expect(vatDue([docs[2]!], [], { vatOnDebits: false }, null, "2026-03-31")).toBe(6_000);
    expect(vatDue([docs[2]!], [pay("m", "2026-03-01", 120_000)], { vatOnDebits: false }, null, "2026-03-31")).toBe(20_000);
  });

  it("avoir sur des biens : sa TVA est retirée à sa date ; jamais en dessous de zéro", () => {
    const avoir: VatDocument = { id: "a", kind: "AVOIR", issuedOn: "2026-03-20", totalTtcCents: 30_000, vatCents: 5_000, natureWeights: { BIEN: 25_000, SERVICE: 0 } };
    expect(vatDue([docs[0]!, avoir], [], { vatOnDebits: false }, null, "2026-03-31")).toBe(15_000);
    expect(vatDue([docs[0]!, avoir], [], { vatOnDebits: false }, "2026-03-10", "2026-03-31")).toBe(0);
  });

  it("période : après la date « TVA payée jusqu'au », jusqu'à la date du solde incluse (un paiement plus tard n'est pas compté)", () => {
    const p = [pay("s", "2026-03-31", 30_000), pay("s", "2026-04-01", 30_000)];
    expect(vatDue([docs[1]!], p, { vatOnDebits: false }, "2026-02-28", "2026-03-31")).toBe(5_000);
    expect(vatDue([docs[0]!], [], { vatOnDebits: false }, "2026-03-05", "2026-03-31")).toBe(0);
  });

  it("paiement annulé (montant négatif) : sa TVA est retirée", () => {
    const p = [pay("s", "2026-03-10", 60_000), pay("s", "2026-03-12", -60_000)];
    expect(vatDue([docs[1]!], p, { vatOnDebits: false }, null, "2026-03-31")).toBe(0);
  });
});
