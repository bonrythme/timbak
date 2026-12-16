import { describe, expect, it } from "vitest";
import {
  anonymizeRefusal,
  archiveConfirm,
  CLIENTS_TEXT,
  noResultText,
  overviewLineText,
  pendingItems,
  searchGroupTitle,
  searchItemText,
  sectionTitle,
  sortClients,
  summaryText,
  defaultMonth,
  defaultYear,
  EXPORT_TEXT,
  exportFileName,
  monthChoices,
  yearChoices,
} from "./clients-text.js";

const line = (o: Partial<Parameters<typeof overviewLineText>[1]> = {}) => ({ id: "00000000-0000-4000-8000-000000000001", label: "X", state: "A_PAYER", kind: null, amountCents: null, date: null, archived: false, ...o });

describe("textes du classeur", () => {
  it("résumé d'un client dans « Mes clients »", () => {
    expect(summaryText(undefined)).toBe("Rien en cours");
    expect(summaryText({ clientId: "c", dueCount: 0, dueCents: 0, lastActivityAt: null })).toBe("Rien en cours");
    expect(summaryText({ clientId: "c", dueCount: 1, dueCents: 45000, lastActivityAt: null })).toBe("1 facture à payer · 450,00 €");
    expect(summaryText({ clientId: "c", dueCount: 2, dueCents: 123456, lastActivityAt: null })).toBe("2 factures à payer · 1 234,56 €");
  });

  it("tri : activité la plus récente d'abord, puis sans activité par nom (accents ignorés)", () => {
    const c = (id: string, name: string) => ({ id, name });
    const s = (clientId: string, lastActivityAt: string | null) => ({ clientId, dueCount: 0, dueCents: 0, lastActivityAt });
    const out = sortClients([c("1", "Émile"), c("2", "Alain"), c("3", "Zoé"), c("4", "Bruno")], [s("3", "2026-12-01T10:00:00Z"), s("4", "2026-12-10T10:00:00Z")]);
    expect(out.map((x) => x.name)).toEqual(["Bruno", "Zoé", "Alain", "Émile"]);
  });

  it("titres des sections, missions au métier", () => {
    expect(sectionTitle("QUOTES", 3, null)).toBe("Devis (3)");
    expect(sectionTitle("INVOICES", 1, null)).toBe("Factures (1)");
    expect(sectionTitle("FOLDERS", 2, null)).toBe("Dossiers administratifs (2)");
    expect(sectionTitle("MISSIONS", 2, "CHANTIER")).toBe("Chantiers (2)");
    expect(sectionTitle("MISSIONS", 1, "INTERVENTION")).toBe("Interventions (1)");
    expect(sectionTitle("DOCUMENTS", 4, null)).toBe("Documents signés (4)");
  });

  it("lignes de la fiche : numéro, état en mots, montant, date", () => {
    expect(overviewLineText("QUOTES", line({ label: "D-2026-0004", state: "ACCEPTE", amountCents: 120000, date: "2026-11-12" }), null)).toEqual({ title: "D-2026-0004", detail: "Accepté · 1 200,00 € · 12/11/2026", tone: "ok" });
    expect(overviewLineText("QUOTES", line({ label: null, state: "BROUILLON", amountCents: 0, date: "2026-11-12" }), null).title).toBe("Devis en préparation");
    expect(overviewLineText("INVOICES", line({ label: "F-2026-0012", state: "A_PAYER", kind: "FACTURE", amountCents: 45000, date: "2026-12-01" }), null)).toEqual({ title: "F-2026-0012", detail: "À payer · 450,00 € · 01/12/2026", tone: "pending" });
    expect(overviewLineText("INVOICES", line({ label: "F-2026-0013", state: "EN_RETARD", kind: "FACTURE", amountCents: 100, date: "2026-12-01" }), null).detail).toBe("En retard · 1,00 € · 01/12/2026");
    expect(overviewLineText("INVOICES", line({ label: "A-2026-0001", state: "PAYEE", kind: "AVOIR", amountCents: 3000, date: "2026-12-02" }), null).detail).toBe("Avoir · -30,00 € · 02/12/2026");
    expect(overviewLineText("INVOICES", line({ label: null, state: "BROUILLON", kind: "ACOMPTE", amountCents: 0, date: "2026-12-02" }), null).title).toBe("Facture en préparation");
    expect(overviewLineText("FOLDERS", line({ label: "Dossier de pose", state: "A_VERIFIER", date: "2026-12-02" }), null)).toEqual({ title: "Dossier de pose", detail: "À vérifier · 02/12/2026", tone: "pending" });
    expect(overviewLineText("FOLDERS", line({ label: "Ancien", state: "COMPLET", archived: true, date: "2026-12-02" }), null).detail).toBe("Rangé · 02/12/2026");
    expect(overviewLineText("MISSIONS", line({ label: "Pose radiateur", state: "TERMINEE", date: "2026-12-03" }), "INTERVENTION").detail).toBe("Terminée · 03/12/2026");
    expect(overviewLineText("MISSIONS", line({ label: "Pose", state: "A_FAIRE", date: null }), "CHANTIER").detail).toBe("À faire · Sans date");
    expect(overviewLineText("DOCUMENTS", line({ label: "Contrat", state: "SIGNE", date: "2026-12-02" }), null).detail).toBe("Signé · 02/12/2026");
  });

  it("ce qui reste en cours, listé avant d'archiver", () => {
    expect(pendingItems({ dueCount: 0, waitingQuotes: 0, openFolders: 0, openMissions: 0 }, null)).toEqual([]);
    expect(pendingItems({ dueCount: 1, waitingQuotes: 2, openFolders: 1, openMissions: 3 }, "CHANTIER")).toEqual(["1 facture à payer", "2 devis en attente", "1 dossier ouvert", "3 chantiers en cours"]);
    expect(pendingItems({ dueCount: 2, waitingQuotes: 1, openFolders: 2, openMissions: 1 }, "INTERVENTION")).toEqual(["2 factures à payer", "1 devis en attente", "2 dossiers ouverts", "1 intervention en cours"]);
    expect(archiveConfirm("Mme Payet", [])).toBe("Mme Payet ne vous sera plus proposé pour les nouveaux devis, factures, dossiers et missions. Tout ce qui existe est gardé, et vous pourrez ressortir ce client à tout moment.");
    expect(archiveConfirm("Mme Payet", [], "CHANTIER")).toContain("dossiers et chantiers.");
    expect(archiveConfirm("Mme Payet", ["1 facture à payer", "1 dossier ouvert"])).toContain("Il reste : 1 facture à payer, 1 dossier ouvert. Les relances et les dossiers continuent.");
  });

  it("recherche : groupes, lignes, rien trouvé", () => {
    expect(searchGroupTitle("CLIENTS", null)).toBe("Clients");
    expect(searchGroupTitle("RECEIVED", null)).toBe("Factures reçues");
    expect(searchGroupTitle("MISSIONS", "COMMANDE")).toBe("Commandes");
    const it0 = { id: "00000000-0000-4000-8000-000000000001", label: "F-2026-0012", detail: "Mme Payet", state: "FACTURE", amountCents: 45000, currency: null, clientId: null, archived: false };
    expect(searchItemText("INVOICES", it0)).toEqual({ title: "F-2026-0012", detail: "Mme Payet · 450,00 €" });
    expect(searchItemText("INVOICES", { ...it0, label: "A-2026-0001", state: "AVOIR", amountCents: 3000 })).toEqual({ title: "A-2026-0001", detail: "Avoir · Mme Payet · -30,00 €" });
    expect(searchItemText("RECEIVED", { ...it0, label: "Acme Ltd", detail: "FA/1", state: "A_REGARDER", currency: "USD", amountCents: 12000 })).toEqual({ title: "Acme Ltd", detail: "FA/1 · 120,00 USD" });
    expect(searchItemText("CLIENTS", { ...it0, label: "Mme Payet", detail: "Lyon", amountCents: null, archived: true })).toEqual({ title: "Mme Payet", detail: "Lyon · archivé" });
    expect(searchItemText("FOLDERS", { ...it0, label: "Dossier", detail: null, amountCents: null })).toEqual({ title: "Dossier", detail: null });
    expect(noResultText("xyz ")).toBe("Rien trouvé pour « xyz ».");
    expect(CLIENTS_TEXT.searchPlaceholder).toBe("Client, numéro ou montant");
  });
});

