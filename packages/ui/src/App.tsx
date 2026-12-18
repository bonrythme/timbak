import { FeedbackDialog } from "./components/FeedbackDialog.js";
import type { AdminMissionDTO, ExternalDocumentDto, FolderDto, MissionDraft, OverviewLine, OverviewSection, SearchGroup, SearchItem, TradePack } from "@timbak/shared";
import type { AcceptResultDto, AiBudgetDto, HomeCandidate, HomeDto, HomeTarget, CatalogItemAdminDto, ClientDto, CreditNoteRequest, InvoiceDetailDto, Me, OnboardingState, PaymentRequest, PendingActionDto, QuoteDetailDto, ReceivedInvoiceDetailDto, ReportsOverviewDto, RequestReplyProposal, StatusRequestBody } from "@timbak/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, createApiClient, errorMessage, type TokenStorage } from "./api/client.js";
import { BandeauAnnuler, type Scheduled } from "./components/BandeauAnnuler.js";
import { budgetCardKey } from "./components/BudgetCard.js";
import { ActionsListe } from "./screens/actions/ActionsListe.js";
import { AjusterEmail } from "./screens/actions/AjusterEmail.js";
import { VerifierAvantEnvoi } from "./screens/actions/VerifierAvantEnvoi.js";
import { Accueil, type MissingEmailHome, type RefusedHome } from "./screens/Accueil.js";
import { homeRefreshDelay, homeView, refreshedView } from "./screens/home/home-cards.js";
import { HOME_TEXT } from "./screens/home/HomeCard.js";
import { MesPoints } from "./screens/home/MesPoints.js";
import { AEffacer } from "./screens/conservation/AEffacer.js";
import { subjectsOf } from "@timbak/shared";
import { Screen } from "./components/ui.js";
import { ClientRapide } from "./screens/quotes/ClientRapide.js";
import { CLIENTS_TEXT } from "./screens/clients/clients-text.js";
import { FicheClient } from "./screens/clients/FicheClient.js";
import { MesClients } from "./screens/clients/MesClients.js";
import { Recherche } from "./screens/clients/Recherche.js";
import { PourMonComptable } from "./screens/export/PourMonComptable.js";
import { CodeAcces } from "./screens/CodeAcces.js";
import { Connexion } from "./screens/Connexion.js";
import { Equipe } from "./screens/Equipe.js";
import { Inscription } from "./screens/Inscription.js";
import { Parcours } from "./screens/onboarding/Parcours.js";
import { CatalogueListe } from "./screens/catalog/CatalogueListe.js";
import { FicheArticle } from "./screens/catalog/FicheArticle.js";
import { Historique } from "./screens/catalog/Historique.js";
import { ReprendreMemoire } from "./screens/catalog/ReprendreMemoire.js";
import { SaisieStock } from "./screens/catalog/SaisieStock.js";
import { DevisApercu } from "./screens/quotes/DevisApercu.js";
import { DevisBrouillon, type FromDictation } from "./screens/quotes/DevisBrouillon.js";
import { DicterDevis } from "./screens/quotes/DicterDevis.js";
import { DevisSigne } from "./screens/quotes/DevisSigne.js";
import { EnvoyerDevis, type QuoteEmailForm } from "./screens/quotes/EnvoyerDevis.js";
import { DocumentSigne } from "./screens/documents/DocumentSigne.js";
import { DOC_TEXT } from "./screens/documents/documents-text.js";
import { EnvoyerDocument } from "./screens/documents/EnvoyerDocument.js";
import { MesDocuments } from "./screens/documents/MesDocuments.js";
import { DossierFiche } from "./screens/folders/DossierFiche.js";
import { EnvoyerLien } from "./screens/folders/EnvoyerLien.js";
import { FOLDER_TEXT, signedPieceText } from "./screens/folders/folders-text.js";
import { MesDossiers, NouveauDossier } from "./screens/folders/MesDossiers.js";
import { MesListes } from "./screens/folders/MesListes.js";
import { PieceDetail } from "./screens/folders/PieceDetail.js";
import { SignerDocument, type SignBase } from "./screens/documents/SignerDocument.js";
import { MesDevis } from "./screens/quotes/MesDevis.js";
import { ReglagesDevis } from "./screens/quotes/ReglagesDevis.js";
import { ClientAPaye } from "./screens/invoices/ClientAPaye.js";
import { EnvoyerFacture } from "./screens/invoices/EnvoyerFacture.js";
import { FaireAvoir } from "./screens/invoices/FaireAvoir.js";
import { FactureAcompte } from "./screens/invoices/FactureAcompte.js";
import { issueBannerText, needsCorrection, type EinvoiceCheck } from "./screens/einvoice/outgoing-label.js";
import { FactureApercu } from "./screens/invoices/FactureApercu.js";
import { FactureBrouillon } from "./screens/invoices/FactureBrouillon.js";
import { FactureEmise } from "./screens/invoices/FactureEmise.js";
import { MesFactures } from "./screens/invoices/MesFactures.js";
import { ReglagesFactures } from "./screens/invoices/ReglagesFactures.js";
import type { MicroHome } from "./screens/Accueil.js";
import { ADeclarer } from "./screens/micro/ADeclarer.js";
import { AjouterRecette } from "./screens/micro/AjouterRecette.js";
import { MesRecettes } from "./screens/micro/MesRecettes.js";
import { Analyse } from "./screens/analytics/Analyse.js";
import { AjouterFrais } from "./screens/expenses/AjouterFrais.js";
import { MesFrais } from "./screens/expenses/MesFrais.js";
import { MesSeuils } from "./screens/micro/MesSeuils.js";
import type { MicroTab } from "./screens/micro/MicroNav.js";
import { APointer } from "./screens/bank/APointer.js";
import type { BankTab } from "./screens/bank/BankNav.js";
import { ImporterReleve } from "./screens/bank/ImporterReleve.js";
import { MonDisponible } from "./screens/bank/MonDisponible.js";
import { ActiverFactures } from "./screens/einvoice/ActiverFactures.js";
import { FactureRecue } from "./screens/einvoice/FactureRecue.js";
import { FacturesRecues } from "./screens/einvoice/FacturesRecues.js";
import { MesDeclarations } from "./screens/einvoice/MesDeclarations.js";
import { FicheMission } from "./screens/missions/FicheMission.js";
import { MesMissions } from "./screens/missions/MesMissions.js";
import { MonPlanning, type SlotPick } from "./screens/planning/MonPlanning.js";
import { ReglagesPlanning } from "./screens/planning/ReglagesPlanning.js";
import { Demandes } from "./screens/requests/Demandes.js";
import { AdresseTransfert } from "./screens/requests/AdresseTransfert.js";
import { FicheDemande } from "./screens/requests/FicheDemande.js";
import { ReponseDemande } from "./screens/requests/ReponseDemande.js";
import { LienDemande } from "./screens/requests/LienDemande.js";
import { NouvelleMission } from "./screens/missions/NouvelleMission.js";
import { missionTexts } from "./screens/missions/missions-label.js";
import { createIndexedDbOfflineStore } from "./offline/indexeddb-store.js";
import { bootOffline, useOnline, FIELD_MISSIONS_KEY, fieldMissionKey, logoutEverywhere, ME_KEY, onUnauthorized, openFor, readThrough, type OfflineSession } from "./offline/session.js";
import { ConfirmerDeconnexion } from "./screens/ConfirmerDeconnexion.js";
import type { LocalDraft, OfflineStore } from "./offline/store.js";
import { saveLocalDraft } from "./offline/drafts.js";
import { CaptureButtons } from "./screens/terrain/CaptureButtons.js";
import { MesChantiersTerrain } from "./screens/terrain/MesChantiersTerrain.js";
import { MissionTerrain } from "./screens/terrain/MissionTerrain.js";
import { Reglages, type ReglageId } from "./screens/Reglages.js";
import { CommandPalette } from "./shell/CommandPalette.js";
import { einvoiceIsConnected, leavesSettings, microProfile, type MicroProfile } from "./shell/facts.js";
import type { CachedTokenStorage } from "./api/token-cache.js";
import { OrgTimeZoneContext, orgTimeZoneOf } from "./lib/org-time-zone.js";
import { LayoutContext, useWide, type Layout } from "./shell/layout.js";
import { activeNav, navModel, type NavId } from "./shell/nav.js";
import { quickActions, type QuickActionId } from "./shell/palette.js";
import { Shell } from "./shell/Shell.js";

/** Accueil du dirigeant : faits des cartes d'avant + faits du briefing et du radar (`home`, T4.2). */
interface AccueilView {
  name: "accueil";
  me: Me;
  onboarding: OnboardingState | null;
  actionsToApprove: number;
  offlineSince?: number | null;
  budget?: AiBudgetDto | null;
  micro?: MicroHome | null;
  toMatch?: number;
  toReview?: number;
  newRequests?: number;
  refused?: RefusedHome | null;
  missingEmail?: MissingEmailHome | null;
  reports?: ReportsOverviewDto | null;
  home?: HomeDto | null;
}

type View =
  | { name: "chargement" }
  | { name: "connexion"; email?: string; codeSent?: boolean }
  | { name: "inscription" }
  | { name: "code-acces" }
  | { name: "parcours"; me: Me; only?: "TAXES" | "SIGNATURE" | "IDENTITY"; then?: View }
  | AccueilView
  | { name: "mes-points"; from: AccueilView }
  | { name: "a-effacer" }
  | { name: "client-fiche"; client: ClientDto; back?: View }
  | { name: "clients"; archived: boolean }
  | { name: "client"; id: string }
  | { name: "client-nouveau" }
  | { name: "recherche"; q: string }
  | { name: "comptable"; company: string }
  | { name: "banque-import" }
  | { name: "banque-pointer" }
  | { name: "banque-dispo" }
  | { name: "recues" }
  | { name: "recue"; id: string }
  | { name: "recues-reglage" }
  | { name: "declarations"; back: "accueil" | "recues-reglage" }
  | { name: "recettes" }
  | { name: "analyse" }
  | { name: "frais" }
  | { name: "frais-ajout"; chargesVat: boolean; vatRates: number[] }
  | { name: "recette-ajout" }
  | { name: "declarer"; periodStart: string | null }
  | { name: "seuils" }
  | { name: "actions" }
  | { name: "verifier"; id: string }
  | { name: "ajuster"; action: PendingActionDto }
  | { name: "equipe"; me: Me }
  | { name: "catalogue" }
  | { name: "fiche"; item: CatalogItemAdminDto | null }
  | { name: "saisie"; item: CatalogItemAdminDto; mode: "reception" | "recount" }
  | { name: "historique"; item: CatalogItemAdminDto }
  | { name: "reprendre" }
  | { name: "devis" }
  | { name: "devis-brouillon"; quote: QuoteDetailDto | null; local?: LocalDraft | null; fromDictation?: FromDictation }
  | { name: "devis-dictee"; initialText?: string; suggestionId?: string; back?: View }
  | { name: "devis-apercu"; id: string }
  | { name: "devis-signe"; quote: QuoteDetailDto; result?: AcceptResultDto | null }
  | { name: "devis-envoi"; quote: QuoteDetailDto; initial: QuoteEmailForm | null }
  | { name: "reglages-devis" }
  | { name: "factures" }
  | { name: "facture-brouillon"; invoice: InvoiceDetailDto }
  | { name: "facture-acompte"; invoice: InvoiceDetailDto }
  | { name: "facture-apercu"; id: string }
  | { name: "facture-emise"; invoice: InvoiceDetailDto }
  | { name: "facture-avoir"; invoice: InvoiceDetailDto }
  | { name: "facture-paye"; invoice: InvoiceDetailDto }
  | { name: "facture-envoi"; invoice: InvoiceDetailDto; initial: QuoteEmailForm | null }
  | { name: "reglages-factures"; back: { name: "factures" } | { name: "facture-apercu"; id: string } }
  | { name: "terrain"; me: Me; autoOpen: boolean }
  | { name: "deconnexion"; pending: number; back: View }
  | { name: "terrain-mission"; me: Me; id: string }
  | { name: "missions" }
  | { name: "planning" }
  | { name: "planning-reglages" }
  | { name: "demandes" }
  | { name: "demande"; id: string }
  | { name: "reponse-demande"; id: string; initial?: RequestReplyProposal | null; notice?: string | null }
  | { name: "adresse-transfert" }
  | { name: "lien-demande" }
  | { name: "mission"; id: string }
  | { name: "documents" }
  | { name: "document-signer"; id: string | null; base: SignBase; fromFolder?: string }
  | { name: "document"; id: string; notice?: string | null }
  | { name: "document-envoi"; doc: ExternalDocumentDto; initial: QuoteEmailForm | null }
  | { name: "dossiers" }
  | { name: "dossier-nouveau"; clientId: string | null; missionId: string | null; back: View }
  | { name: "dossier"; id: string; notice?: string | null }
  | { name: "dossier-piece"; folder: FolderDto; pieceId: string }
  | { name: "dossier-envoi"; folder: FolderDto; initial: QuoteEmailForm | null }
  | { name: "listes-pieces"; back: View }
  | { name: "mission-form"; draft?: MissionDraft | null; mission?: AdminMissionDTO | null; slot?: SlotPick | null; back: View }
  | { name: "reglages" };

