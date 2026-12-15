import { describe, expect, it } from "vitest";
import { FORBIDDEN_WORDS } from "../einvoice/outgoing-label.js";
import * as L from "./analytics-label.js";

const M = (start: string, end: string) => ({ kind: "MOIS" as const, start, end });

describe("libellés de l'analyse d'activité", () => {
  it("évolution par rapport à la période comparée", () => {
    expect(L.changeLabel({ kind: "BP", bp: 1_200 }, M("2026-11-01", "2026-11-14"))).toBe("+12 % vs 1er–14 nov.");
    expect(L.changeLabel({ kind: "BP", bp: -850 }, M("2026-11-01", "2026-11-30"))).toBe("-9 % vs 1er–30 nov.");
    expect(L.changeLabel({ kind: "BP", bp: 500 }, { kind: "TRIMESTRE", start: "2026-07-01", end: "2026-09-30" })).toBe("+5 % vs 1er juil.–30 sept.");
    expect(L.changeLabel({ kind: "NOUVEAU" }, M("2026-11-01", "2026-11-14"))).toBe("nouveau");
    expect(L.changeLabel(null, M("2026-11-01", "2026-11-14"))).toBeNull();
  });
  it("marge : part couverte, part estimée, prix manquant", () => {
    expect(L.coverageLabel(7_200)).toBe("marge calculée sur 72 % de vos ventes");
    expect(L.estimatedLabel(3_000)).toBe("dont 30 % au prix d'achat actuel du catalogue");
    expect(L.estimatedLabel(0)).toBeNull();
    expect(L.missingLabel("NON_RENSEIGNE")).toBe("prix d'achat non renseigné");
    expect(L.missingLabel("UNITE_DIFFERENTE")).toBe("prix d'achat non comparable (unité différente)");
    expect(L.ADD_PURCHASE_PRICES).toBe("Ajoutez vos prix d'achat pour voir la marge de vos prochaines factures.");
  });
  it("devis et part des premiers clients", () => {
    expect(L.quotesLabel({ signed: 0, accepted: 0, rateBp: null })).toBe("Aucun devis signé");
    expect(L.quotesLabel({ signed: 2, accepted: 1, rateBp: null })).toBe("1 accepté sur 2");
    expect(L.quotesLabel({ signed: 5, accepted: 3, rateBp: 6_000 })).toBe("3 acceptés sur 5 (60 %)");
    expect(L.topShareLabel(2, 10_000)).toBe("vos 2 premiers clients : 100 %");
    expect(L.topShareLabel(8, 6_400)).toBe("vos 3 premiers clients : 64 %");
    expect(L.topShareLabel(1, 10_000)).toBe("votre 1er client : 100 %");
  });
  it("titres selon la TVA, export selon le comptable", () => {
    expect(L.soldTitle(true)).toBe("Vos ventes HT");
    expect(L.soldTitle(false)).toBe("Vos recettes");
    expect(L.cashedTitle(true)).toBe("Encaissé (TTC)");
    expect(L.cashedTitle(false)).toBe("Encaissé");
    expect(L.exportLabel(true)).toBe("Exporter pour mon comptable");
    expect(L.exportLabel(false)).toBe("Exporter (PDF / tableur)");
  });
  it("période affichée et bouton de l'assistant", () => {
    expect(L.periodTitle(M("2026-12-01", "2026-12-31"), true)).toBe("Décembre 2026 (en cours)");
    expect(L.periodTitle({ kind: "TRIMESTRE", start: "2026-10-01", end: "2026-12-31" }, false)).toBe("4e trimestre 2026");
    expect(L.analyseButton("MOIS")).toBe("Analyser mon mois");
    expect(L.analyseButton("TRIMESTRE")).toBe("Analyser mon dernier mois");
  });
  it("périodes : 12 derniers mois, 4 derniers trimestres", () => {
    expect(L.monthChoices("2026-12-14").slice(0, 2)).toEqual([M("2026-12-01", "2026-12-31"), M("2026-11-01", "2026-11-30")]);
    expect(L.monthChoices("2026-12-14")).toHaveLength(12);
    expect(L.quarterChoices("2026-12-14")[0]).toEqual({ kind: "TRIMESTRE", start: "2026-10-01", end: "2026-12-31" });
    expect(L.quarterChoices("2026-02-01")[1]).toEqual({ kind: "TRIMESTRE", start: "2025-10-01", end: "2025-12-31" });
  });
  it("messages de l'assistant", () => {
    expect(L.insightsMessage("BUDGET")).toBe("L'assistant a atteint son plafond du mois ; vos chiffres et exports restent disponibles.");
    expect(L.insightsMessage("INDISPONIBLE")).toBe("Analyse indisponible pour l'instant.");
    expect(L.insightsMessage("PAS_DE_CONSTAT")).toBe("Pas de constat possible pour ce mois. Vos chiffres restent ci-dessus.");
    expect(L.insightsMessage("EN_COURS")).toBe("Analyse déjà en cours, patientez quelques secondes.");
    expect(L.STALE).toBe("Vos chiffres ont changé depuis, relancez l'analyse.");
  });
  it("aucun mot interdit (seule exception : la mention « ni un bilan comptable, ni un conseil fiscal »)", () => {
    const texts = (Object.values(L) as unknown[]).filter((v): v is string => typeof v === "string");
    const extra = ["BUDGET", "INDISPONIBLE", "PAS_DE_CONSTAT", "EN_COURS", "VIDE"].map((s) => L.insightsMessage(s as never));
    const words = [...FORBIDDEN_WORDS, "bilan comptable", "marge contributive", "compte de résultat", "ratio", "EBE", "BFR", "SIG"];
    for (const t of [...texts, ...extra].map((x) => x.replace(L.DISCLAIMER, "").replace("Ce n'est ni un bilan comptable, ni un conseil fiscal.", ""))) for (const w of words) expect({ t, w, hit: new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, "iu").test(t) }).toMatchObject({ hit: false });
    expect(L.DISCLAIMER).toBe("Constats préparés par l'assistant à partir de vos chiffres. Ce n'est ni un bilan comptable, ni un conseil fiscal.");
  });

  it("retouches du 15/12 : délai, dépendance, frais", () => {
    expect(L.delayLabel(null, 0)).toBe("Délai de paiement : —");
    expect(L.delayLabel(0, 2)).toBe("Payé le jour même (sur 2 factures)");
    expect(L.delayLabel(1, 1)).toBe("Payé en 1 jour en moyenne (sur 1 facture)");
    expect(L.delayLabel(18, 5)).toBe("Payé en 18 jours en moyenne (sur 5 factures)");
    expect(L.CONCENTRATION.endsWith(".")).toBe(false);
    expect(L.toClassifyLabel({ count: 4, cents: 61_240 })).toBe("4 frais à classer (612,40 €)");
    expect(L.toClassifyLabel({ count: 1, cents: 6_240 })).toBe("1 frais à classer (62,40 €)");
    expect(L.vatUnknownLabel(6_240)).toBe("Dont 62,40 € comptés TTC, TVA à préciser.");
    expect(L.SOURCE_NOTE).toBe("Analyse établie à partir des factures émises et des frais enregistrés dans Timbak. Ce n'est ni un bilan comptable, ni un conseil fiscal.");
    const all = [L.AFTER_DIRECT, L.AFTER_ALL, L.RISING, L.PROVISIONAL, L.SOURCE_NOTE].join(" ");
    expect(all).not.toMatch(/marge réelle/i);
    expect(L.AFTER_DIRECT).toBe("Après achats et sous-traitance");
    expect(L.AFTER_ALL).toBe("Après tous vos frais");
  });
});
