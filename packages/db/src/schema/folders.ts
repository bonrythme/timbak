import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { AiStatus, AiVerdict, FileMime, FileSource, PieceAccept, PieceCheck, PieceStatus } from "@timbak/shared";
import { bytea } from "./bytea.js";
import { catalogItems } from "./catalog.js";
import { missions } from "./missions.js";
import { organizations } from "./organizations.js";
import { clients, quotes } from "./quotes.js";
import { users } from "./users.js";

/*
 * Dossiers administratifs (T3.3 étape 2, ADR-042). Dirigeant et tâches de fond seulement (RLS forcée, migration 0028) ;
 * le salarié ne voit rien. Fichiers en ajout seulement ; octets à part, effaçables seulement sous SYSTEM (ligne gardée).
 * La page publique ne lit que par `depot_private.depot_resolve` (lecture seule, droits par colonne).
 */

const orgRef = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);
const ACCEPT = sql.raw(`('PHOTO', 'PDF', 'LES_DEUX')`);
const CHECKS = sql.raw(`ARRAY['LISIBLE', 'DATE_VISIBLE', 'ADRESSE_VISIBLE']::text[]`);
const line = (c: unknown, max: number) => sql`char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]'`;

export const pieceLists = pgTable(
  "piece_lists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    name: text("name").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("piece_lists_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "piece_lists_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("piece_lists_name", line(t.name, 80)),
  ],
);

export const pieceListItems = pgTable(
  "piece_list_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    listId: uuid("list_id").notNull(),
    position: smallint("position").notNull(),
    label: text("label").notNull(),
    instructions: text("instructions").notNull().default(""),
    accept: text("accept").$type<PieceAccept>().notNull(),
    checks: text("checks").array().$type<PieceCheck[]>().notNull().default(sql`'{}'::text[]`),
  },
  (t) => [
    uniqueIndex("piece_list_items_list_pos_uq").on(t.listId, t.position),
    foreignKey({ name: "piece_list_items_list_same_org_fk", columns: [t.organizationId, t.listId], foreignColumns: [pieceLists.organizationId, pieceLists.id] }),
    check("piece_list_items_label", line(t.label, 80)),
    check("piece_list_items_instructions", sql`char_length(${t.instructions}) <= 300`),
    check("piece_list_items_accept", sql`${t.accept} IN ${ACCEPT}`),
    check("piece_list_items_checks", sql`${t.checks} <@ ${CHECKS}`),
    check("piece_list_items_position", sql`${t.position} BETWEEN 1 AND 30`),
  ],
);

export const pieceListCatalog = pgTable(
  "piece_list_catalog",
  {
    organizationId: orgRef(),
    listId: uuid("list_id").notNull(),
    catalogItemId: uuid("catalog_item_id").notNull(),
  },
  (t) => [
    primaryKey({ name: "piece_list_catalog_pk", columns: [t.listId, t.catalogItemId] }),
    foreignKey({ name: "piece_list_catalog_list_same_org_fk", columns: [t.organizationId, t.listId], foreignColumns: [pieceLists.organizationId, pieceLists.id] }),
    foreignKey({ name: "piece_list_catalog_item_same_org_fk", columns: [t.organizationId, t.catalogItemId], foreignColumns: [catalogItems.organizationId, catalogItems.id] }),
    index("piece_list_catalog_item_idx").on(t.organizationId, t.catalogItemId),
  ],
);

