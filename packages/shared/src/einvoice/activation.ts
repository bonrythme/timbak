import { isValidSiret } from "../onboarding/siret.js";

/*
 * Verrou du contrôle d'identité (T2.4 étape 3a, § 5.0 de la conception, exigence de Nicolas) : Timbak n'envoie un
 * dirigeant vers l'inscription de la plateforme (contrôle payé par Timbak) que si toutes ces conditions tiennent.
 */

export const LINKS_PER_ORG_PER_DAY = 3;
export const ACTIVATION_LINK_MINUTES = 10;

export type ActivationRefusal = "SIRET_A_COMPLETER" | "EMAIL_A_CONFIRMER" | "DEJA_ACTIVE" | "DEJA_ACTIVE_AILLEURS" | "ACTIVATION_EN_COURS" | "TROP_D_ESSAIS" | "PLAFOND_DU_JOUR"
  /** Le SIRET a changé depuis le branchement : la plateforme refuserait l'autre SIREN au retour (contrôle payé perdu). */
  | "SIRET_CHANGE";

/**
 * SIREN à brancher. Identité lue dans l'annuaire officiel ou saisie à la main (panne de l'annuaire à l'inscription,
 * ADR-021) : dans les deux cas le SIRET doit passer le contrôle de clé ; la plateforme vérifie ensuite l'entreprise.
 */
export function activationSiren(org: { origin: "SIRENE" | "MANUAL" | null; siret: string | null }): { ok: true; siren: string } | { ok: false; reason: "SIRET_MANQUANT" | "SIRET_INVALIDE" } {
  if (!org.siret) return { ok: false, reason: "SIRET_MANQUANT" };
  if (!isValidSiret(org.siret)) return { ok: false, reason: "SIRET_INVALIDE" };
  return { ok: true, siren: org.siret.slice(0, 9) };
}

export interface ActivationInput {
  sirenOk: boolean;
  emailConfirmed: boolean;
  sirenTaken: boolean;
  hasLiveConnection: boolean;
  /** Un lien de cette entreprise est encore valable : un seul parcours d'inscription à la fois (attendre 10 min au plus). */
  ownLiveLink: boolean;
  linksToday: number;
  globalToday: number;
  globalCap: number;
}

export function activationDecision(i: ActivationInput): { ok: true } | { ok: false; reason: ActivationRefusal } {
  if (!i.sirenOk) return { ok: false, reason: "SIRET_A_COMPLETER" };
  if (!i.emailConfirmed) return { ok: false, reason: "EMAIL_A_CONFIRMER" };
  if (i.hasLiveConnection) return { ok: false, reason: "DEJA_ACTIVE" };
  if (i.sirenTaken) return { ok: false, reason: "DEJA_ACTIVE_AILLEURS" };
  if (i.ownLiveLink) return { ok: false, reason: "ACTIVATION_EN_COURS" };
  if (i.linksToday >= LINKS_PER_ORG_PER_DAY) return { ok: false, reason: "TROP_D_ESSAIS" };
  if (i.globalToday >= i.globalCap) return { ok: false, reason: "PLAFOND_DU_JOUR" };
  return { ok: true };
}
