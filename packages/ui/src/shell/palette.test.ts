import { describe, expect, it } from "vitest";
import type { NavContext } from "./nav.js";
import { filterActions, quickActions } from "./palette.js";

const ctx: NavContext = { pack: "CHANTIER", micro: false, einvoiceConnected: false, offline: false, canDownload: true };
const labels = (q: string, c: NavContext = ctx) => filterActions(quickActions(c), q).map((a) => a.label);

describe("palette ⌘K (T4.4)", () => {
  it("vide : les créations puis toute la barre", () => {
    const all = labels("");
    expect(all.slice(0, 5)).toEqual(["Nouveau devis", "Dicter un devis", "Nouveau client", "Nouveau chantier", "Nouveau dossier administratif"]);
    expect(all).toContain("Mes factures");
    expect(all).toContain("Me déconnecter");
  });

  it("« fac » : les factures d'abord", () => {
    expect(labels("fac").slice(0, 2)).toEqual(["Mes factures", "Factures reçues"]);
  });

  it("sans accents ni majuscules : « reglage », « DECLA »", () => {
    expect(labels("reglage")).toEqual(["Réglages"]);
    expect(labels("DOSSIER")).toEqual(["Nouveau dossier administratif", "Dossiers administratifs"]);
  });

  it("plusieurs mots : tous doivent y être", () => {
    expect(labels("devis nouveau")).toEqual(["Nouveau devis"]);
    expect(labels("zzz")).toEqual([]);
  });

  it("hors ligne : seules les actions possibles sans réseau", () => {
    expect(labels("", { ...ctx, offline: true })).toEqual(["Nouveau devis", "Accueil", "Mon planning", "Mes chantiers", "Mes devis", "Me déconnecter"]);
  });
});
