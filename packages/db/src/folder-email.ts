import { depotEmailText, linkMarkCount, type DepotEmailDraft, type DepotEmailRequest } from "@timbak/shared";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { createPendingAction, rejectPendingAction, withdrawPendingAction } from "./pending-actions.js";
import { folderLinks, folderPieces, folders } from "./schema/folders.js";
import { clients, companyMemory, organizations, pendingActions, users } from "./schema/index.js";
import { auditLogs } from "./schema/quotes.js";
import { isClientAnonymized } from "./anonymize.js";

/*
 * Envoi du lien de dépôt par email (T3.3 étape 2, ADR-042). Niveau 2 : préparé par le dirigeant (ou par le passage
 * des relances, PR 2b), parti seulement par le moteur d'actions. Le texte garde le repère `[lien du dossier]` :
 * l'adresse du lien n'est jamais écrite en base, elle est recalculée à l'écran et à l'envoi.
 */
export type DepotEmailError = "INTROUVABLE" | "DOSSIER_RANGE" | "RIEN_A_DEMANDER" | "ENVOI_EN_COURS" | "LIEN_MANQUANT" | "CLIENT_ANONYMISE";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN_STATUSES = ["A_DEPOSER", "A_REFAIRE"] as const;

/** Pièces encore à demander au client, dans l'ordre du dossier. */
async function piecesToRequest(tx: Tx, folderId: string) {
  return tx
    .select({ id: folderPieces.id, label: folderPieces.label, reason: folderPieces.redoReason })
    .from(folderPieces)
    .where(and(eq(folderPieces.folderId, folderId), inArray(folderPieces.status, [...OPEN_STATUSES])))
    .orderBy(asc(folderPieces.position));
}

/**
 * Relecture Fable (PR 2b) : une relance automatique en attente qui ne dit plus vrai (pièces demandées changées, lien
 * coupé ou remplacé, dossier rangé ou complet) est retirée tout de suite, sans nom (ne consomme pas l'étape) ; le
 * passage horaire suivant la refait juste si elle est encore due. Rien ne part sans validation du dirigeant.
 */
export async function withdrawStaleRelances(tx: Tx, folderId: string, now: Date = new Date()): Promise<number> {
  const pending = await tx
    .select({ id: pendingActions.id, payload: pendingActions.payload })
    .from(pendingActions)
    .where(
      and(
        eq(pendingActions.kind, "DEPOT_EMAIL"),
        eq(pendingActions.status, "PENDING_APPROVAL"),
        sql`${pendingActions.payload}->>'folderId' = ${folderId}`,
        sql`${pendingActions.payload}->>'variant' = 'RELANCE'`,
      ),
    );
  if (pending.length === 0) return 0;
  const [f] = await tx.select({ archivedAt: folders.archivedAt }).from(folders).where(eq(folders.id, folderId));
  const [link] = await tx
    .select({ id: folderLinks.id })
    .from(folderLinks)
    .where(and(eq(folderLinks.folderId, folderId), isNull(folderLinks.revokedAt), gt(folderLinks.expiresAt, now)));
  const wanted = (await piecesToRequest(tx, folderId)).map((p) => p.id).sort().join(",");
  let n = 0;
  for (const a of pending) {
    const pl = a.payload as { linkId?: string; pieceIds?: string[] };
    const same = !!f && !f.archivedAt && !!link && pl.linkId === link.id && wanted !== "" && [...(pl.pieceIds ?? [])].sort().join(",") === wanted;
    if (!same && (await withdrawPendingAction(tx, a.id))) n++;
  }
  return n;
}

function recipientName(name: string | null | undefined): string | undefined {
  let out = "";
  for (const ch of Array.from((name ?? "").trim())) {
    if (out.length + ch.length > 100) break;
    out += ch;
  }
  return out.trim() || undefined;
}

export async function getDepotEmailDraft(
  tx: Tx,
  folderId: string,
  userId: string | null,
  variant: "LIEN" | "RELANCE" = "LIEN",
): Promise<DepotEmailDraft | { error: "INTROUVABLE" | "DOSSIER_RANGE" | "RIEN_A_DEMANDER" }> {
  if (!UUID.test(folderId)) return { error: "INTROUVABLE" };
  const [f] = await tx.select({ title: folders.title, archivedAt: folders.archivedAt, clientEmail: clients.email, clientName: clients.name }).from(folders).innerJoin(clients, eq(clients.id, folders.clientId)).where(eq(folders.id, folderId));
  if (!f) return { error: "INTROUVABLE" };
  if (f.archivedAt) return { error: "DOSSIER_RANGE" };
  const pieces = await piecesToRequest(tx, folderId);
  if (pieces.length === 0) return { error: "RIEN_A_DEMANDER" };
  const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName }).from(organizations);
  const [me] = userId ? await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId)) : [];
  const [memory] = await tx.select({ data: companyMemory.data }).from(companyMemory);
  const address = (memory?.data as { clientAddress?: string | null } | undefined)?.clientAddress === "TU" ? "TU" : "VOUS";
  const m = depotEmailText({
    variant,
    companyName: org?.legalName ?? org?.name ?? "",
    senderName: me?.displayName ?? null,
    folderTitle: f.title,
    pieces: pieces.map((p) => ({ label: p.label, reason: variant === "RELANCE" ? p.reason : null })),
    address,
  });
  return { to: f.clientEmail ?? "", toName: f.clientName ?? null, subject: m.subject, text: m.text, pieces: pieces.map((p) => ({ id: p.id, label: p.label })) };
}

