import type { ActivityType, Period, TaxKind, TaxRate, Territory } from "./schemas.js";

/**
 * Taux semés en T0.3, vérifiés le 13/12/2026 sur les sources ci-dessous et validés par Nicolas le même jour.
 * La migration `0003_tax_rates.sql` insère exactement ces lignes (un test d'intégration le vérifie).
 * Pour un changement de loi : ajouter des lignes datées ici ET dans une nouvelle migration, ne jamais modifier une ligne.
 */
const SOURCES = {
  tvaMetro: "https://www.economie.gouv.fr/cedef/les-fiches-pratiques/quels-sont-les-taux-de-tva-en-vigueur-en-france-et-dans-lunion",
  tvaDom: "https://www.impots.gouv.fr/professionnel/questions/quels-sont-les-differents-taux-de-tva-applicables-dans-les-dom",
  urssafMetro: "https://www.urssaf.fr/accueil/actualites/taux-cotisations-autoentrepeneur.html",
  urssafDom: "https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du",
  cfp: "https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales",
  vl: "https://entreprendre.service-public.gouv.fr/vosdroits/F36232",
} as const;

const VERIFIED_ON = "2026-12-13";
const FROM = "2026-01-01";

function row(
  tax: TaxKind,
  territory: Territory,
  activityType: ActivityType,
  period: Period,
  rateBp: number | null,
  label: string,
  sourceUrl: string,
  effectiveFrom: string = FROM,
): TaxRate {
  return { tax, territory, activityType, period, effectiveFrom, rateBp, label, sourceUrl, verifiedOn: VERIFIED_ON };
}

const MICRO = [
  ["VENTE", "vente de marchandises"],
  ["SERVICES_BIC", "services artisanaux ou commerciaux"],
  ["LIBERAL_BNC", "professions libérales"],
  ["LIBERAL_CIPAV", "professions libérales (Cipav)"],
] as const;

const URSSAF_METRO = { VENTE: 1230, SERVICES_BIC: 2120, LIBERAL_BNC: 2560, LIBERAL_CIPAV: 2320 } as const;
const URSSAF_REUNION = {
  VENTE: [210, 620, 820],
  SERVICES_BIC: [360, 1060, 1420],
  LIBERAL_BNC: [430, 1280, 1710],
  LIBERAL_CIPAV: [780, 1160, 1550],
} as const;
const PERIOD_LABELS = ["1re période", "2e période", "à partir de la 4e année"] as const;
const VL = { VENTE: 100, SERVICES_BIC: 170, LIBERAL_BNC: 220, LIBERAL_CIPAV: 220 } as const;
const CFP = [
  ["ARTISAN", 30, "artisan"],
  ["COMMERCANT", 10, "commerçant"],
  ["LIBERAL", 20, "profession libérale"],
] as const;

const BOTH: readonly Territory[] = ["FR_METRO", "REUNION"];

export const TAX_RATES_2026: readonly TaxRate[] = [
  // TVA métropole
  row("TVA", "FR_METRO", "NORMAL", "ALL", 2000, "TVA normale", SOURCES.tvaMetro),
  row("TVA", "FR_METRO", "INTERMEDIAIRE", "ALL", 1000, "TVA à 10 % (travaux, restauration, transport…)", SOURCES.tvaMetro),
  row("TVA", "FR_METRO", "REDUIT", "ALL", 550, "TVA à 5,5 % (alimentation, rénovation énergétique…)", SOURCES.tvaMetro),
  row("TVA", "FR_METRO", "PARTICULIER", "ALL", 210, "TVA à 2,1 % (médicaments remboursables, presse…)", SOURCES.tvaMetro),
  // TVA La Réunion
  row("TVA", "REUNION", "NORMAL", "ALL", 850, "TVA normale", SOURCES.tvaDom),
  row("TVA", "REUNION", "PARTICULIER", "ALL", 210, "TVA réduite à 2,1 %", SOURCES.tvaDom),
  row("TVA", "REUNION", "DOM_1_75", "ALL", 175, "TVA à 1,75 % (animaux de boucherie vendus à des particuliers)", SOURCES.tvaDom),
  row("TVA", "REUNION", "DOM_1_75", "ALL", null, "TVA à 1,75 % : réservée aux petits agriculteurs à partir de 2027", SOURCES.tvaDom, "2027-01-01"),
  row("TVA", "REUNION", "DOM_1_05", "ALL", 105, "TVA à 1,05 % (certains spectacles et journaux)", SOURCES.tvaDom),
  // Cotisations sociales micro-entrepreneur
  ...MICRO.map(([a, l]) => row("URSSAF_MICRO", "FR_METRO", a, "ALL", URSSAF_METRO[a], `Cotisations sociales — ${l}`, SOURCES.urssafMetro)),
  ...MICRO.flatMap(([a, l]) =>
    (["DOM_P1", "DOM_P2", "DOM_P3"] as const).map((p, i) =>
      row("URSSAF_MICRO", "REUNION", a, p, URSSAF_REUNION[a][i]!, `Cotisations sociales — ${l}, ${PERIOD_LABELS[i]}`, SOURCES.urssafDom),
    ),
  ),
  // Formation professionnelle et versement libératoire (mêmes taux dans les deux territoires)
  ...BOTH.flatMap((t) => CFP.map(([a, bp, l]) => row("CFP_MICRO", t, a, "ALL", bp, `Formation professionnelle — ${l}`, SOURCES.cfp))),
  ...BOTH.flatMap((t) => MICRO.map(([a, l]) => row("VL_MICRO", t, a, "ALL", VL[a], `Impôt payé avec les cotisations — ${l}`, SOURCES.vl))),
];