/** Nom de chaque écran (barre latérale, T4.4). */
export type ViewName = View["name"];

export interface AppProps {
  apiUrl: string;
  storage?: TokenStorage;
  /** false sur mobile : une vue web mobile ne télécharge pas de PDF (T2.2, étape 1). */
  canDownload?: boolean;
  /** Stockage hors-ligne de l'appareil (T3.2) ; IndexedDB par défaut. */
  offlineStore?: OfflineStore;
  /** « desktop » : application ordinateur, barre latérale à partir de 1024 px (T4.4). Mobile par défaut. */
  layout?: "desktop" | "mobile";
  /** Version de l'application installée (construction des pilotes) ; « dev » sinon. Jointe aux retours. */
  appVersion?: string | undefined;
}

/** Écrans d'entrée : logo centré, jamais de barre latérale (le parcours complet d'accueil en fait partie). */
/** Hors connexion, réseau présent : délai entre deux vérifications que le serveur répond (T4.4). */
const OFFLINE_RECHECK_MS = 15_000;
const ENTRY_VIEWS = new Set<View["name"]>(["connexion", "inscription", "code-acces"]);
/** Écrans sans barre latérale, même pour un dirigeant sur ordinateur. */
const NO_SHELL_VIEWS = new Set<View["name"]>(["chargement", "connexion", "inscription", "code-acces", "terrain", "terrain-mission"]);

const acceptKey = (quoteId: string) => `devis-accord-${quoteId}`;
/** Listes vers lesquelles reviennent les écrans de pièces (devis, factures, dossiers…). */
const LIST_VIEWS = new Set<View["name"]>(["devis", "factures", "dossiers", "missions", "documents", "recues"]);
/** Actions sur une facture en délai d'annulation (rien n'est envoyé au serveur avant la fin des 5 s). */
type InvoiceStep = "emission" | "avoir" | "correction" | "paiement";
/** Brouillon : une facture d'acompte s'ouvre sur son choix de montant, les autres sur leurs lignes. */
const draftView = (invoice: InvoiceDetailDto): View => (invoice.kind === "ACOMPTE" ? { name: "facture-acompte", invoice } : { name: "facture-brouillon", invoice });
const invoiceKey = (step: InvoiceStep, invoiceId: string) => `facture-${step}-${invoiceId}`;
const INVOICE_PENDING_TEXT: Record<InvoiceStep, string> = {
  emission: "Émission en cours…",
  avoir: "Avoir en cours d'émission…",
  correction: "Correction en cours…",
  paiement: "Paiement en cours d'enregistrement…",
};