describe("pour mon comptable", () => {
  it("mois proposés : les 13 derniers, le mois dernier par défaut", () => {
    const m = monthChoices("2026-12-15");
    expect(m).toHaveLength(13);
    expect(m[0]).toEqual({ value: "2026-12", label: "Décembre 2026" });
    expect(m[12]).toEqual({ value: "2025-12", label: "Décembre 2025" });
    expect(defaultMonth("2026-12-15")).toBe("2026-11");
    expect(defaultMonth("2027-01-03")).toBe("2026-12");
    expect(yearChoices("2027-01-03")).toEqual([2027, 2026, 2025]);
    expect(defaultYear("2027-01-03")).toBe(2026);
  });
  it("messages et nom du fichier", () => {
    expect(EXPORT_TEXT.tooBig).toBe("Trop gros pour un seul fichier : exportez mois par mois, ou sans les dossiers administratifs.");
    expect(EXPORT_TEXT.busy).toBe("Un export est déjà en cours.");
    expect(EXPORT_TEXT.download).toBe("Télécharger");
    expect(Object.values(EXPORT_TEXT).join(" ")).not.toMatch(/zip/i);
    expect(exportFileName("Plomberie / du Lagon", { month: "2026-12" })).toBe("Timbak - Plomberie _ du Lagon - 2026-12.zip");
    expect(exportFileName("", { year: 2026 })).toBe("Timbak - Mon entreprise - 2026.zip");
  });
});

describe("refus de l'anonymisation (ADR-048)", () => {
  it("dit quoi faire, avec le mot du métier", () => {
    expect(anonymizeRefusal("FACTURE_EN_COURS", null)).toBe("Réglez ou annulez d'abord ses factures en cours.");
    expect(anonymizeRefusal("MISSION_EN_COURS", "CHANTIER")).toBe("Terminez ou annulez d'abord ses chantiers en cours.");
    expect(anonymizeRefusal("ACTION_EN_COURS", null)).toMatch(/Réessayez/);
    expect(anonymizeRefusal("AUTRE", null)).toBeNull();
  });
});
