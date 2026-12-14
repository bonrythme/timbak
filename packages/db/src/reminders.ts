import { addDays, defaultReminderEmail, invoiceReminderPayloadSchema, type ReminderHistoryStatus, invoiceState, outgoingInfo, reminderStepDue, type InvoiceReminderPayload, type ReminderStep } from "@timbak/shared";
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { outgoingForInvoices } from "./einvoice-outgoing.js";
import { fullyCreditedIds } from "./invoice-deposits.js";
import { invoiceFigures } from "./invoices.js";
import type { Db, Tx } from "./org-context.js";
import { createPendingAction, withdrawPendingAction } from "./pending-actions.js";
import { auditLogs, clients, companyMemory, invoiceDepositDeductions, invoiceDocuments, invoiceReminders, invoiceReminderStops, invoices, organizations, pendingActions, users } from "./schema/index.js";

/**
 * Relances d'impayés (T2.5, ADR-035). Le passage horaire prépare, pour chaque facture échue déjà transmise au client,
 * l'action `INVOICE_REMINDER` de l'étape due (J+3, J+10, J+20) ; elle ne part qu'après validation du dirigeant et
 * 5 s d'annulation (ADR-022). Toutes les fonctions reçoivent une transaction de `withOrgContext` (RLS).
 */
const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Étiquettes plateforme qui interdisent toute relance (ADR-033). */
const PLATFORM_BLOCKED = new Set(["REJETEE", "REFUSEE"]);
/** Étiquettes plateforme qui prouvent que le client a reçu la facture. */
const PLATFORM_DELIVERED = new Set(["DEPOSEE", "RECUE", "APPROUVEE"]);

/** Ce qu'il faut savoir d'une facture pour la relancer, la garder relancée ou laisser partir sa relance. */
export interface ReminderFacts {
  invoiceId: string;
  number: string;
  dueOn: string;
  clientId: string | null;
  balanceCents: number;
  /** Reste à payer positif et facture non annulée par avoir (état « à payer » ou « en retard »). */
  open: boolean;
  /** Partie chez le client : email de la facture envoyé, ou dépôt plateforme reçu. */
  transmitted: boolean;
  /** Rejetée ou refusée par la plateforme. */
  platformBlocked: boolean;
  /** Relances arrêtées par le dirigeant (dernière ligne d'arrêt). */
  stopped: boolean;
  professional: boolean;
  pdfSha256: string | null;
}