/** Jour de l'appareil, « 2026-12-14 » (date des travaux proposée pour une nouvelle facture, modifiable). */
function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Navigation simple par état (pas de routeur en T0.2). */
export function App({ apiUrl, storage, canDownload = true, offlineStore, layout = "mobile", appVersion }: AppProps) {
  const api = useMemo(() => createApiClient(apiUrl, storage ?? window.localStorage), [apiUrl, storage]);
  /** Attend l'écriture du jeton sur le téléphone, s'il y en a une en cours (T4.3 1c, ADR-049). */
  const flushToken = () => (storage as Partial<CachedTokenStorage> | undefined)?.flush?.() ?? Promise.resolve();
  const backing = useMemo(() => offlineStore ?? createIndexedDbOfflineStore(), [offlineStore]);
  /** Session hors-ligne de la personne connectée (T3.2) : sa file d'envoi, ses brouillons, son cache. */
  const [offline, setOffline] = useState<OfflineSession | null>(null);
  const offlineRef = useRef<OfflineSession | null>(null);
  const [view, setViewState] = useState<View>({ name: "chargement" });
  /**
   * Classeur (ADR-043) : une pièce ouverte depuis la fiche client ou la recherche y revient par « Retour ». Les écrans
   * existants reviennent à leur liste ; ce retour-là est redirigé une fois vers l'écran d'origine.
   */
  const returnTo = useRef<View | null>(null);
  const lastQuery = useRef("");
  /**
   * Réglage ouvert depuis l'écran « Réglages » (T4.4) : son « Retour » (vers sa liste habituelle, nommée ici) revient une
   * fois à « Réglages ».
   */
  const fromSettings = useRef<ReadonlySet<View["name"]> | null>(null);
  /** Compteur de navigations (T4.4) : un accueil encore en chargement ne recouvre pas un écran ouvert entre-temps. */
  const navSeq = useRef(0);
  const setView = (v: View | ((prev: View) => View)) => {
    if (typeof v !== "function") {
      // Seule une vraie navigation compte : une mise à jour sur place (relecture, stock…) ne change pas d'écran.
      navSeq.current += 1;
      const settings = fromSettings.current;
      if (settings && settings.has(v.name)) {
        fromSettings.current = null;
        return setViewState({ name: "reglages" });
      }
      if (v.name === "accueil" || v.name === "reglages") fromSettings.current = null;
      const back = returnTo.current;
      if (back && LIST_VIEWS.has(v.name)) {
        returnTo.current = null;
        return setViewState(back);
      }
      if (v.name === "accueil" || v.name === "client" || v.name === "recherche" || v.name === "demandes") returnTo.current = null;
    }
    setViewState(v);
  };
  /**
   * Navigation après un chargement (T4.4) : l'écran n'est ouvert que si la personne n'en a pas choisi un autre entre-temps
   * (clic dans la barre ou la palette pendant l'attente du serveur).
   */
  const navLater = () => {
    const seq = navSeq.current;
    return {
      stale: () => navSeq.current !== seq,
      go: (v: View) => {
        if (navSeq.current === seq) setView(v);
      },
    };
  };
  /** Personne connectée (T4.4) : barre latérale, rôle. Posée à l'ouverture et hors ligne, effacée à la déconnexion. */
  const [me, setMe] = useState<Me | null>(null);
  /** Hors connexion depuis (serveur injoignable ou réseau coupé) ; null en ligne (T4.4, ADR-039). */
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  /** Plateforme de facture électronique branchée : « Mes déclarations » dans la barre (T4.4). */
  const [einvoiceConnected, setEinvoiceConnected] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** Fenêtre « Faire un retour » (pilotes, 18/12) : par-dessus l'écran ouvert, qui reste tel quel. */
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const wide = useWide();
  // Envois validés en délai d'annulation (bandeau), et message bref après coup.
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  /** Étapes dont le bandeau est fini mais dont la réponse du serveur n'est pas encore arrivée. */
  const [inFlight, setInFlight] = useState<string[]>([]);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "info" } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  /** Profil micro-entrepreneur confirmé (T2.4) : TVA facturée, activité mixte, vente. Null sinon. */
  const [micro, setMicro] = useState<MicroProfile | null>(null);
  /** Métier choisi (T1.1) : libellé des missions, « Chantier », « Intervention »… (T3.1). */
  const [pack, setPack] = useState<TradePack | null>(null);
  const messageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Saisies de stock (T2.1) et accords de devis (T2.2) en attente : enregistrés par l'écran à la fin des 5 s, sauf [Annuler].
  const localPending = useRef(new Map<string, () => Promise<void>>());
  // Envois de devis validés (T2.2 étape 2) : [Annuler] les écarte et rouvre l'écran d'envoi, rempli à l'identique.
  const quoteEmails = useRef(new Map<string, { quote: QuoteDetailDto; form: QuoteEmailForm }>());
  // Envois de factures et d'avoirs validés (T2.3) : même règle que le devis.
  const invoiceEmails = useRef(new Map<string, { invoice: InvoiceDetailDto; form: QuoteEmailForm }>());
  /** Envois de documents signés en délai d'annulation (T3.3). */
  const documentEmails = useRef(new Map<string, { doc: ExternalDocumentDto; form: QuoteEmailForm }>());
  /** Envois du lien de dépôt en délai d'annulation (T3.3 étape 2). */
  const folderEmails = useRef(new Map<string, { folder: FolderDto; form: QuoteEmailForm }>());
  // Statuts de factures reçues (T2.4 étape 3a) : demandés au serveur, qui envoie 5 s plus tard ; [Annuler] les retire.
  const receivedStatuses = useRef(new Map<string, string>());

  function flash(text: string, tone: "ok" | "info") {
    setMessage({ text, tone });
    clearTimeout(messageTimer.current);
    messageTimer.current = setTimeout(() => setMessage(null), 3000);
  }

  function onApproved(action: PendingActionDto) {
    // Compte à rebours local de 5 s à partir de la réponse (l'horloge de l'appareil peut différer du serveur).
    setScheduled((list) => [...list.filter((s) => s.id !== action.id), { id: action.id, deadline: Date.now() + 5000 }]);
    setView({ name: "actions" });
  }

  function scheduleStock(item: CatalogItemAdminDto, mode: "reception" | "recount", quantity: string, note: string) {
    const id = `stock-${crypto.randomUUID()}`;
    localPending.current.set(id, async () => {
      const updated = await (mode === "reception" ? api.reception(item.id, quantity, note || undefined) : api.recount(item.id, quantity, note || undefined));
      flash("Enregistré.", "ok");
      setView((v) => (v.name === "fiche" && v.item?.id === updated.id ? { name: "fiche", item: updated } : v));
    });
    setScheduled((list) => [...list, { id, deadline: Date.now() + 5000, label: "Enregistrement programmé" }]);
    setView({ name: "fiche", item });
  }

  /** « Le client a accepté » : rien n'est enregistré avant la fin des 5 s (bandeau [Annuler]), comme le stock. */
  function scheduleAccept(quote: QuoteDetailDto) {
    const id = acceptKey(quote.id);
    localPending.current.set(id, async () => {
      const result = await api.acceptQuote(quote.id);
      const fresh = await api.quote(quote.id);
      flash(result.alreadyAccepted ? "Ce devis était déjà accepté." : "Accord du client enregistré.", "ok");
      setView((v) => (v.name === "devis-signe" && v.quote.id === quote.id ? { name: "devis-signe", quote: fresh, result } : v));
    });
    setScheduled((list) => [...list, { id, deadline: Date.now() + 5000, label: "Accord programmé" }]);
  }

  function scheduleDocumentEmail(doc: ExternalDocumentDto, actionId: string, form: QuoteEmailForm) {
    documentEmails.current.set(actionId, { doc, form });
    setScheduled((list) => [...list, { id: actionId, deadline: Date.now() + 5000, label: DOC_TEXT.sendScheduled }]);
    setView({ name: "document", id: doc.id });
  }

  function scheduleFolderEmail(folder: FolderDto, actionId: string, form: QuoteEmailForm) {
    folderEmails.current.set(actionId, { folder, form });
    setScheduled((list) => [...list, { id: actionId, deadline: Date.now() + 5000, label: FOLDER_TEXT.sendScheduled }]);
    setView({ name: "dossier", id: folder.id });
  }

  function scheduleQuoteEmail(quote: QuoteDetailDto, actionId: string, form: QuoteEmailForm) {
    quoteEmails.current.set(actionId, { quote, form });
    setScheduled((list) => [...list, { id: actionId, deadline: Date.now() + 5000, label: "Envoi du devis programmé" }]);
    setView({ name: "devis-signe", quote });
  }

  /**
   * Le worker envoie juste après le délai : on relit le devis un peu plus tard pour afficher « Envoyé le … »,
   * jusqu'à 3 fois si l'envoi n'est pas encore terminé (worker plus lent).
   */
  function refreshQuoteLater(quoteId: string, sentBefore: string | null = null, attempt = 0) {
    const delays = [2500, 5000, 10_000];
    setTimeout(() => {
      void api.quote(quoteId).then(
        (fresh) => {
          setView((v) => (v.name === "devis-signe" && v.quote.id === quoteId ? { ...v, quote: fresh } : v));
          const done = fresh.lastEmail !== null && fresh.lastEmail.at !== sentBefore;
          if (!done && attempt + 1 < delays.length) refreshQuoteLater(quoteId, sentBefore, attempt + 1);
        },
        () => undefined,
      );
    }, delays[attempt]);
  }

  /**
   * Émission, avoir, correction et paiement (T2.3) : le bandeau de 5 s passe d'abord ; rien n'est envoyé au serveur
   * avant sa fin, et [Annuler] n'enregistre rien. Le serveur reste seul à numéroter et à figer.
   */
  function scheduleInvoiceStep(step: InvoiceStep, invoice: InvoiceDetailDto, label: string, run: () => Promise<void>) {
    const id = invoiceKey(step, invoice.id);
    localPending.current.set(id, async () => {
      try {
        await run();
      } catch (e) {
        flash(errorMessage(e, "facture"), "info");
        const fresh = await api.invoice(invoice.id).catch(() => null);
        if (fresh) setView((v) => ("invoice" in v && v.invoice.id === invoice.id) || (v.name === "facture-apercu" && v.id === invoice.id) ? (fresh.status === "BROUILLON" ? { name: "facture-apercu", id: fresh.id } : { name: "facture-emise", invoice: fresh }) : v);
      }
    });
    setScheduled((list) => [...list, { id, deadline: Date.now() + 5000, label }]);
  }

  function scheduleIssue(invoice: InvoiceDetailDto, route: EinvoiceCheck["route"] | null) {
    // Un seul bandeau de 5 s (ADR-028) : son texte annonce l'envoi par la plateforme ; le dépôt part aussitôt après.
    scheduleInvoiceStep("emission", invoice, issueBannerText(route), async () => {
      const issued = await api.issueInvoice(invoice.id, { updatedAt: invoice.updatedAt, totalTtcCents: invoice.totalTtcCents });
      flash(`Facture ${issued.number ?? ""} émise.`, "ok");
      setView((v) => (v.name === "facture-apercu" && v.id === invoice.id ? { name: "facture-emise", invoice: issued } : v));
    });
  }

  function scheduleCredit(invoice: InvoiceDetailDto, req: CreditNoteRequest) {
    scheduleInvoiceStep("avoir", invoice, "Avoir programmé", async () => {
      const avoir = await api.creditNote(invoice.id, req);
      flash(`Avoir ${avoir.number ?? ""} émis.`, "ok");
      setView((v) => (v.name === "facture-emise" && v.invoice.id === invoice.id ? { name: "facture-emise", invoice: avoir } : v));
    });
    setView({ name: "facture-emise", invoice });
  }

  function scheduleCorrect(invoice: InvoiceDetailDto) {
    scheduleInvoiceStep("correction", invoice, "Correction programmée", async () => {
      const copy = await api.correctInvoice(invoice.id);
      flash("Avoir émis. Copie prête à corriger.", "ok");
      setView((v) => (v.name === "facture-emise" && v.invoice.id === invoice.id ? draftView(copy) : v));
    });
  }

  function schedulePayment(invoice: InvoiceDetailDto, req: PaymentRequest) {
    scheduleInvoiceStep("paiement", invoice, "Paiement programmé", async () => {
      const fresh = await api.recordPayment(invoice.id, req);
      flash("Paiement enregistré.", "ok");
      setView((v) => (v.name === "facture-emise" && v.invoice.id === invoice.id ? { name: "facture-emise", invoice: fresh } : v));
    });
    setView({ name: "facture-emise", invoice });
  }

  function scheduleInvoiceEmail(invoice: InvoiceDetailDto, actionId: string, form: QuoteEmailForm) {
    invoiceEmails.current.set(actionId, { invoice, form });
    setScheduled((list) => [...list, { id: actionId, deadline: Date.now() + 5000, label: invoice.kind === "AVOIR" ? "Envoi de l'avoir programmé" : "Envoi de la facture programmé" }]);
    setView({ name: "facture-emise", invoice });
  }

  /** Comme pour le devis : relit la facture après le délai pour afficher « Envoyée le … ». */
  function refreshInvoiceLater(invoiceId: string, sentBefore: string | null = null, attempt = 0) {
    const delays = [2500, 5000, 10_000];
    setTimeout(() => {
      void api.invoice(invoiceId).then(
        (fresh) => {
          setView((v) => (v.name === "facture-emise" && v.invoice.id === invoiceId ? { ...v, invoice: fresh } : v));
          const done = fresh.lastEmail !== null && fresh.lastEmail.at !== sentBefore;
          if (!done && attempt + 1 < delays.length) refreshInvoiceLater(invoiceId, sentBefore, attempt + 1);
        },
        () => undefined,
      );
    }, delays[attempt]);
  }

  /** C'est bon, Refuser, Je l'ai payée (T2.4 étape 3a) : le serveur enregistre et envoie 5 s plus tard, sauf [Annuler]. */
  async function scheduleReceivedStatus(invoice: Pick<ReceivedInvoiceDetailDto, "id">, body: StatusRequestBody) {
    try {
      const r = await api.sendReceivedStatus(invoice.id, body);
      const id = `recue-${r.requestId}`;
      receivedStatuses.current.set(id, invoice.id);
      const label = body.kind === "VALIDEE" ? "Validation envoyée dans 5 secondes" : body.kind === "PAYEE" ? "Paiement envoyé dans 5 secondes" : "Refus envoyé dans 5 secondes";
      setScheduled((list) => [...list, { id, deadline: Date.now() + 5000, label }]);
    } catch (e) {
      flash(errorMessage(e, "recues"), "info");
      setRefreshKey((n) => n + 1);
    }
  }

  function receivedPending(invoiceId: string): boolean {
    return scheduled.some((x) => receivedStatuses.current.get(x.id) === invoiceId);
  }

  function invoicePending(invoiceId: string): string | null {
    for (const step of ["emission", "avoir", "correction", "paiement"] as const) if (isPending(invoiceKey(step, invoiceId))) return INVOICE_PENDING_TEXT[step];
    if (scheduled.some((x) => invoiceEmails.current.get(x.id)?.invoice.id === invoiceId)) return "Envoi au client en cours…";
    return null;
  }

  async function newInvoice() {
    const nav = navLater();
    const settings = await api.invoiceSettings();
    const invoice = await api.createInvoice({ clientId: null, site: null, operationDate: deviceToday(), purchaseOrder: null, paymentDays: settings.paymentDays, note: null, lines: [] });
    nav.go({ name: "facture-brouillon", invoice });
  }

  async function openInvoice(id: string) {
    const nav = navLater();
    try {
      const invoice = await api.invoice(id);
      nav.go(invoice.status === "BROUILLON" ? draftView(invoice) : { name: "facture-emise", invoice });
    } catch (e) {
      flash(errorMessage(e, "facture"), "info");
    }
  }

  /** T3.2 (§ 6) : un nouveau devis naît sur l'appareil, puis part au serveur (même hors ligne). */
  async function newQuote(clientId: string | null = null) {
    const nav = navLater();
    const session = offlineRef.current;
    if (!session) throw new Error("Session pas prête.");
    const { value: settings } = await readThrough(session, "quote-settings", () => api.quoteSettings());
    const local = await saveLocalDraft(
      session.store,
      { localDraftId: crypto.randomUUID(), quoteId: null, baseEditedAt: null, input: { clientId, site: null, note: null, validityDays: settings.validityDays, depositBp: settings.depositBp, lines: [] } },
      Date.now(),
    );
    session.notify();
    session.engine.kick();
    nav.go({ name: "devis-brouillon", quote: null, local });
  }

  async function openQuote(id: string) {
    const nav = navLater();
    try {
      const session = offlineRef.current;
      const local = session ? ((await session.store.drafts.list()).find((d) => d.quoteId === id) ?? null) : null;
      // Sans réseau, un brouillon jamais ouvert en ligne n'a pas sa fiche en cache : celle de l'appareil suffit.
      const quote = session ? await readThrough(session, `quote:${id}`, () => api.quote(id)).then((r) => r.value, (e: unknown) => (local ? null : Promise.reject(e))) : await api.quote(id);
      if (!quote) return nav.go({ name: "devis-brouillon", quote: null, local });
      nav.go(quote.status === "BROUILLON" || local?.dirty ? { name: "devis-brouillon", quote, local } : { name: "devis-signe", quote });
    } catch (e) {
      flash(errorMessage(e), "info");
    }
  }

  /** Brouillon de l'appareil pas encore sur le serveur (ou en copie) : ouvert tel quel. */
  function openLocalDraft(local: LocalDraft) {
    setView({ name: "devis-brouillon", quote: null, local });
  }

  function isPending(id: string): boolean {
    return scheduled.some((x) => x.id === id) || inFlight.includes(id);
  }

  async function runLocal(id: string, run: () => Promise<void>) {
    // L'étape reste « en cours » jusqu'à la réponse du serveur : les boutons ne reviennent pas avant.
    setInFlight((list) => [...list, id]);
    setScheduled((list) => list.filter((s) => s.id !== id));
    try {
      await run();
    } catch (e) {
      flash(errorMessage(e), "info");
    } finally {
      setInFlight((list) => list.filter((x) => x !== id));
    }
    setRefreshKey((n) => n + 1);
  }

  async function cancelScheduled(id: string) {
    if (localPending.current.delete(id)) {
      setScheduled((list) => list.filter((s) => s.id !== id));
      flash("Annulé : rien n'a été enregistré.", "info");
      return;
    }
    setScheduled((list) => list.filter((s) => s.id !== id));
    const quoteEmail = quoteEmails.current.get(id);
    if (quoteEmail) {
      quoteEmails.current.delete(id);
      try {
        await api.cancelAction(id);
        await api.rejectAction(id);
        flash("Envoi annulé : rien n'est parti.", "info");
        setView({ name: "devis-envoi", quote: quoteEmail.quote, initial: quoteEmail.form });
      } catch (e) {
        flash(e instanceof ApiError && e.code === "TROP_TARD" ? "Trop tard, c'est déjà parti." : "Une erreur est survenue. Réessayez.", "info");
        refreshQuoteLater(quoteEmail.quote.id, quoteEmail.quote.lastEmail?.at ?? null);
      }
      return;
    }
    const documentEmail = documentEmails.current.get(id);
    if (documentEmail) {
      documentEmails.current.delete(id);
      try {
        await api.cancelAction(id);
        await api.rejectAction(id);
        flash("Envoi annulé : rien n'est parti.", "info");
        setView({ name: "document-envoi", doc: documentEmail.doc, initial: documentEmail.form });
      } catch (e) {
        flash(e instanceof ApiError && e.code === "TROP_TARD" ? "Trop tard, c'est déjà parti." : "Une erreur est survenue. Réessayez.", "info");
      }
      return;
    }
    const folderEmail = folderEmails.current.get(id);
    if (folderEmail) {
      folderEmails.current.delete(id);
      try {
        await api.cancelAction(id);
        await api.rejectAction(id);
        flash("Envoi annulé : rien n'est parti.", "info");
        setView({ name: "dossier-envoi", folder: folderEmail.folder, initial: folderEmail.form });
      } catch (e) {
        flash(e instanceof ApiError && e.code === "TROP_TARD" ? "Trop tard, c'est déjà parti." : "Une erreur est survenue. Réessayez.", "info");
      }
      return;
    }
    const receivedId = receivedStatuses.current.get(id);
    if (receivedId) {
      receivedStatuses.current.delete(id);
      try {
        await api.cancelReceivedStatus(receivedId);
        flash("Annulé : rien n'est parti.", "info");
      } catch (e) {
        flash(errorMessage(e, "recues"), "info");
      }
      setRefreshKey((n) => n + 1);
      return;
    }
    const invoiceEmail = invoiceEmails.current.get(id);
    if (invoiceEmail) {
      invoiceEmails.current.delete(id);
      try {
        await api.cancelAction(id);
        await api.rejectAction(id);
        flash("Envoi annulé : rien n'est parti.", "info");
        setView({ name: "facture-envoi", invoice: invoiceEmail.invoice, initial: invoiceEmail.form });
      } catch (e) {
        flash(e instanceof ApiError && e.code === "TROP_TARD" ? "Trop tard, c'est déjà parti." : "Une erreur est survenue. Réessayez.", "info");
        refreshInvoiceLater(invoiceEmail.invoice.id, invoiceEmail.invoice.lastEmail?.at ?? null);
      }
      return;
    }
    try {
      await api.cancelAction(id);
      flash("Envoi annulé.", "info");
    } catch (e) {
      flash(e instanceof ApiError && e.code === "TROP_TARD" ? "Trop tard, c'est déjà parti." : "Une erreur est survenue. Réessayez.", "info");
    }
    setRefreshKey((n) => n + 1);
  }

  function elapsed(id: string) {
    const run = localPending.current.get(id);
    if (run) {
      localPending.current.delete(id);
      void runLocal(id, run);
      return;
    }
    setScheduled((list) => list.filter((s) => s.id !== id));
    flash("Envoyé.", "ok");
    const quoteEmail = quoteEmails.current.get(id);
    if (quoteEmail) {
      quoteEmails.current.delete(id);
      refreshQuoteLater(quoteEmail.quote.id, quoteEmail.quote.lastEmail?.at ?? null);
    }
    if (documentEmails.current.delete(id)) {
      // L'envoi part juste après le délai : l'état « Envoyé » est relu un peu plus tard.
      for (const ms of [2500, 6000]) setTimeout(() => setRefreshKey((n) => n + 1), ms);
    }
    if (folderEmails.current.delete(id)) {
      // L'envoi part juste après le délai : la date de partage du lien est relue un peu plus tard.
      for (const ms of [2500, 6000]) setTimeout(() => setRefreshKey((n) => n + 1), ms);
    }
    if (receivedStatuses.current.delete(id)) {
      // L'envoi se fait en tâche de fond juste après le délai : l'écran est relu un peu plus tard.
      for (const ms of [1500, 4000]) setTimeout(() => setRefreshKey((n) => n + 1), ms);
    }
    const invoiceEmail = invoiceEmails.current.get(id);
    if (invoiceEmail) {
      invoiceEmails.current.delete(id);
      refreshInvoiceLater(invoiceEmail.invoice.id, invoiceEmail.invoice.lastEmail?.at ?? null);
    }
    setRefreshKey((n) => n + 1);
  }

  /** Après la connexion : le dirigeant passe par le parcours d'inscription tant qu'il n'est pas terminé. */
  /** Mes chiffres (T2.4) : ajout, annulation et « J'ai déclaré » partent après les 5 s du bandeau [Annuler]. */
  function scheduleMicro(id: string, label: string, done: string, run: () => Promise<unknown>) {
    localPending.current.set(id, async () => {
      try {
        await run();
        flash(done, "ok");
      } catch (e) {
        flash(errorMessage(e, "chiffres"), "info");
      }
      setRefreshKey((n) => n + 1);
    });
    setScheduled((list) => [...list, { id, deadline: Date.now() + 5000, label }]);
  }
  /** Ma banque (T2.4 étape 2) : import, pointage et « déjà payé » partent après les 5 s du bandeau [Annuler]. */
  function scheduleBank(id: string, label: string, done: string, run: () => Promise<unknown>) {
    localPending.current.set(id, async () => {
      try {
        await run();
        flash(done, "ok");
      } catch (e) {
        flash(errorMessage(e, "banque"), "info");
      }
      setRefreshKey((n) => n + 1);
    });
    setScheduled((list) => [...list, { id, deadline: Date.now() + 5000, label }]);
  }
  const bankTab = (t: BankTab) => setView(t === "importer" ? { name: "banque-import" } : t === "pointer" ? { name: "banque-pointer" } : { name: "banque-dispo" });
  /** Identifiants en délai [Annuler] qui commencent par ce préfixe, sans le préfixe. */
  const pendingWith = (prefix: string) => scheduled.map((x) => x.id).filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
  const microTab = (t: MicroTab) => setView(t === "recettes" ? { name: "recettes" } : t === "declarer" ? { name: "declarer", periodStart: null } : { name: "seuils" });

  /** Cartes « Mes chiffres » de l'accueil : déclaration à faire (la plus ancienne non notée) et seuils. */
  async function microHome(): Promise<MicroHome | null> {
    const today = deviceToday();
    let declaration = await api.microDeclaration().catch(() => null);
    const late = declaration?.undeclared[0];
    if (declaration && late && late.start !== declaration.period.start) declaration = await api.microDeclaration(late.start).catch(() => declaration);
    const thresholds = await api.microThresholds().catch(() => null);
    return { today, declaration, thresholds };
  }

  /** Ouvre une pièce depuis la fiche client ou la recherche ; « Retour » y ramène. */
  function openFrom(back: View, open: () => void) {
    open();
    returnTo.current = back;
  }
  function openLine(clientId: string, section: OverviewSection, l: OverviewLine) {
    const back: View = { name: "client", id: clientId };
    openFrom(back, () => {
      if (section === "QUOTES") void openQuote(l.id);
      else if (section === "INVOICES") void openInvoice(l.id);
      else if (section === "FOLDERS") setView({ name: "dossier", id: l.id });
      else if (section === "MISSIONS") setView({ name: "mission", id: l.id });
      else setView({ name: "document", id: l.id });
    });
  }
  function openFound(q: string, group: SearchGroup, i: SearchItem) {
    if (group === "CLIENTS") return setView({ name: "client", id: i.id });
    openFrom({ name: "recherche", q }, () => {
      if (group === "QUOTES") void openQuote(i.id);
      else if (group === "INVOICES") void openInvoice(i.id);
      else if (group === "RECEIVED") setView({ name: "recue", id: i.id });
      else if (group === "FOLDERS") setView({ name: "dossier", id: i.id });
      else if (group === "MISSIONS") setView({ name: "mission", id: i.id });
      else setView({ name: "document", id: i.id });
    });
  }

  /** Fiche d'un client (carte « relance attend l'email du client », T2.5), y compris un client archivé. */
  async function openClient(id: string) {
    const nav = navLater();
    try {
      const all = [...(await api.clients()), ...(await api.clients(true))];
      const client = all.find((c) => c.id === id);
      if (client) nav.go({ name: "client-fiche", client });
      else flash("Ce client est introuvable.", "info");
    } catch (e) {
      flash(errorMessage(e), "info");
    }
  }

  /** Ouvre la base de la personne connectée (une seule à la fois), T3.2. */
  async function ensureOffline(me: Me): Promise<OfflineSession> {
    const cur = offlineRef.current;
    if (cur && cur.userId === me.user.id) return cur;
    cur?.close();
    return keepSession(await openFor(backing, me, api, sessionExpired));
  }
  function keepSession(session: OfflineSession): OfflineSession {
    offlineRef.current = session;
    setOffline(session);
    return session;
  }
  /** 401 (session expirée ou révoquée) : cache effacé, file verrouillée, écran de connexion (§ 4.2). */
  function sessionExpired() {
    const session = offlineRef.current;
    offlineRef.current = null;
    setOffline(null);
    setPaletteOpen(false);
    void onUnauthorized(backing, session)
      .finally(() => flushToken())
      .finally(() => {
        setMe(null);
        setOfflineSince(null);
        setView({ name: "connexion" });
      });
  }
  // Un 401 reçu par n'importe quel écran ferme la session et verrouille la base (revue I6, § 4.2).
  const expiredRef = useRef(sessionExpired);
  expiredRef.current = sessionExpired;
  useEffect(() => api.onUnauthorized(() => expiredRef.current()), [api]);
  // Accueil réduit (hors connexion) : au retour du réseau, l'accueil complet revient de lui-même.
  const online = useOnline();
  const offlineHome = view.name === "accueil" && view.offlineSince != null;
  useEffect(() => {
    if (online && offlineHome) return void enter();
  }, [online]);
  // Serveur injoignable alors que l'appareil se dit en ligne (T4.4) : aucun évènement « online » n'arrivera. Tant que
  // l'app est hors connexion et le réseau présent, on revérifie que le serveur répond (toutes les 15 s et au retour au
  // premier plan) ; dès qu'il répond, l'accueil complet revient, ou la barre se réactive ailleurs.
  const offlineKnown = offlineSince !== null;
  const recheckRef = useRef<() => void>(() => undefined);
  recheckRef.current = () =>
    void api.me().then(
      () => {
        if (view.name === "accueil" && view.offlineSince != null) void enter();
        else setOfflineSince(null);
      },
      () => undefined,
    );
  useEffect(() => {
    if (!online || !offlineKnown) return;
    if (view.name !== "accueil") recheckRef.current();
    const timer = window.setInterval(() => recheckRef.current(), OFFLINE_RECHECK_MS);
    const onVisible = () => document.visibilityState === "visible" && recheckRef.current();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [online, offlineKnown]);
  // Accueil en ligne : relu au retour au premier plan et à la prochaine bascule (07 h 30 / 16 h 30), jamais hors ligne.
  const [homeTick, setHomeTick] = useState(0);
  /** Heure (appareil) de réception du dernier `home` : la minuterie retranche le temps déjà passé. */
  const homeAt = useRef(Date.now());
  const onlineHome = view.name === "accueil" && view.offlineSince == null && online;
  const homeData = view.name === "accueil" ? (view.home ?? null) : null;
  useEffect(() => {
    if (!onlineHome) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshHome();
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setTimeout(() => void refreshHome(), homeRefreshDelay(homeData, Date.now() - homeAt.current));
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(timer);
    };
  }, [onlineHome, homeData?.serverNow, homeTick]);
  /** Démarrage ou retour sans réseau : écrans réduits, sur ce qui est en cache. */
  function goOffline(me: Me, fetchedAt: number | null, stay = false) {
    setPack(me.organization.tradePack);
    setMe(me);
    setOfflineSince(fetchedAt ?? Date.now());
    // Écran choisi pendant le chargement (T4.4) : il reste, la barre passe seulement en mode hors connexion.
    if (stay) return;
    if (me.role !== "ADMIN") return setView({ name: "terrain", me, autoOpen: true });
    setView({ name: "accueil", me, onboarding: null, actionsToApprove: 0, offlineSince: fetchedAt ?? Date.now() });
  }
  /** « Me déconnecter » : prévient si des envois ou des brouillons ne sont pas partis (ils seraient perdus). */
  async function askLogout(from: View) {
    // Déjà sur la confirmation (« Me déconnecter » de la barre) : « Rester » ramène à l'écran d'avant, pas à elle-même.
    const back = from.name === "deconnexion" ? from.back : from;
    const s = offlineRef.current;
    const pending = s ? (await s.store.outbox.countUnsent().catch(() => 0)) + (await s.store.drafts.list().catch(() => [])).filter((d) => d.dirty || d.state !== "SYNCHRONISE").length : 0;
    if (pending > 0) return setView({ name: "deconnexion", pending, back });
    await logout();
  }
  async function logout() {
    const session = offlineRef.current;
    offlineRef.current = null;
    setOffline(null);
    setPaletteOpen(false);
    await logoutEverywhere({ backing, api, session });
    // Téléphone (T4.3 1c) : l'écran de connexion n'arrive qu'une fois le jeton effacé de l'appareil.
    await flushToken();
    // La barre reste jusqu'à l'écran de connexion : l'écran courant ne repasse pas en colonne entre-temps.
    setMe(null);
    setOfflineSince(null);
    setView({ name: "connexion" });
  }

  /** Faits des cartes d'avant, lus dans la vue de l'accueil. */
  function accueilFacts(v: AccueilView) {
    return { onboarding: v.onboarding, actionsToApprove: v.actionsToApprove, micro: v.micro ?? null, refused: v.refused ?? null, missingEmail: v.missingEmail ?? null, reports: v.reports ?? null, toReview: v.toReview ?? 0, toMatch: v.toMatch ?? 0, newRequests: v.newRequests ?? 0, budget: v.budget ?? null };
  }
  function dismissBudget(v: AccueilView) {
    if (v.budget) window.localStorage.setItem(budgetCardKey(v.budget), "1");
    setView((cur) => (cur.name === "accueil" ? { ...cur, budget: null } : cur.name === "mes-points" ? { ...cur, from: { ...cur.from, budget: null } } : cur));
  }
  /** Le geste d'une carte (liste fermée, ADR-046). */
  async function homeTarget(t: HomeTarget, v: AccueilView) {
    const later = navLater();
    try {
      switch (t.screen) {
        case "actions":
          return setView({ name: "actions" });
        case "taux":
          return setView({ name: "parcours", me: v.me, only: "TAXES" });
        case "signature":
          return setView({ name: "parcours", me: v.me, only: "SIGNATURE" });
        case "demandes":
          return setView({ name: "demandes" });
        case "demande":
          return setView({ name: "demande", id: t.id });
        case "facture":
          return void openInvoice(t.id);
        case "factures-refusees":
          return v.refused && v.refused.labels.length === 1 ? void openInvoice(v.refused.firstId) : setView({ name: "factures" });
        case "relance-email":
          return v.missingEmail ? void openClient(v.missingEmail.firstClientId) : undefined;
        case "declarations":
          return setView({ name: "declarations", back: "accueil" });
        case "recues":
          return setView({ name: "recues" });
        case "pointer":
          return bankTab("pointer");
        case "chiffres":
          return microTab(t.tab);
        case "planning":
          return setView({ name: "planning" });
        case "missions":
          return setView({ name: "missions" });
        case "mission":
          return setView({ name: "mission", id: t.id });
        case "devis-liste":
          return setView({ name: "devis" });
        case "devis":
          return void openQuote(t.id);
        case "envoyer-devis":
          return later.go({ name: "devis-envoi", quote: await api.quote(t.id), initial: null });
        case "facturer":
          return later.go({ name: "facture-brouillon", invoice: await api.invoiceFromQuote(t.quoteId) });
        case "dossiers":
          return setView({ name: "dossiers" });
        case "dossier":
          return setView({ name: "dossier", id: t.id });
        case "a-effacer":
          return setView({ name: "a-effacer" });
        case "prevenir": {
          // Au clic seulement : un brouillon à valider ; celui du jour déjà validé n'est jamais rouvert.
          const r = await api.delayNotice(t.missionId);
          if (r.status === "PENDING_APPROVAL") return later.go({ name: "verifier", id: r.actionId });
          flash(r.status === "DONE" ? HOME_TEXT.noticeSent : HOME_TEXT.noticeScheduled, "info");
          return;
        }
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "EMAIL_MANQUANT") return flash(HOME_TEXT.noticeNoEmail, "info");
      if (e instanceof ApiError && (e.code === "MISSION_CLOSE" || e.code === "PAS_AUJOURD_HUI")) {
        flash(e.code === "MISSION_CLOSE" ? HOME_TEXT.noticeClosed : HOME_TEXT.noticeNotToday, "info");
        return void refreshHome();
      }
      flash(errorMessage(e), "info");
    }
  }
  /** « Masquer jusqu'à demain » : par sujet (20 au plus par envoi), puis l'accueil est relu. */
  async function hideCard(c: HomeCandidate) {
    const subjects = subjectsOf(c);
    try {
      for (let i = 0; i < subjects.length; i += 20) await api.hideHome(c.family, subjects.slice(i, i + 20));
    } catch (e) {
      flash(errorMessage(e), "info");
    }
    await refreshHome();
  }
  /** Relecture légère de l'accueil (bascule 07 h 30 / 16 h 30, retour au premier plan, masquage) ; erreurs ignorées. */
  async function refreshHome() {
    const [home, actions, requests] = await Promise.all([api.home().catch(() => null), api.actions().catch(() => null), api.requestsCount().catch(() => null)]);
    if (home) homeAt.current = Date.now();
    const fresh = { home, actionsToApprove: actions ? actions.toApprove.filter((a) => a.status === "PENDING_APPROVAL").length : null, newRequests: requests ? requests.nouvelles : null };
    setView((cur) => refreshedView(cur, fresh));
    setHomeTick((n) => n + 1);
  }

  async function enter() {
    // Barre latérale (T4.4) : un clic sur une autre entrée pendant le chargement de l'accueil l'emporte.
    const nav = navLater();
    try {
      const me = await api.me();
      setPack(me.organization.tradePack);
      setMe(me);
      setOfflineSince(null);
      const session = await ensureOffline(me);
      void prewarm(session, me);
      // Salarié (T3.1) : ses missions seulement, aucun autre écran n'est monté.
      if (me.role !== "ADMIN") return nav.go({ name: "terrain", me, autoOpen: true });
      const onboarding = await api.onboarding();
      if (!onboarding.completed) return nav.go({ name: "parcours", me });
      const actions = await api.actions().catch(() => null);
      const actionsToApprove = actions?.toApprove.filter((a) => a.status === "PENDING_APPROVAL").length ?? 0;
      // Budget de l'assistant (dirigeant seul) : la carte ne s'affiche qu'à 80 % ou 100 %, sauf si « Compris » sur cet appareil.
      const budget = await api.aiBudget().catch(() => null);
      const visibleBudget = budget && budget.state !== "NORMAL" && !window.localStorage.getItem(budgetCardKey(budget)) ? budget : null;
      const a = onboarding.taxes?.answers;
      const profile = microProfile(onboarding);
      setMicro(profile);
      const microData = profile && a?.declarationPeriod ? await microHome() : null;
      const toMatch = (await api.bankAvailable().catch(() => null))?.toMatchCount ?? 0;
      const einvoice = await api.einvoiceStatus().catch(() => null);
      const toReview = einvoice?.toReview ?? 0;
      // Une lecture en échec ne retire pas « Mes déclarations » de la barre.
      if (einvoice) setEinvoiceConnected(einvoiceIsConnected(einvoice.state));
      const newRequests = (await api.requestsCount().catch(() => null))?.nouvelles ?? 0;
      // Factures rejetées ou refusées par le client, pas encore annulées par un avoir : une carte (T2.4 étape 3b).
      const bad = ((await api.invoices().catch(() => null)) ?? []).filter((i) => needsCorrection(i.einvoice) && i.state !== "ANNULEE_PAR_AVOIR");
      const refused: RefusedHome | null = bad.length > 0 ? { labels: bad.map((i) => (i.einvoice!.label === "REJETEE" ? "REJETEE" : "REFUSEE")), firstId: bad[0]!.id, ids: bad.map((i) => i.id) } : null;
      const reports = await api.einvoiceReports().catch(() => null);
      // Relances d'impayés (T2.5) : relances dues dont le client n'a pas d'adresse email.
      const missing = (await api.remindersMissingEmail().catch(() => null))?.items ?? [];
      const missingEmail: MissingEmailHome | null = missing.length > 0 ? { count: missing.length, firstClientId: missing[0]!.clientId } : null;
      // Briefing et radar (T4.2) : facultatifs, l'accueil d'avant reste entier si la route ne répond pas.
      const home = await api.home().catch(() => null);
      homeAt.current = Date.now();
      const fresh = await api.me();
      // Fuseau, nom, métier relus (T4.3 1c) : le contexte suit chaque lecture de /me.
      setMe(fresh);
      if (nav.stale()) return;
      setView({ name: "accueil", me: fresh, onboarding, actionsToApprove, budget: visibleBudget, micro: microData, toMatch, toReview, newRequests, refused, missingEmail, reports, home });
    } catch (e) {
      // Plus de réseau en cours de route : la personne déjà ouverte continue sur son cache (T3.2).
      const session = offlineRef.current;
      if (e instanceof ApiError && e.status === 0 && session) {
        const cached = await session.store.cache.get<Me>(ME_KEY).catch(() => null);
        if (cached) return goOffline(cached.value, cached.fetchedAt, nav.stale());
      }
      if (e instanceof ApiError && e.status === 401) return sessionExpired();
      // Un autre écran a été choisi pendant le chargement : il reste affiché, avec un message.
      if (nav.stale()) return flash(errorMessage(e), "info");
      setView({ name: "connexion" });
    }
  }

  /**
   * Faits de la barre latérale relus après un réglage (T4.4) : nom de l'entreprise, métier, régime micro (« Mes
   * chiffres »), plateforme de facture électronique (« Mes déclarations »). Une lecture en échec ne change rien.
   */
  async function refreshShellFacts() {
    const fresh = await api.me().catch(() => null);
    if (!fresh || fresh.role !== "ADMIN") return;
    setMe(fresh);
    setPack(fresh.organization.tradePack);
    const onboarding = await api.onboarding().catch(() => null);
    if (onboarding) setMicro(microProfile(onboarding));
    const einvoice = await api.einvoiceStatus().catch(() => null);
    if (einvoice) setEinvoiceConnected(einvoiceIsConnected(einvoice.state));
  }

  /** Cache de lecture rafraîchi en ligne (§ 5 et § 6.5) : ce dont la personne a besoin sans réseau. */
  async function prewarm(session: OfflineSession, me: Me) {
    if (me.role !== "ADMIN") {
      const list = await readThrough(session, FIELD_MISSIONS_KEY, () => api.fieldMissions()).catch(() => null);
      for (const m of list?.value ?? []) await readThrough(session, fieldMissionKey(m.id), () => api.fieldMission(m.id)).catch(() => null);
      return;
    }
    // § 6.5 : ce qu'il faut pour reprendre un brouillon de devis sans réseau.
    await Promise.all([
      readThrough(session, "clients", () => api.clients()),
      readThrough(session, "vat", () => api.vatCategories()),
      readThrough(session, "catalog", () => api.catalog()),
      readThrough(session, "quote-settings", () => api.quoteSettings()),
    ]).catch(() => null);
    const missions = await readThrough(session, "missions:OPEN", () => api.missions("OPEN")).catch(() => null);
    for (const m of (missions?.value ?? []).slice(0, 30)) await readThrough(session, `mission:${m.id}`, () => api.mission(m.id)).catch(() => null);
    const quotes = await readThrough(session, "quotes", () => api.quotes()).catch(() => null);
    for (const q of (quotes?.value ?? []).filter((q) => q.status === "BROUILLON").slice(0, 20)) {
      await readThrough(session, `quote:${q.id}`, () => api.quote(q.id)).catch(() => null);
    }
  }

  useEffect(() => {
    let alive = true;
    void (async () => {
      // T3.2 : /me d'abord ; sans réseau, la personne mémorisée avec le jeton et son cache ; 401 : verrou.
      const boot = await bootOffline({ backing, api, onSession: sessionExpired }).catch(() => ({ kind: "CONNEXION" as const, reason: "SANS_SESSION" as const }));
      if (!alive) {
        if (boot.kind !== "CONNEXION") boot.session.close();
        return;
      }
      if (boot.kind === "CONNEXION") return setView({ name: "connexion" });
      keepSession(boot.session);
      if (boot.kind === "HORS_LIGNE") return boot.me ? goOffline(boot.me, boot.fetchedAt) : setView({ name: "connexion" });
      await enter();
    })();
    return () => {
      alive = false;
    };
  }, [api, backing]);

  // T4.4 : coque du dirigeant sur ordinateur large (barre latérale + palette) ; ailleurs, la colonne d'avant.
  const navOffline = !online || offlineSince !== null;
  const navCtx = { pack, micro: micro !== null, einvoiceConnected, offline: navOffline, canDownload };
  const fullOnboarding = view.name === "parcours" && !view.only;
  const shellOn = layout === "desktop" && wide && me?.role === "ADMIN" && !NO_SHELL_VIEWS.has(view.name) && !fullOnboarding;
  const layoutKind: Layout = shellOn ? "shell" : ENTRY_VIEWS.has(view.name) || fullOnboarding ? "entry" : "column";
  const nav = navModel(navCtx);
  // La palette se ferme quand la barre disparaît (fenêtre étroite, déconnexion) : elle ne revient pas toute seule.
  useEffect(() => {
    if (!shellOn) setPaletteOpen(false);
  }, [shellOn]);
  // En sortant d'un réglage, la barre relit nom, régime et plateforme (« Mes chiffres », « Mes déclarations »).
  const prevView = useRef(view.name);
  useEffect(() => {
    const prev = prevView.current;
    prevView.current = view.name;
    if (me?.role === "ADMIN" && offlineSince === null && leavesSettings(prev, view.name)) void refreshShellFacts();
  }, [view.name]);
  return (
    <OrgTimeZoneContext.Provider value={orgTimeZoneOf(me)}>
    <LayoutContext.Provider value={layoutKind}>
      <Shell
        nav={
          shellOn && me
            ? {
                company: me.organization.name,
                groups: nav.groups,
                footer: nav.footer,
                active: activeNav(view.name),
                offline: navOffline,
                onNav: navTo,
                onPalette: openPalette,
              }
            : null
        }
        palette={
          paletteOpen && (
            <CommandPalette
              api={api}
              pack={pack}
              actions={quickActions(navCtx)}
              offline={navOffline}
              onClose={() => setPaletteOpen(false)}
              onAction={(id) => runQuickAction(id)}
              onOpenResult={(q, g, i) => {
                clearReturns();
                lastQuery.current = q;
                openFound(q, g, i);
              }}
              onSeeAll={(q) => {
                clearReturns();
                setView({ name: "recherche", q });
              }}
            />
          )
        }
      >
        {screen()}
      </Shell>
      {feedbackOpen && <FeedbackDialog api={api} screen={view.name} appVersion={appVersion ?? "dev"} onClose={() => setFeedbackOpen(false)} />}
      <BandeauAnnuler scheduled={scheduled} message={message} onCancel={(id) => void cancelScheduled(id)} onElapsed={elapsed} offsetLeft={shellOn} />
    </LayoutContext.Provider>
    </OrgTimeZoneContext.Provider>
  );

  function openPalette() {
    // Une seule fenêtre à la fois : pas de palette par-dessus « Faire un retour » (deux pièges de focus se battraient).
    if (feedbackOpen) return;
    setPaletteOpen(true);
  }
  /** Un clic dans la barre ou la palette repart de zéro : aucun « Retour » détourné vers une fiche ouverte avant. */
  function clearReturns() {
    returnTo.current = null;
    fromSettings.current = null;
  }
  /** Entrée de la barre latérale : mêmes écrans que les boutons de l'accueil (T4.4). */
  function navTo(id: NavId) {
    // « Faire un retour » s'ouvre par-dessus l'écran : le chemin de retour de la fiche ouverte est gardé.
    if (id === "retour") {
      setPaletteOpen(false);
      return setFeedbackOpen(true);
    }
    clearReturns();
    setPaletteOpen(false);
    switch (id) {
      case "accueil":
        return void enter();
      case "demandes":
        return setView({ name: "demandes" });
      case "planning":
        return setView({ name: "planning" });
      case "missions":
        return setView({ name: "missions" });
      case "devis":
        return setView({ name: "devis" });
      case "factures":
        return setView({ name: "factures" });
      case "clients":
        return setView({ name: "clients", archived: false });
      case "catalogue":
        return setView({ name: "catalogue" });
      case "chiffres":
        return microTab("recettes");
      case "analyse":
        return setView({ name: "analyse" });
      case "frais":
        return setView({ name: "frais" });
      case "recues":
        return setView({ name: "recues" });
      case "banque":
        return bankTab("disponible");
      case "dossiers":
        return setView({ name: "dossiers" });
      case "signer":
        return setView({ name: "document-signer", id: null, base: "latest" });
      case "declarations":
        return setView({ name: "declarations", back: "accueil" });
      case "comptable":
        return me ? setView({ name: "comptable", company: me.organization.name }) : undefined;
      case "equipe":
        return me ? setView({ name: "equipe", me }) : undefined;
      case "reglages":
        return setView({ name: "reglages" });
      case "deconnexion":
        return void askLogout(view);
    }
  }
  /** Action rapide de la palette : un écran de la barre ou une création. */
  function runQuickAction(id: QuickActionId) {
    clearReturns();
    switch (id) {
      case "nouveau-devis":
        return void newQuote().catch((e: unknown) => flash(errorMessage(e), "info"));
      case "dicter-devis":
        return setView({ name: "devis-dictee" });
      case "nouveau-client":
        return setView({ name: "client-nouveau" });
      case "nouvelle-mission":
        return setView({ name: "mission-form", back: { name: "missions" } });
      case "nouveau-dossier":
        return setView({ name: "dossier-nouveau", clientId: null, missionId: null, back: { name: "dossiers" } });
      default:
        return navTo(id);
    }
  }
  /** Un réglage ouvert depuis « Réglages » ; son retour habituel ramène à « Réglages ». */
  function openSetting(id: ReglageId) {
    const back = (names: View["name"][]) => (fromSettings.current = new Set(names));
    switch (id) {
      case "entreprise":
        return me && setView({ name: "parcours", me, only: "IDENTITY", then: { name: "reglages" } });
      case "taux":
        return me && setView({ name: "parcours", me, only: "TAXES", then: { name: "reglages" } });
      case "signature":
        return me && setView({ name: "parcours", me, only: "SIGNATURE", then: { name: "reglages" } });
      case "devis":
        setView({ name: "reglages-devis" });
        return back(["devis"]);
      case "factures":
        setView({ name: "reglages-factures", back: { name: "factures" } });
        return back(["factures"]);
      case "planning":
        setView({ name: "planning-reglages" });
        return back(["planning"]);
      case "recues":
        setView({ name: "recues-reglage" });
        return back(["recues"]);
      case "pieces":
        return setView({ name: "listes-pieces", back: { name: "reglages" } });
      case "lien-demande":
        setView({ name: "lien-demande" });
        return back(["demandes"]);
      case "adresse-transfert":
        setView({ name: "adresse-transfert" });
        return back(["demandes"]);
    }
  }

  function screen() {
  switch (view.name) {
    case "chargement":
      return <main className="min-h-screen" aria-busy="true" />;
    case "connexion":
      return (
        <Connexion
          api={api}
          {...(view.email !== undefined ? { initialEmail: view.email } : {})}
          codeAlreadySent={view.codeSent === true}
          onConnected={() => void enter()}
          onSignup={() => setView({ name: "inscription" })}
          onAccessCode={() => setView({ name: "code-acces" })}
        />
      );
    case "inscription":
      return (
        <Inscription
          api={api}
          onCodeSent={(email) => setView({ name: "connexion", email, codeSent: true })}
          onLogin={() => setView({ name: "connexion" })}
        />
      );
    case "code-acces":
      return <CodeAcces api={api} onConnected={() => void enter()} onBack={() => setView({ name: "connexion" })} />;
    case "parcours":
      return <Parcours api={api} {...(view.only ? { only: view.only } : {})} onDone={() => (view.then ? setView(view.then) : void enter())} />;
    case "deconnexion":
      return <ConfirmerDeconnexion pending={view.pending} onStay={() => setView(view.back)} onLogout={() => void logout()} />;
    case "accueil":
      return (
        <Accueil
          me={view.me}
          offlineSince={view.offlineSince ?? null}
          onboarding={view.onboarding}
          actionsToApprove={view.actionsToApprove}
          budget={view.budget ?? null}
          onDismissBudget={() => dismissBudget(view)}
          home={view.home ?? null}
          pack={pack}
          onTarget={(t) => void homeTarget(t, view)}
          onHide={(c) => void hideCard(c)}
          onMore={() => setView({ name: "mes-points", from: view })}
          onTeam={() => setView({ name: "equipe", me: view.me })}
          onCatalog={() => setView({ name: "catalogue" })}
          onQuotes={() => setView({ name: "devis" })}
          onInvoices={() => setView({ name: "factures" })}
          micro={view.micro ?? null}
          onFigures={microTab}
          toMatch={view.toMatch ?? 0}
          onBank={bankTab}
          toReview={view.toReview ?? 0}
          newRequests={view.newRequests ?? 0}
          onReceived={() => setView({ name: "recues" })}
          refused={view.refused ?? null}
          missingEmail={view.missingEmail ?? null}
          reports={view.reports ?? null}
          onAnalytics={() => setView({ name: "analyse" })}
          onExpenses={() => setView({ name: "frais" })}
          missionsLabel={missionTexts(pack).list}
          onMissions={() => setView({ name: "missions" })}
          onPlanning={() => setView({ name: "planning" })}
          onRequests={() => setView({ name: "demandes" })}
          onDocuments={() => setView({ name: "document-signer", id: null, base: "latest" })}
          onFolders={() => setView({ name: "dossiers" })}
          onSearch={(q) => setView({ name: "recherche", q })}
          onClients={() => setView({ name: "clients", archived: false })}
          {...(canDownload ? { onAccountant: () => setView({ name: "comptable", company: view.me.organization.name }) } : {})}
          onLogout={() => void askLogout(view)}
          onFeedback={() => setFeedbackOpen(true)}
          onNewQuote={() => runQuickAction("nouveau-devis")}
          onDictateQuote={() => runQuickAction("dicter-devis")}
          onNewClient={() => runQuickAction("nouveau-client")}
          inShell={shellOn}
        />
      );
    case "mes-points": {
      const all = homeView(accueilFacts(view.from), view.from.home ?? null, pack, Number.POSITIVE_INFINITY).cards;
      return (
        <MesPoints
          cards={all}
          canHide={(view.from.home ?? null) !== null}
          budget={view.from.budget ?? null}
          onTarget={(t) => void homeTarget(t, view.from)}
          onHide={(c) => void hideCard(c)}
          onDismissBudget={() => dismissBudget(view.from)}
          onBack={() => setView(view.from)}
        />
      );
    }
    case "a-effacer":
      return (
        <AEffacer
          api={api}
          pack={pack}
          onOpen={(l) => setView(l.kind === "DOSSIER" ? { name: "dossier", id: l.id } : l.kind === "DOCUMENT" ? { name: "document", id: l.id } : { name: "mission", id: l.id })}
          onBack={() => void enter()}
        />
      );
    case "equipe":
      return <Equipe api={api} onBack={() => void enter()} />;
    case "reglages":
      return <Reglages onOpen={openSetting} />;
    case "terrain":
      return (
        <MesChantiersTerrain
          api={api}
          offline={offline}
          userName={view.me.user.displayName}
          list={missionTexts(pack).list}
          none={missionTexts(pack).noneForWorker}
          autoOpen={view.autoOpen}
          onOpen={(id) => setView({ name: "terrain-mission", me: view.me, id })}
          onLogout={() => void askLogout(view)}
        />
      );
    case "terrain-mission":
      if (!offline) return <main className="min-h-screen" aria-busy="true" />;
      return (
        <MissionTerrain
          key={view.id}
          api={api}
          offline={offline}
          id={view.id}
          userName={view.me.user.displayName}
          closedNotice={missionTexts(pack).closedNotice}
          showBack
          onBack={() => setView({ name: "terrain", me: view.me, autoOpen: false })}
        />
      );
    case "missions":
      return <MesMissions api={api} offline={offline} pack={pack} refreshKey={refreshKey} onOpen={(id) => setView({ name: "mission", id })} onCreate={() => setView({ name: "mission-form", back: { name: "missions" } })} onBack={() => void enter()} />;
    case "planning":
      return (
        <MonPlanning
          api={api}
          pack={pack}
          onNew={(slot) => setView({ name: "mission-form", slot, back: { name: "planning" } })}
          onOpen={(id) => setView({ name: "mission", id })}
          onSettings={() => setView({ name: "planning-reglages" })}
          onBack={() => void enter()}
        />
      );
    case "planning-reglages":
      return <ReglagesPlanning api={api} pack={pack} onBack={() => setView({ name: "planning" })} />;
    case "demandes":
      return <Demandes api={api} onOpen={(id) => setView({ name: "demande", id })} onLink={() => setView({ name: "lien-demande" })} onInbound={() => setView({ name: "adresse-transfert" })} onBack={() => void enter()} />;
    case "demande":
      return (
        <FicheDemande
          key={view.id}
          api={api}
          id={view.id}
          onQuote={(quoteId) => openFrom({ name: "demande", id: view.id }, () => void openQuote(quoteId))}
          onReply={() => setView({ name: "reponse-demande", id: view.id })}
          onBack={() => setView({ name: "demandes" })}
        />
      );
    case "reponse-demande":
      return (
        <ReponseDemande
          key={`${view.id}-${view.initial?.slot?.startsAt ?? ""}`}
          api={api}
          id={view.id}
          initial={view.initial ?? null}
          notice={view.notice ?? null}
          onCreated={(actionId) => setView({ name: "verifier", id: actionId })}
          onBack={() => setView({ name: "demande", id: view.id })}
        />
      );
    case "adresse-transfert":
      return <AdresseTransfert api={api} onBack={() => setView({ name: "demandes" })} />;
    case "lien-demande":
      return <LienDemande api={api} onIdentity={() => api.me().then((me) => setView({ name: "parcours", me, only: "IDENTITY", then: { name: "lien-demande" } }), () => undefined)} onBack={() => setView({ name: "demandes" })} />;
    case "mission":
      return (
        <FicheMission
          key={view.id}
          api={api}
          offline={offline}
          pack={pack}
          id={view.id}
          refreshKey={refreshKey}
          onEdit={(mission) => setView({ name: "mission-form", mission, back: { name: "mission", id: mission.id } })}
          // Sur mobile, le dirigeant a aussi Photo et Vocal (§ 3.3) ; le fil se recharge après chaque envoi.
          {...(!canDownload && offline
            ? { capture: (m: AdminMissionDTO) => <CaptureButtons offline={offline} missionId={m.id} closedNotice={missionTexts(pack).closedNotice} offsetMs={api.clockOffset} onSent={() => setRefreshKey((k) => k + 1)} /> }
            : {})}
          onPrepareQuote={(text, suggestionId) => setView({ name: "devis-dictee", initialText: text, suggestionId, back: { name: "mission", id: view.id } })}
          onOpenItem={(itemId) =>
            void api.catalog().then(
              (items) => {
                const item = items.find((i) => i.id === itemId);
                if (item) setView({ name: "fiche", item });
                else flash("Cet article n'est plus dans votre catalogue.", "info");
              },
              (e: unknown) => flash(errorMessage(e), "info"),
            )
          }
          onInvoice={async (quoteId) => setView({ name: "facture-brouillon", invoice: await api.invoiceFromQuote(quoteId) })}
          onOpenFolder={(m) => setView({ name: "dossier-nouveau", clientId: m.clientId, missionId: m.id, back: { name: "mission", id: m.id } })}
          onBack={() => setView({ name: "missions" })}
        />
      );
    case "mission-form":
      return (
        <NouvelleMission
          api={api}
          pack={pack}
          draft={view.draft ?? null}
          mission={view.mission ?? null}
          slot={view.slot ?? null}
          onSaved={(id) => {
            flash("Enregistré.", "ok");
            setView({ name: "mission", id });
          }}
          onBack={() => setView(view.back)}
        />
      );
    case "client-fiche":
      return (
        <Screen title={view.client.name}>
          <ClientRapide
            api={api}
            client={view.client}
            onCreated={() => {
              flash("Fiche enregistrée.", "ok");
              if (view.back) setView(view.back);
              else void enter();
            }}
            onCancel={() => (view.back ? setView(view.back) : void enter())}
          />
        </Screen>
      );
    case "client-nouveau":
      return (
        <Screen title={CLIENTS_TEXT.newClient}>
          <ClientRapide
            api={api}
            onCreated={(c) => {
              flash("Fiche enregistrée.", "ok");
              setView({ name: "client", id: c.id });
            }}
            onCancel={() => setView({ name: "clients", archived: false })}
          />
        </Screen>
      );
    case "clients":
      return (
        <MesClients
          api={api}
          refreshKey={refreshKey}
          archived={view.archived}
          onOpen={(id) => setView({ name: "client", id })}
          onNew={() => setView({ name: "client-nouveau" })}
          onToggleArchived={() => setView({ name: "clients", archived: !view.archived })}
          onBack={() => void enter()}
        />
      );
    case "client":
      return (
        <FicheClient
          key={view.id}
          api={api}
          id={view.id}
          pack={pack}
          refreshKey={refreshKey}
          onOpen={(section, l) => openLine(view.id, section, l)}
          onEdit={(client) => setView({ name: "client-fiche", client, back: { name: "client", id: client.id } })}
          onNewQuote={(client) => void newQuote(client.id).catch((e: unknown) => flash(errorMessage(e), "info"))}
          onDone={(text) => flash(text, "ok")}
          onBack={() => setView({ name: "clients", archived: false })}
        />
      );
    case "recherche":
      return <Recherche api={api} initial={view.q} pack={pack} onQueryChange={(q) => (lastQuery.current = q)} onOpen={(g, i) => openFound(lastQuery.current, g, i)} onBack={() => void enter()} />;
    case "comptable":
      return <PourMonComptable api={api} today={deviceToday()} companyName={view.company} onBack={() => void enter()} />;
    case "analyse":
      return <Analyse api={api} canDownload={canDownload} isMicro={micro !== null} onLedger={() => setView({ name: "recettes" })} onCatalog={() => setView({ name: "catalogue" })} onExpenses={() => setView({ name: "frais" })} onBack={() => void enter()} />;
    case "frais":
      return (
        <MesFrais
          api={api}
          refreshKey={refreshKey}
          canDownload={canDownload}
          pendingPaid={scheduled.map((x) => receivedStatuses.current.get(x.id)).filter((x): x is string => !!x)}
          onPaid={(id, paidOn) => void scheduleReceivedStatus({ id }, { kind: "PAYEE", paidOn })}
          onAdd={(chargesVat, vatRates) => setView({ name: "frais-ajout", chargesVat, vatRates })}
          onBack={() => void enter()}
        />
      );
    case "frais-ajout":
      return <AjouterFrais api={api} chargesVat={view.chargesVat} vatRates={view.vatRates} onDone={() => setView({ name: "frais" })} onBack={() => setView({ name: "frais" })} />;
    case "recettes":
      return (
        <MesRecettes
          api={api}
          refreshKey={refreshKey}
          chargesVat={micro?.chargesVat ?? false}
          canDownload={canDownload}
          pendingCancel={scheduled.map((x) => x.id).filter((id) => id.startsWith("recette-annul-")).map((id) => id.slice("recette-annul-".length))}
          onAdd={() => setView({ name: "recette-ajout" })}
          onCancel={(row) => scheduleMicro(`recette-annul-${row.id}`, "Annulation programmée", "Écriture annulée.", () => api.cancelReceipt(row.id))}
          onTab={microTab}
          onBack={() => void enter()}
        />
      );
    case "recette-ajout":
      return (
        <AjouterRecette
          mixed={micro?.mixed ?? false}
          defaultNature={micro?.sellsGoods && !micro.mixed ? "BIEN" : "SERVICE"}
          vatRates={micro?.vatRates ?? []}
          onSchedule={(input) => {
            scheduleMicro(`recette-${crypto.randomUUID()}`, "Recette programmée", "Recette ajoutée.", () => api.addReceipt(input));
            setView({ name: "recettes" });
          }}
          onBack={() => setView({ name: "recettes" })}
        />
      );
    case "declarer":
      return (
        <ADeclarer
          key={view.periodStart ?? "courante"}
          api={api}
          refreshKey={refreshKey}
          periodStart={view.periodStart}
          pendingStart={scheduled.map((x) => x.id).find((id) => id.startsWith("declaration-"))?.slice("declaration-".length) ?? null}
          onDeclare={(d) => scheduleMicro(`declaration-${d.period.start}`, "Déclaration notée dans 5 secondes", "Noté comme déclaré.", () => api.declare(d.period.start))}
          onOpen={(periodStart) => setView({ name: "declarer", periodStart })}
          onConfirmTaxes={() => api.me().then((me) => setView({ name: "parcours", me, only: "TAXES", then: { name: "declarer", periodStart: view.periodStart } }), () => undefined)}
          onTab={microTab}
          onBack={() => void enter()}
        />
      );
    case "seuils":
      return (
        <MesSeuils
          api={api}
          mixed={micro?.mixed ?? false}
          sellsGoods={micro?.sellsGoods ?? false}
          onConfirmTaxes={() => api.me().then((me) => setView({ name: "parcours", me, only: "TAXES" }), () => undefined)}
          onTab={microTab}
          onBack={() => void enter()}
        />
      );
    case "banque-import":
      return (
        <ImporterReleve
          api={api}
          refreshKey={refreshKey}
          pendingWithdraw={pendingWith("banque-retrait-")}
          onSchedule={(req) => scheduleBank(`banque-import-${crypto.randomUUID()}`, "Import programmé", "Relevé importé.", () => api.bankImport(req))}
          onWithdraw={(id) => scheduleBank(`banque-retrait-${id}`, "Retrait programmé", "Relevé retiré.", () => api.withdrawBankImport(id))}
          onTab={bankTab}
          onBack={() => void enter()}
        />
      );
    case "banque-pointer":
      return (
        <APointer
          api={api}
          refreshKey={refreshKey}
          mixed={micro?.mixed ?? false}
          defaultNature={micro?.sellsGoods && !micro.mixed ? "BIEN" : "SERVICE"}
          pending={[...pendingWith("banque-ligne-"), ...pendingWith("banque-annul-")]}
          onMatch={(line, choice) =>
            scheduleBank(`banque-ligne-${line.id}`, choice.kind === "IGNOREE" ? "Opération ignorée dans 5 secondes" : "Pointage programmé", choice.kind === "IGNOREE" ? "Opération ignorée." : "Pointé.", () => api.matchBankLine(line.id, choice))
          }
          onUnmatch={(matchId) => scheduleBank(`banque-annul-${matchId}`, "Annulation programmée", "Pointage annulé.", () => api.unmatchBank(matchId))}
          onTab={bankTab}
          onBack={() => void enter()}
        />
      );
    case "banque-dispo":
      return (
        <MonDisponible
          api={api}
          refreshKey={refreshKey}
          pending={[...pendingWith("banque-paye-"), ...pendingWith("banque-annul-")]}
          onUrssafPaid={(p) => scheduleBank(`banque-paye-${p.declarationId}`, "Paiement noté dans 5 secondes", "Noté comme payé.", () => api.urssafPaid(p.declarationId))}
          onVatPaid={(d) => scheduleBank("banque-paye-tva", "Paiement noté dans 5 secondes", "TVA notée payée.", () => api.vatPaid(d))}
          onCancelMark={(matchId) => scheduleBank(`banque-annul-${matchId}`, "Annulation programmée", "Paiement noté annulé.", () => api.unmatchBank(matchId))}
          onImport={() => setView({ name: "banque-import" })}
          onConfirmTaxes={() => api.me().then((me) => setView({ name: "parcours", me, only: "TAXES", then: { name: "banque-dispo" } }), () => undefined)}
          onTab={bankTab}
          onBack={() => void enter()}
        />
      );
    case "recues":
      return <FacturesRecues api={api} refreshKey={refreshKey} onOpen={(id) => setView({ name: "recue", id })} onSettings={() => setView({ name: "recues-reglage" })} onBack={() => void enter()} />;
    case "recue":
      return (
        <FactureRecue
          key={view.id}
          api={api}
          id={view.id}
          refreshKey={refreshKey}
          canDownload={canDownload}
          pending={receivedPending(view.id)}
          onStatus={(invoice, body) => void scheduleReceivedStatus(invoice, body)}
          onBack={() => setView({ name: "recues" })}
        />
      );
    case "recues-reglage":
      return (
        <ActiverFactures
          api={api}
          refreshKey={refreshKey}
          onVerifySiret={() => api.me().then((me) => setView({ name: "parcours", me, only: "IDENTITY", then: { name: "recues-reglage" } }), () => undefined)}
          onReports={() => setView({ name: "declarations", back: "recues-reglage" })}
          onBack={() => setView({ name: "recues" })}
        />
      );
    case "declarations":
      return (
        <MesDeclarations
          api={api}
          refreshKey={refreshKey}
          onOpenInvoice={(id) => void openInvoice(id)}
          onSettings={() => setView({ name: "recues-reglage" })}
          onBack={() => (view.back === "accueil" ? void enter() : setView({ name: "recues-reglage" }))}
        />
      );
    case "catalogue":
      return <CatalogueListe api={api} refreshKey={refreshKey} onOpen={(item) => setView({ name: "fiche", item })} onReprendre={() => setView({ name: "reprendre" })} onBack={() => void enter()} />;
    case "fiche":
      return (
        <FicheArticle
          key={view.item?.id ?? "nouveau"}
          api={api}
          item={view.item}
          onSaved={(item, created) => {
            flash(created ? "Ajouté au catalogue." : "Enregistré.", "ok");
            setView(created && item.kind === "ARTICLE" ? { name: "fiche", item } : { name: "catalogue" });
          }}
          onBack={() => setView({ name: "catalogue" })}
          onReception={(item) => setView({ name: "saisie", item, mode: "reception" })}
          onRecount={(item) => setView({ name: "saisie", item, mode: "recount" })}
          onHistory={(item) => setView({ name: "historique", item })}
        />
      );
    case "saisie":
      return <SaisieStock item={view.item} mode={view.mode} onSchedule={(q, n) => scheduleStock(view.item, view.mode, q, n)} onBack={() => setView({ name: "fiche", item: view.item })} />;
    case "historique":
      return <Historique api={api} item={view.item} onBack={() => setView({ name: "fiche", item: view.item })} />;
    case "reprendre":
      return <ReprendreMemoire api={api} onDone={() => { flash("Prestations ajoutées.", "ok"); setView({ name: "catalogue" }); }} onBack={() => setView({ name: "catalogue" })} />;
    case "devis":
      if (!offline) return <main className="min-h-screen" aria-busy="true" />;
      return <MesDevis api={api} offline={offline} refreshKey={refreshKey} onOpen={(q) => void openQuote(q.id)} onOpenLocal={openLocalDraft} onNew={newQuote} onDictate={() => setView({ name: "devis-dictee" })} onSettings={() => setView({ name: "reglages-devis" })} onBack={() => void enter()} />;
    case "devis-dictee":
      return (
        <DicterDevis
          key={view.initialText ?? ""}
          api={api}
          {...(view.initialText !== undefined ? { initialText: view.initialText } : {})}
          {...(view.suggestionId ? { suggestionId: view.suggestionId } : {})}
          {...(view.back ? { backLabel: "Retour" } : {})}
          onDrafted={(quoteId, fromDictation) =>
            void api.quote(quoteId).then(
              (quote) => setView({ name: "devis-brouillon", quote, local: null, fromDictation }),
              (e: unknown) => flash(errorMessage(e), "info"),
            )
          }
          onManual={() => void newQuote().catch((e: unknown) => flash(errorMessage(e), "info"))}
          onBack={() => setView(view.back ?? { name: "devis" })}
        />
      );
    case "reglages-devis":
      return <ReglagesDevis api={api} onSaved={() => { flash("Réglages enregistrés.", "ok"); setView({ name: "devis" }); }} onBack={() => setView({ name: "devis" })} />;
    case "devis-brouillon":
      if (!offline) return <main className="min-h-screen" aria-busy="true" />;
      return (
        <DevisBrouillon
          backLabel={returnTo.current?.name === "demande" ? "Retour à la demande" : undefined}
          key={view.local?.localDraftId ?? view.quote?.localDraftId ?? view.quote?.id ?? "nouveau"}
          api={api}
          offline={offline}
          quote={view.quote}
          local={view.local ?? null}
          fromDictation={view.fromDictation ?? null}
          onPreview={(id) => setView({ name: "devis-apercu", id })}
          onBack={() => setView({ name: "devis" })}
          onDiscarded={() => {
            flash("Brouillon supprimé.", "info");
            setView({ name: "devis" });
          }}
        />
      );
    case "devis-apercu":
      return (
        <DevisApercu
          backLabel={returnTo.current?.name === "demande" ? "Retour à la demande" : undefined}
          key={view.id}
          api={api}
          id={view.id}
          onSigned={(quote) => {
            flash(`Devis ${quote.number ?? ""} signé et tamponné.`, "ok");
            setView({ name: "devis-signe", quote });
          }}
          onEdit={(quote) => setView({ name: "devis-brouillon", quote, local: null })}
          onSignature={() => api.me().then((me) => setView({ name: "parcours", me, only: "SIGNATURE" }), () => undefined)}
          onTaxes={() => api.me().then((me) => setView({ name: "parcours", me, only: "TAXES" }), () => undefined)}
          onBack={() => setView({ name: "devis" })}
        />
      );
    case "devis-signe":
      return (
        <DevisSigne
          backLabel={returnTo.current?.name === "demande" ? "Retour à la demande" : undefined}
          key={view.quote.id}
          api={api}
          quote={view.quote}
          result={view.result ?? null}
          acceptPending={isPending(acceptKey(view.quote.id))}
          canDownload={canDownload}
          onAccept={scheduleAccept}
          sendPending={scheduled.some((s) => quoteEmails.current.get(s.id)?.quote.id === view.quote.id)}
          onSend={(quote) => setView({ name: "devis-envoi", quote, initial: null })}
          onChanged={(quote, text) => {
            flash(text, "ok");
            setView({ name: "devis-signe", quote });
          }}
          onCorrected={(quote) => {
            flash("Copie prête à corriger. L'ancien devis est classé « Remplacé ».", "ok");
            setView({ name: "devis-brouillon", quote, local: null });
          }}
          onInvoice={async (quote) => setView({ name: "facture-brouillon", invoice: await api.invoiceFromQuote(quote.id) })}
          onDeposit={async (quote) => setView({ name: "facture-acompte", invoice: await api.depositFromQuote(quote.id) })}
          onOpenInvoice={(id) => void openInvoice(id)}
          missionLabel={missionTexts(pack).fromQuote}
          onMission={async (quote) => setView({ name: "mission-form", draft: await api.missionDraft(quote.id), back: { name: "devis-signe", quote } })}
          onOpenFolder={(id) => setView({ name: "dossier", id })}
          onBack={() => setView({ name: "devis" })}
        />
      );
    case "dossiers":
      return <MesDossiers api={api} refreshKey={refreshKey} onOpen={(id) => setView({ name: "dossier", id })} onNew={() => setView({ name: "dossier-nouveau", clientId: null, missionId: null, back: { name: "dossiers" } })} onLists={() => setView({ name: "listes-pieces", back: { name: "dossiers" } })} onBack={() => void enter()} />;
    case "dossier-nouveau":
      return <NouveauDossier api={api} clientId={view.clientId} missionId={view.missionId} onOpened={(id) => setView({ name: "dossier", id })} onLists={() => setView({ name: "listes-pieces", back: view })} onBack={() => setView(view.back)} />;
    case "listes-pieces":
      return <MesListes api={api} tradePack={pack} onBack={() => setView(view.back)} />;
    case "dossier":
      return (
        <DossierFiche
          key={view.id}
          api={api}
          canDownload={canDownload}
          id={view.id}
          refreshKey={refreshKey}
          notice={view.notice ?? null}
          sendPending={scheduled.some((s) => folderEmails.current.get(s.id)?.folder.id === view.id)}
          onPiece={(folder, pieceId) => setView({ name: "dossier-piece", folder, pieceId })}
          onSend={(folder) => setView({ name: "dossier-envoi", folder, initial: null })}
          onCompleteCompany={() => api.me().then((me) => setView({ name: "parcours", me, only: "IDENTITY", then: view }), () => undefined)}
          onBack={() => setView({ name: "dossiers" })}
        />
      );
    case "dossier-piece":
      return (
        <PieceDetail
          key={view.pieceId}
          api={api}
          canDownload={canDownload}
          folder={view.folder}
          pieceId={view.pieceId}
          onChanged={(notice) => setView({ name: "dossier", id: view.folder.id, notice })}
          onSign={(documentId) => setView({ name: "document-signer", id: documentId, base: "latest", fromFolder: view.folder.id })}
          onBack={() => setView({ name: "dossier", id: view.folder.id })}
        />
      );
    case "dossier-envoi":
      return (
        <EnvoyerLien
          api={api}
          folder={view.folder}
          initial={view.initial}
          onScheduled={(actionId, form) => scheduleFolderEmail(view.folder, actionId, form)}
          onCompleteCompany={() => api.me().then((me) => setView({ name: "parcours", me, only: "IDENTITY", then: view }), () => undefined)}
          onBack={() => setView({ name: "dossier", id: view.folder.id })}
        />
      );
    case "documents":
      return <MesDocuments api={api} refreshKey={refreshKey} onOpen={(id) => setView({ name: "document", id })} onNew={() => setView({ name: "document-signer", id: null, base: "latest" })} onBack={() => void enter()} />;
    case "document-signer":
      return (
        <SignerDocument
          key={`${view.id ?? "nouveau"}-${view.base}`}
          api={api}
          id={view.id}
          base={view.base}
          onImported={(id) => setView({ name: "document-signer", id, base: "latest" })}
          onSigned={(id, folder) => (view.fromFolder ? setView({ name: "dossier", id: view.fromFolder, notice: signedPieceText(folder) }) : setView({ name: "document", id, notice: DOC_TEXT.done }))}
          onList={() => setView({ name: "documents" })}
          onSignature={() => api.me().then((me) => setView({ name: "parcours", me, only: "SIGNATURE", then: view }), () => undefined)}
          onIdentity={() => api.me().then((me) => setView({ name: "parcours", me, only: "IDENTITY", then: view }), () => undefined)}
          onBack={() => (view.fromFolder ? setView({ name: "dossier", id: view.fromFolder }) : view.id ? setView({ name: "document", id: view.id }) : void enter())}
        />
      );
    case "document":
      return (
        <DocumentSigne
          key={view.id}
          api={api}
          id={view.id}
          refreshKey={refreshKey}
          notice={view.notice ?? null}
          canDownload={canDownload}
          onSend={(doc) => setView({ name: "document-envoi", doc, initial: null })}
          onSign={(base) => setView({ name: "document-signer", id: view.id, base })}
          onBack={() => setView({ name: "documents" })}
        />
      );
    case "document-envoi":
      return (
        <EnvoyerDocument
          key={view.doc.id}
          api={api}
          doc={view.doc}
          initial={view.initial}
          onScheduled={(actionId, form) => scheduleDocumentEmail(view.doc, actionId, form)}
          onBack={() => setView({ name: "document", id: view.doc.id })}
        />
      );
    case "devis-envoi":
      return (
        <EnvoyerDevis
          key={view.quote.id}
          api={api}
          quote={view.quote}
          initial={view.initial}
          onScheduled={(actionId, form) => scheduleQuoteEmail(view.quote, actionId, form)}
          onBack={() => setView({ name: "devis-signe", quote: view.quote })}
        />
      );
    case "factures":
      return <MesFactures api={api} refreshKey={refreshKey} onOpen={(i) => void openInvoice(i.id)} onNew={newInvoice} onSettings={() => setView({ name: "reglages-factures", back: { name: "factures" } })} onBack={() => void enter()} />;
    case "reglages-factures":
      return <ReglagesFactures api={api} onSaved={() => { flash("Réglages enregistrés.", "ok"); setView(view.back); }} onBack={() => setView(view.back)} />;
    case "facture-brouillon":
      return (
        <FactureBrouillon
          key={view.invoice.id}
          api={api}
          invoice={view.invoice}
          onPreview={(id) => setView({ name: "facture-apercu", id })}
          onBack={() => setView({ name: "factures" })}
          onDiscarded={() => {
            flash("Brouillon supprimé.", "info");
            setView({ name: "factures" });
          }}
        />
      );
    case "facture-acompte":
      return (
        <FactureAcompte
          key={view.invoice.id}
          api={api}
          invoice={view.invoice}
          onPreview={(id) => setView({ name: "facture-apercu", id })}
          onBack={() => setView({ name: "factures" })}
          onDiscarded={() => {
            flash("Brouillon supprimé.", "info");
            setView({ name: "factures" });
          }}
        />
      );
    case "facture-apercu":
      return (
        <FactureApercu
          key={`${view.id}-${refreshKey}`}
          api={api}
          id={view.id}
          pending={isPending(invoiceKey("emission", view.id))}
          onIssue={scheduleIssue}
          onEdit={(invoice) => setView(draftView(invoice))}
          onSettings={() => setView({ name: "reglages-factures", back: { name: "facture-apercu", id: view.id } })}
          onTaxes={() => api.me().then((me) => setView({ name: "parcours", me, only: "TAXES", then: { name: "facture-apercu", id: view.id } }), () => undefined)}
          onIdentity={() => api.me().then((me) => setView({ name: "parcours", me, only: "IDENTITY", then: { name: "facture-apercu", id: view.id } }), () => undefined)}
          onBack={() => setView({ name: "factures" })}
        />
      );
    case "facture-emise":
      return (
        <FactureEmise
          key={view.invoice.id}
          api={api}
          invoice={view.invoice}
          canDownload={canDownload}
          pending={invoicePending(view.invoice.id)}
          onSend={(invoice) => setView({ name: "facture-envoi", invoice, initial: null })}
          onPaid={(invoice) => setView({ name: "facture-paye", invoice })}
          onCredit={(invoice) => setView({ name: "facture-avoir", invoice })}
          onCorrect={scheduleCorrect}
          onOpen={(id) => void openInvoice(id)}
          onChanged={(invoice, text) => {
            flash(text, "ok");
            setView({ name: "facture-emise", invoice });
          }}
          onBack={() => setView({ name: "factures" })}
        />
      );
    case "facture-avoir":
      return <FaireAvoir invoice={view.invoice} onSchedule={(req) => scheduleCredit(view.invoice, req)} onBack={() => setView({ name: "facture-emise", invoice: view.invoice })} />;
    case "facture-paye":
      return <ClientAPaye invoice={view.invoice} onSchedule={(req) => schedulePayment(view.invoice, req)} onBack={() => setView({ name: "facture-emise", invoice: view.invoice })} />;
    case "facture-envoi":
      return (
        <EnvoyerFacture
          key={view.invoice.id}
          api={api}
          invoice={view.invoice}
          initial={view.initial}
          onScheduled={(actionId, form) => scheduleInvoiceEmail(view.invoice, actionId, form)}
          onBack={() => setView({ name: "facture-emise", invoice: view.invoice })}
        />
      );
    case "actions":
      return <ActionsListe api={api} refreshKey={refreshKey} onOpen={(id) => setView({ name: "verifier", id })} onBack={() => void enter()} />;
    case "verifier":
      return (
        <VerifierAvantEnvoi
          api={api}
          id={view.id}
          onApproved={onApproved}
          onAdjust={(action) => setView({ name: "ajuster", action })}
          onNextSlot={(requestId, initial, notice) => setView({ name: "reponse-demande", id: requestId, initial, notice })}
          onDone={() => setView({ name: "actions" })}
        />
      );
    case "ajuster":
      return <AjusterEmail api={api} action={view.action} onSaved={() => setView({ name: "verifier", id: view.action.id })} onCancel={() => setView({ name: "verifier", id: view.action.id })} />;
  }
  }
}
