import { describe, expect, it } from "vitest";
import type { PendingActionDto } from "@timbak/shared";
import { actionLabel, shownText } from "./ActionsListe.js";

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

describe("lien de dépôt dans « À valider » (ADR-042)", () => {
  const a = (linkUrl: string | null) =>
    ({
      id: "00000000-0000-4000-8000-000000000001",
      kind: "DEPOT_EMAIL",
      status: "PENDING_APPROVAL",
      linkUrl,
      payload: { folderId: "00000000-0000-4000-8000-000000000002", linkId: "00000000-0000-4000-8000-000000000003", variant: "LIEN", pieceIds: ["00000000-0000-4000-8000-000000000004"], to: "payet@exemple.fr", toName: "Mme Payet", subject: "Pièces à déposer — Aide rénovation", text: "Pour les déposer : [lien du dossier]" },
    }) as unknown as PendingActionDto;
  it("libellé : lien du dossier et client ; relance indiquée", () => {
    expect(actionLabel(a("https://x/depot#t"))).toBe("Lien de dépôt à Mme Payet — Pièces à déposer — Aide rénovation");
    const r = a(null);
    (r.payload as { variant: string }).variant = "RELANCE";
    expect(actionLabel(r)).toBe("Rappel des pièces à Mme Payet — Pièces à déposer — Aide rénovation");
  });
  it("texte montré : le repère devient l'adresse réelle ; lien plus valable → texte inchangé", () => {
    expect(shownText(a("https://x/depot#t"))).toBe("Pour les déposer : https://x/depot#t");
    expect(shownText(a(null))).toBe("Pour les déposer : [lien du dossier]");
  });
});