/**
 * Prépare l'envoi (action `DEPOT_EMAIL` à valider). Une seule action en attente par dossier ET par variante :
 * une ancienne jamais validée est écartée ; une action déjà validée ou en cours bloque (`ENVOI_EN_COURS`).
 */
export async function prepareDepotEmail(
  tx: Tx,
  input: { orgId: string; userId: string | null; folderId: string; linkId: string; variant: "LIEN" | "RELANCE"; step?: 1 | 2; req: DepotEmailRequest },
): Promise<{ actionId: string; payloadSha256: string } | { error: DepotEmailError }> {
  if (!UUID.test(input.folderId)) return { error: "INTROUVABLE" };
  if (linkMarkCount(input.req.text) !== 1) return { error: "LIEN_MANQUANT" };
  const [f] = await tx.select({ clientId: folders.clientId, archivedAt: folders.archivedAt }).from(folders).where(eq(folders.id, input.folderId)).for("update");
  if (!f) return { error: "INTROUVABLE" };
  if (f.archivedAt) return { error: "DOSSIER_RANGE" };
  if (await isClientAnonymized(tx, f.clientId)) return { error: "CLIENT_ANONYMISE" };
  const pieces = await piecesToRequest(tx, input.folderId);
  if (pieces.length === 0) return { error: "RIEN_A_DEMANDER" };
  const previous = await tx
    .select({ id: pendingActions.id, status: pendingActions.status })
    .from(pendingActions)
    .where(
      and(
        eq(pendingActions.kind, "DEPOT_EMAIL"),
        inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"]),
        sql`${pendingActions.payload}->>'folderId' = ${input.folderId}`,
        sql`${pendingActions.payload}->>'variant' = ${input.variant}`,
      ),
    );
  if (previous.some((a) => a.status !== "PENDING_APPROVAL")) return { error: "ENVOI_EN_COURS" };
  // Écartée par le dirigeant (journal avec son nom) ou mise à l'écart par le passage des relances (sans nom).
  for (const old of previous) {
    if (input.userId) await rejectPendingAction(tx, { id: old.id, userId: input.userId });
    else await withdrawPendingAction(tx, old.id);
  }
  const [client] = await tx.select({ name: clients.name }).from(clients).where(eq(clients.id, f.clientId));
  if (input.req.saveEmailOnClient) await tx.update(clients).set({ email: input.req.to, updatedAt: sql`now()` }).where(eq(clients.id, f.clientId));
  const toName = recipientName(client?.name);
  const payload = {
    folderId: input.folderId,
    linkId: input.linkId,
    variant: input.variant,
    ...(input.step ? { step: input.step } : {}),
    pieceIds: pieces.map((p) => p.id),
    to: input.req.to,
    ...(toName ? { toName } : {}),
    subject: input.req.subject,
    text: input.req.text,
  };
  const created = await createPendingAction(tx, { orgId: input.orgId, kind: "DEPOT_EMAIL", payload, source: input.userId ? "dirigeant" : "relance" });
  return { actionId: created.id, payloadSha256: created.payloadSha256 };
}

/** État relu juste avant l'envoi (worker, `SYSTEM`) : lien actif du dossier et pièces encore à demander. */
export async function depotSendState(
  tx: Tx,
  folderId: string,
): Promise<{ archived: boolean; link: { id: string; tokenSha256: string; keyVersion: number; expiresAt: Date } | null; openPieceIds: string[] } | null> {
  if (!UUID.test(folderId)) return null;
  const [f] = await tx.select({ archivedAt: folders.archivedAt }).from(folders).where(eq(folders.id, folderId));
  if (!f) return null;
  const [l] = await tx
    .select({ id: folderLinks.id, tokenSha256: folderLinks.tokenSha256, keyVersion: folderLinks.keyVersion, expiresAt: folderLinks.expiresAt })
    .from(folderLinks)
    .where(and(eq(folderLinks.folderId, folderId), isNull(folderLinks.revokedAt)));
  const pieces = await piecesToRequest(tx, folderId);
  return { archived: f.archivedAt !== null, link: l ?? null, openPieceIds: pieces.map((p) => p.id) };
}

/** Envoi réussi (worker, transaction qui termine l'action) : journal, et premier partage noté s'il ne l'est pas déjà. */
export async function recordDepotEmailed(tx: Tx, input: { folderId: string; userId: string | null; now: Date }): Promise<void> {
  await tx.insert(auditLogs).values({
    organizationId: sql`nullif(current_setting('app.org_id', true), '')::uuid`,
    userId: input.userId,
    action: "DEPOT_LINK_EMAILED",
    entityType: "FOLDER",
    entityId: input.folderId,
  });
  await tx.update(folders).set({ firstLinkSharedAt: input.now }).where(and(eq(folders.id, input.folderId), isNull(folders.firstLinkSharedAt)));
}