/** Faits de relance des factures émises (hors avoirs) données ; les autres sont absentes de la carte rendue. */
export async function reminderFacts(tx: Tx, invoiceIds: readonly string[]): Promise<Map<string, ReminderFacts>> {
  const ids = [...new Set(invoiceIds.filter((i) => UUID.test(i)))];
  const out = new Map<string, ReminderFacts>();
  if (ids.length === 0) return out;
  const rows = await tx
    .select({ i: invoices, clientKind: clients.kind, sha256: invoiceDocuments.sha256 })
    .from(invoices)
    .leftJoin(clients, eq(clients.id, invoices.clientId))
    .leftJoin(invoiceDocuments, eq(invoiceDocuments.invoiceId, invoices.id))
    .where(and(inArray(invoices.id, ids), eq(invoices.status, "EMISE"), ne(invoices.kind, "AVOIR"), isNotNull(invoices.number), isNotNull(invoices.dueOn)));
  if (rows.length === 0) return out;
  const found = rows.map((r) => r.i.id);
  const figs = await invoiceFigures(tx, found);
  const balanceIds = new Set((await tx.selectDistinct({ id: invoiceDepositDeductions.invoiceId }).from(invoiceDepositDeductions).where(inArray(invoiceDepositDeductions.invoiceId, found))).map((r) => r.id));
  const cancelledBalances = await fullyCreditedIds(tx, [...balanceIds]);
  const emailed = new Set(
    (
      await tx
        .selectDistinct({ id: sql<string>`${pendingActions.payload}->>'invoiceId'` })
        .from(pendingActions)
        .where(and(eq(pendingActions.kind, "INVOICE_EMAIL"), eq(pendingActions.status, "DONE"), sql`${pendingActions.payload}->>'invoiceId' in (${sql.join(found.map((f) => sql`${f}`), sql`, `)})`))
    ).map((r) => r.id),
  );
  const platform = await outgoingForInvoices(tx, found);
  const stops = await tx.execute<{ invoice_id: string; stopped: boolean }>(sql`
    select distinct on (invoice_id) invoice_id, stopped from invoice_reminder_stops
    where invoice_id in (${sql.join(found.map((f) => sql`${f}::uuid`), sql`, `)}) order by invoice_id, at desc, id desc`);
  const stopped = new Set(stops.filter((s) => s.stopped).map((s) => s.invoice_id));
  for (const { i, clientKind, sha256 } of rows) {
    const f = figs.get(i.id)!;
    const total = i.totalTtcCents ?? 0;
    const state = invoiceState(
      { totalTtcCents: total, creditedTtcCents: f.creditedTtcCents, paidCents: f.paidCents, dueOn: i.dueOn!, ...(balanceIds.has(i.id) ? { fullyCredited: cancelledBalances.has(i.id) } : {}) },
      i.dueOn!,
    );
    const label = outgoingInfo(platform.get(i.id) ?? null)?.label ?? null;
    const snapKind = (i.clientSnapshot as { kind?: string | null } | null)?.kind;
    out.set(i.id, {
      invoiceId: i.id,
      number: i.number!,
      dueOn: i.dueOn!,
      clientId: i.clientId,
      balanceCents: total - f.creditedTtcCents - f.paidCents,
      open: state === "A_PAYER" || state === "EN_RETARD",
      transmitted: emailed.has(i.id) || (label !== null && PLATFORM_DELIVERED.has(label)),
      platformBlocked: label !== null && PLATFORM_BLOCKED.has(label),
      stopped: stopped.has(i.id),
      professional: (snapKind === undefined ? clientKind : snapKind) === "PROFESSIONNEL",
      pdfSha256: sha256,
    });
  }
  return out;
}

/** Relançable aujourd'hui, à l'étape près (§ 4.1 de la conception). */
const eligible = (f: ReminderFacts) => f.open && f.balanceCents > 0 && f.transmitted && !f.platformBlocked && !f.stopped && f.clientId !== null && f.pdfSha256 !== null;

/**
 * Étapes consommées par facture : une relance à valider, validée, en cours, partie, non confirmée, ou ignorée par le
 * dirigeant. Une relance écartée par Timbak ou en erreur ne consomme rien ; après un refus de l'envoi, l'étape reste
 * consommée tant que l'email actuel du client est celui qui a été refusé (ajustement 2 de Nicolas).
 */
