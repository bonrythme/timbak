import { describe, expect, it } from "vitest";
import { safeZipName, uniqueZipNames, zipPath } from "./names.js";

describe("noms dans une archive", () => {
  it("jamais de dossier, de remontée ni de nom réservé", () => {
    expect(safeZipName("../../etc/passwd")).toBe("etc_passwd");
    expect(safeZipName("con.pdf")).toBe("_con.pdf");
    expect(safeZipName("a\u0007b")).toBe("a_b");
  });
  it("doublons départagés sans tenir compte de la casse", () => {
    expect(uniqueZipNames(["A.pdf", "a.pdf", "a.pdf"])).toEqual(["A.pdf", "a (2).pdf", "a (3).pdf"]);
  });
  it("chemin : chaque morceau assaini, aucun « / » venu d'un nom", () => {
    expect(zipPath(["Dossiers", "Pose / Mme Payet", "../x.pdf"])).toBe("Dossiers/Pose _ Mme Payet/x.pdf");
  });
});
