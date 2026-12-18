import type { TradePack } from "@timbak/shared";
import type { ViewName } from "../App.js";
import type { IconName } from "../components/icons.js";
import { CLIENTS_TEXT } from "../screens/clients/clients-text.js";
import { missionTexts } from "../screens/missions/missions-label.js";

/**
 * Navigation du dirigeant sur ordinateur (T4.4, ADR-050) : barre latérale et actions rapides de la palette.
 * Les mêmes écrans que les boutons de l'accueil ; la barre ne fait que les ranger (le serveur décide toujours).
 */
export type NavId =
  | "accueil" | "demandes" | "planning" | "missions"
  | "devis" | "factures" | "clients" | "catalogue"
  | "chiffres" | "analyse" | "frais" | "recues" | "banque" | "dossiers" | "signer" | "declarations" | "comptable"
  | "equipe" | "retour" | "reglages" | "deconnexion";

export interface NavEntry {
  id: NavId;
  label: string;
  icon: IconName;
  enabled: boolean;
}

export interface NavContext {
  pack: TradePack | null;
  /** Micro-entrepreneur confirmé : « Mes chiffres ». */
  micro: boolean;
  /** Plateforme de facture électronique branchée : « Mes déclarations ». */
  einvoiceConnected: boolean;
  /** Pas de réseau, ou serveur qui ne répond pas. */
  offline: boolean;
  /** Téléchargement possible (ordinateur) : « Pour mon comptable ». */
  canDownload: boolean;
}

/** Écrans utilisables sans réseau (mêmes que l'accueil hors connexion, ADR-039). */
export const OFFLINE_NAV: ReadonlySet<NavId> = new Set<NavId>(["accueil", "planning", "missions", "devis", "deconnexion"]);

export const NAV_GROUP_TITLES = ["Quotidien", "Commercial", "Gestion et pièces"] as const;

export function navModel(ctx: NavContext): { groups: { title: string; entries: NavEntry[] }[]; footer: NavEntry[] } {
  const e = (id: NavId, label: string, icon: IconName): NavEntry => ({ id, label, icon, enabled: !ctx.offline || OFFLINE_NAV.has(id) });
  const gestion: NavEntry[] = [
    ...(ctx.micro ? [e("chiffres", "Mes chiffres", "chiffres")] : []),
    e("analyse", "Analyse d'activité", "analyse"),
    e("frais", "Mes frais", "frais"),
    e("recues", "Factures reçues", "recues"),
    e("banque", "Ma banque", "banque"),
    e("dossiers", "Dossiers administratifs", "dossiers"),
    e("signer", "Signer un document", "signer"),
    ...(ctx.einvoiceConnected ? [e("declarations", "Mes déclarations", "declarations")] : []),
    ...(ctx.canDownload ? [e("comptable", CLIENTS_TEXT.accountant, "comptable")] : []),
  ];
  return {
    groups: [
      { title: NAV_GROUP_TITLES[0], entries: [e("accueil", "Accueil", "accueil"), e("demandes", "Demandes", "demandes"), e("planning", "Mon planning", "planning"), e("missions", missionTexts(ctx.pack).list, "missions")] },
      { title: NAV_GROUP_TITLES[1], entries: [e("devis", "Mes devis", "devis"), e("factures", "Mes factures", "factures"), e("clients", CLIENTS_TEXT.listTitle, "clients"), e("catalogue", "Mon catalogue", "catalogue")] },
      { title: NAV_GROUP_TITLES[2], entries: gestion },
    ],
    footer: [e("equipe", "Mon équipe", "equipe"), e("retour", "Faire un retour", "avis"), e("reglages", "Réglages", "reglages"), e("deconnexion", "Me déconnecter", "deconnexion")],
  };
}

/** Entrée allumée dans la barre pour l'écran affiché (null : aucune). Le type impose une réponse pour chaque écran. */
const ACTIVE: Record<ViewName, NavId | null> = {
  chargement: null, connexion: null, inscription: null, "code-acces": null, parcours: null, deconnexion: null, terrain: null, "terrain-mission": null,
  accueil: "accueil", "mes-points": "accueil", "a-effacer": "accueil", actions: "accueil", verifier: "accueil", ajuster: "accueil",
  demandes: "demandes", demande: "demandes", "reponse-demande": "demandes", "adresse-transfert": "demandes", "lien-demande": "demandes",
  planning: "planning", "planning-reglages": "planning",
  missions: "missions", mission: "missions", "mission-form": "missions",
  devis: "devis", "devis-brouillon": "devis", "devis-dictee": "devis", "devis-apercu": "devis", "devis-signe": "devis", "devis-envoi": "devis", "reglages-devis": "devis",
  factures: "factures", "facture-brouillon": "factures", "facture-acompte": "factures", "facture-apercu": "factures", "facture-emise": "factures", "facture-avoir": "factures", "facture-paye": "factures", "facture-envoi": "factures", "reglages-factures": "factures",
  clients: "clients", client: "clients", "client-fiche": "clients", "client-nouveau": "clients", recherche: null,
  catalogue: "catalogue", fiche: "catalogue", saisie: "catalogue", historique: "catalogue", reprendre: "catalogue",
  recettes: "chiffres", "recette-ajout": "chiffres", declarer: "chiffres", seuils: "chiffres",
  analyse: "analyse",
  frais: "frais", "frais-ajout": "frais",
  recues: "recues", recue: "recues", "recues-reglage": "recues",
  "banque-import": "banque", "banque-pointer": "banque", "banque-dispo": "banque",
  dossiers: "dossiers", dossier: "dossiers", "dossier-nouveau": "dossiers", "dossier-piece": "dossiers", "dossier-envoi": "dossiers", "listes-pieces": "dossiers",
  documents: "signer", "document-signer": "signer", document: "signer", "document-envoi": "signer",
  declarations: "declarations",
  comptable: "comptable",
  equipe: "equipe",
  reglages: "reglages",
};

export function activeNav(view: ViewName): NavId | null {
  return ACTIVE[view] ?? null;
}
