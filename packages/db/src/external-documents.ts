import { createHash } from "node:crypto";
import { and, asc, desc, eq, ilike, isNotNull, isNull, max, sql } from "drizzle-orm";
import { EXTERNAL_DOC_LIMITS, type ExternalDocumentDto, type ExternalDocumentListItemDto, type Placement } from "@timbak/shared";
import { PostgresFolderStore } from "./folder-store.js";
import { addSignedPieceFile, type SignedPieceOutcome } from "./folders.js";
import type { Tx } from "./org-context.js";
import { externalDocumentFiles, externalDocumentVersions, externalDocuments } from "./schema/external-documents.js";
import { auditLogs, clients } from "./schema/quotes.js";

/*
 * Documents importés à signer (T3.3 étape 1, ADR-041). Seul code qui touche ces trois tables (bascule vers le stockage
 * européen en T4.3 : ce fichier seulement). Les listes ne lisent jamais les octets.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Place occupée par l'entreprise : versions dont les octets sont encore là. */
async function usedBytes(tx: Tx): Promise<number> {
  const [r] = await tx
    .select({ n: sql<string>`coalesce(sum(${externalDocumentVersions.byteSize}), 0)` })
    .from(externalDocumentVersions)
    .innerJoin(externalDocumentFiles, eq(externalDocumentFiles.versionId, externalDocumentVersions.id))
    .where(isNotNull(externalDocumentFiles.content));
  return Number(r?.n ?? 0);
}

export interface NewExternalDocument {
  title: string;
  clientId: string | null;
  pdf: Uint8Array;
  pageCount: number;
  hasPriorSignature: boolean;
  by: string;
  now: Date;
  /** Copie d'un fichier de pièce (dossiers administratifs, tâche 12) : la version signée y reviendra. */
  folderFileId?: string;
  /** Tests : plafond réduit. */
  quotaBytes?: number;
}

/** Import : document + version 0 (original) + octets, dans la transaction de l'appelant. */
export async function createExternalDocument(tx: Tx, d: NewExternalDocument): Promise<{ id: string } | { error: "PLACE_PLEINE" | "CLIENT_INTROUVABLE" }> {
  // Verrou par entreprise : deux imports simultanés ne dépassent pas le plafond ensemble.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('external_documents:' || ${ORG}::text, 0))`);
  if ((await usedBytes(tx)) + d.pdf.length > (d.quotaBytes ?? EXTERNAL_DOC_LIMITS.orgQuotaBytes)) return { error: "PLACE_PLEINE" };
  if (d.clientId) {
    if (!UUID.test(d.clientId)) return { error: "CLIENT_INTROUVABLE" };
    const [c] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, d.clientId));
    if (!c) return { error: "CLIENT_INTROUVABLE" };
  }
  const [doc] = await tx
    .insert(externalDocuments)
    .values({ organizationId: ORG, title: d.title, clientId: d.clientId, pageCount: d.pageCount, hasPriorSignature: d.hasPriorSignature, folderFileId: d.folderFileId ?? null, createdBy: d.by, createdAt: d.now, updatedAt: d.now })
    .returning({ id: externalDocuments.id });
  const [v] = await tx
    .insert(externalDocumentVersions)
    .values({ organizationId: ORG, documentId: doc!.id, seq: 0, sha256: sha256(d.pdf), byteSize: d.pdf.length, createdAt: d.now })
    .returning({ id: externalDocumentVersions.id });
  await tx.insert(externalDocumentFiles).values({ versionId: v!.id, organizationId: ORG, content: Buffer.from(d.pdf) });
  return { id: doc!.id };
}

export type SignError = "DOCUMENT_CHANGE" | "TROP_DE_VERSIONS" | "PLACE_PLEINE" | "INTROUVABLE" | "FICHIER_PURGE";

export interface SignVersionInput {
  documentId: string;
  baseSeq: number;
  expectedSha256: string;
  expectedLatestSeq: number;
  placements: Placement[];
  by: string;
  now: Date;
  /** Incrustation (niveau 3) : appelée seulement après toutes les vérifications, sous le verrou du document. */
  sign: (basePdf: Buffer) => Promise<{ pdf: Uint8Array; signatureSha256: string }>;
  maxVersions?: number;
  quotaBytes?: number;
}

/**
 * Nouvelle version signée. On signe ce qu'on a vu : la version de départ doit avoir l'empreinte affichée, la dernière
 * version doit être celle que l'écran connaissait (double clic, second onglet, même en recommençant depuis l'original),
 * et la base est la dernière version ou l'original. Journal avec les deux empreintes (ADR-016).
 */
