import type { AcceptResultDto, AiBudgetDto, CatalogItemAdminDto, Me, OnboardingState, PendingActionDto, QuoteDetailDto } from "@timbak/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, createApiClient, errorMessage, type TokenStorage } from "./api/client.js";
import { BandeauAnnuler, type Scheduled } from "./components/BandeauAnnuler.js";
import { budgetCardKey } from "./components/BudgetCard.js";
import { ActionsListe } from "./screens/actions/ActionsListe.js";
import { AjusterEmail } from "./screens/actions/AjusterEmail.js";
import { VerifierAvantEnvoi } from "./screens/actions/VerifierAvantEnvoi.js";
import { Accueil } from "./screens/Accueil.js";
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
import { MesDevis } from "./screens/quotes/MesDevis.js";
import { ReglagesDevis } from "./screens/quotes/ReglagesDevis.js";

type View =
  | { name: "chargement" }
  | { name: "connexion"; email?: string; codeSent?: boolean }
  | { name: "inscription" }
  | { name: "code-acces" }
  | { name: "parcours"; me: Me; only?: "TAXES" | "SIGNATURE" }
  | { name: "accueil"; me: Me; onboarding: OnboardingState | null; actionsToApprove: number; budget?: AiBudgetDto | null }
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
  | { name: "devis-brouillon"; quote: QuoteDetailDto; fromDictation?: FromDictation }
  | { name: "devis-dictee" }
  | { name: "devis-apercu"; id: string }
  | { name: "devis-signe"; quote: QuoteDetailDto; result?: AcceptResultDto | null }
  | { name: "devis-envoi"; quote: QuoteDetailDto; initial: QuoteEmailForm | null }
  | { name: "reglages-devis" };

export interface AppProps {
  apiUrl: string;
  storage?: TokenStorage;
  /** false sur mobile : une vue web mobile ne télécharge pas de PDF (T2.2, étape 1). */
  canDownload?: boolean;
}

const acceptKey = (quoteId: string) => `devis-accord-${quoteId}`;

