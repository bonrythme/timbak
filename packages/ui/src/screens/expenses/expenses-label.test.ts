import { describe, expect, it } from "vitest";
import { FORBIDDEN_WORDS } from "../einvoice/outgoing-label.js";
import * as L from "./expenses-label.js";

const row = (o: Partial<Parameters<typeof L.sourceLabel>[0]> = {}) => ({ source: "BANQUE" as const, supplier: null, label: "CB TOTAL ST PIERRE", number: null, ...o });

describe("libellés de « Mes frais »", () => {
  it("états vides et onglets", () => {
    expect(L.ALL_CLASSIFIED).toBe("Tout est classé.");
    expect(L.EMPTY).toBe("Aucun frais sur cette période.");
    expect(L.VAT_UNKNOWN).toBe("TVA à préciser");
    expect(L.toClassifyTab({ count: 4, cents: 61_240 })).toBe("À classer (4 · 612,40 €)");
    expect(L.toClassifyTab({ count: 0, cents: 0 })).toBe("À classer");
    expect(L.classifiedTab(23)).toBe("Classés (23)");
    expect(L.safeButton(2)).toBe("Valider les 2 propositions sûres");
    expect(L.safeButton(1)).toBe("Valider la proposition sûre");
  });

  it("origine d'un frais, proposition, lien et paiement", () => {
    expect(L.sourceLabel(row())).toBe("Sortie bancaire · CB TOTAL ST PIERRE");
    expect(L.sourceLabel(row({ source: "RECUE", supplier: "Point P", label: "Facture n° 88213", number: "88213" }))).toBe("Facture reçue · Point P n° 88213");
    expect(L.sourceLabel(row({ source: "RECUE", supplier: "Point P", label: "Facture reçue", number: null }))).toBe("Facture reçue · Point P");
    expect(L.sourceLabel(row({ source: "SAISIE", supplier: "Station Total", label: "Gasoil" }))).toBe("Ajouté à la main · Station Total · Gasoil");
    expect(L.sourceLabel(row({ source: "SAISIE", supplier: "Station Total", label: "Station Total" }))).toBe("Ajouté à la main · Station Total");
    expect(L.suggestionNote("FOURNISSEUR")).toBe("proposé : même fournisseur");
    expect(L.suggestionNote("MOTS")).toBe("proposé : d'après le libellé");
    expect(L.proposalLabel({ on: "2026-12-05", label: "PRLV POINT P", amountCents: -24_000 })).toBe("Ressemble à la sortie du 05/12/2026 « PRLV POINT P » 240,00 €");
    expect(L.underDocLabel({ source: "SAISIE", supplier: "Quincaillerie", label: "Quincaillerie", number: null, on: "2026-12-03" })).toBe("Ressemble à : Ajouté à la main · Quincaillerie du 03/12/2026. Sinon, classez-la ci-dessous.");
    expect(L.paidButton("2026-12-05")).toBe("Signaler qu'elle est payée le 05/12/2026");
  });

  it("TVA : libellés du choix, jamais de taux deviné", () => {
    expect(L.vatLabel({ mode: "TAUX", rateBp: 2000, cents: null })).toBe("TVA 20 %");
    expect(L.vatLabel({ mode: "TAUX", rateBp: 850, cents: null })).toBe("TVA 8,50 %");
    expect(L.vatLabel({ mode: "MONTANT", rateBp: null, cents: 1_040 })).toBe("TVA du ticket : 10,40 €");
    expect(L.vatLabel({ mode: "SANS_TVA", rateBp: null, cents: null })).toBe("Pas de TVA");
    expect(L.vatLabel({ mode: "NON_RECUPERABLE", rateBp: null, cents: null })).toBe("TVA non récupérable");
    expect(L.vatLabel({ mode: "INCONNUE", rateBp: null, cents: null })).toBe("TVA à préciser");
    expect(L.vatLabel({ mode: "FACTURE", rateBp: null, cents: null })).toBe("TVA de la facture");
    expect(L.vatLabel(null)).toBe("");
  });

  it("aucun mot interdit", () => {
    const all = [L.ALL_CLASSIFIED, L.EMPTY, L.VAT_UNKNOWN, L.ADD, L.SAME_PAYMENT, L.UNLINK, L.NOT_EXPENSE_HELP, L.toClassifyTab({ count: 4, cents: 61_240 })].join(" ");
    for (const w of FORBIDDEN_WORDS) expect(all.toLowerCase()).not.toContain(w.toLowerCase());
  });
});
