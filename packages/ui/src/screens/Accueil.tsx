import { offlineBanner } from "../offline/session.js";
import type { AiBudgetDto, DeclarationDtoOut, HomeCandidate, HomeDto, HomeTarget, Me, OnboardingState, ReportsOverviewDto, ThresholdsDtoOut, TradePack } from "@timbak/shared";
import { LinkButton, PrimaryButton, Screen, SecondaryButton } from "../components/ui.js";
import type { MicroTab } from "./micro/MicroNav.js";
import type { BankTab } from "./bank/BankNav.js";
import { CLIENTS_TEXT } from "./clients/clients-text.js";
import { homeCandidates, homeView } from "./home/home-cards.js";
import { HOME_TEXT, HomeCard } from "./home/HomeCard.js";
import { CALM_TEXT, CalmHome } from "./home/CalmHome.js";
import { FEEDBACK_TEXT } from "../components/FeedbackDialog.js";
import { useOrgTimeZone } from "../lib/org-time-zone.js";

/** Chiffres du micro-entrepreneur pour les cartes de l'accueil (T2.4). */
export interface MicroHome {
  today: string;
  declaration: DeclarationDtoOut | null;
  thresholds: ThresholdsDtoOut | null;
}

/** Factures rejetées par la plateforme ou refusées par un client, pas encore corrigées (T2.4 étape 3b). */
export interface RefusedHome {
  labels: ("REFUSEE" | "REJETEE")[];
  firstId: string;
  /** Une facture = un sujet : une nouvelle facture refusée fait revenir une carte masquée (revue Fable n° 4). */
  ids?: string[];
}

/** Relances qui attendent l'adresse email du client (T2.5) : la carte ouvre la fiche du premier client. */
export interface MissingEmailHome {
  count: number;
  firstClientId: string;
}

