import { describe, expect, it } from "vitest";
import type { PendingActionDto } from "@timbak/shared";
import { actionLabel } from "./ActionsListe.js";

describe("libellé d'une relance dans « À valider »", () => {
  it("rang, facture, client et reste à payer", () => {
    const a = {
      id: "00000000-0000-4000-8000-000000000001",
      kind: "INVOICE_REMINDER",
      status: "PENDING_APPROVAL",
      payload: { invoiceId: "00000000-0000-4000-8000-000000000002", invoiceNumber: "F-2027-0012", step: 1, pdfSha256: "a".repeat(64), balanceCents: 48_000, dueOn: "2027-01-10", to: "garage@exemple.fr", toName: "Garage Rivière", subject: "Relance", text: "Bonjour" },
    } as unknown as PendingActionDto;
    expect(actionLabel(a)).toBe("Relance 1/3 · Facture F-2027-0012 à Garage Rivière — 480,00 € restant");
  });
});
