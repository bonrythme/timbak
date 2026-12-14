import { addDays } from "../dates/local-date.js";

/*
 * Propositions de pointage (T2.4 étape 2, ADR-031, spec § 4.2) : le code propose, le dirigeant clique.
 * Entrée : paiement noté à la main (relier) > facture par numéro > par reste à payer > par client > recette sans facture.
 * Sortie : URSSAF (micro) ou TVA (entreprise qui facture la TVA) ; toute autre sortie n'est pas à pointer.
 */

export interface MatchInvoice {
  id: string;
  number: string;
  clientName: string;
  /** Reste à payer TTC, > 0 (factures et factures d'acompte émises, jamais les avoirs). */
  restCents: number;
  issuedOn: string;
}
export interface MatchPayment {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  paidOn: string;
  amountCents: number;
}
export interface MatchUrssaf {
  declarationId: string;
  start: string;
  end: string;
  /** Total des cotisations déclarées, en centimes. */
  totalCents: number;
}
export interface MatchContext {
  openInvoices: readonly MatchInvoice[];
  /** Paiements notés à la main, vivants, pas encore reliés à une opération. */
  unlinkedPayments: readonly MatchPayment[];
  /** Périodes déclarées et pas encore notées payées. */
  unpaidUrssaf: readonly MatchUrssaf[];
  micro: boolean;
  franchise: boolean;
}
export interface MatchLine {
  operationOn: string;
  label: string;
  amountCents: number;
}

export type Proposal =
  | { kind: "PAIEMENT_RELIE"; paymentId: string; invoiceId: string; invoiceNumber: string; paidOn: string }
  | { kind: "PAIEMENT_CREE"; reason: "NUMERO" | "MONTANT" | "CLIENT"; invoiceId: string; invoiceNumber: string; clientName: string; restCents: number; amountCents: number }
  | { kind: "RECETTE_SANS_FACTURE" }
  | { kind: "URSSAF"; declarationId: string | null; start: string | null; end: string | null }
  | { kind: "TVA"; paidUntil: string };

const LINK_DAYS = 10;

/** Majuscules sans accents, ponctuation remplacée par des espaces. */
function norm(s: string): string {
  return ` ${s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()} `;
}

/** Numéros de facture lus dans un libellé (« F-2026-0042 », « F2026-42 », « F 2026 0042 ») → clés « 2026-42 ». */
export function invoiceNumberKeys(label: string): string[] {
  const keys: string[] = [];
  const re = /(?:^|[^A-Z0-9])F[\s\-_/]?(20\d{2})[\s\-_/]?0*(\d{1,6})(?![0-9])/gi;
  for (const m of label.matchAll(re)) keys.push(`${m[1]}-${Number(m[2])}`);
  return keys;
}
const keyOf = (number: string) => invoiceNumberKeys(number)[0] ?? null;

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/** Fin du mois qui précède la date. */
function endOfPreviousMonth(date: string): string {
  return addDays(`${date.slice(0, 7)}-01`, -1);
}

function clientMatches(clientName: string, label: string): boolean {
  const words = norm(clientName).trim().split(" ").filter((w) => w.length >= 4 && !/^\d+$/.test(w));
  return words.some((w) => label.includes(` ${w} `));
}

export function proposeMatch(line: MatchLine, ctx: MatchContext): Proposal | null {
  const label = norm(line.label);
  if (line.amountCents > 0) {
    const keys = new Set(invoiceNumberKeys(line.label));
    const linkable = ctx.unlinkedPayments
      .filter((p) => p.amountCents === line.amountCents && daysBetween(p.paidOn, line.operationOn) <= LINK_DAYS)
      .sort((a, b) => {
        const na = keys.has(keyOf(a.invoiceNumber) ?? "") ? 0 : 1;
        const nb = keys.has(keyOf(b.invoiceNumber) ?? "") ? 0 : 1;
        return na - nb || daysBetween(a.paidOn, line.operationOn) - daysBetween(b.paidOn, line.operationOn) || (a.paidOn < b.paidOn ? -1 : 1);
      });
    const p = linkable[0];
    if (p) return { kind: "PAIEMENT_RELIE", paymentId: p.id, invoiceId: p.invoiceId, invoiceNumber: p.invoiceNumber, paidOn: p.paidOn };

    const open = [...ctx.openInvoices].filter((i) => i.restCents > 0).sort((a, b) => (a.issuedOn === b.issuedOn ? (a.number < b.number ? -1 : 1) : a.issuedOn < b.issuedOn ? -1 : 1));
    const pick = (reason: "NUMERO" | "MONTANT" | "CLIENT", i: MatchInvoice): Proposal => ({
      kind: "PAIEMENT_CREE",
      reason,
      invoiceId: i.id,
      invoiceNumber: i.number,
      clientName: i.clientName,
      restCents: i.restCents,
      amountCents: Math.min(line.amountCents, i.restCents),
    });
    const byNumber = open.find((i) => keys.has(keyOf(i.number) ?? ""));
    if (byNumber) return pick("NUMERO", byNumber);
    const byAmount = open.find((i) => i.restCents === line.amountCents);
    if (byAmount) return pick("MONTANT", byAmount);
    const byClient = open.find((i) => clientMatches(i.clientName, label));
    if (byClient) return pick("CLIENT", byClient);
    return ctx.micro && ctx.franchise ? { kind: "RECETTE_SANS_FACTURE" } : null;
  }

  if (ctx.micro && label.includes(" URSSAF ")) {
    const paid = -line.amountCents;
    const d = ctx.unpaidUrssaf.find((u) => Math.round(u.totalCents / 100) * 100 === paid);
    return d ? { kind: "URSSAF", declarationId: d.declarationId, start: d.start, end: d.end } : { kind: "URSSAF", declarationId: null, start: null, end: null };
  }
  if (!ctx.franchise && /\s(DGFIP|IMPOTS?|TVA)\s/.test(label)) return { kind: "TVA", paidUntil: endOfPreviousMonth(line.operationOn) };
  return null;
}