export function Accueil(props: { me: Me; offlineSince?: number | null; onboarding: OnboardingState | null; actionsToApprove: number; budget?: AiBudgetDto | null; onDismissBudget?: () => void; home?: HomeDto | null; pack?: TradePack | null; onTarget: (t: HomeTarget) => void; onHide?: (c: HomeCandidate) => void; onMore?: () => void; onTeam: () => void; onCatalog?: () => void; onQuotes?: () => void; onInvoices?: () => void; micro?: MicroHome | null; onFigures?: (tab: MicroTab) => void; toMatch?: number; onBank?: (tab: BankTab) => void; toReview?: number; onReceived?: () => void; refused?: RefusedHome | null; missingEmail?: MissingEmailHome | null; reports?: ReportsOverviewDto | null; onAnalytics?: () => void; onExpenses?: () => void; missionsLabel?: string; onMissions?: () => void; onPlanning?: () => void; onRequests?: () => void; newRequests?: number; onDocuments?: () => void; onFolders?: () => void; onSearch?: (q: string) => void; onClients?: () => void; onAccountant?: () => void; onLogout: () => void; /** Raccourcis de l'accueil calme (ordinateur large). */ onNewQuote?: () => void; onDictateQuote?: () => void; onNewClient?: () => void; /** « Faire un retour » des pilotes (18/12), sous les écrans du téléphone. */ onFeedback?: () => void; /** Barre latérale affichée (T4.4) : elle remplace les boutons de navigation et la recherche. */ inShell?: boolean }) {
  const tz = useOrgTimeZone();
  /** T3.2 (§ 5 bis) : hors connexion, seuls « Mes devis » et les missions restent actifs ; aucune carte. */
  const offline = props.offlineSince ?? null;
  const Net = ({ label, onClick }: { label: string; onClick: () => void }) =>
    offline === null ? (
      <SecondaryButton onClick={onClick}>{label}</SecondaryButton>
    ) : (
      <button type="button" disabled aria-disabled className="min-h-12 w-full rounded-full border border-[var(--border-strong)] px-6 text-base text-text-muted opacity-60">
        {label}
      </button>
    );
  const home = props.home ?? null;
  const budget = props.budget ?? null;
  // T4.2 (ADR-046) : cartes d'avant + radar, une seule règle (une carte par famille, sujet jamais en double, 3 au plus).
  const facts = {
      onboarding: props.onboarding,
      actionsToApprove: props.actionsToApprove,
      micro: props.micro ?? null,
      refused: props.refused ?? null,
      missingEmail: props.missingEmail ?? null,
      reports: props.reports ?? null,
      toReview: props.toReview ?? 0,
      toMatch: props.toMatch ?? 0,
      newRequests: props.newRequests ?? 0,
      budget,
    };
  const view = homeView(facts, home, props.pack ?? null);
  // Accueil calme (pilotes, 18/12) : seulement si l'accueil est bien chargé et qu'aucun point n'existe, même masqué.
  const nothingAtAll = home !== null && homeCandidates(facts, home, props.pack ?? null).length === 0;
  const allHidden = home !== null && !nothingAtAll && view.cards.length === 0 && view.more.length === 0;
  return (
    <Screen title={`Bonjour ${props.me.user.displayName}`}>
      {!props.inShell && <p className="text-base text-text-muted">{props.me.organization.name}</p>}
      {offline === null && view.line && <p className="text-base text-text-body">{view.line}</p>}
      {offline === null &&
        view.cards.map((c) => (
          <HomeCard key={`${c.family}|${c.subjects.join(",")}`} card={c} budget={budget} canHide={home !== null && props.onHide !== undefined} onTarget={props.onTarget} onHide={(x) => props.onHide?.(x)} onDismissBudget={() => props.onDismissBudget?.()} />
        ))}
      {offline === null && view.more.length > 0 && props.onMore && <LinkButton onClick={props.onMore}>{HOME_TEXT.more(view.more.length)}</LinkButton>}
      {props.inShell && offline === null && allHidden && (
        <div className="flex flex-col gap-2">
          <p className="text-base text-text-body">{CALM_TEXT.hidden}</p>
          {props.onMore && <LinkButton onClick={props.onMore}>{CALM_TEXT.seeHidden}</LinkButton>}
        </div>
      )}
      {props.inShell && offline === null && nothingAtAll && (
        <CalmHome
          newRequests={props.newRequests ?? 0}
          actionsToApprove={props.actionsToApprove}
          invoicesOk={!props.refused && !props.missingEmail}
          onNewQuote={props.onNewQuote}
          onDictateQuote={props.onDictateQuote}
          onNewClient={props.onNewClient}
        />
      )}
      {offline !== null && (
        <p role="status" className="flex items-center gap-2 text-base text-text-body">
          <span aria-hidden className="inline-block size-3 rounded-full bg-status-pending" />
          {offlineBanner(offline, tz)}
        </p>
      )}
      {!props.inShell && (
        <>
        {props.me.role === "ADMIN" && props.onSearch && offline === null && (
          <input
            type="search"
            aria-label={CLIENTS_TEXT.searchLabel}
            placeholder={CLIENTS_TEXT.searchPlaceholder}
            value=""
            onChange={(e) => props.onSearch?.(e.target.value)}
            className="min-h-12 w-full rounded-[var(--radius-inner)] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary outline-none focus:border-accent-primary"
          />
        )}
        {props.me.role === "ADMIN" && (
          <PrimaryButton type="button" onClick={props.onTeam} disabled={offline !== null}>
            Mon équipe
          </PrimaryButton>
        )}
        {props.me.role === "ADMIN" && props.onMissions && <SecondaryButton onClick={props.onMissions}>{props.missionsLabel ?? "Mes missions"}</SecondaryButton>}
        {props.me.role === "ADMIN" && props.onPlanning && <SecondaryButton onClick={props.onPlanning}>Mon planning</SecondaryButton>}
        {props.me.role === "ADMIN" && props.onRequests && <Net label="Demandes" onClick={props.onRequests} />}
        {props.me.role === "ADMIN" && props.onQuotes && <SecondaryButton onClick={props.onQuotes}>Mes devis</SecondaryButton>}
        {props.me.role === "ADMIN" && props.onClients && <Net label={CLIENTS_TEXT.listTitle} onClick={props.onClients} />}
        {props.me.role === "ADMIN" && props.onInvoices && <Net label="Mes factures" onClick={props.onInvoices} />}
        {props.me.role === "ADMIN" && props.onAnalytics && <Net label="Analyse d'activité" onClick={props.onAnalytics} />}
        {props.me.role === "ADMIN" && props.onExpenses && <Net label="Mes frais" onClick={props.onExpenses} />}
        {props.me.role === "ADMIN" && props.micro && props.onFigures && <Net label="Mes chiffres" onClick={() => props.onFigures?.("recettes")} />}
        {props.me.role === "ADMIN" && props.onReceived && <Net label="Factures reçues" onClick={props.onReceived} />}
        {props.me.role === "ADMIN" && props.onBank && <Net label="Ma banque" onClick={() => props.onBank?.("disponible")} />}
        {props.me.role === "ADMIN" && props.onCatalog && <Net label="Mon catalogue" onClick={props.onCatalog} />}
        {props.me.role === "ADMIN" && props.onFolders && <Net label="Dossiers administratifs" onClick={props.onFolders} />}
        {props.me.role === "ADMIN" && props.onDocuments && <Net label="Signer un document" onClick={props.onDocuments} />}
        {props.me.role === "ADMIN" && props.onAccountant && <Net label={CLIENTS_TEXT.accountant} onClick={props.onAccountant} />}
        {offline !== null && <p className="text-base text-text-muted">Il faut du réseau pour les autres écrans.</p>}
        {props.me.role === "ADMIN" && props.onFeedback && offline === null && <LinkButton onClick={props.onFeedback}>{FEEDBACK_TEXT.entry}</LinkButton>}
        <SecondaryButton onClick={props.onLogout}>Me déconnecter</SecondaryButton>
        </>
      )}
    </Screen>
  );
}
