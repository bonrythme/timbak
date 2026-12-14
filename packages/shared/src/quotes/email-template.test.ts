import { describe, expect, it } from "vitest";
import { defaultQuoteEmail } from "./email-template.js";

describe("defaultQuoteEmail (T2.2 étape 2)", () => {
  it("modèle fixe : numéro, montant TTC à la française, date de validité, signature", () => {
    const m = defaultQuoteEmail({ number: "D-2026-0007", companyName: "Carrelage SARL", senderName: "Jean Martin", totalTtcCents: 125_400, validUntil: "2027-01-13" });
    expect(m.subject).toBe("Devis D-2026-0007 — Carrelage SARL");
    expect(m.text).toBe(
      "Bonjour,\n\nVeuillez trouver ci-joint notre devis n° D-2026-0007 d'un montant de 1 254,00 € TTC, valable jusqu'au 13/01/2027.\n\nCordialement,\nJean Martin — Carrelage SARL",
    );
  });
  it("sans date de validité ni nom du dirigeant : phrases adaptées, jamais « undefined »", () => {
    const m = defaultQuoteEmail({ number: "D-2026-0001", companyName: "Atelier", senderName: null, totalTtcCents: 0, validUntil: null });
    expect(m.text).toBe("Bonjour,\n\nVeuillez trouver ci-joint notre devis n° D-2026-0001 d'un montant de 0,00 € TTC.\n\nCordialement,\nAtelier");
  });
});
