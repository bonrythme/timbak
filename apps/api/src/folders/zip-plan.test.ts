import { describe, expect, it } from "vitest";
import type { FolderDetail } from "@timbak/db";
import { folderZipPlan } from "./zip-plan.js";

/* T3.3 PR 2b, tâche 11 — choix des fichiers mis dans le ZIP et lignes du récapitulatif. */
type Piece = FolderDetail["pieces"][number];
type File = Piece["files"][number];
const at = (d: string) => new Date(`2026-12-${d}T10:00:00Z`);
const file = (seq: number, o: Partial<File> = {}): File => ({
  id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
  seq,
  source: "CLIENT",
  mime: "application/pdf",
  byteSize: 10,
  receivedAt: at("10"),
  supersededAt: null,
  purgedAt: null,
  aiStatus: "FAITE",
  aiVerdict: "OK",
  aiMotif: null,
  aiReruns: 0,
  ...o,
});
const piece = (label: string, status: Piece["status"], files: File[], acceptedThroughSeq: number | null = null): Piece => ({
  id: crypto.randomUUID(),
  position: 0,
  label,
  instructions: "",
  accept: "LES_DEUX",
  checks: ["LISIBLE"],
  status,
  redoReason: null,
  acceptedThroughSeq,
  files,
});

describe("contenu du ZIP d'un dossier", () => {
  it("pièce acceptée : seulement les fichiers couverts par l'acceptation ; sinon les fichiers reçus non mis de côté", () => {
    const plan = folderZipPlan([
      piece("Avis d'imposition", "ACCEPTEE", [file(1), file(2, { mime: "image/jpeg" }), file(3)], 2),
      piece("Photo", "RECUE", [file(4, { supersededAt: at("11") }), file(5, { mime: "image/png", receivedAt: at("12") })]),
      piece("Rien", "A_DEPOSER", []),
    ]);
    expect(plan.files.map((f) => [f.name, f.seq])).toEqual([
      ["01 - Avis d'imposition.pdf", 1],
      ["01 - Avis d'imposition (2).jpg", 2],
      ["02 - Photo.png", 5],
    ]);
    expect(plan.summary).toEqual([
      { label: "Avis d'imposition", status: "Acceptée", files: 2, lastReceivedAt: at("10"), verdict: "Semble bon", erased: false },
      { label: "Photo", status: "Reçue, à vérifier", files: 1, lastReceivedAt: at("12"), verdict: "Semble bon", erased: false },
      { label: "Rien", status: "À déposer", files: 0, lastReceivedAt: null, verdict: null, erased: false },
    ]);
  });

  it("pièce acceptée puis signée : seulement la version signée (l'original mis de côté n'est pas repris)", () => {
    const plan = folderZipPlan([piece("Contrat", "ACCEPTEE", [file(1, { supersededAt: at("11") }), file(2, { source: "SIGNATURE" })], 2)]);
    expect(plan.files.map((f) => f.seq)).toEqual([2]);
  });

  it("fichier effacé : absent du ZIP et signalé ; pièce retirée : ni dans le ZIP ni au récapitulatif", () => {
    const plan = folderZipPlan([
      piece("Facture", "RECUE", [file(1, { purgedAt: at("11") }), file(2)]),
      piece("Ancienne", "RETIREE", [file(3)]),
    ]);
    expect(plan.files.map((f) => f.seq)).toEqual([2]);
    expect(plan.summary).toEqual([expect.objectContaining({ label: "Facture", files: 1, erased: true })]);
  });

  it("noms piégés neutralisés et doublons départagés entre pièces", () => {
    const plan = folderZipPlan([piece("../../CON", "RECUE", [file(1)]), piece("a/b", "RECUE", [file(2)]), piece("a_b", "RECUE", [file(3)])]);
    expect(plan.files.map((f) => f.name)).toEqual(["01 - CON.pdf", "02 - a_b.pdf", "03 - a_b.pdf"]);
  });

  it("nom de l'archive : « Dossier - <titre>.zip », sûr", () => {
    expect(folderZipPlan([], "Aide / rénovation").zipName).toBe("Dossier - Aide _ rénovation.zip");
  });
});
