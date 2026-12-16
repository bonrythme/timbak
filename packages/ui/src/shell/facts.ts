import type { EinvoiceStatusDto, OnboardingState } from "@timbak/shared";

/** Régime micro tel que confirmé dans le parcours : « Mes chiffres » dans la barre et réglages des recettes (T2.4). */
export interface MicroProfile {
  chargesVat: boolean;
  mixed: boolean;
  sellsGoods: boolean;
  vatRates: number[];
}

/** Profil micro depuis le parcours ; null hors micro-entreprise ou taux pas encore confirmés. */
export function microProfile(onboarding: Pick<OnboardingState, "taxes">): MicroProfile | null {
  const a = onboarding.taxes?.answers;
  if (!a?.isMicro) return null;
  // Taux de TVA confirmés (recette sans facture d'une entreprise qui facture la TVA, 3c), du plus fort au plus faible.
  const vatRates = [...new Set((onboarding.taxes?.rates ?? []).filter((r) => r.tax === "TVA").map((r) => r.rateBp))].sort((x, y) => y - x);
  return { chargesVat: a.chargesVat === "YES", mixed: a.secondMicroActivity !== null, sellsGoods: a.microActivity === "VENTE" || a.secondMicroActivity === "VENTE", vatRates: a.chargesVat === "YES" ? vatRates : [] };
}

/** Plateforme de facture électronique branchée (« Mes déclarations » dans la barre) : active, ou à reconnecter. */
export function einvoiceIsConnected(state: EinvoiceStatusDto["state"]): boolean {
  return state === "ACTIF" || state === "A_RECONNECTER";
}

/** Écrans de réglage : en sortir relit les faits de la barre (nom, régime, plateforme). */
export const SETTINGS_VIEWS: ReadonlySet<string> = new Set(["parcours", "recues-reglage", "reglages-devis", "reglages-factures", "planning-reglages", "lien-demande", "adresse-transfert", "listes-pieces"]);

/** Faut-il relire les faits de la barre en passant de `prev` à `next` ? */
export function leavesSettings(prev: string, next: string): boolean {
  return SETTINGS_VIEWS.has(prev) && !SETTINGS_VIEWS.has(next);
}
