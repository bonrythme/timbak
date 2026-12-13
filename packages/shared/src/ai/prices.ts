/**
 * Tarifs de l'assistant (T1.3, ADR-011, ADR-023), en **millièmes de centime** (entiers) :
 * par million de jetons pour les modèles de texte, par heure d'audio pour la transcription, par page pour la lecture de document.
 * Majoration de l'adresse européenne de Mistral (× 1,1) déjà appliquée. Dollars comptés 1 $ = 1 € (prudent).
 * Un changement de prix = une nouvelle version, jamais une réécriture : les consommations gardent leur version.
 */
export interface ModelPrice {
  inputMcPerMTok?: number;
  outputMcPerMTok?: number;
  mcPerAudioHour?: number;
  mcPerPage?: number;
}
export interface PriceVersion {
  verifiedOn: string;
  source: string;
  models: Readonly<Record<string, Readonly<ModelPrice>>>;
}

const MISTRAL_SMALL_4: ModelPrice = { inputMcPerMTok: 16_500, outputMcPerMTok: 66_000 };
/** Lecture de document avec réponse imposée : 5 $ / 1 000 pages × 1,1 (majoration UE appliquée par prudence). */
const MISTRAL_OCR_4_1: ModelPrice = { mcPerPage: 550 };

export const AI_PRICES: Readonly<Record<string, PriceVersion>> = Object.freeze({
  "2026-12-13": Object.freeze({
    verifiedOn: "2026-12-13",
    source:
      "docs.mistral.ai/inference/pricing (Mistral Small 4 : 0,15 $ / 0,60 $ par M jetons) × 1,1 (docs.mistral.ai/inference/regional-inference) ; gladia.io/pricing (Self-serve, solaria-3 : 0,17 €/h) ; docs.mistral.ai/models/ocr-4-1 (5 $ / 1 000 pages annotées, ajouté le 2026-12-13 sans modifier les prix précédents)",
    models: Object.freeze({
      "mistral-small-latest": Object.freeze(MISTRAL_SMALL_4),
      "mistral-small-2603": Object.freeze(MISTRAL_SMALL_4),
      "solaria-3": Object.freeze({ mcPerAudioHour: 17_000 }),
      "mistral-ocr-4-1": Object.freeze(MISTRAL_OCR_4_1),
      "mistral-ocr-latest": Object.freeze(MISTRAL_OCR_4_1),
    }),
  }),
});
export const CURRENT_PRICE_VERSION = "2026-12-13";

export function hasPrice(model: string, version: string = CURRENT_PRICE_VERSION): boolean {
  return Object.hasOwn(AI_PRICES, version) && Object.hasOwn(AI_PRICES[version]!.models, model);
}

const ceilDiv = (a: number, b: number) => Math.ceil(a / b);

/** Coût d'une consommation en millièmes de centime, arrondi au supérieur. Modèle ou version inconnus : erreur. */
export function usageCostMillicentimes(row: { model: string; inputTokens: number; outputTokens: number; audioSeconds: number; pages?: number; priceVersion: string }): number {
  if (!hasPrice(row.model, row.priceVersion)) throw new Error(`Tarif inconnu : ${row.model} (${row.priceVersion}).`);
  const p = AI_PRICES[row.priceVersion]!.models[row.model]!;
  const pages = row.pages ?? 0;
  for (const n of [row.inputTokens, row.outputTokens, row.audioSeconds, pages]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("Consommation invalide.");
  }
  return (
    ceilDiv(row.inputTokens * (p.inputMcPerMTok ?? 0), 1_000_000) +
    ceilDiv(row.outputTokens * (p.outputMcPerMTok ?? 0), 1_000_000) +
    ceilDiv(row.audioSeconds * (p.mcPerAudioHour ?? 0), 3600) +
    pages * (p.mcPerPage ?? 0)
  );
}
