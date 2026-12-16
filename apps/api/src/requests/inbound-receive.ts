import {
  allowedInboundSenders,
  bumpDailyCount,
  deleteInboundEmail,
  insertClientRequest,
  insertInboundEmail,
  linkInboundEmail,
  orgTerritory,
  resolveInbound,
  withOrgContext,
  type Db,
} from "@timbak/db";
import { localDate, REQUEST_LIMITS, wishedWindow } from "@timbak/shared";
import type { InboundItem } from "../providers/brevo.js";
import { emailText } from "./email-text.js";
import { inboundTokenHash, inboundTokenOf } from "./inbound-address.js";
import type { RequestEnqueue } from "./jobs.js";

/*
 * Email transféré à l'adresse de transfert (T4.1 PR 2b, ADR-045). Un email n'est accepté que s'il arrive à une adresse
 * active et qu'il vient d'un dirigeant ou d'une adresse ajoutée ; il est écrit une fois (par `MessageId`), compté dans
 * le plafond du jour seulement à sa première écriture, et devient une demande « à lire ». Rien de son contenu ni de ses
 * adresses n'est journalisé. Une erreur de base remonte : l'appel de Brevo répond alors 429 pour être réessayé.
 */
export const EMAILS_PER_DAY = 30;
export const SPAM_SCORE_MAX = 5;
const RAW_TEXT_CHARS = 20_000;
const RAW_HTML_CHARS = 50_000;

export type InboundOutcome = "CREEE" | "INDESIRABLE" | "ADRESSE_INCONNUE" | "EXPEDITEUR_REFUSE" | "DEJA_RECU" | "PLAFOND";

export interface InboundDeps {
  db: Db;
  now: () => Date;
  domain: string;
  enqueue?: RequestEnqueue | undefined;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

/** Brut réduit avant écriture : jamais refusé pour sa taille (aucun email valide perdu), le HTML seulement sans texte. */
export function reducedRaw(i: InboundItem): Record<string, unknown> {
  const text = i.text ? i.text.slice(0, RAW_TEXT_CHARS) : null;
  return {
    subject: i.subject?.slice(0, 500) ?? null,
    text,
    html: text ? null : (i.html?.slice(0, RAW_HTML_CHARS) ?? null),
    spamScore: i.spamScore,
    attachments: i.attachments,
  };
}

function wantedOf(i: InboundItem): string {
  const body = emailText({ text: i.text?.slice(0, RAW_TEXT_CHARS) ?? null, html: i.text ? null : (i.html?.slice(0, RAW_HTML_CHARS) ?? null) });
  const subject = i.subject?.trim() ? `Objet : ${i.subject.trim().slice(0, 300)}\n\n` : "";
  return `${subject}${body}`.slice(0, REQUEST_LIMITS.pasteChars).trim() || "(email vide)";
}

export async function receiveInbound(deps: InboundDeps, item: InboundItem): Promise<InboundOutcome> {
  const log = deps.log ?? (() => {});
  let orgId: string | null = null;
  for (const to of item.recipients) {
    const token = inboundTokenOf(to, deps.domain);
    if (token && (orgId = await resolveInbound(deps.db, inboundTokenHash(token)))) break;
  }
  if (!orgId) {
    log("email_recu_ecarte", { reason: "ADRESSE_INCONNUE" });
    return "ADRESSE_INCONNUE";
  }
  const now = deps.now();
  const found = orgId;
  const r = await withOrgContext(deps.db, { orgId: found, role: "SYSTEM" }, async (tx): Promise<{ outcome: InboundOutcome; requestId?: string }> => {
    if (!item.from || !(await allowedInboundSenders(tx)).has(item.from)) return { outcome: "EXPEDITEUR_REFUSE" };
    const emailId = await insertInboundEmail(tx, { messageId: item.messageId.slice(0, 998), raw: reducedRaw(item), receivedAt: now });
    if (!emailId) return { outcome: "DEJA_RECU" };
    const today = localDate(now, await orgTerritory(tx));
    if (!(await bumpDailyCount(tx, today, "email", EMAILS_PER_DAY))) {
      await deleteInboundEmail(tx, emailId);
      return { outcome: "PLAFOND" };
    }
    const spam = item.spamScore !== null && item.spamScore >= SPAM_SCORE_MAX;
    const w = wishedWindow({ kind: "ASAP" }, today);
    const { id } = await insertClientRequest(tx, {
      source: "EMAIL",
      receivedAt: now,
      contact: { name: null, email: null, phone: null, address: null },
      wanted: wantedOf(item),
      form: null,
      wishedKind: w.kind,
      wishedDate: w.date,
      wishedFrom: w.from,
      wishedTo: w.to,
      readingState: spam ? "INDESIRABLE" : deps.enqueue ? "A_LIRE" : "A_LIRE_VOUS_MEME",
      attachmentsCount: Math.min(item.attachments, 1000),
      spamScore: item.spamScore,
    });
    await linkInboundEmail(tx, emailId, id);
    return { outcome: spam ? "INDESIRABLE" : "CREEE", requestId: id };
  });
  log(r.outcome === "CREEE" || r.outcome === "INDESIRABLE" ? "email_recu" : "email_recu_ecarte", { orgId: found, reason: r.outcome });
  // La lecture part après l'écriture ; perdue, le rattrapage (toutes les 5 min) la reprend.
  if (r.outcome === "CREEE" && r.requestId && deps.enqueue) void deps.enqueue({ orgId: found, requestId: r.requestId }).catch(() => undefined);
  return r.outcome;
}
