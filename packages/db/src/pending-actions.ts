import { createHash } from "node:crypto";
import { RADAR_THRESHOLDS, ADJUSTABLE_KINDS, CANCEL_WINDOW_MS, linkMarkCount, LOST_WAKEUP_MS, STUCK_EXECUTING_MS, parseActionPayload, payloadHashInput, type ActionKind, type ActionOutcome } from "@timbak/shared";
import { and, asc, desc, eq, gt, gte, inArray, lte, or, sql } from "drizzle-orm";
import type { Db, Tx } from "./org-context.js";
import { pendingActionEvents, pendingActions } from "./schema/index.js";

/**
 * Moteur des actions à valider (T1.2, ADR-010, ADR-022). Chaque fonction reçoit une transaction ouverte par
 * `withOrgContext` : la RLS ne laisse voir que l'entreprise déclarée, au dirigeant (`ADMIN`) ou au worker
 * (`SYSTEM`). Chaque changement de statut est une mise à jour conditionnelle : en cas de course, une seule gagne.
 */
export type PendingActionRow = typeof pendingActions.$inferSelect;
type EventKind = (typeof pendingActionEvents.$inferInsert)["event"];

/** Empreinte SHA-256 du contenu (JSON canonique, voir `payloadHashInput`). */
export function payloadSha256(kind: ActionKind, payload: unknown): string {
  return createHash("sha256").update(payloadHashInput(kind, payload)).digest("hex");
}

/** Historique : horodaté par l'horloge de la base (jamais par l'appelant). */
async function logEvent(tx: Tx, row: Pick<PendingActionRow, "organizationId" | "id" | "payloadSha256">, event: EventKind, userId: string | null): Promise<void> {
  await tx.insert(pendingActionEvents).values({ organizationId: row.organizationId, actionId: row.id, event, userId, payloadSha256: row.payloadSha256 });
}

async function lockAction(tx: Tx, id: string): Promise<PendingActionRow | null> {
  const [row] = await tx.select().from(pendingActions).where(eq(pendingActions.id, id)).for("update");
  return row ?? null;
}

export async function createPendingAction(tx: Tx, input: { orgId: string; kind: ActionKind; payload: unknown; source: string }): Promise<{ id: string; payloadSha256: string }> {
  const parsed = parseActionPayload(input.kind, input.payload);
  if (!parsed.ok) throw new Error("createPendingAction : contenu invalide pour ce type d'action");
  const [row] = await tx
    .insert(pendingActions)
    .values({ organizationId: input.orgId, kind: input.kind, payload: parsed.payload, payloadSha256: payloadSha256(input.kind, parsed.payload), source: input.source })
    .returning();
  await logEvent(tx, row!, "CREATED", null);
  return { id: row!.id, payloadSha256: row!.payloadSha256 };
}

const FAILED_VISIBLE_MS = 30 * 24 * 60 * 60 * 1000;

export async function listPendingActions(tx: Tx, now: Date): Promise<{ toApprove: PendingActionRow[]; failed: PendingActionRow[] }> {
  const toApprove = await tx
    .select()
    .from(pendingActions)
    .where(inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED"]))
    .orderBy(asc(pendingActions.createdAt))
    .limit(200);
  const failed = await tx
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.status, "FAILED"), gte(pendingActions.updatedAt, new Date(now.getTime() - FAILED_VISIBLE_MS))))
    .orderBy(desc(pendingActions.updatedAt))
    .limit(50);
  return { toApprove, failed };
}

export async function getPendingAction(tx: Tx, id: string): Promise<PendingActionRow | null> {
  const [row] = await tx.select().from(pendingActions).where(eq(pendingActions.id, id));
  return row ?? null;
}

type Refusal<R extends string> = { ok: false; reason: R };

