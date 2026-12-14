import { isoDateSchema, type Territory } from "../tax-rates/schemas.js";

/*
 * Seuils publics du micro-entrepreneur (T2.4, ADR-030), confirmés par Nicolas le 14/12/2026.
 * La migration `0014_micro_ledger.sql` insère exactement ces lignes (un test d'intégration le vérifie).
 * Changement de loi : ajouter des lignes datées ici ET dans une nouvelle migration, ne jamais modifier une ligne.
 */
export const THRESHOLD_KINDS = ["TVA_FRANCHISE_BASE", "TVA_FRANCHISE_MAJORE", "MICRO_PLAFOND"] as const;
export type ThresholdKind = (typeof THRESHOLD_KINDS)[number];
/** VENTE : ventes et hébergement (et plafond global d'une activité mixte). SERVICES : prestations et libéraux. */
export const THRESHOLD_ACTIVITIES = ["VENTE", "SERVICES"] as const;
export type ThresholdActivity = (typeof THRESHOLD_ACTIVITIES)[number];

export interface TaxThreshold {
  kind: ThresholdKind;
  territory: Territory;
  activity: ThresholdActivity;
  effectiveFrom: string;
  amountCents: number;
  label: string;
  sourceUrl: string;
  verifiedOn: string;
}

/** Territoires sans TVA (Guyane, Mayotte) : pas de seuil de franchise, le plafond micro s'applique. */
export const NO_VAT_TERRITORIES: readonly Territory[] = ["GUYANE", "MAYOTTE"];

const SOURCES = {
  // CGI art. 293 B, version en vigueur au 01/03/2025 : seuils nationaux, sans seuil propre aux DOM.
  franchise: "https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01",
  // Service-public F32353, vérifié le 21/02/2026 : seuils 2026 (CA 2024 et 2025).
  plafond: "https://entreprendre.service-public.gouv.fr/vosdroits/F32353",
} as const;
const VERIFIED_ON = "2026-12-14";

const VAT_TERRITORIES: readonly Territory[] = ["FR_METRO", "REUNION", "GUADELOUPE", "MARTINIQUE"];
const ALL_TERRITORIES: readonly Territory[] = ["FR_METRO", "REUNION", "GUADELOUPE", "MARTINIQUE", "GUYANE", "MAYOTTE"];

const franchise: [ThresholdKind, ThresholdActivity, number, string][] = [
  ["TVA_FRANCHISE_BASE", "VENTE", 8_500_000, "Franchise de TVA, ventes : seuil de base"],
  ["TVA_FRANCHISE_MAJORE", "VENTE", 9_350_000, "Franchise de TVA, ventes : seuil majoré"],
  ["TVA_FRANCHISE_BASE", "SERVICES", 3_750_000, "Franchise de TVA, services : seuil de base"],
  ["TVA_FRANCHISE_MAJORE", "SERVICES", 4_125_000, "Franchise de TVA, services : seuil majoré"],
];
const plafond: [ThresholdKind, ThresholdActivity, number, string][] = [
  ["MICRO_PLAFOND", "VENTE", 20_310_000, "Plafond micro-entreprise, ventes (et global)"],
  ["MICRO_PLAFOND", "SERVICES", 8_360_000, "Plafond micro-entreprise, services"],
];

export const THRESHOLDS: readonly TaxThreshold[] = [
  ...VAT_TERRITORIES.flatMap((territory) =>
    franchise.map(([kind, activity, amountCents, label]) => ({ kind, territory, activity, effectiveFrom: "2025-01-01", amountCents, label, sourceUrl: SOURCES.franchise, verifiedOn: VERIFIED_ON })),
  ),
  ...ALL_TERRITORIES.flatMap((territory) =>
    plafond.map(([kind, activity, amountCents, label]) => ({ kind, territory, activity, effectiveFrom: "2026-01-01", amountCents, label, sourceUrl: SOURCES.plafond, verifiedOn: VERIFIED_ON })),
  ),
];

export interface ThresholdQuery {
  kind: ThresholdKind;
  territory: Territory;
  activity: ThresholdActivity;
  date: string;
}

/** Seuil en vigueur à une date : la ligne la plus récente dont la date d'effet ne dépasse pas la date ; sinon `null`. */
export function findThreshold(list: readonly TaxThreshold[], q: ThresholdQuery): TaxThreshold | null {
  const date = isoDateSchema.parse(q.date);
  let best: TaxThreshold | null = null;
  for (const t of list) {
    if (t.kind === q.kind && t.territory === q.territory && t.activity === q.activity && t.effectiveFrom <= date && (best === null || t.effectiveFrom > best.effectiveFrom)) best = t;
  }
  return best;
}
