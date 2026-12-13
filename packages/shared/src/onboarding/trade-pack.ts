export const TRADE_PACKS = ["CHANTIER", "INTERVENTION", "COMMANDE", "DOSSIER"] as const;
export type TradePack = (typeof TRADE_PACKS)[number];

export const TRADE_PACK_LABELS: Record<TradePack, { singular: string; plural: string }> = {
  CHANTIER: { singular: "Chantier", plural: "Chantiers" },
  INTERVENTION: { singular: "Intervention", plural: "Interventions" },
  COMMANDE: { singular: "Commande", plural: "Commandes" },
  DOSSIER: { singular: "Dossier", plural: "Dossiers" },
};

/** Nomenclatures des codes d'activité : NAF 2008 (rév. 2) et NAF 2025 (en vigueur au 1er janvier 2027). */
export const NAF_NOMENCLATURES = ["NAFRev2", "NAF2025"] as const;
export type NafNomenclature = (typeof NAF_NOMENCLATURES)[number];

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

function table(entries: [TradePack, number[]][]): Map<number, TradePack> {
  const m = new Map<number, TradePack>();
  for (const [pack, divisions] of entries) for (const d of divisions) m.set(d, pack);
  return m;
}

const NAF_REV2 = table([
  ["CHANTIER", range(41, 43)],
  ["INTERVENTION", [33, 80, 81, 95, 96]],
  ["COMMANDE", [...range(10, 32), 45, 46, 47]],
  ["DOSSIER", [...range(62, 66), ...range(69, 75), ...range(85, 88)]],
]);

/**
 * NAF 2025 (NACE rév. 2.1) : les divisions retenues gardent leur numéro. La division 45 (commerce et réparation
 * automobiles) disparaît : la vente rejoint 46-47, la réparation rejoint 95. À recouper avec la table de
 * correspondance officielle de l'INSEE (https://www.insee.fr/fr/information/8181066).
 */
const NAF_2025 = new Map([...NAF_REV2].filter(([d]) => d !== 45));

/** Métier suggéré d'après la division (2 premiers chiffres) du code d'activité. Le dirigeant tranche toujours. */
export function suggestTradePack(nomenclature: NafNomenclature, code: string): TradePack | null {
  const m = /^(\d{2})\.?\d{2}[A-Z]$/.exec(code.trim().toUpperCase());
  if (!m) return null;
  const division = Number(m[1]);
  return (nomenclature === "NAF2025" ? NAF_2025 : NAF_REV2).get(division) ?? null;
}