export async function consumedSteps(tx: Tx, invoiceIds: readonly string[]): Promise<Map<string, ReminderStep[]>> {
  const ids = [...new Set(invoiceIds.filter((i) => UUID.test(i)))];
  const out = new Map<string, ReminderStep[]>();
  for (const id of ids) out.set(id, []);
  if (ids.length === 0) return out;
  const rows = await tx.execute<{ invoice_id: string; step: number; status: string; outcome: string | null; to: string | null; current: string | null; by_user: boolean }>(sql`
    select r.invoice_id, r.step, a.status, a.outcome, a.payload->>'to' as to, c.email as current,
      exists (select 1 from pending_action_events e where e.action_id = a.id and e.event = 'REJECTED' and e.user_id is not null) as by_user
    from invoice_reminders r
    join pending_actions a on a.id = r.action_id
    join invoices i on i.id = r.invoice_id
    left join clients c on c.id = i.client_id
    where r.invoice_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
  for (const r of rows) {
    const refusedSameAddress = r.outcome === "REFUSE" && !(r.current !== null && r.to !== null && r.current.trim().toLowerCase() !== r.to.trim().toLowerCase());
    const consumed =
      ["PENDING_APPROVAL", "APPROVED", "EXECUTING", "DONE"].includes(r.status) ||
      (r.status === "FAILED" && (r.outcome === "INCERTAIN" || refusedSameAddress)) ||
      (r.status === "REJECTED" && r.by_user);
    const list = out.get(r.invoice_id)!;
    if (consumed && !list.includes(r.step as ReminderStep)) list.push(r.step as ReminderStep);
  }
  for (const l of out.values()) l.sort();
  return out;
}

export interface ReminderCandidate {
  invoiceId: string;
  number: string;
  dueOn: string;
  step: ReminderStep;
  balanceCents: number;
  clientId: string;
  /** Email actuel de la fiche client ; `null` : la relance attend l'email. */
  to: string | null;
  toName: string | null;
  professional: boolean;
  pdfSha256: string;
}

/**
 * Sélection unique (ajustement 3) : utilisée par la préparation ET par la carte « relance attend l'email ».
 * Facture émise, échue de 3 à 60 jours au fuseau du territoire, déjà transmise, non arrêtée, ni rejetée ni refusée,
 * reste à payer positif, étape due non consommée.
 */
export async function reminderCandidates(tx: Tx, today: string): Promise<ReminderCandidate[]> {
  const rows = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.status, "EMISE"),
        ne(invoices.kind, "AVOIR"),
        isNotNull(invoices.clientId),
        sql`${invoices.dueOn} between ${addDays(today, -60)}::date and ${addDays(today, -3)}::date`,
      ),
    )
    .orderBy(asc(invoices.dueOn), asc(invoices.id))
    .limit(2000);
  const facts = [...(await reminderFacts(tx, rows.map((r) => r.id))).values()].filter(eligible);
  if (facts.length === 0) return [];
  const consumed = await consumedSteps(tx, facts.map((f) => f.invoiceId));
  const contacts = new Map(
    (await tx.select({ id: clients.id, email: clients.email, name: clients.name }).from(clients).where(inArray(clients.id, [...new Set(facts.map((f) => f.clientId!))]))).map((c) => [c.id, c]),
  );
  const out: ReminderCandidate[] = [];
  for (const f of facts) {
    const step = reminderStepDue({ dueOn: f.dueOn, today, consumed: consumed.get(f.invoiceId) ?? [] });
    if (step === null) continue;
    const c = contacts.get(f.clientId!);
    out.push({
      invoiceId: f.invoiceId,
      number: f.number,
      dueOn: f.dueOn,
      step,
      balanceCents: f.balanceCents,
      clientId: f.clientId!,
      to: c?.email?.trim() ? c.email.trim() : null,
      toName: c?.name ?? null,
      professional: f.professional,
      pdfSha256: f.pdfSha256!,
    });
  }
  return out;
}

/** Nom du destinataire coupé à 100 caractères (limite du contenu d'une action) sans casser un caractère. */
function recipientName(name: string | null): string | undefined {
  let out = "";
  for (const ch of Array.from((name ?? "").trim())) {
    if (out.length + ch.length > 100) break;
    out += ch;
  }
  return out.trim() || undefined;
}

/** Relances à valider (pas encore validées) d'une facture. */
async function pendingRemindersOf(tx: Tx, invoiceId: string): Promise<{ actionId: string; step: number; payload: Partial<InvoiceReminderPayload> }[]> {
  return (
    await tx
      .select({ actionId: invoiceReminders.actionId, step: invoiceReminders.step, payload: pendingActions.payload })
      .from(invoiceReminders)
      .innerJoin(pendingActions, eq(pendingActions.id, invoiceReminders.actionId))
      .where(and(eq(invoiceReminders.invoiceId, invoiceId), eq(pendingActions.status, "PENDING_APPROVAL")))
  ).map((r) => ({ ...r, payload: r.payload as Partial<InvoiceReminderPayload> }));
}

/**
 * Mise à l'écart d'office (ajustement 1) : la relance encore à valider d'une facture payée (en tout ou en partie),
 * créditée, rejetée ou refusée par la plateforme, ou arrêtée, est écartée SANS utilisateur ; l'étape n'est pas
 * consommée et revient au passage suivant si elle est encore due. Appelée en contexte ADMIN (paiement, avoir,
 * arrêt) comme SYSTEM (passage, lecture plateforme). Rend le nombre de relances écartées.
 */
export async function withdrawStaleReminders(tx: Tx, invoiceId: string): Promise<number> {
  if (!UUID.test(invoiceId)) return 0;
  const pending = await pendingRemindersOf(tx, invoiceId);
  if (pending.length === 0) return 0;
  const f = (await reminderFacts(tx, [invoiceId])).get(invoiceId);
  let n = 0;
  for (const p of pending) {
    const stale = !f || !f.open || f.platformBlocked || f.stopped || f.balanceCents !== p.payload.balanceCents || f.pdfSha256 !== p.payload.pdfSha256;
    if (stale && (await withdrawPendingAction(tx, p.actionId))) n++;
  }
  return n;
}

/**
 * Passage du jour pour l'entreprise du contexte (SYSTEM) : un verrou par entreprise empêche deux passages simultanés
 * de préparer deux fois la même étape. Écarte d'abord les relances devenues fausses, puis prépare les étapes dues ;
 * une nouvelle étape écarte l'ancienne encore à valider. Sans email : rien, l'identifiant est rendu pour la carte.
 */
export async function prepareReminders(tx: Tx, today: string): Promise<{ prepared: number; missingEmail: string[]; skipped?: string[] }> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('invoice_reminders:' || current_setting('app.org_id', true), 0))`);
  const withPending = await tx
    .selectDistinct({ id: invoiceReminders.invoiceId })
    .from(invoiceReminders)
    .innerJoin(pendingActions, eq(pendingActions.id, invoiceReminders.actionId))
    .where(eq(pendingActions.status, "PENDING_APPROVAL"));
  for (const r of withPending) await withdrawStaleReminders(tx, r.id);

  const candidates = await reminderCandidates(tx, today);
  const missingEmail = candidates.filter((c) => c.to === null).map((c) => c.invoiceId);
  const ready = candidates.filter((c) => c.to !== null);
  if (ready.length === 0) return { prepared: 0, missingEmail };

  const [org] = await tx.select({ id: organizations.id, name: organizations.name, legalName: organizations.legalName }).from(organizations).where(eq(organizations.id, ORG));
  if (!org) return { prepared: 0, missingEmail };
  const [leader] = await tx.select({ name: users.displayName }).from(users).where(eq(users.role, "ADMIN")).orderBy(asc(users.createdAt)).limit(1);
  const [memory] = await tx.select({ data: companyMemory.data }).from(companyMemory);
  const address = (memory?.data as { clientAddress?: string | null } | undefined)?.clientAddress === "TU" ? "TU" : "VOUS";
  const companyName = org.legalName ?? org.name;

  let prepared = 0;
  /** Relances impossibles à préparer (adresse ou nom illisibles pour l'envoi) : écartées sans bloquer les autres. */
  const skipped: string[] = [];
  for (const c of ready) {
    for (const old of await pendingRemindersOf(tx, c.invoiceId)) if (old.step < c.step) await withdrawPendingAction(tx, old.actionId);
    const m = defaultReminderEmail({ step: c.step, number: c.number, balanceCents: c.balanceCents, dueOn: c.dueOn, companyName, senderName: leader?.name ?? null, professional: c.professional, address });
    const toName = recipientName(c.toName);
    const payload: InvoiceReminderPayload = {
      invoiceId: c.invoiceId,
      invoiceNumber: c.number,
      step: c.step,
      pdfSha256: c.pdfSha256,
      balanceCents: c.balanceCents,
      dueOn: c.dueOn,
      to: c.to!,
      ...(toName ? { toName } : {}),
      subject: m.subject,
      text: m.text,
    };
    if (!invoiceReminderPayloadSchema.safeParse(payload).success) {
      skipped.push(c.invoiceId);
      continue;
    }
    const created = await createPendingAction(tx, { orgId: org.id, kind: "INVOICE_REMINDER", payload, source: "relance" });
    await tx.insert(invoiceReminders).values({ organizationId: org.id, invoiceId: c.invoiceId, step: c.step, actionId: created.id, preparedOn: today });
    prepared++;
  }
  return skipped.length > 0 ? { prepared, missingEmail, skipped } : { prepared, missingEmail };
}

