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
 * adresses n'est journalisé. Une panne de base remonte : l'appel de Brevo répond alors 429 pour être réessayé ; un refus de
 * la base pour le contenu (après nettoyage, ne devrait plus arriver) est journalisé sans contenu et l'email suivant passe.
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

/** Brut gardé au plus (contrainte de 0030 : 256 Ko) ; on vise en dessous pour la marge du JSON. */
const RAW_MAX_BYTES = 240_000;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/**
 * Texte prêt pour la base : paires d'émoji jamais coupées (moitié isolée remplacée, coupe par caractères entiers), caractère
 * NUL et caractères de contrôle retirés (sauf retours à la ligne et tabulations). Un email valide n'est jamais refusé
 * par PostgreSQL pour son contenu.
 */
export function cleanText(s: string | null | undefined, maxChars: number): string | null {
  if (s == null) return null;
  const chars = Array.from(s.replace(LONE_SURROGATE, "\uFFFD").replace(CONTROL, ""));
  return chars.length > maxChars ? chars.slice(0, maxChars).join("") : chars.join("");
}
const hasText = (i: InboundItem) => Boolean(i.text?.trim());
/** Note de spam bornée (colonne `real`) ; illisible → null. */
const spamOf = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.max(-1000, Math.min(1000, Math.round(v * 100) / 100)));

/** Brut réduit avant écriture : jamais refusé pour sa taille (aucun email valide perdu), le HTML seulement sans texte. */
export function reducedRaw(i: InboundItem): Record<string, unknown> {
  let textChars = RAW_TEXT_CHARS;
  let htmlChars = RAW_HTML_CHARS;
  for (;;) {
    const text = hasText(i) ? cleanText(i.text, textChars) : null;
    const raw = {
      subject: cleanText(i.subject, 500),
      text,
      html: text ? null : cleanText(i.html, htmlChars),
      spamScore: spamOf(i.spamScore),
      attachments: i.attachments,
    };
    // Caractères qui gonflent en JSON (guillemets, contrôles échappés) : on réduit encore jusqu'à tenir.
    if (Buffer.byteLength(JSON.stringify(raw), "utf8") <= RAW_MAX_BYTES || (textChars < 100 && htmlChars < 100)) return raw;
    textChars = Math.floor(textChars / 2);
    htmlChars = Math.floor(htmlChars / 2);
  }
}

function wantedOf(i: InboundItem): string {
  const text = hasText(i);
  const body = emailText({ text: text ? cleanText(i.text, RAW_TEXT_CHARS) : null, html: text ? null : cleanText(i.html, RAW_HTML_CHARS) });
  const subj = cleanText(i.subject, 300)?.trim();
  const subject = subj ? `Objet : ${subj}\n\n` : "";
  return cleanText(`${subject}${body}`, REQUEST_LIMITS.pasteChars)!.trim() || "(email vide)";
}

/** Refus de la base pour le contenu (classes SQL 22 et 23) : réessayer ne changerait rien. */
export function isContentRefusal(e: unknown): boolean {
  for (let cur: unknown = e, i = 0; cur && i < 5; cur = (cur as { cause?: unknown }).cause, i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && /^2[23][0-9A-Z]{3}$/.test(code)) return true;
  }
  return false;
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
    const emailId = await insertInboundEmail(tx, { messageId: cleanText(item.messageId, 998)!, raw: reducedRaw(item), receivedAt: now });
    if (!emailId) return { outcome: "DEJA_RECU" };
    const today = localDate(now, await orgTerritory(tx));
    if (!(await bumpDailyCount(tx, today, "email", EMAILS_PER_DAY))) {
      await deleteInboundEmail(tx, emailId);
      return { outcome: "PLAFOND" };
    }
    const score = spamOf(item.spamScore);
    const spam = score !== null && score >= SPAM_SCORE_MAX;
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
      spamScore: spamOf(item.spamScore),
    });
    await linkInboundEmail(tx, emailId, id);
    return { outcome: spam ? "INDESIRABLE" : "CREEE", requestId: id };
  });
  log(r.outcome === "CREEE" || r.outcome === "INDESIRABLE" ? "email_recu" : "email_recu_ecarte", { orgId: found, reason: r.outcome });
  // La lecture part après l'écriture ; perdue, le rattrapage (toutes les 5 min) la reprend.
  if (r.outcome === "CREEE" && r.requestId && deps.enqueue) void deps.enqueue({ orgId: found, requestId: r.requestId }).catch(() => undefined);
  return r.outcome;
}