export async function approvePendingAction(
  tx: Tx,
  input: { id: string; userId: string; payloadSha256: string; now: Date; approvalId: string },
): Promise<{ ok: true; executeAt: Date } | Refusal<"INTROUVABLE" | "DEJA_TRAITEE" | "CONTENU_MODIFIE">> {
  const row = await lockAction(tx, input.id);
  if (!row) return { ok: false, reason: "INTROUVABLE" };
  if (row.status !== "PENDING_APPROVAL") return { ok: false, reason: "DEJA_TRAITEE" };
  if (row.payloadSha256 !== input.payloadSha256) return { ok: false, reason: "CONTENU_MODIFIE" };
  const executeAt = new Date(input.now.getTime() + CANCEL_WINDOW_MS);
  await tx
    .update(pendingActions)
    .set({ status: "APPROVED", approvalId: input.approvalId, approvedBy: input.userId, approvedAt: input.now, executeAt, updatedAt: input.now })
    .where(and(eq(pendingActions.id, row.id), eq(pendingActions.status, "PENDING_APPROVAL")));
  await logEvent(tx, row, "APPROVED", input.userId);
  return { ok: true, executeAt };
}

export async function cancelPendingAction(tx: Tx, input: { id: string; userId: string }): Promise<{ ok: true; approvalId: string } | Refusal<"INTROUVABLE" | "TROP_TARD" | "DEJA_TRAITEE">> {
  const row = await lockAction(tx, input.id);
  if (!row) return { ok: false, reason: "INTROUVABLE" };
  if (row.status === "EXECUTING" || row.status === "DONE" || row.status === "FAILED") return { ok: false, reason: "TROP_TARD" };
  if (row.status !== "APPROVED" || !row.approvalId) return { ok: false, reason: "DEJA_TRAITEE" };
  await tx
    .update(pendingActions)
    .set({ status: "PENDING_APPROVAL", approvalId: null, approvedBy: null, approvedAt: null, executeAt: null, updatedAt: sql`now()` })
    .where(and(eq(pendingActions.id, row.id), eq(pendingActions.status, "APPROVED")));
  await logEvent(tx, row, "CANCELLED", input.userId);
  return { ok: true, approvalId: row.approvalId };
}

export async function rejectPendingAction(tx: Tx, input: { id: string; userId: string }): Promise<{ ok: true } | Refusal<"INTROUVABLE" | "DEJA_TRAITEE">> {
  const row = await lockAction(tx, input.id);
  if (!row) return { ok: false, reason: "INTROUVABLE" };
  if (row.status !== "PENDING_APPROVAL") return { ok: false, reason: "DEJA_TRAITEE" };
  await tx.update(pendingActions).set({ status: "REJECTED", updatedAt: sql`now()` }).where(eq(pendingActions.id, row.id));
  await logEvent(tx, row, "REJECTED", input.userId);
  return { ok: true };
}

/**
 * Mise à l'écart par Timbak (relances, ADR-035) : comme « Ignorer », mais sans utilisateur (`user_id` nul dans
 * l'historique) ; l'étape n'est donc pas consommée. Permise en contexte ADMIN comme SYSTEM (déclencheur 0006).
 */
export async function withdrawPendingAction(tx: Tx, id: string): Promise<boolean> {
  const row = await lockAction(tx, id);
  if (!row || row.status !== "PENDING_APPROVAL") return false;
  await tx.update(pendingActions).set({ status: "REJECTED", updatedAt: sql`now()` }).where(and(eq(pendingActions.id, row.id), eq(pendingActions.status, "PENDING_APPROVAL")));
  await logEvent(tx, row, "REJECTED", null);
  return true;
}

