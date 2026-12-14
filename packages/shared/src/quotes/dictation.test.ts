import { describe, expect, it } from "vitest";
import { quoteDraftInputSchema } from "./schemas.js";
import { buildDraftFromDictation, normalizeName, parseDictatedQty, type DictationCatalogItem, type DictationClient } from "./dictation.js";

const ID_POSE = "11111111-1111-4111-8111-111111111111";
const ID_COLLE = "22222222-2222-4222-8222-222222222222";
const ID_AILLEURS = "99999999-9999-4999-8999-999999999999";
const catalog: DictationCatalogItem[] = [
  { id: ID_POSE, label: "Pose de carrelage", unit: "M2", unitPriceCents: 3_500, vatCategory: "INTERMEDIAIRE" },
  { id: ID_COLLE, label: "Sac de colle 25 kg", unit: "PIECE", unitPriceCents: 1_890, vatCategory: "NORMAL" },
];
const clients: DictationClient[] = [
  { id: "33333333-3333-4333-8333-333333333333", name: "Élodie Martin", archived: false },
  { id: "44444444-4444-4444-8444-444444444444", name: "Dupont", archived: false },
  { id: "55555555-5555-4555-8555-555555555555", name: "Dupont", archived: false },
  { id: "66666666-6666-4666-8666-666666666666", name: "Garage Hoarau", archived: true },
];
const defaults = { validityDays: 30, depositBp: null };

describe("parseDictatedQty", () => {
  it("convertit en millièmes, virgule ou point", () => {
    expect(parseDictatedQty("12")).toBe(12_000);
    expect(parseDictatedQty("2,5")).toBe(2_500);
    expect(parseDictatedQty("0.125")).toBe(125);
  });
  it("zéro ou hors bornes → null", () => {
    expect(parseDictatedQty("0")).toBeNull();
    expect(parseDictatedQty("abc")).toBeNull();
  });
});

describe("normalizeName", () => {
  it("minuscules, sans accents, espaces réduits", () => {
    expect(normalizeName("  Élodie   MARTIN ")).toBe("elodie martin");
  });
});

describe("buildDraftFromDictation", () => {
  it("prix, unité, TVA et libellé viennent du catalogue, jamais de la dictée", () => {
    const r = buildDraftFromDictation({ lines: [{ catalogItemId: ID_POSE, label: "carrelage à 1 euro", qty: "12", unit: "PIECE" }] }, catalog, clients, defaults);
    expect(r.draft.lines).toEqual([{ catalogItemId: ID_POSE, label: "Pose de carrelage", unit: "M2", qtyMilli: 12_000, unitPriceCents: 3_500, vatCategory: "INTERMEDIAIRE" }]);
    expect(r.unmatchedLines).toBe(0);
    expect(quoteDraftInputSchema.safeParse(r.draft).success).toBe(true);
  });
  it("article inconnu (ou d'une autre entreprise) → ligne libre au libellé entendu, prix 0, comptée « à vérifier »", () => {
    const r = buildDraftFromDictation({ lines: [{ catalogItemId: ID_AILLEURS, label: "Plinthes", qty: "8", unit: "METRE" }, { catalogItemId: null, label: "Déplacement", qty: "1", unit: "FORFAIT" }] }, catalog, clients, defaults);
    expect(r.draft.lines).toEqual([
      { catalogItemId: null, label: "Plinthes", unit: "METRE", qtyMilli: 8_000, unitPriceCents: 0, vatCategory: "NORMAL" },
      { catalogItemId: null, label: "Déplacement", unit: "FORFAIT", qtyMilli: 1_000, unitPriceCents: 0, vatCategory: "NORMAL" },
    ]);
    expect(r.unmatchedLines).toBe(2);
  });
  it("quantité non entière pour une unité qui se compte en entiers → ligne à vérifier, quantité 1, prix 0", () => {
    const r = buildDraftFromDictation({ lines: [{ catalogItemId: ID_COLLE, label: "colle", qty: "2,5", unit: "PIECE" }] }, catalog, clients, defaults);
    expect(r.draft.lines).toEqual([{ catalogItemId: null, label: "Sac de colle 25 kg", unit: "PIECE", qtyMilli: 1_000, unitPriceCents: 0, vatCategory: "NORMAL" }]);
    expect(r.unmatchedLines).toBe(1);
  });
  it("client : un seul client actif au même nom (accents et casse ignorés) → choisi", () => {
    const r = buildDraftFromDictation({ clientName: "elodie martin", lines: [] }, catalog, clients, defaults);
    expect(r.draft.clientId).toBe("33333333-3333-4333-8333-333333333333");
    expect(r.clientHeard).toBeNull();
  });
  it("client : deux homonymes, un nom voisin, ou un client archivé → aucun client, nom entendu renvoyé", () => {
    for (const name of ["Dupont", "Dupont SARL", "Garage Hoarau"]) {
      const r = buildDraftFromDictation({ clientName: name, lines: [] }, catalog, clients, defaults);
      expect(r.draft.clientId).toBeNull();
      expect(r.clientHeard).toBe(name);
    }
  });
  it("lieu et note recopiés, caractères de contrôle retirés ; brouillon vide accepté ; réglages par défaut appliqués", () => {
    const r = buildDraftFromDictation({ site: "12 rue\u0007 des Lilas", note: "Accès par\nle portail", lines: [] }, catalog, clients, { validityDays: 45, depositBp: 3000 });
    expect(r.draft).toEqual({ clientId: null, site: "12 rue des Lilas", note: "Accès par\nle portail", validityDays: 45, depositBp: 3000, lines: [] });
    expect(quoteDraftInputSchema.safeParse(r.draft).success).toBe(true);
  });
  it("libellé fait seulement de caractères de contrôle → « Ligne dictée »", () => {
    const r = buildDraftFromDictation({ lines: [{ catalogItemId: null, label: "\u0001\u0002", qty: "1", unit: "PIECE" }] }, catalog, clients, defaults);
    expect(r.draft.lines[0]!.label).toBe("Ligne dictée");
  });
});
