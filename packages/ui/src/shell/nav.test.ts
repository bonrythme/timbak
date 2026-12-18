import { describe, expect, it } from "vitest";
import { activeNav, navModel, OFFLINE_NAV, type NavContext } from "./nav.js";

const base: NavContext = { pack: "CHANTIER", micro: false, einvoiceConnected: false, offline: false, canDownload: true };
const labels = (ctx: NavContext) => {
  const m = navModel(ctx);
  return { groups: m.groups.map((g) => [g.title, ...g.entries.map((e) => e.label)]), footer: m.footer.map((e) => e.label) };
};

describe("barre latérale (T4.4)", () => {
  it("3 groupes et le pied, dans l'ordre demandé", () => {
    expect(labels({ ...base, micro: true, einvoiceConnected: true })).toEqual({
      groups: [
        ["Quotidien", "Accueil", "Demandes", "Mon planning", "Mes chantiers"],
        ["Commercial", "Mes devis", "Mes factures", "Mes clients", "Mon catalogue"],
        ["Gestion et pièces", "Mes chiffres", "Analyse d'activité", "Mes frais", "Factures reçues", "Ma banque", "Dossiers administratifs", "Signer un document", "Mes déclarations", "Pour mon comptable"],
      ],
      footer: ["Mon équipe", "Faire un retour", "Réglages", "Me déconnecter"],
    });
  });

  it("« Mes chiffres » si micro-entrepreneur, « Mes déclarations » si plateforme branchée, « Pour mon comptable » si téléchargement", () => {
    const g = labels({ ...base, canDownload: false }).groups[2]!;
    expect(g).not.toContain("Mes chiffres");
    expect(g).not.toContain("Mes déclarations");
    expect(g).not.toContain("Pour mon comptable");
  });

  it("libellé du métier", () => {
    expect(labels({ ...base, pack: "INTERVENTION" }).groups[0]![4]).toBe("Mes interventions");
    expect(labels({ ...base, pack: "COMMANDE" }).groups[0]![4]).toBe("Mes commandes");
    expect(labels({ ...base, pack: null }).groups[0]![4]).toBe("Mes missions");
  });

  it("hors ligne : seules les entrées utilisables sans réseau restent actives", () => {
    const m = navModel({ ...base, offline: true, micro: true });
    const all = [...m.groups.flatMap((g) => g.entries), ...m.footer];
    expect(all.filter((e) => e.enabled).map((e) => e.id).sort()).toEqual([...OFFLINE_NAV].sort());
    expect(navModel(base).groups.flatMap((g) => g.entries).every((e) => e.enabled)).toBe(true);
  });

  it("aucun libellé ne contient de chiffre (jamais de pastille à chiffre)", () => {
    const m = navModel({ ...base, micro: true, einvoiceConnected: true });
    for (const e of [...m.groups.flatMap((g) => g.entries), ...m.footer]) expect(e.label).not.toMatch(/\d/);
  });

  it("entrée allumée selon l'écran", () => {
    expect(activeNav("devis-brouillon")).toBe("devis");
    expect(activeNav("client-fiche")).toBe("clients");
    expect(activeNav("mission")).toBe("missions");
    expect(activeNav("facture-emise")).toBe("factures");
    expect(activeNav("dossier-piece")).toBe("dossiers");
    expect(activeNav("mes-points")).toBe("accueil");
    expect(activeNav("recherche")).toBeNull();
  });
});
