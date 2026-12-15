import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { Placement } from "@timbak/shared";
import { bytea } from "./bytea.js";
import { organizations } from "./organizations.js";
import { folderFiles } from "./folders.js";
import { clients } from "./quotes.js";
import { users } from "./users.js";

/*
 * Documents importés à signer (T3.3 étape 1, ADR-016, ADR-041). Dirigeant et tâches de fond seulement (RLS forcée,
 * migration 0027) ; le salarié ne voit rien. L'original (version 0) et chaque version signée sont en ajout seulement ;
 * les octets sont à part et ne peuvent être effacés que par la purge (SYSTEM, ligne gardée, `purged_at`).
 */

export const externalDocuments = pgTable(
  "external_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    title: text("title").notNull(),
    clientId: uuid("client_id"),
    state: text("state").$type<"IMPORTE" | "SIGNE">().notNull().default("IMPORTE"),
    pageCount: smallint("page_count").notNull(),
    hasPriorSignature: boolean("has_prior_signature").notNull().default(false),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Pièce d'un dossier administratif copiée pour être signée (T3.3 étape 2, ADR-042). */
    folderFileId: uuid("folder_file_id"),
  },
  (t) => [
    uniqueIndex("external_documents_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "external_documents_client_same_org_fk", columns: [t.organizationId, t.clientId], foreignColumns: [clients.organizationId, clients.id] }),
    foreignKey({ name: "external_documents_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    foreignKey({ name: "external_documents_folder_file_same_org_fk", columns: [t.organizationId, t.folderFileId], foreignColumns: [folderFiles.organizationId, folderFiles.id] }),
    check("external_documents_title", sql`char_length(${t.title}) BETWEEN 1 AND 120 AND ${t.title} !~ '[[:cntrl:]]'`),
    check("external_documents_state", sql`${t.state} IN ('IMPORTE', 'SIGNE')`),
    check("external_documents_pages", sql`${t.pageCount} BETWEEN 1 AND 50`),
    index("external_documents_org_created_idx").on(t.organizationId, t.createdAt),
  ],
);

export const externalDocumentVersions = pgTable(
  "external_document_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    documentId: uuid("document_id").notNull(),
    seq: smallint("seq").notNull(),
    baseSeq: smallint("base_seq"),
    sha256: text("sha256").notNull(),
    byteSize: integer("byte_size").notNull(),
    placements: jsonb("placements").$type<Placement[]>().notNull().default(sql`'[]'::jsonb`),
    signatureSha256: text("signature_sha256"),
    signedBy: uuid("signed_by"),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("external_document_versions_doc_seq_uq").on(t.documentId, t.seq),
    uniqueIndex("external_document_versions_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "external_document_versions_doc_same_org_fk", columns: [t.organizationId, t.documentId], foreignColumns: [externalDocuments.organizationId, externalDocuments.id] }),
    foreignKey({ name: "external_document_versions_signer_same_org_fk", columns: [t.organizationId, t.signedBy], foreignColumns: [users.organizationId, users.id] }),
    check("external_document_versions_seq", sql`${t.seq} BETWEEN 0 AND 20 AND (${t.baseSeq} IS NULL OR ${t.baseSeq} BETWEEN 0 AND ${t.seq} - 1)`),
    check("external_document_versions_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$' AND (${t.signatureSha256} IS NULL OR ${t.signatureSha256} ~ '^[0-9a-f]{64}$')`),
    check("external_document_versions_size", sql`${t.byteSize} BETWEEN 1 AND 20971520`),
    // L'original n'a ni base ni signature ; une version signée a tout (qui, quand, quoi, avec quelle signature).
    check(
      "external_document_versions_signed",
      sql`(${t.seq} = 0 AND ${t.baseSeq} IS NULL AND ${t.signedBy} IS NULL AND ${t.signedAt} IS NULL AND ${t.signatureSha256} IS NULL AND jsonb_array_length(${t.placements}) = 0)
       OR (${t.seq} > 0 AND ${t.baseSeq} IS NOT NULL AND ${t.signedBy} IS NOT NULL AND ${t.signedAt} IS NOT NULL AND ${t.signatureSha256} IS NOT NULL AND jsonb_array_length(${t.placements}) BETWEEN 1 AND 50)`,
    ),
  ],
);

/** Octets d'une version : 20 Mo au plus en base (l'import reste plafonné à 10 Mo par la route). */
export const externalDocumentFiles = pgTable(
  "external_document_files",
  {
    versionId: uuid("version_id").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    content: bytea("content"),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "external_document_files_pk", columns: [t.versionId] }),
    foreignKey({ name: "external_document_files_version_same_org_fk", columns: [t.organizationId, t.versionId], foreignColumns: [externalDocumentVersions.organizationId, externalDocumentVersions.id] }),
    check("external_document_files_size", sql`${t.content} IS NULL OR octet_length(${t.content}) BETWEEN 1 AND 20971520`),
    check("external_document_files_purged", sql`(${t.content} IS NULL) = (${t.purgedAt} IS NOT NULL)`),
  ],
);