export const folders = pgTable(
  "folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    clientId: uuid("client_id").notNull(),
    quoteId: uuid("quote_id"),
    missionId: uuid("mission_id"),
    /** Visible par le client sur la page de dépôt ; jamais le numéro du devis. */
    title: text("title").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    openedBy: uuid("opened_by").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    /** Premier partage du lien (email envoyé ou lien copié) : point de départ des relances. */
    firstLinkSharedAt: timestamp("first_link_shared_at", { withTimezone: true }),
    /** Avis de l'assistant déjà demandés pour ce dossier (plafond 2 × pièces + 10). */
    checksUsed: integer("checks_used").notNull().default(0),
  },
  (t) => [
    uniqueIndex("folders_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("folders_org_quote_uq").on(t.organizationId, t.quoteId),
    foreignKey({ name: "folders_client_same_org_fk", columns: [t.organizationId, t.clientId], foreignColumns: [clients.organizationId, clients.id] }),
    foreignKey({ name: "folders_quote_same_org_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }),
    foreignKey({ name: "folders_mission_same_org_fk", columns: [t.organizationId, t.missionId], foreignColumns: [missions.organizationId, missions.id] }),
    foreignKey({ name: "folders_opener_same_org_fk", columns: [t.organizationId, t.openedBy], foreignColumns: [users.organizationId, users.id] }),
    check("folders_title", line(t.title, 120)),
    check("folders_checks_used", sql`${t.checksUsed} >= 0`),
    index("folders_org_opened_idx").on(t.organizationId, t.openedAt),
  ],
);

export const folderPieces = pgTable(
  "folder_pieces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    folderId: uuid("folder_id").notNull(),
    position: smallint("position").notNull(),
    label: text("label").notNull(),
    instructions: text("instructions").notNull().default(""),
    accept: text("accept").$type<PieceAccept>().notNull(),
    checks: text("checks").array().$type<PieceCheck[]>().notNull().default(sql`'{}'::text[]`),
    status: text("status").$type<PieceStatus>().notNull().default("A_DEPOSER"),
    redoReason: text("redo_reason"),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Dernière version couverte par l'acceptation. */
    acceptedThroughSeq: smallint("accepted_through_seq"),
  },
  (t) => [
    uniqueIndex("folder_pieces_org_id_uq").on(t.organizationId, t.id),
    index("folder_pieces_folder_idx").on(t.folderId, t.position),
    foreignKey({ name: "folder_pieces_folder_same_org_fk", columns: [t.organizationId, t.folderId], foreignColumns: [folders.organizationId, folders.id] }),
    foreignKey({ name: "folder_pieces_decider_same_org_fk", columns: [t.organizationId, t.decidedBy], foreignColumns: [users.organizationId, users.id] }),
    check("folder_pieces_label", line(t.label, 80)),
    check("folder_pieces_instructions", sql`char_length(${t.instructions}) <= 300`),
    check("folder_pieces_accept", sql`${t.accept} IN ${ACCEPT}`),
    check("folder_pieces_checks", sql`${t.checks} <@ ${CHECKS}`),
    check("folder_pieces_status", sql`${t.status} IN ('A_DEPOSER', 'RECUE', 'ACCEPTEE', 'A_REFAIRE', 'RETIREE')`),
    check("folder_pieces_reason", sql`${t.redoReason} IS NULL OR (${line(t.redoReason, 200)})`),
    check("folder_pieces_accepted", sql`(${t.status} = 'ACCEPTEE') = (${t.acceptedThroughSeq} IS NOT NULL)`),
  ],
);

export const folderFiles = pgTable(
  "folder_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    pieceId: uuid("piece_id").notNull(),
    seq: smallint("seq").notNull(),
    source: text("source").$type<FileSource>().notNull(),
    mime: text("mime").$type<FileMime>().notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    linkId: uuid("link_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
    aiStatus: text("ai_status").$type<AiStatus>().notNull().default("A_FAIRE"),
    aiVerdict: text("ai_verdict").$type<AiVerdict>(),
    aiMotif: text("ai_motif"),
    aiAttempts: smallint("ai_attempts").notNull().default(0),
    aiClaimedAt: timestamp("ai_claimed_at", { withTimezone: true }),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    aiReruns: smallint("ai_reruns").notNull().default(0),
  },
  (t) => [
    uniqueIndex("folder_files_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("folder_files_piece_seq_uq").on(t.pieceId, t.seq),
    index("folder_files_link_idx").on(t.linkId, t.receivedAt),
    index("folder_files_ai_idx").on(t.organizationId, t.aiStatus, t.receivedAt),
    foreignKey({ name: "folder_files_piece_same_org_fk", columns: [t.organizationId, t.pieceId], foreignColumns: [folderPieces.organizationId, folderPieces.id] }),
    foreignKey({ name: "folder_files_link_same_org_fk", columns: [t.organizationId, t.linkId], foreignColumns: [folderLinks.organizationId, folderLinks.id] }),
    check("folder_files_seq", sql`${t.seq} >= 1`),
    check("folder_files_source", sql`${t.source} IN ('CLIENT', 'TERRAIN', 'SIGNATURE', 'DIRIGEANT')`),
    check("folder_files_mime", sql`${t.mime} IN ('image/jpeg', 'image/png', 'application/pdf')`),
    check("folder_files_size", sql`${t.byteSize} >= 1 AND ${t.byteSize} <= CASE WHEN ${t.source} = 'SIGNATURE' THEN 20971520 ELSE 10485760 END`),
    check("folder_files_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check("folder_files_ai_status", sql`${t.aiStatus} IN ('A_FAIRE', 'EN_COURS', 'FAITE', 'ECHEC', 'SAUTEE')`),
    check("folder_files_ai_verdict", sql`${t.aiVerdict} IS NULL OR ${t.aiVerdict} IN ('OK', 'A_VERIFIER', 'ILLISIBLE')`),
    check("folder_files_ai_motif", sql`${t.aiMotif} IS NULL OR char_length(${t.aiMotif}) <= 120`),
    check("folder_files_ai_counts", sql`${t.aiAttempts} BETWEEN 0 AND 3 AND ${t.aiReruns} BETWEEN 0 AND 1`),
  ],
);

/** Octets d'un fichier : 20 Mo au plus en base ; effacés seulement sous SYSTEM (ligne gardée). */
export const folderFileContents = pgTable(
  "folder_file_contents",
  {
    fileId: uuid("file_id").notNull(),
    organizationId: orgRef(),
    content: bytea("content"),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "folder_file_contents_pk", columns: [t.fileId] }),
    foreignKey({ name: "folder_file_contents_file_same_org_fk", columns: [t.organizationId, t.fileId], foreignColumns: [folderFiles.organizationId, folderFiles.id] }),
    check("folder_file_contents_size", sql`${t.content} IS NULL OR octet_length(${t.content}) BETWEEN 1 AND 20971520`),
    check("folder_file_contents_purged", sql`(${t.content} IS NULL) = (${t.purgedAt} IS NOT NULL)`),
  ],
);

/** Lien de dépôt : seule l'empreinte du jeton est gardée (jeton recalculable par HMAC, `key_version`). */
export const folderLinks = pgTable(
  "folder_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    folderId: uuid("folder_id").notNull(),
    tokenSha256: text("token_sha256").notNull(),
    keyVersion: smallint("key_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    uniqueIndex("folder_links_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("folder_links_token_uq").on(t.tokenSha256),
    uniqueIndex("folder_links_one_active_uq").on(t.folderId).where(sql`${t.revokedAt} IS NULL`),
    foreignKey({ name: "folder_links_folder_same_org_fk", columns: [t.organizationId, t.folderId], foreignColumns: [folders.organizationId, folders.id] }),
    foreignKey({ name: "folder_links_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("folder_links_token", sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`),
    check("folder_links_key_version", sql`${t.keyVersion} >= 1`),
  ],
);