export async function appendSignedVersion(
  tx: Tx,
  i: SignVersionInput,
): Promise<{ seq: number; sha256: string; baseSha256: string; folder: SignedPieceOutcome | null } | { error: SignError }> {
  if (!UUID.test(i.documentId)) return { error: "INTROUVABLE" };
  const [doc] = await tx.select({ id: externalDocuments.id, folderFileId: externalDocuments.folderFileId }).from(externalDocuments).where(eq(externalDocuments.id, i.documentId)).for("update");
  if (!doc) return { error: "INTROUVABLE" };
  const [latest] = await tx.select({ seq: max(externalDocumentVersions.seq) }).from(externalDocumentVersions).where(eq(externalDocumentVersions.documentId, i.documentId));
  const latestSeq = latest?.seq ?? 0;
  if (i.expectedLatestSeq !== latestSeq || (i.baseSeq !== latestSeq && i.baseSeq !== 0)) return { error: "DOCUMENT_CHANGE" };
  const [base] = await tx
    .select({ sha256: externalDocumentVersions.sha256, content: externalDocumentFiles.content })
    .from(externalDocumentVersions)
    .innerJoin(externalDocumentFiles, eq(externalDocumentFiles.versionId, externalDocumentVersions.id))
    .where(and(eq(externalDocumentVersions.documentId, i.documentId), eq(externalDocumentVersions.seq, i.baseSeq)));
  if (!base || base.sha256 !== i.expectedSha256) return { error: "DOCUMENT_CHANGE" };
  if (!base.content) return { error: "FICHIER_PURGE" };
  // Original compris : `maxVersions` versions au plus par document.
  if (latestSeq + 1 >= (i.maxVersions ?? EXTERNAL_DOC_LIMITS.maxVersions)) return { error: "TROP_DE_VERSIONS" };
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('external_documents:' || ${ORG}::text, 0))`);
  const quota = i.quotaBytes ?? EXTERNAL_DOC_LIMITS.orgQuotaBytes;
  if ((await usedBytes(tx)) + base.content.length > quota) return { error: "PLACE_PLEINE" };
  const signed = await i.sign(base.content);
  if ((await usedBytes(tx)) + signed.pdf.length > quota) return { error: "PLACE_PLEINE" };
  const seq = latestSeq + 1;
  const hash = sha256(signed.pdf);
  const [v] = await tx
    .insert(externalDocumentVersions)
    .values({ organizationId: ORG, documentId: i.documentId, seq, baseSeq: i.baseSeq, sha256: hash, byteSize: signed.pdf.length, placements: i.placements, signatureSha256: signed.signatureSha256, signedBy: i.by, signedAt: i.now, createdAt: i.now })
    .returning({ id: externalDocumentVersions.id });
  await tx.insert(externalDocumentFiles).values({ versionId: v!.id, organizationId: ORG, content: Buffer.from(signed.pdf) });
  await tx.update(externalDocuments).set({ state: "SIGNE", updatedAt: i.now }).where(eq(externalDocuments.id, i.documentId));
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: i.by, action: "EXTERNAL_DOCUMENT_SIGNED", entityType: "EXTERNAL_DOCUMENT", entityId: i.documentId, sha256: hash, baseSha256: base.sha256, at: i.now });
  // Pièce d'un dossier administratif : la version signée y revient, dans la même transaction (tâche 12).
  // Ce que ce document a mis en dernier dans la pièce : l'original, puis sa dernière version signée (qu'elle remplace).
  let folder: SignedPieceOutcome | null = null;
  if (doc.folderFileId) {
    const [prev] = await tx
      .select({ sha256: externalDocumentVersions.sha256 })
      .from(externalDocumentVersions)
      .where(and(eq(externalDocumentVersions.documentId, i.documentId), eq(externalDocumentVersions.seq, latestSeq)));
    folder = await addSignedPieceFile(tx, { folderFileId: doc.folderFileId, placedSha256: prev!.sha256, bytes: signed.pdf, now: i.now, store: new PostgresFolderStore() });
  }
  return { seq, sha256: hash, baseSha256: base.sha256, folder };
}

const listColumns = {
  id: externalDocuments.id,
  title: externalDocuments.title,
  clientId: externalDocuments.clientId,
  clientName: clients.name,
  state: externalDocuments.state,
  pageCount: externalDocuments.pageCount,
  createdAt: externalDocuments.createdAt,
  updatedAt: externalDocuments.updatedAt,
  archivedAt: externalDocuments.archivedAt,
  hasPriorSignature: externalDocuments.hasPriorSignature,
  // « Envoyé » : la dernière version est partie par email (ligne DOCUMENT_EMAILED avec son empreinte).
  sent: sql<boolean>`exists (
    select 1 from audit_logs al
    where al.entity_type = 'EXTERNAL_DOCUMENT' and al.action = 'DOCUMENT_EMAILED' and al.entity_id = "external_documents"."id"
      and al.sha256 = (select v.sha256 from external_document_versions v where v.document_id = "external_documents"."id" order by v.seq desc limit 1)
  )`,
};

type Row = { id: string; title: string; clientId: string | null; clientName: string | null; state: "IMPORTE" | "SIGNE"; pageCount: number; createdAt: Date; updatedAt: Date; archivedAt: Date | null; sent: boolean };

const toItem = (r: Row): ExternalDocumentListItemDto => ({
  id: r.id,
  title: r.title,
  clientId: r.clientId,
  clientName: r.clientName,
  state: r.state === "SIGNE" && r.sent ? "ENVOYE" : r.state,
  pageCount: r.pageCount,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  archived: r.archivedAt !== null,
});

export async function listExternalDocuments(tx: Tx, o: { archived: boolean; q: string | null; clientId?: string }): Promise<ExternalDocumentListItemDto[]> {
  const q = o.q?.trim();
  const rows = await tx
    .select(listColumns)
    .from(externalDocuments)
    .leftJoin(clients, eq(clients.id, externalDocuments.clientId))
    .where(and(o.archived ? isNotNull(externalDocuments.archivedAt) : isNull(externalDocuments.archivedAt), q ? ilike(externalDocuments.title, `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : undefined, o.clientId ? eq(externalDocuments.clientId, o.clientId) : undefined))
    .orderBy(desc(externalDocuments.updatedAt))
    .limit(200);
  return rows.map(toItem);
}

