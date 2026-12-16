import {
  activeAdminEmails,
  createNotice,
  lastNoticeCreatedOn,
  listConservationDue,
  listOrgsWithConservationWork,
  markNoticeEmail,
  noticeLines,
  openNotices,
  orgTerritory,
  orgTradePack,
  purgeNoticeItems,
  purgeUnconfirmedAccounts,
  refreshNotices,
  withOrgContext,
  type Db,
} from "@timbak/db";
import { localDate, newNoticeDue, noticeEmail, purgeAllowed } from "@timbak/shared";
import type { EmailSender } from "../providers/email.js";

/*
 * Passage de nuit « conservation » (T4.3 1b, ADR-048), 03:45 heure de Paris : comptes jamais confirmés, puis pour
 * chaque entreprise concernée : avis devenus sans objet annulés, effacements permis faits, nouvel avis (un par semaine
 * au plus), emails d'avis envoyés ou retentés. Une entreprise en erreur n'arrête pas les autres. Journal : nombres.
 */
type Log = (event: string, fields?: Record<string, string | number>) => void;

export interface ConservationDeps {
  db: Db;
  email: EmailSender;
  now: () => Date;
  log?: Log;
  /** Tests : entreprises à parcourir (par défaut, la fonction de liste minimale). */
  orgs?: () => Promise<string[]>;
  /** Tests : nettoyage des comptes jamais confirmés (par défaut, la fonction SQL). */
  accounts?: () => Promise<{ deleted: number; kept: number }>;
}

export interface ConservationRunStats {
  comptesEffaces: number;
  comptesGardes: number;
  entreprises: number;
  erreurs: number;
  avisCrees: number;
  avisAnnules: number;
  emailsEnvoyes: number;
  emailsEchoues: number;
  photos: number;
  vocaux: number;
  fichiers: number;
  documents: number;
}

export async function runConservation(deps: ConservationDeps): Promise<ConservationRunStats> {
  const log = deps.log ?? (() => {});
  const s: ConservationRunStats = { comptesEffaces: 0, comptesGardes: 0, entreprises: 0, erreurs: 0, avisCrees: 0, avisAnnules: 0, emailsEnvoyes: 0, emailsEchoues: 0, photos: 0, vocaux: 0, fichiers: 0, documents: 0 };
  try {
    const acc = await (deps.accounts ?? (() => purgeUnconfirmedAccounts(deps.db, deps.now())))();
    s.comptesEffaces = acc.deleted;
    s.comptesGardes = acc.kept;
  } catch (e) {
    s.erreurs++;
    log("conservation_comptes_erreur", { error: e instanceof Error ? e.name : "inconnue" });
  }
  for (const orgId of await (deps.orgs ?? (() => listOrgsWithConservationWork(deps.db, deps.now())))()) {
    s.entreprises++;
    try {
      await runForOrg(deps, orgId, s, log);
    } catch (e) {
      s.erreurs++;
      // Identifiant technique de l'entreprise seulement (aucune donnée personnelle), pour retrouver un échec répété.
      log("conservation_erreur", { entreprise: orgId, error: e instanceof Error ? e.name : "inconnue" });
    }
  }
  log("conservation_fin", { ...s });
  return s;
}

async function runForOrg(deps: ConservationDeps, orgId: string, s: ConservationRunStats, log: Log): Promise<void> {
  const ctx = { orgId, role: "SYSTEM" as const };
  const now = deps.now();
  // 1) Annulations, effacements permis, nouvel avis : une transaction.
  await withOrgContext(deps.db, ctx, async (tx) => {
    const territory = await orgTerritory(tx);
    const today = localDate(now, territory);
    s.avisAnnules += await refreshNotices(tx, today, territory, now);
    for (const n of await openNotices(tx)) {
      const emailedOn = n.emailedAt ? localDate(n.emailedAt, territory) : null;
      if (!purgeAllowed({ emailStatus: n.emailStatus, emailedOn, purgeOn: n.purgeOn }, today)) continue;
      const c = await purgeNoticeItems(tx, n, today, territory, now);
      s.photos += c.photos;
      s.vocaux += c.vocaux;
      s.fichiers += c.fichiers;
      s.documents += c.documents;
    }
    if (newNoticeDue(await lastNoticeCreatedOn(tx), today)) {
      const items = await listConservationDue(tx, today, territory);
      if (items.length > 0 && (await createNotice(tx, items, today))) s.avisCrees++;
    }
  });
  // 2) Emails : hors transaction pour l'envoi, résultat enregistré ensuite.
  const pending = await withOrgContext(deps.db, ctx, async (tx) => {
    const notices = (await openNotices(tx)).filter((n) => n.emailStatus === "A_ENVOYER" || n.emailStatus === "ECHEC");
    if (notices.length === 0) return [];
    const pack = await orgTradePack(tx);
    const to = await activeAdminEmails(tx);
    const today = localDate(deps.now(), await orgTerritory(tx));
    return Promise.all(notices.map(async (n) => ({ n, to, today, mail: noticeEmail(await noticeLines(tx, n.items), n.purgeOn, pack) })));
  });
  for (const { n, to, today, mail } of pending) {
    const sent = to.length > 0 && (await sendAll(deps.email, to, mail));
    const status = await withOrgContext(deps.db, ctx, (tx) => markNoticeEmail(tx, n.id, sent, deps.now(), today));
    if (sent) s.emailsEnvoyes++;
    else s.emailsEchoues++;
    if (status === "ABANDON") log("conservation_email_abandon", { tentatives: n.emailAttempts + 1 });
  }
}

/**
 * Parti dès qu'un dirigeant l'a reçu (l'entreprise est prévenue ; un autre dirigeant n'est pas relancé chaque nuit,
 * revue Fable petit 1) ; INCERTAIN compte comme un échec (renvoyé la nuit suivante, ADR-048).
 */
async function sendAll(email: EmailSender, to: string[], mail: { subject: string; text: string }): Promise<boolean> {
  let ok = false;
  for (const addr of to) {
    const r = await email.sendEmail({ to: addr, subject: mail.subject, text: mail.text, fromName: "Timbak" });
    if (r.ok) ok = true;
  }
  return ok;
}