/** Ajuster (email, relance d'impayé — ADR-035, lien de dépôt — ADR-042) : objet et texte seulement ; destinataire, montant et pièce ne changent pas. */
export async function adjustPendingAction(
  tx: Tx,
  input: { id: string; userId: string; subject: string; text: string },
): Promise<{ ok: true; row: PendingActionRow } | Refusal<"INTROUVABLE" | "DEJA_TRAITEE" | "LIEN_MANQUANT">> {
  const row = await lockAction(tx, input.id);
  if (!row) return { ok: false, reason: "INTROUVABLE" };
  const kind = ADJUSTABLE_KINDS.find((k) => k === row.kind);
  if (row.status !== "PENDING_APPROVAL" || !kind) return { ok: false, reason: "DEJA_TRAITEE" };
  // Lien de dépôt (ADR-042) : le texte ajusté doit garder le repère du lien exactement une fois.
  if (kind === "DEPOT_EMAIL" && linkMarkCount(input.text) !== 1) return { ok: false, reason: "LIEN_MANQUANT" };
  const parsed = parseActionPayload(kind, { ...(row.payload as object), subject: input.subject, text: input.text });
  if (!parsed.ok) throw new Error("adjustPendingAction : contenu invalide");
  const sha = payloadSha256(kind, parsed.payload);
  const [updated] = await tx
    .update(pendingActions)
    .set({ payload: parsed.payload, payloadSha256: sha, updatedAt: sql`now()` })
    .where(and(eq(pendingActions.id, row.id), eq(pendingActions.status, "PENDING_APPROVAL")))
    .returning();
  await logEvent(tx, updated!, "ADJUSTED", input.userId);
  return { ok: true, row: updated! };
}

/**
 * Le worker réclame l'action : une seule mise à jour conditionnelle (même validation, délai écoulé).
 * Rien → annulée, revalidée ou déjà partie. Réveil trop tôt → l'heure prévue est renvoyée.
 */
export async function claimPendingAction(tx: Tx, input: { id: string; approvalId: string; now: Date }): Promise<{ claimed: PendingActionRow } | { claimed: null; executeAt?: Date }> {
  const [claimed] = await tx
    .update(pendingActions)
    .set({ status: "EXECUTING", updatedAt: input.now })
    .where(and(eq(pendingActions.id, input.id), eq(pendingActions.status, "APPROVED"), eq(pendingActions.approvalId, input.approvalId), lte(pendingActions.executeAt, input.now)))
    .returning();
  if (claimed) {
    await logEvent(tx, claimed, "EXECUTING", null);
    return { claimed };
  }
  const [early] = await tx
    .select({ executeAt: pendingActions.executeAt })
    .from(pendingActions)
    .where(and(eq(pendingActions.id, input.id), eq(pendingActions.status, "APPROVED"), eq(pendingActions.approvalId, input.approvalId)));
  return early?.executeAt ? { claimed: null, executeAt: early.executeAt } : { claimed: null };
}

export async function finishPendingAction(tx: Tx, input: { id: string; outcome: ActionOutcome | null }): Promise<void> {
  const status = input.outcome === null ? "DONE" : "FAILED";
  const [row] = await tx
    .update(pendingActions)
    .set({ status, outcome: input.outcome, updatedAt: sql`now()` })
    .where(and(eq(pendingActions.id, input.id), eq(pendingActions.status, "EXECUTING")))
    .returning();
  if (row) await logEvent(tx, row, status, null);
}

export interface LostWakeup {
  orgId: string;
  actionId: string;
  approvalId: string;
  executeAt: Date;
}

/**
 * Filet de sécurité, toutes entreprises (fonctions `actions_private.*`, rôle `timbak_jobs`) : envois sans
 * nouvelle depuis 10 min → « non confirmé » ; actions validées dont le réveil s'est perdu depuis 1 min.
 */
export async function sweepPendingActions(db: Db, now: Date): Promise<{ lostWakeups: LostWakeup[]; markedUncertain: number }> {
  const marked = await db.execute<{ n: number }>(sql`select actions_private.mark_uncertain(${new Date(now.getTime() - STUCK_EXECUTING_MS).toISOString()}::timestamptz, ${now.toISOString()}::timestamptz) as n`);
  const lost = await db.execute<{ org_id: string; action_id: string; approval_id: string; execute_at: string | Date }>(
    sql`select * from actions_private.lost_wakeups(${new Date(now.getTime() - LOST_WAKEUP_MS).toISOString()}::timestamptz)`,
  );
  return {
    markedUncertain: Number(marked[0]?.n ?? 0),
    lostWakeups: lost.map((r) => ({ orgId: r.org_id, actionId: r.action_id, approvalId: r.approval_id, executeAt: new Date(r.execute_at) })),
  };
}

