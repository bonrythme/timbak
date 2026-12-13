import type { AiBudgetDto, CatalogItemAdminDto, Me, OnboardingState, PendingActionDto } from "@timbak/shared";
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
  | { name: "reprendre" };

export interface AppProps {
  apiUrl: string;
  storage?: TokenStorage;
}

/** Navigation simple par état (pas de routeur en T0.2). */
export function App({ apiUrl, storage }: AppProps) {
  const api = useMemo(() => createApiClient(apiUrl, storage ?? window.localStorage), [apiUrl, storage]);
  const [view, setView] = useState<View>({ name: "chargement" });
  // Envois validés en délai d'annulation (bandeau), et message bref après coup.
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "info" } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const messageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Saisies de stock en attente (T2.1) : enregistrées par l'écran à la fin des 5 s, sauf [Annuler].
  const localPending = useRef(new Map<string, () => Promise<CatalogItemAdminDto>>());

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
    localPending.current.set(id, () => (mode === "reception" ? api.reception(item.id, quantity, note || undefined) : api.recount(item.id, quantity, note || undefined)));
    setScheduled((list) => [...list, { id, deadline: Date.now() + 5000, label: "Enregistrement programmé" }]);
    setView({ name: "fiche", item });
  }

  async function runLocal(id: string, run: () => Promise<CatalogItemAdminDto>) {
    setScheduled((list) => list.filter((s) => s.id !== id));
    try {
      const updated = await run();
      flash("Enregistré.", "ok");
      setView((v) => (v.name === "fiche" && v.item?.id === updated.id ? { name: "fiche", item: updated } : v));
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
