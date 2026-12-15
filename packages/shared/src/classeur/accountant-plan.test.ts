import { describe, expect, it } from "vitest";
import { accountantZipPlan, exportPeriodRange, parseExportPeriod, reportKeys, zipSize } from "./accountant-plan.js";

describe("période d'export", () => {
  it("mois et année", () => {
    expect(parseExportPeriod({ month: "2026-02" })).toEqual({ kind: "MOIS", month: "2026-02" });
    expect(parseExportPeriod({ year: "2026" })).toEqual({ kind: "ANNEE", year: 2026 });
    expect(parseExportPeriod({ month: "2026-13" })).toBeNull();
    expect(parseExportPeriod({ month: "2026-02", year: "2026" })).toBeNull();
    expect(parseExportPeriod({})).toBeNull();
    expect(exportPeriodRange({ kind: "MOIS", month: "2026-02" })).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(exportPeriodRange({ kind: "ANNEE", year: 2024 })).toEqual({ start: "2024-01-01", end: "2024-12-31" });
  });
  it("analyses : le mois, ou les 4 trimestres de l'année", () => {
    expect(reportKeys({ kind: "MOIS", month: "2026-12" })).toEqual([{ key: "2026-12", from: "2026-12-01", to: "2026-12-31" }]);
    expect(reportKeys({ kind: "ANNEE", year: 2026 }).map((k) => k.key)).toEqual(["2026-T1", "2026-T2", "2026-T3", "2026-T4"]);
    expect(reportKeys({ kind: "ANNEE", year: 2026 })[1]).toEqual({ key: "2026-T2", from: "2026-04-01", to: "2026-06-30" });
  });
});

describe("plan du ZIP pour le comptable", () => {
  const facts = {
    sales: [
      { id: "s1", number: "F-2026-0012", size: 100, einvoice: { id: "e1", size: 50, ext: "xml" as const } },
      { id: "s2", number: "A-2026-0001", size: 80, einvoice: null },
    ],
    purchases: [
      { id: "p1", date: "2026-12-03", supplier: "Point P", supplierNumber: "FA/123", file: { id: "f1", size: 70, ext: "pdf" as const }, readable: null },
      { id: "p2", date: "2026-12-03", supplier: "Point P", supplierNumber: "FA/123", file: { id: "f2", size: 60, ext: "xml" as const }, readable: { id: "f2", size: 40 } },
    ],
    reports: [
      { kind: "VENTES_CSV" as const, key: "", size: 10 },
      { kind: "ACHATS_CSV" as const, key: "", size: 10 },
      { kind: "FRAIS_CSV" as const, key: "2026-T1", size: 5 },
      { kind: "ANALYSE_PDF" as const, key: "2026-T1", size: 20 },
      { kind: "LIVRE_PDF" as const, key: "2026", size: 20 },
    ],
    folders: [{ id: "d1", title: "Pose / radiateur", clientName: "Mme Payet", files: [{ id: "ff1", label: "RIB", ext: "pdf" as const, size: 30 }, { id: "ff2", label: "RIB", ext: "pdf" as const, size: 30 }] }],
  };

  it("ordre et noms : lisez-moi d'abord, ventes, achats, documents, dossiers", () => {
    const plan = accountantZipPlan(facts, { withFolders: true });
    expect(plan.map((e) => e.path)).toEqual([
      "Lisez-moi.pdf",
      "Ventes/F-2026-0012.pdf",
      "Ventes/F-2026-0012 - fichier de la plateforme.xml",
      "Ventes/A-2026-0001.pdf",
      "Ventes/Ventes.csv",
      "Achats/2026-12-03 - Point P - FA_123.pdf",
      "Achats/2026-12-03 - Point P - FA_123.xml",
      "Achats/2026-12-03 - Point P - FA_123 - lisible.pdf",
      "Achats/Achats.csv",
      "Achats/Frais 2026-T1.csv",
      "Analyse d'activité 2026-T1.pdf",
      "Livre des recettes 2026.pdf",
      "Dossiers/Pose _ radiateur - Mme Payet/RIB.pdf",
      "Dossiers/Pose _ radiateur - Mme Payet/RIB (2).pdf",
    ]);
    expect(plan[2]!.source).toEqual({ kind: "EINVOICE_FILE", id: "e1" });
    expect(plan[7]!.source).toEqual({ kind: "RECEIVED_READABLE", id: "f2" });
  });
  it("dossiers seulement si demandé", () => {
    expect(accountantZipPlan(facts, { withFolders: false }).some((e) => e.path.startsWith("Dossiers/"))).toBe(false);
  });
  it("taille totale : octets des fichiers + en-têtes du ZIP", () => {
    const plan = accountantZipPlan({ sales: [], purchases: [], reports: [], folders: [] }, { withFolders: false });
    expect(plan.map((e) => e.path)).toEqual(["Lisez-moi.pdf"]);
    const name = Buffer.byteLength("Lisez-moi.pdf");
    expect(zipSize([{ path: "Lisez-moi.pdf", size: 500 }])).toBe(500 + 30 + 46 + 2 * name + 22);
  });
});