/**
 * Réponses à une demande entrante (T4.1 étape 2, PR 2b) pas encore parties : à valider, validées (5 s) ou en cours
 * d'envoi. Le lien vers la demande est dans le contenu figé (`payload.requestId`).
 */
/**
 * Créneaux déjà proposés à d'autres clients (réponses à valider, validées, en cours, ou parties depuis moins de 48 h),
 * pas encore passés : comptés comme occupés pour ne jamais proposer ni valider le même créneau à deux clients
 * (relecture Fable, PR 2b). Choix de Nicolas (16/12) : libéré 48 h après l'envoi sans suite, ou dès que la demande
 * est ignorée (ou effacée), pour ne jamais geler un chantier pour un client qui ne répond pas.
 */
/** Durée pendant laquelle un créneau proposé et envoyé reste réservé au client (choix de Nicolas, 16/12). */
export const REPLY_SLOT_HOLD_MS = RADAR_THRESHOLDS.slotHoldMs;

export async function proposedReplySlots(tx: Tx, o: { after: Date; exceptRequestId: string | null }): Promise<{ start: Date; end: Date }[]> {
  const rows = await tx
    .select({ payload: pendingActions.payload })
    .from(pendingActions)
    .where(
      and(
        eq(pendingActions.kind, "REQUEST_REPLY"),
        or(
          inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"]),
          and(eq(pendingActions.status, "DONE"), gt(pendingActions.updatedAt, new Date(o.after.getTime() - REPLY_SLOT_HOLD_MS))),
        ),
        sql`EXISTS (SELECT 1 FROM client_requests c WHERE c.id::text = ${pendingActions.payload}->>'requestId' AND c.status <> 'IGNOREE')`,
        sql`${pendingActions.payload}->'slot' IS NOT NULL AND jsonb_typeof(${pendingActions.payload}->'slot') = 'object'`,
        sql`(${pendingActions.payload}->'slot'->>'endsAt')::timestamptz > ${o.after.toISOString()}::timestamptz`,
        o.exceptRequestId ? sql`${pendingActions.payload}->>'requestId' <> ${o.exceptRequestId}` : sql`true`,
      ),
    );
  return rows.flatMap((r) => {
    const slot = (r.payload as { slot?: { startsAt?: string; endsAt?: string } | null }).slot;
    const start = new Date(slot?.startsAt ?? "");
    const end = new Date(slot?.endsAt ?? "");
    return Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && start < end ? [{ start, end }] : [];
  });
}

export async function openRequestReplies(tx: Tx, requestId: string): Promise<PendingActionRow[]> {
  return tx
    .select()
    .from(pendingActions)
    .where(
      and(
        eq(pendingActions.kind, "REQUEST_REPLY"),
        inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"]),
        sql`${pendingActions.payload}->>'requestId' = ${requestId}`,
      ),
    )
    .orderBy(asc(pendingActions.createdAt));
}

/**
 * Anonymisation d'un client (ADR-048) : le contenu d'une action encore à valider est vidé (nouvelle empreinte), puis
 * l'action est mise à l'écart comme `withdrawPendingAction`. Rien ne part, plus aucune donnée du client n'y reste.
 */
export async function eraseAndWithdrawPendingAction(tx: Tx, id: string): Promise<boolean> {
  const row = await lockAction(tx, id);
  if (!row || row.status !== "PENDING_APPROVAL") return false;
  const payload = { efface: true };
  await tx.update(pendingActions).set({ payload, payloadSha256: payloadSha256(row.kind, payload), updatedAt: sql`now()` }).where(eq(pendingActions.id, row.id));
  return withdrawPendingAction(tx, id);
}
