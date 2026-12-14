import { describe, expect, it } from "vitest";
import type { LedgerDtoOut } from "@timbak/shared";
import { ledgerCsv, ledgerPdf } from "./micro-export.js";
import { pdfTexts } from "./pdf/pdf-text.test-helper.js";

const row = (over: Partial<LedgerDtoOut["rows"][number]>): LedgerDtoOut["rows"][number] => ({
  id: crypto.randomUUID(),
  source: "PAIEMENT",
  date: "2026-01-10",
  amountCents: 10_000,
  method: "VIREMENT",
  invoiceId: crypto.randomUUID(),
  nature: null,
  clientLabel: "M. Hoarau",
  reference: "F-2026-0001",
  baseCents: 10_000,
  byNature: { BIEN: 0, SERVICE: 10_000 },
  invoiceNumber: "F-2026-0001",
  cancelsId: null,
  cancellable: false,
  ...over,
});
const dto: LedgerDtoOut = {
  year: 2026,
  rows: [
    row({}),
    row({ source: "RECETTE", date: "2026-02-03", amountCents: 2_550, baseCents: 2_550, method: "ESPECES", invoiceId: null, invoiceNumber: null, reference: null, clientLabel: "=SOMME(A1)" }),
    row({ date: "2026-05-04", amountCents: -10_000, baseCents: -10_000, cancelsId: crypto.randomUUID() }),
  ],
  months: [],
  quarters: [
    { key: "2026-T1", amountCents: 12_550, baseCents: 12_550 },
    { key: "2026-T2", amountCents: -10_000, baseCents: -10_000 },
    { key: "2026-T3", amountCents: 0, baseCents: 0 },
    { key: "2026-T4", amountCents: 0, baseCents: 0 },
  ],
  total: { key: "2026", amountCents: 2_550, baseCents: 2_550 },
};
const company = { legalName: "PLOMBERIE DU LAGON", siret: "73282932000074" };

describe("export tableur du livre", () => {
  it("en-têtes, lignes négatives, totaux par trimestre et de l'année, formules neutralisées", () => {
    const csv = ledgerCsv(dto, company);
    expect(csv.startsWith("﻿")).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines[0]).toBe("Date;Client;Pièce;Mode de règlement;Montant encaissé (€);Montant retenu (€)");
    expect(lines[1]).toBe("10/01/2026;M. Hoarau;F-2026-0001;Virement;100,00;100,00");
    expect(lines[2]).toBe("03/02/2026;'=SOMME(A1);Recette sans facture;Espèces;25,50;25,50");
    expect(lines[3]).toBe("04/05/2026;M. Hoarau;F-2026-0001 (annulation);Virement;-100,00;-100,00");
    expect(csv).toContain("Total 1er trimestre;;;;125,50;125,50");
    expect(csv).toContain("Total 2e trimestre;;;;-100,00;-100,00");
    expect(csv).toContain("Total 2026;;;;25,50;25,50");
  });
});

describe("export PDF du livre", () => {
  it("titre, entreprise, lignes et totaux", async () => {
    const pdf = await ledgerPdf(dto, company, new Date("2026-12-14T10:00:00Z"));
    expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
    const t = pdfTexts(pdf).join("\n");
    expect(t).toContain("Livre des recettes 2026");
    expect(t).toContain("PLOMBERIE DU LAGON");
    expect(t).toContain("SIRET 732 829 320 00074");
    expect(t).toContain("Recette sans facture");
    expect(t).toMatch(/-100,00/);
    expect(t).toContain("Total 1er trimestre");
    expect(t).toContain("Total 2026");
  });
});
