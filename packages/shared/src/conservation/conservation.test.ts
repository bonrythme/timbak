import { describe, expect, it } from "vitest";
import {
  anonymizedClientName,
  anonymizedDocumentTitle,
  anonymizedFolderTitle,
  anonymizedMissionTitle,
  newNoticeDue,
  noticeEmail,
  noticeTitle,
  noticeWindowOpen,
  purgeAllowed,
  retentionDueOn,
  type ConservationLine,
} from "./index.js";

const ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const line = (l: Partial<ConservationLine>): ConservationLine => ({ kind: "PHOTOS", id: ID, count: 12, dueOn: "2027-01-15", label: "Payet", ...l });

describe("retentionDueOn", () => {
  it("photos et vocaux : 3 ans après la clôture ; 29 février → 28 février", () => {
    expect(retentionDueOn("PHOTOS", { closedOn: "2024-02-29" })).toBe("2027-02-28");
    expect(retentionDueOn("VOCAUX", { closedOn: "2023-12-16" })).toBe("2026-12-16");
    expect(retentionDueOn("PHOTOS", {})).toBeNull();
  });
  it("document : 5 ans après la dernière signature, sinon après l'import", () => {
    expect(retentionDueOn("DOCUMENT", { lastSignedOn: "2026-12-16", importedOn: "2020-01-01" })).toBe("2031-12-16");
    expect(retentionDueOn("DOCUMENT", { importedOn: "2026-01-02" })).toBe("2031-01-02");
  });
  it("dossier : 3 ans après le plus tardif (clôture, rangement, dernier fichier reçu) ; ni clos ni rangé → jamais", () => {
    expect(retentionDueOn("DOSSIER", {})).toBeNull();
    expect(retentionDueOn("DOSSIER", { lastReceivedOn: "2026-01-01" })).toBeNull();
    expect(retentionDueOn("DOSSIER", { closedOn: "2022-05-01", lastReceivedOn: "2026-12-15" })).toBe("2029-12-15");
    expect(retentionDueOn("DOSSIER", { archivedOn: "2023-03-10", lastReceivedOn: "2023-01-01" })).toBe("2026-03-10");
  });
});

describe("fenêtre et effacement", () => {
  it("fenêtre de 30 jours", () => {
    expect(noticeWindowOpen("2027-01-15", "2026-12-16")).toBe(true);
    expect(noticeWindowOpen("2027-01-16", "2026-12-16")).toBe(false);
  });
  it("un avis au plus par semaine", () => {
    expect(newNoticeDue(null, "2026-12-16")).toBe(true);
    expect(newNoticeDue("2026-12-10", "2026-12-16")).toBe(false);
    expect(newNoticeDue("2026-12-09", "2026-12-16")).toBe(true);
  });
  it("effacement seulement 30 jours après un email parti, et à la date prévue", () => {
    expect(purgeAllowed({ emailStatus: "ECHEC", emailedOn: null, purgeOn: "2026-01-01" }, "2027-01-01")).toBe(false);
    expect(purgeAllowed({ emailStatus: "ABANDON", emailedOn: null, purgeOn: "2026-01-01" }, "2027-01-01")).toBe(false);
    const sent = { emailStatus: "ENVOYE" as const, emailedOn: "2026-12-16", purgeOn: "2027-01-15" };
    expect(purgeAllowed(sent, "2027-01-14")).toBe(false);
    expect(purgeAllowed(sent, "2027-01-15")).toBe(true);
    expect(purgeAllowed({ ...sent, emailedOn: "2026-12-20" }, "2027-01-15")).toBe(false);
    expect(purgeAllowed({ ...sent, emailedOn: "2026-12-20" }, "2027-01-19")).toBe(true);
  });
});

describe("textes", () => {
  it("un seul élément, selon sa sorte", () => {
    expect(noticeTitle([line({})], "2027-01-15", "CHANTIER")).toBe("12 photos du chantier « Payet » seront effacées le 15 janvier.");
    expect(noticeTitle([line({ count: 1 })], "2027-01-15", "COMMANDE")).toBe("1 photo de la commande « Payet » sera effacée le 15 janvier.");
    expect(noticeTitle([line({ kind: "VOCAUX", count: 2 })], "2027-01-15", "INTERVENTION")).toBe("2 vocaux de l'intervention « Payet » seront effacés le 15 janvier.");
    expect(noticeTitle([line({ kind: "VOCAUX", count: 1 })], "2027-01-15", null)).toBe("1 vocal de la mission « Payet » sera effacé le 15 janvier.");
    expect(noticeTitle([line({ kind: "DOSSIER", label: "Aide rénovation" })], "2027-01-15", "CHANTIER")).toBe("Les fichiers du dossier « Aide rénovation » seront effacés le 15 janvier.");
    expect(noticeTitle([line({ kind: "DOCUMENT", label: "Contrat" })], "2027-01-15", "CHANTIER")).toBe("Le document signé « Contrat » sera effacé le 15 janvier.");
  });
  it("plusieurs éléments", () => {
    expect(noticeTitle([line({}), line({ kind: "DOSSIER" }), line({ kind: "DOCUMENT" })], "2027-01-15", "CHANTIER")).toBe("3 éléments anciens seront effacés le 15 janvier.");
  });
  it("email : objet, une ligne par élément, conseil, aucune adresse web", () => {
    const e = noticeEmail([line({}), line({ kind: "DOCUMENT", label: "Contrat" })], "2027-01-15", "CHANTIER");
    expect(e.subject).toBe("Timbak : des fichiers anciens seront effacés le 15 janvier");
    expect(e.text).toContain("12 photos du chantier « Payet »");
    expect(e.text).toContain("Le document signé « Contrat »");
    expect(e.text).toContain("Rien à faire si ces fichiers ne vous servent plus. Pour les garder, enregistrez-les sur votre ordinateur avant cette date, ou rouvrez le chantier concerné.");
    expect(e.text).not.toMatch(/https?:|www\./);
    expect(noticeEmail([line({})], "2027-01-15", "INTERVENTION").text).toContain("ou rouvrez l'intervention concernée.");
    expect(noticeEmail([line({})], "2027-01-15", "COMMANDE").text).toContain("ou rouvrez la commande concernée.");
  });
  it("noms anonymisés", () => {
    expect(anonymizedClientName(ID)).toBe("Client anonymisé #3FA85F");
    expect(anonymizedMissionTitle(ID, "CHANTIER")).toBe("Chantier #3FA85F");
    expect(anonymizedMissionTitle(ID, null)).toBe("Mission #3FA85F");
    expect(anonymizedFolderTitle(ID)).toBe("Dossier #3FA85F");
    expect(anonymizedDocumentTitle(ID)).toBe("Document #3FA85F");
  });
});
