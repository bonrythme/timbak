import { offlineBanner } from "../offline/session.js";
import { formatIsoDate, type AiBudgetDto, type DeclarationDtoOut, type Me, type OnboardingState, type ReportsOverviewDto, type ThresholdsDtoOut } from "@timbak/shared";
import type { ReactNode } from "react";
import { BudgetCard } from "../components/BudgetCard.js";
import { Card } from "../components/shadcn/card.js";
import { PrimaryButton, Screen, SecondaryButton } from "../components/ui.js";
import { refusedCardTitle } from "./einvoice/outgoing-label.js";
import { REMINDERS_MISSING_EMAIL_TITLE } from "./invoices/reminder-label.js";
import { homeReportCard } from "./einvoice/report-label.js";
import { daysUntil, dueLabel, euros } from "./micro/micro-label.js";
import type { MicroTab } from "./micro/MicroNav.js";
import type { BankTab } from "./bank/BankNav.js";
import { CLIENTS_TEXT } from "./clients/clients-text.js";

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
}

/** Relances qui attendent l'adresse email du client (T2.5) : la carte ouvre la fiche du premier client. */
export interface MissingEmailHome {
  count: number;
  firstClientId: string;
}

export function Accueil(props: { me: Me; offlineSince?: number | null; onboarding: OnboardingState | null; actionsToApprove: number; budget?: AiBudgetDto | null; onDismissBudget?: () => void; onActions: () => void; onConfirmTaxes: () => void; onSignature: () => void; onTeam: () => void; onCatalog?: () => void; onQuotes?: () => void; onInvoices?: () => void; micro?: MicroHome | null; onFigures?: (tab: MicroTab) => void; toMatch?: number; onBank?: (tab: BankTab) => void; toReview?: number; onReceived?: () => void; refused?: RefusedHome | null; onRefused?: (r: RefusedHome) => void; missingEmail?: MissingEmailHome | null; onMissingEmail?: (m: MissingEmailHome) => void; reports?: ReportsOverviewDto | null; onReports?: () => void; onAnalytics?: () => void; onExpenses?: () => void; missionsLabel?: string; onMissions?: () => void; onPlanning?: () => void; onRequests?: () => void; newRequests?: number; onDocuments?: () => void; onFolders?: () => void; onSearch?: (q: string) => void; onClients?: () => void; onAccountant?: () => void; onLogout: () => void }) {
  const o = props.onboarding;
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
  // Une seule carte calme (ambre) quand les taux restent à confirmer ou ont changé depuis la confirmation.
  const taxesToCheck = o !== null && (o.taxes === null || o.taxesStale || o.taxesIncomplete);
  const taxesTitle = o?.taxesStale ? "Vos taux ont changé, vérifiez-les" : o?.taxesIncomplete ? "Complétez vos taux" : "Confirmer vos taux";
  const taxesText = o?.taxesIncomplete && !o.taxesStale ? "Dites-nous à quel rythme vous déclarez à l'URSSAF : vos chiffres en ont besoin." : "Vos devis et vos cotisations ont besoin de taux confirmés par vous.";
  const taxesButton = o?.taxesStale ? "Vérifier mes taux" : o?.taxesIncomplete ? "Compléter mes taux" : "Confirmer mes taux";
  const signatureMissing = o !== null && o.signature === null;
  const cards: ReactNode[] = [];
  const m = props.micro ?? null;
  // Seuil majoré de TVA franchi : seul vrai blocage (rouge désaturé). Timbak ne bascule jamais tout seul.
  if (m?.thresholds?.gauges.some((g) => g.family === "TVA" && g.level === "DEPASSE_MAJORE"))
    cards.push(
      <Card key="tva-majore" className="border-status-warning/40">
        <p className="text-base font-semibold text-status-warning">Vous devez facturer la TVA dès aujourd'hui</p>
        <p className="text-base text-text-body">Votre chiffre d'affaires a dépassé la limite de la franchise de TVA.</p>
        <SecondaryButton onClick={props.onConfirmTaxes}>Passer à « je facture la TVA »</SecondaryButton>
      </Card>,
    );
  // Seuil de TVA dépassé l'an dernier : le cumul repart de zéro au 1er janvier, pas l'obligation de facturer la TVA.
  if (m?.thresholds && !m.thresholds.chargesVat && m.thresholds.lastYearExceeded.some((g) => g.family === "TVA"))
    cards.push(
      <Card key="tva-an-dernier" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">Seuil de TVA dépassé l'an dernier</p>
        <p className="text-base text-text-body">Vous facturez la TVA depuis le 1er janvier.</p>
        <SecondaryButton onClick={props.onConfirmTaxes}>Passer à « je facture la TVA »</SecondaryButton>
      </Card>,
    );
  if (props.actionsToApprove > 0)
    cards.push(
      <Card key="actions" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">
          {props.actionsToApprove === 1 ? "1 action à valider" : `${props.actionsToApprove} actions à valider`}
        </p>
        <p className="text-base text-text-body">Rien ne part sans votre accord.</p>
        <SecondaryButton onClick={props.onActions}>Voir</SecondaryButton>
      </Card>,
    );
  const nouvelles = props.newRequests ?? 0;
  if (nouvelles > 0 && props.onRequests)
    cards.push(
      <Card key="demandes" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">{nouvelles === 1 ? "1 nouvelle demande" : `${nouvelles} nouvelles demandes`}</p>
        <SecondaryButton onClick={() => props.onRequests?.()}>Voir</SecondaryButton>
      </Card>,
    );
  const refused = props.refused ?? null;
  if (refused && refused.labels.length > 0)
    cards.push(
      <Card key="refusees" className="border-status-warning/40">
        <p className="text-base font-semibold text-status-warning">{refusedCardTitle(refused.labels)}</p>
        <p className="text-base text-text-body">Corrigez-la par un avoir et une nouvelle facture.</p>
        <SecondaryButton onClick={() => props.onRefused?.(refused)}>Voir</SecondaryButton>
      </Card>,
    );
  // Relances d'impayés (T2.5) : juste après les factures refusées, pour ne pas disparaître derrière les autres cartes.
  const missing = props.missingEmail ?? null;
  if (missing && missing.count > 0 && props.onMissingEmail)
    cards.push(
      <Card key="relance-email" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">{REMINDERS_MISSING_EMAIL_TITLE(missing.count)}</p>
        <p className="text-base text-text-body">Ajoutez son adresse : la relance sera préparée au prochain passage.</p>
        <SecondaryButton onClick={() => props.onMissingEmail?.(missing)}>Compléter</SecondaryButton>
      </Card>,
    );
  // Déclarations (3c) : seulement quand une déclaration n'est pas partie, ou quand le rythme de TVA manque.
  const rep = homeReportCard(props.reports ?? null);
  if (rep && props.onReports)
    cards.push(
      <Card key="declarations" className={props.reports?.state === "BLOQUE" ? "border-status-warning/40" : "border-status-pending/40"}>
        <p className={`text-base font-semibold ${props.reports?.state === "BLOQUE" ? "text-status-warning" : "text-status-pending"}`}>{rep.title}</p>
        <p className="text-base text-text-body">{rep.text}</p>
        <SecondaryButton onClick={() => props.onReports?.()}>{rep.button}</SecondaryButton>
      </Card>,
    );
  if ((props.toReview ?? 0) > 0 && props.onReceived)
    cards.push(
      <Card key="recues" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">{props.toReview === 1 ? "1 facture fournisseur à regarder" : `${props.toReview} factures fournisseurs à regarder`}</p>
        <SecondaryButton onClick={() => props.onReceived?.()}>Voir</SecondaryButton>
      </Card>,
    );
  if ((props.toMatch ?? 0) > 0 && props.onBank)
    cards.push(
      <Card key="pointer" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">{props.toMatch === 1 ? "1 virement à pointer" : `${props.toMatch} virements à pointer`}</p>
        <SecondaryButton onClick={() => props.onBank?.("pointer")}>Voir</SecondaryButton>
      </Card>,
    );
  if (taxesToCheck)
    cards.push(
      <Card key="taxes" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">{taxesTitle}</p>
        <p className="text-base text-text-body">{taxesText}</p>
        <SecondaryButton onClick={props.onConfirmTaxes}>{taxesButton}</SecondaryButton>
      </Card>,
    );
  const d = m?.declaration;
  if (m && d && d.ended && !d.declared && !("error" in d.figures)) {
    const ca = d.figures.caByActivity.reduce((t, a) => t + a.roundedEuros, 0);
    const soon = daysUntil(m.today, d.period.dueOn) <= 7;
    cards.push(
      <Card key="urssaf" className={soon ? "border-status-pending/40" : ""}>
        <p className={`text-base font-semibold ${soon ? "text-status-pending" : "text-text-primary"}`}>
          Déclaration URSSAF : <span className="amount">{euros(ca)}</span> à déclarer <span className="amount">{dueLabel(d.period.dueOn)}</span>
        </p>
        <SecondaryButton onClick={() => props.onFigures?.("declarer")}>Voir</SecondaryButton>
      </Card>,
    );
  }
  const tva = m?.thresholds?.gauges.find((g) => g.family === "TVA" && (g.level === "PROCHE" || g.level === "DEPASSE_BASE"));
  if (tva)
    cards.push(
      <Card key="seuil" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">
          {tva.level === "DEPASSE_BASE" ? (
            "Seuil de TVA dépassé cette année"
          ) : tva.estimatedOn ? (
            <>
              Seuil de TVA : dépassement estimé vers le <span className="amount">{formatIsoDate(tva.estimatedOn)}</span>
            </>
          ) : (
            "Seuil de TVA bientôt atteint"
          )}
        </p>
        <SecondaryButton onClick={() => props.onFigures?.("seuils")}>Voir mes seuils</SecondaryButton>
      </Card>,
    );
  if (props.budget && props.budget.state !== "NORMAL") cards.push(<BudgetCard key="budget" budget={props.budget} onDismiss={() => props.onDismissBudget?.()} />);
  if (signatureMissing)
    cards.push(
      <Card key="signature" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">Enregistrer votre signature</p>
        <p className="text-base text-text-body">Vous pourrez signer vos devis en un clic.</p>
        <SecondaryButton onClick={props.onSignature}>Enregistrer</SecondaryButton>
      </Card>,
    );
  return (
    <Screen title={`Bonjour ${props.me.user.displayName}`}>
      <p className="text-base text-text-muted">{props.me.organization.name}</p>
      {/* 3 cartes au maximum, par priorité : TVA obligatoire, actions à valider, nouvelles demandes, factures refusées ou rejetées, relance qui attend l'email du client, déclaration pas partie ou rythme de TVA, factures fournisseurs à regarder, virements à pointer, taux, déclaration URSSAF, seuil de TVA, budget de l'assistant, signature. */}
      {offline === null && cards.slice(0, 3)}
      {offline !== null && (
        <p role="status" className="flex items-center gap-2 text-base text-text-body">
          <span aria-hidden className="inline-block size-3 rounded-full bg-status-pending" />
          {offlineBanner(offline)}
        </p>
      )}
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
      <SecondaryButton onClick={props.onLogout}>Me déconnecter</SecondaryButton>
    </Screen>
  );
}
