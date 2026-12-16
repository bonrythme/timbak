import { defaultDocumentEmail, documentFileName, type DocumentEmailDraft, type DocumentEmailRequest } from "@timbak/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { createPendingAction, rejectPendingAction } from "./pending-actions.js";
import { externalDocumentFiles, externalDocumentVersions, externalDocuments } from "./schema/external-documents.js";
import { clients, organizations, pendingActions, users } from "./schema/index.js";
import { auditLogs } from "./schema/quotes.js";
import { isClientAnonymized } from "./anonymize.js";

/*
 * Envoi par email d'un document importé puis signé (T3.3 étape 1, ADR-041). Niveau 2 : préparé par le dirigeant,
 * parti seulement par le moteur d'actions. Le PDF n'est jamais recopié dans l'action : seule son empreinte l'est,
 * revérifiée par l'exécuteur au moment de l'envoi.
 */
export type DocumentEmailError = "INTROUVABLE" | "DOCUMENT_CHANGE" | "FICHIER_PURGE" | "ENVOI_EN_COURS" | "CLIENT_ANONYMISE";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function versionOf(tx: Tx, documentId: string, seq: number | "latest") {
  const [v] = await tx
    .select({ seq: externalDocumentVersions.seq, sha256: externalDocumentVersions.sha256, byteSize: externalDocumentVersions.byteSize, purged: sql<boolean>`${externalDocumentFiles.purgedAt} IS NOT NULL` })
    .from(externalDocumentVersions)
    .innerJoin(externalDocumentFiles, eq(externalDocumentFiles.versionId, externalDocumentVersions.id))
    .where(and(eq(externalDocumentVersions.documentId, documentId), seq === "latest" ? undefined : eq(externalDocumentVersions.seq, seq)))
    .orderBy(desc(externalDocumentVersions.seq))
    .limit(1);
  return v;
}

/** Nom du destinataire tiré de la fiche client, coupé à 100 caractères sans casser un caractère. */
function recipientName(name: string | null | undefined): string | undefined {
  let out = "";
  for (const ch of Array.from((name ?? "").trim())) {
    if (out.length + ch.length > 100) break;
    out += ch;
  }
  return out.trim() || undefined;
}

export async function getDocumentEmailDraft(tx: Tx, id: string, userId: string): Promise<DocumentEmailDraft | { error: DocumentEmailError }> {
  if (!UUID.test(id)) return { error: "INTROUVABLE" };
  const [doc] = await tx.select({ title: externalDocuments.title, clientId: externalDocuments.clientId }).from(externalDocuments).where(eq(externalDocuments.id, id));
  if (!doc) return { error: "INTROUVABLE" };
  const v = await versionOf(tx, id, "latest");
  if (!v) return { error: "INTROUVABLE" };
  if (v.purged) return { error: "FICHIER_PURGE" };
  if (await isClientAnonymized(tx, doc.clientId)) return { error: "CLIENT_ANONYMISE" };
  const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName }).from(organizations);
  const [me] = await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId));
  const [c] = doc.clientId ? await tx.select({ email: clients.email, name: clients.name }).from(clients).where(eq(clients.id, doc.clientId)) : [];
  const m = defaultDocumentEmail({ title: doc.title, companyName: org?.legalName ?? org?.name ?? "", senderName: me?.displayName ?? null, signed: v.seq > 0 });
  return { seq: v.seq, sha256: v.sha256, to: c?.email ?? "", toName: c?.name ?? null, subject: m.subject, text: m.text, attachmentName: documentFileName(doc.title, v.seq > 0), byteSize: v.byteSize };
}

export async function prepareDocumentEmail(
  tx: Tx,
  input: { orgId: string; userId: string; documentId: string; req: DocumentEmailRequest },
): Promise<{ actionId: string; payloadSha256: string } | { error: DocumentEmailError }> {
  if (!UUID.test(input.documentId)) return { error: "INTROUVABLE" };
  // Verrou sur le document : deux demandes simultanées passent l'une après l'autre.
  const [doc] = await tx.select({ title: externalDocuments.title, clientId: externalDocuments.clientId }).from(externalDocuments).where(eq(externalDocuments.id, input.documentId)).for("update");
  if (!doc) return { error: "INTROUVABLE" };
  const v = await versionOf(tx, input.documentId, input.req.seq);
  if (!v || v.sha256 !== input.req.expectedSha256) return { error: "DOCUMENT_CHANGE" };
  if (v.purged) return { error: "FICHIER_PURGE" };
  const previous = await tx
    .select({ id: pendingActions.id, status: pendingActions.status })
    .from(pendingActions)
    .where(and(eq(pendingActions.kind, "DOCUMENT_EMAIL"), inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"]), sql`${pendingActions.payload}->>'documentId' = ${input.documentId}`));
  // Seul un envoi validé bloque ; un ancien envoi jamais validé est écarté (comme pour le devis).
  if (previous.some((a) => a.status !== "PENDING_APPROVAL")) return { error: "ENVOI_EN_COURS" };
  for (const old of previous) await rejectPendingAction(tx, { id: old.id, userId: input.userId });
  const [client] = doc.clientId ? await tx.select({ name: clients.name }).from(clients).where(eq(clients.id, doc.clientId)) : [];
  if (input.req.saveEmailOnClient && doc.clientId) await tx.update(clients).set({ email: input.req.to, updatedAt: sql`now()` }).where(eq(clients.id, doc.clientId));
  const toName = recipientName(client?.name);
  const payload = {
    documentId: input.documentId,
    seq: v.seq,
    sha256: v.sha256,
    fileName: documentFileName(doc.title, v.seq > 0),
    to: input.req.to,
    ...(toName ? { toName } : {}),
    subject: input.req.subject,
    text: input.req.text,
  };
  const created = await createPendingAction(tx, { orgId: input.orgId, kind: "DOCUMENT_EMAIL", payload, source: "dirigeant" });
  return { actionId: created.id, payloadSha256: created.payloadSha256 };
}

/** Envoi réussi (worker, `SYSTEM`, transaction qui termine l'action) : qui a validé et l'empreinte du PDF parti. */
export async function recordDocumentEmailed(tx: Tx, input: { documentId: string; userId: string | null; sha256: string }): Promise<void> {
  await tx.insert(auditLogs).values({
    organizationId: sql`nullif(current_setting('app.org_id', true), '')::uuid`,
    userId: input.userId,
    action: "DOCUMENT_EMAILED",
    entityType: "EXTERNAL_DOCUMENT",
    entityId: input.documentId,
    sha256: input.sha256,
  });
}