export async function getExternalDocument(tx: Tx, id: string): Promise<ExternalDocumentDto | null> {
  if (!UUID.test(id)) return null;
  const [r] = await tx.select(listColumns).from(externalDocuments).leftJoin(clients, eq(clients.id, externalDocuments.clientId)).where(eq(externalDocuments.id, id));
  if (!r) return null;
  const versions = await tx
    .select({
      seq: externalDocumentVersions.seq,
      baseSeq: externalDocumentVersions.baseSeq,
      sha256: externalDocumentVersions.sha256,
      byteSize: externalDocumentVersions.byteSize,
      placementCount: sql<number>`jsonb_array_length(${externalDocumentVersions.placements})`,
      signedAt: externalDocumentVersions.signedAt,
      purged: sql<boolean>`${externalDocumentFiles.content} IS NULL`,
    })
    .from(externalDocumentVersions)
    .innerJoin(externalDocumentFiles, eq(externalDocumentFiles.versionId, externalDocumentVersions.id))
    .where(eq(externalDocumentVersions.documentId, id))
    .orderBy(asc(externalDocumentVersions.seq));
  return {
    ...toItem(r),
    hasPriorSignature: r.hasPriorSignature,
    versions: versions.map((v) => ({ ...v, placementCount: Number(v.placementCount), signedAt: v.signedAt ? v.signedAt.toISOString() : null })),
  };
}

/** Octets d'une version (null si purgée) ; null si introuvable. */
export async function readVersionFile(tx: Tx, id: string, seq: number): Promise<{ title: string; sha256: string; content: Buffer | null } | null> {
  if (!UUID.test(id) || !Number.isInteger(seq) || seq < 0 || seq > 99) return null;
  const [r] = await tx
    .select({ title: externalDocuments.title, sha256: externalDocumentVersions.sha256, content: externalDocumentFiles.content })
    .from(externalDocumentVersions)
    .innerJoin(externalDocuments, eq(externalDocuments.id, externalDocumentVersions.documentId))
    .innerJoin(externalDocumentFiles, eq(externalDocumentFiles.versionId, externalDocumentVersions.id))
    .where(and(eq(externalDocumentVersions.documentId, id), eq(externalDocumentVersions.seq, seq)));
  return r ?? null;
}

/** « Ranger » : masque de la liste, ne supprime rien. */
export async function archiveExternalDocument(tx: Tx, id: string, now: Date): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const r = await tx.update(externalDocuments).set({ archivedAt: now, updatedAt: now }).where(and(eq(externalDocuments.id, id), isNull(externalDocuments.archivedAt))).returning({ id: externalDocuments.id });
  if (r.length) return true;
  const [exists] = await tx.select({ id: externalDocuments.id }).from(externalDocuments).where(eq(externalDocuments.id, id));
  return !!exists;
}
