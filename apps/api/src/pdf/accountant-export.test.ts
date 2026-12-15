import { describe, expect, it } from "vitest";
import { accountantReadmePdf, purchasesCsv, salesCsv, type ReadmeInput } from "./accountant-export.js";
import { pdfTexts } from "./pdf-text.test-helper.js";

/* Classeur (ADR-043) — fichiers produits pour le ZIP du comptable : même format de tableur que les exports existants. */
const company = { legalName: "PLOMBERIE DU LAGON", siret: "99900000100019" };
const period = { kind: "MOIS" as const, month: "2026-12" };

describe("tableurs du comptable", () => {
  it("Ventes.csv : « ; », montants en euros à la virgule, avoir en négatif, aucune formule possible", () => {
    const csv = salesCsv({ company, period }, [
      { number: "F-2026-0012", kind: "FACTURE", issuedOn: "2026-12-03", clientName: "=HYPERLINK(\"x\")", htCents: 9000, vatCents: 1800, ttcCents: 10800, hasFile: true },
      { number: "A-2026-0001", kind: "AVOIR", issuedOn: "2026-12-04", clientName: "+33 Dupont; Fils", htCents: 1000, vatCents: 200, ttcCents: 1200, hasFile: false },
    ]);
    expect(csv.startsWith("﻿Ventes;Décembre 2026\r\n")).toBe(true);
    expect(csv).toContain("Numéro;Type;Date;Client;HT;TVA;TTC;Fichier joint\r\n");
    expect(csv).toContain(`F-2026-0012;Facture;03/12/2026;'=HYPERLINK(""x"");90,00;18,00;108,00;Oui`.replace(`'=HYPERLINK(""x"")`, `"'=HYPERLINK(""x"")"`));
    expect(csv).toContain("A-2026-0001;Avoir;04/12/2026;'+33 Dupont Fils;-10,00;-2,00;-12,00;Non");
  });

  it("Achats.csv : montant hors euro jamais présenté en euros (ADR-032), pièce sans fichier dite", () => {
    const csv = purchasesCsv({ company, period }, [
      { date: "2026-12-03", dateIsReception: false, supplier: "@Point P", number: "FA123", isCreditNote: false, currency: "EUR", htCents: 10000, vatCents: 2000, ttcCents: 12000, hasFile: true },
      { date: "2026-12-05", dateIsReception: true, supplier: "Acme Ltd", number: null, isCreditNote: true, currency: "USD", htCents: 5000, vatCents: 0, ttcCents: 5000, hasFile: false },
    ]);
    expect(csv).toContain("Date;Date de réception utilisée;Fournisseur;Numéro;Type;HT;TVA;TTC;Autre monnaie;Fichier joint\r\n");
    expect(csv).toContain("03/12/2026;Non;'@Point P;FA123;Facture;100,00;20,00;120,00;;Oui");
    expect(csv).toContain("05/12/2026;Oui;Acme Ltd;;Avoir;;;;-50,00 USD;Non");
  });
});

describe("lisez-moi", () => {
  it("entreprise, période, contenu, points à vérifier ; ni brouillons ni devis", async () => {
    const input: ReadmeInput = {
      company,
      period,
      at: new Date("2026-12-15T10:00:00Z"),
      territory: "REUNION",
      counts: { sales: 2, salesWithFile: 2, purchases: 3, purchasesWithFile: 2, folders: null },
      reports: ["Livre des recettes 2026"],
      issues: ["Facture F-2026-0007 : le fichier gardé ne correspond plus à son empreinte, il n'est pas joint.", "Facture reçue de Acme Ltd du 05/12/2026 : pas encore de fichier."],
    };
    const text = pdfTexts(await accountantReadmePdf(input)).join(" ");
    for (const s of ["PLOMBERIE DU LAGON", "SIRET 999 000 001 00019", "Décembre 2026", "2 pièces", "3 factures reçues", "Points à vérifier", "F-2026-0007", "Acme Ltd", "Livre des recettes 2026", "Dossiers administratifs : non joints", "brouillons"]) expect(text).toContain(s);
  });
});