/**
 * Entreprises à parcourir par le passage horaire (fonction `reminders_private`, accord de Nicolas du 14/12) :
 * identifiants seulement, dans une transaction déclarée « tâche de fond ».
 */
export async function listOrgsToRemind(db: Db): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const rows = await tx.execute<{ id: string }>(sql`select o as id from reminders_private.orgs_with_open_invoices() o`);
    return rows.map((r) => r.id);
  });
}

/** « Ne plus relancer cette facture » / « Reprendre les relances » (dirigeant). L'arrêt écarte la relance à valider. */
export async function setRemindersStopped(tx: Tx, invoiceId: string, stopped: boolean, userId: string): Promise<"OK" | "INTROUVABLE"> {
  if (!UUID.test(invoiceId)) return "INTROUVABLE";
  const [inv] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.status, "EMISE"), ne(invoices.kind, "AVOIR")))
    .for("update");
  if (!inv) return "INTROUVABLE";
  await tx.insert(invoiceReminderStops).values({ organizationId: ORG, invoiceId, stopped, by: userId });
  if (stopped) await withdrawStaleReminders(tx, invoiceId);
  return "OK";
}

/** Garde à l'envoi (exécuteur) : état relu juste avant le départ. La règle des 60 jours ne s'applique pas ici. */
export async function reminderGuardState(tx: Tx, invoiceId: string): Promise<{ status: string; balanceCents: number; excluded: boolean } | null> {
  const f = (await reminderFacts(tx, [invoiceId])).get(invoiceId);
  if (!f) return null;
  return { status: "EMISE", balanceCents: f.balanceCents, excluded: !f.open || f.platformBlocked || f.stopped };
}

