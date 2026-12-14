import { formatBasisPoints, formatCents, formatQtyNumber, OPERATION_NATURE_LABELS, UNIT_LABELS, type InvoiceDetailDto } from "@timbak/shared";
import { useEffect, useState, type ReactNode } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { OUTGOING_TONE_CLASS, routeLines, type EinvoiceCheck } from "../einvoice/outgoing-label.js";
import { frDate } from "../quotes/quote-label.js";
import { documentTitle, ISSUE_BLOCKER_TEXT, paymentDaysLabel, REMINDER_TEXT } from "./invoice-label.js";

/** Contenu d'une facture ou d'un avoir, tel que le serveur l'a calculé (aperçu et pièce émise). Avoir : montants en négatif. */
export function InvoiceBody({ i, children }: { i: InvoiceDetailDto; children?: ReactNode }) {
  const c = i.client;
  const showVat = i.chargesVat && i.vatKnown;
  const sign = i.kind === "AVOIR" ? -1 : 1;
  return (
    <article aria-label={documentTitle(i)} className="flex flex-col gap-4 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4">
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold text-text-primary">{c ? c.name : "Client à choisir"}</p>
        {c?.addressLine1 && <p className="text-base text-text-body">{c.addressLine1}</p>}
        {(c?.postalCode || c?.city) && <p className="text-base text-text-body">{[c.postalCode, c.city].filter(Boolean).join(" ")}</p>}
        {c?.kind === "PROFESSIONNEL" && c.siren && <p className="amount text-base text-text-muted">SIREN {c.siren}</p>}
        {i.site && <p className="whitespace-pre-line text-base text-text-muted">Lieu : {i.site}</p>}
        {i.operationDate && <p className="amount text-base text-text-muted">Date des travaux ou de la vente : {frDate(i.operationDate)}</p>}
        {i.purchaseOrder && <p className="text-base text-text-muted">Bon de commande : {i.purchaseOrder}</p>}
        {i.quote?.number && <p className="amount text-base text-text-muted">Devis {i.quote.number}</p>}
        {i.operationNature && <p className="text-base text-text-muted">{OPERATION_NATURE_LABELS[i.operationNature]}</p>}
      </div>
      <ul className="flex flex-col gap-2" aria-label="Lignes">
        {i.lines.map((l) => (
          <li key={l.id} className="flex flex-col border-b border-[var(--border-card)] pb-2">
            <span className="flex justify-between gap-3 text-base text-text-primary">
              <span>{l.label}</span>
              <span className="amount whitespace-nowrap">{formatCents(sign * l.lineTotalCents)}</span>
            </span>
            <span className="amount text-base text-text-muted">
              {formatQtyNumber(l.qtyMilli)} {l.qtyMilli >= 2000 ? UNIT_LABELS[l.unit].plural : UNIT_LABELS[l.unit].singular} × {formatCents(l.unitPriceCents)} HT
              {showVat && l.vatBp !== null ? ` · TVA ${formatBasisPoints(l.vatBp)}` : ""}
            </span>
            {i.kind === "FACTURE" && l.unitPriceCents === 0 && <span className="text-base font-semibold text-status-pending">0 € — à vérifier</span>}
          </li>
        ))}
      </ul>
      {i.worksTotals && i.deductions.length > 0 && <BalanceTable i={i} />}
      <div className="flex flex-col gap-1">
        <p className="amount flex justify-between text-base text-text-body">
          <span>{i.worksTotals ? "Reste à payer HT" : "Total HT"}</span>
          <span>{formatCents(sign * i.totalHtCents)}</span>
        </p>
        {showVat &&
          i.byRate.map((r) => (
            <p key={r.vatBp} className="amount flex justify-between text-base text-text-body">
              <span>TVA {formatBasisPoints(r.vatBp)}</span>
              <span>{formatCents(sign * r.vatCents)}</span>
            </p>
          ))}
        {(showVat || !i.chargesVat) && (
          <p className="amount flex justify-between text-base font-semibold text-text-primary">
            <span>{i.worksTotals ? "Reste à payer TTC" : "Total TTC"}</span>
            <span>{formatCents(sign * i.totalTtcCents)}</span>
          </p>
        )}
        {i.chargesVat && !i.vatKnown && <p className="text-base text-status-pending">La TVA s'affichera quand vos taux seront confirmés.</p>}
        {i.kind !== "AVOIR" && <p className="text-base text-text-muted">À payer sous : {paymentDaysLabel(i.paymentDays).toLowerCase()}.</p>}
      </div>
      {i.note && <p className="whitespace-pre-line text-base text-text-body">{i.kind === "AVOIR" ? `Motif : ${i.note}` : i.note}</p>}
      {children}
    </article>
  );
}

/**
 * Facture de solde (T2.3 étape 2) : total des travaux, chaque acompte déduit, puis le reste (les totaux en dessous).
 * Brouillon : un acompte pas encore payé est rappelé en ambre, il reste dû à part.
 */
function BalanceTable({ i }: { i: InvoiceDetailDto }) {
  const w = i.worksTotals!;
  const showVat = i.chargesVat && i.vatKnown;
  const row = (label: string, ht: number, vat: number, ttc: number, strong = false) => (
    <p className={`amount flex flex-wrap justify-between gap-x-3 text-base ${strong ? "font-semibold text-text-primary" : "text-text-body"}`}>
      <span>{label}</span>
      <span>
        HT {formatCents(ht)}
        {showVat ? ` · TVA ${formatCents(vat)}` : ""} · TTC {formatCents(ttc)}
      </span>
    </p>
  );
  return (
    <section aria-label="Acomptes déduits" className="flex flex-col gap-1">
      {row("Total des travaux", w.totalHtCents, w.totalVatCents, w.totalTtcCents, true)}
      {i.deductions.map((d) => (
        <div key={d.invoiceId}>
          {row(`Acompte ${d.number} du ${frDate(d.issuedOn)}`, -d.totalHtCents, -d.totalVatCents, -d.totalTtcCents)}
          {i.status === "BROUILLON" && !d.paid && <p className="text-base text-status-pending">L'acompte {d.number} n'est pas encore payé : il reste dû à part.</p>}
        </div>
      ))}
    </section>
  );
}

/**
 * Aperçu avant émission (T2.3). Un seul bouton principal : « Émettre la facture ». Rien n'est enregistré avant la fin
 * du bandeau de 5 s ; c'est le serveur qui numérote, fige taux et totaux, fabrique le PDF et sort le stock.
 */
export function FactureApercu(props: { api: ApiClient; id: string; pending: boolean; onIssue: (i: InvoiceDetailDto, route: EinvoiceCheck["route"] | null) => void; onEdit: (i: InvoiceDetailDto) => void; onSettings: () => void; onTaxes: () => void; onIdentity: () => void; onBack: () => void }) {
  const [inv, setInv] = useState<InvoiceDetailDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Vérification à blanc par la plateforme officielle (T2.4 étape 3b) : aucun numéro donné ; panne → émission permise.
  const [check, setCheck] = useState<EinvoiceCheck | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let alive = true;
    props.api.invoice(props.id).then(
      (d) => {
        if (!alive) return;
        setInv(d);
        if (d.status !== "BROUILLON" || d.issueBlockers.length > 0 || d.client?.kind !== "PROFESSIONNEL" || !d.client.siren) return;
        setChecking(true);
        props.api
          .einvoiceCheck(d.id, { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents })
          .then(
            (c) => alive && setCheck(c),
            () => alive && setCheck({ route: "A_VERIFIER", problems: [], outsideDirectory: false }),
          )
          .finally(() => alive && setChecking(false));
      },
      (e) => alive && setError(errorMessage(e, "facture")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.id]);

  const blockers = inv?.issueBlockers ?? [];
  const route = check && inv ? routeLines(check, inv.client?.name ?? "ce client") : null;
  return (
    <StepScreen step={null} title="Vérifier avant d'émettre">
      {error && <Message tone="warning">{error}</Message>}
      {blockers.length > 0 && (
        <section aria-label="Avant d'émettre" className="flex flex-col gap-2 rounded-[16px] border border-status-pending/40 p-4">
          {blockers.map((b) => {
            const t = ISSUE_BLOCKER_TEXT[b];
            return (
              <div key={b} className="flex flex-col gap-1">
                <p className="text-base text-status-pending">{t.text}</p>
                {t.fix && inv && (
                  <Button variant="secondary" onClick={() => (t.fix === "SETTINGS" ? props.onSettings() : t.fix === "TAXES" ? props.onTaxes() : t.fix === "IDENTITY" ? props.onIdentity() : props.onEdit(inv))}>
                    {t.action}
                  </Button>
                )}
              </div>
            );
          })}
        </section>
      )}
      {inv && inv.reminders.length > 0 && (
        <section aria-label="À vérifier" className="flex flex-col gap-1">
          {inv.reminders.map((r) => (
            <p key={r} className="text-base text-status-pending">
              {REMINDER_TEXT[r]}
            </p>
          ))}
        </section>
      )}
      {/* T2.4 3c : client hors de France, jamais déclaré par Timbak pour l'instant. La facture s'émet comme d'habitude. */}
      {inv?.client && inv.client.country !== "FR" && <p className="text-base text-status-pending">Client à l'étranger : à déclarer à part pour l'instant.</p>}
      {checking && <p className="text-base text-text-muted">Vérification auprès de la plateforme officielle…</p>}
      {route && (
        <section aria-label="Plateforme officielle" className="flex flex-col gap-1">
          {route.lines.map((l) => (
            <p key={l} className={`text-base ${OUTGOING_TONE_CLASS[route.tone]}`}>
              {l}
            </p>
          ))}
        </section>
      )}
      {inv && (
        <InvoiceBody i={inv}>
          <p className="text-base text-text-muted">Le numéro, la date d'émission et les mentions obligatoires sont ajoutés au moment où vous émettez. Ensuite, la facture ne se modifie plus : une correction passe par un avoir.</p>
        </InvoiceBody>
      )}
      <BottomActions>
        <Button onClick={() => inv && props.onIssue(inv, check?.route ?? null)} disabled={!inv || blockers.length > 0 || props.pending || checking || !!route?.blocking}>
          {props.pending ? "Émission en cours…" : inv?.kind === "ACOMPTE" ? "Émettre la facture d'acompte" : "Émettre la facture"}
        </Button>
        {inv && (
          <Button variant="secondary" onClick={() => props.onEdit(inv)} disabled={props.pending}>
            {inv.kind === "ACOMPTE" ? "Modifier l'acompte" : "Modifier la facture"}
          </Button>
        )}
        <Button variant="link" onClick={props.onBack}>
          Retour à mes factures
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