/** Navigation simple par état (pas de routeur en T0.2). */
export function App({ apiUrl, storage, canDownload = true }: AppProps) {
  const api = useMemo(() => createApiClient(apiUrl, storage ?? window.localStorage), [apiUrl, storage]);
  const [view, setView] = useState<View>({ name: "chargement" });
  // Envois validés en délai d'annulation (bandeau), et message bref après coup.
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "info" } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const messageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Saisies de stock (T2.1) et accords de devis (T2.2) en attente : enregistrés par l'écran à la fin des 5 s, sauf [Annuler].
  const localPending = useRef(new Map<string, () => Promise<void>>());
  // Envois de devis validés (T2.2 étape 2) : [Annuler] les écarte et rouvre l'écran d'envoi, rempli à l'identique.
  const quoteEmails = useRef(new Map<string, { quote: QuoteDetailDto; form: QuoteEmailForm }>());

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

  async function newQuote() {
    const settings = await api.quoteSettings();
    const quote = await api.createQuote({ clientId: null, site: null, note: null, validityDays: settings.validityDays, depositBp: settings.depositBp, lines: [] });
    setView({ name: "devis-brouillon", quote });
  }

  async function openQuote(id: string) {
    try {
      const quote = await api.quote(id);
      setView(quote.status === "BROUILLON" ? { name: "devis-brouillon", quote } : { name: "devis-signe", quote });
    } catch (e) {
      flash(errorMessage(e), "info");
    }
  }

  async function runLocal(id: string, run: () => Promise<void>) {
    setScheduled((list) => list.filter((s) => s.id !== id));
    try {
      await run();
    } catch (e) {
      flash(errorMessage(e), "info");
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
    setRefreshKey((n) => n + 1);
  }

  /** Après la connexion : le dirigeant passe par le parcours d'inscription tant qu'il n'est pas terminé. */
  async function enter() {
    try {
      const me = await api.me();
      if (me.role !== "ADMIN") return setView({ name: "accueil", me, onboarding: null, actionsToApprove: 0 });
      const onboarding = await api.onboarding();
      if (!onboarding.completed) return setView({ name: "parcours", me });
      const actions = await api.actions().catch(() => null);
      const actionsToApprove = actions?.toApprove.filter((a) => a.status === "PENDING_APPROVAL").length ?? 0;
      // Budget de l'assistant (dirigeant seul) : la carte ne s'affiche qu'à 80 % ou 100 %, sauf si « Compris » sur cet appareil.
      const budget = await api.aiBudget().catch(() => null);
      const visibleBudget = budget && budget.state !== "NORMAL" && !window.localStorage.getItem(budgetCardKey(budget)) ? budget : null;
      setView({ name: "accueil", me: await api.me(), onboarding, actionsToApprove, budget: visibleBudget });
    } catch {
      setView({ name: "connexion" });
    }
  }

  useEffect(() => {
    if (api.hasSession()) void enter();
    else setView({ name: "connexion" });
  }, [api]);

  return (
    <>
      {screen()}
      <BandeauAnnuler scheduled={scheduled} message={message} onCancel={(id) => void cancelScheduled(id)} onElapsed={elapsed} />
    </>
  );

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
      return <Parcours api={api} {...(view.only ? { only: view.only } : {})} onDone={() => void enter()} />;
    case "accueil":
      return (
        <Accueil
          me={view.me}
          onboarding={view.onboarding}
          actionsToApprove={view.actionsToApprove}
          budget={view.budget ?? null}
          onDismissBudget={() => {
            if (view.budget) window.localStorage.setItem(budgetCardKey(view.budget), "1");
            setView({ ...view, budget: null });
          }}
          onActions={() => setView({ name: "actions" })}
          onConfirmTaxes={() => setView({ name: "parcours", me: view.me, only: "TAXES" })}
          onSignature={() => setView({ name: "parcours", me: view.me, only: "SIGNATURE" })}
          onTeam={() => setView({ name: "equipe", me: view.me })}
          onCatalog={() => setView({ name: "catalogue" })}
          onQuotes={() => setView({ name: "devis" })}
          onLogout={() => void api.logout().finally(() => setView({ name: "connexion" }))}
        />
      );
    case "equipe":
      return <Equipe api={api} onBack={() => void enter()} />;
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
      return <MesDevis api={api} refreshKey={refreshKey} onOpen={(q) => void openQuote(q.id)} onNew={newQuote} onDictate={() => setView({ name: "devis-dictee" })} onSettings={() => setView({ name: "reglages-devis" })} onBack={() => void enter()} />;
    case "devis-dictee":
      return (
        <DicterDevis
          api={api}
          onDrafted={(quoteId, fromDictation) =>
            void api.quote(quoteId).then(
              (quote) => setView({ name: "devis-brouillon", quote, fromDictation }),
              (e: unknown) => flash(errorMessage(e), "info"),
            )
          }
          onManual={() => void newQuote().catch((e: unknown) => flash(errorMessage(e), "info"))}
          onBack={() => setView({ name: "devis" })}
        />
      );
    case "reglages-devis":
      return <ReglagesDevis api={api} onSaved={() => { flash("Réglages enregistrés.", "ok"); setView({ name: "devis" }); }} onBack={() => setView({ name: "devis" })} />;
    case "devis-brouillon":
      return (
        <DevisBrouillon
          key={view.quote.id}
          api={api}
          quote={view.quote}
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
          key={view.id}
          api={api}
          id={view.id}
          onSigned={(quote) => {
            flash(`Devis ${quote.number ?? ""} signé et tamponné.`, "ok");
            setView({ name: "devis-signe", quote });
          }}
          onEdit={(quote) => setView({ name: "devis-brouillon", quote })}
          onSignature={() => api.me().then((me) => setView({ name: "parcours", me, only: "SIGNATURE" }), () => undefined)}
          onTaxes={() => api.me().then((me) => setView({ name: "parcours", me, only: "TAXES" }), () => undefined)}
          onBack={() => setView({ name: "devis" })}
        />
      );
    case "devis-signe":
      return (
        <DevisSigne
          key={view.quote.id}
          api={api}
          quote={view.quote}
          result={view.result ?? null}
          acceptPending={scheduled.some((s) => s.id === acceptKey(view.quote.id))}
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
            setView({ name: "devis-brouillon", quote });
          }}
          onBack={() => setView({ name: "devis" })}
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
    case "actions":
      return <ActionsListe api={api} refreshKey={refreshKey} onOpen={(id) => setView({ name: "verifier", id })} onBack={() => void enter()} />;
    case "verifier":
      return (
        <VerifierAvantEnvoi
          api={api}
          id={view.id}
          onApproved={onApproved}
          onAdjust={(action) => setView({ name: "ajuster", action })}
          onDone={() => setView({ name: "actions" })}
        />
      );
    case "ajuster":
      return <AjusterEmail api={api} action={view.action} onSaved={() => setView({ name: "verifier", id: view.action.id })} onCancel={() => setView({ name: "verifier", id: view.action.id })} />;
  }
  }
}