/** Après une relance partie : « relance envoyée » au journal d'audit, avec l'empreinte du PDF joint. */
export async function recordInvoiceReminded(tx: Tx, input: { invoiceId: string; userId: string | null; sha256: string }): Promise<void> {
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: input.userId, action: "INVOICE_REMINDED", entityType: "INVOICE", entityId: input.invoiceId, sha256: input.sha256 });
}

/** Vrai si le dirigeant a arrêté les relances de cette facture (dernière ligne). */
export async function remindersStopped(tx: Tx, invoiceId: string): Promise<boolean> {
  return (await reminderFacts(tx, [invoiceId])).get(invoiceId)?.stopped ?? false;
}


/** Historique des relances d'une facture, de la plus ancienne à la plus récente. */
export async function reminderHistory(tx: Tx, invoiceId: string): Promise<{ step: ReminderStep; status: ReminderHistoryStatus; at: string }[]> {
  if (!UUID.test(invoiceId)) return [];
  const rows = await tx.execute<{ step: number; status: string; outcome: string | null; at: string | Date; by_user: boolean }>(sql`
    select r.step, a.status, a.outcome, a.updated_at as at,
      exists (select 1 from pending_action_events e where e.action_id = a.id and e.event = 'REJECTED' and e.user_id is not null) as by_user
    from invoice_reminders r join pending_actions a on a.id = r.action_id
    where r.invoice_id = ${invoiceId}::uuid order by r.created_at, r.id`);
  return rows.map((r) => {
    const status: ReminderHistoryStatus =
      r.status === "DONE"
        ? "ENVOYEE"
        : r.status === "REJECTED"
          ? r.by_user
            ? "IGNOREE"
            : "ECARTEE"
          : r.status === "FAILED"
            ? r.outcome === "REFUSE"
              ? "PAS_PARTIE"
              : r.outcome === "INCERTAIN"
                ? "NON_CONFIRMEE"
                : "ECARTEE"
            : "A_VALIDER";
    return { step: r.step as ReminderStep, status, at: new Date(r.at).toISOString() };
  });
}
