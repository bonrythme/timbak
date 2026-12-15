import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  FOLDER_LIMITS,
  folderStateOf,
  mergePieceLists,
  type AiStatus,
  type AiVerdict,
  type FileMime,
  type FileSource,
  type FolderState,
  type PieceAccept,
  type PieceCheck,
  type PieceItem,
  type PieceListWrite,
  type PieceStatus,
} from "@timbak/shared";
import { withdrawStaleRelances } from "./folder-email.js";
import type { FolderStore } from "./folder-store.js";
import type { MediaStore } from "./media-store.js";
import { reportMeta } from "./missions.js";
import { withOrgContext, type Db, type Tx } from "./org-context.js";
import { catalogItems } from "./schema/catalog.js";
import { folderFiles, folderLinks, folderPieces, folders, pieceListCatalog, pieceListItems, pieceLists } from "./schema/folders.js";
import { auditLogs, clients, quoteLines, quotes } from "./schema/quotes.js";
import { users } from "./schema/users.js";

/*
 * Dossiers administratifs (T3.3 étape 2, ADR-042). Modèles de pièces, dossiers, pièces, dépôts et décisions.
 * Les octets passent uniquement par `FolderStore`. Aucune lecture d'octets dans les listes ni les fiches.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (s: string) => UUID.test(s);
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
export const AUTO_FOLDER_TITLE = "Dossier administratif";

// ——— Modèles de pièces ———

export interface PieceListRow {
  id: string;
  name: string;
  items: PieceItem[];
  catalogItemIds: string[];
  archivedAt: Date | null;
}

async function catalogOk(tx: Tx, ids: readonly string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  if (!ids.every(isUuid)) return false;
  const found = await tx.select({ id: catalogItems.id }).from(catalogItems).where(inArray(catalogItems.id, [...new Set(ids)]));
  return found.length === new Set(ids).size;
}

async function writeListContent(tx: Tx, listId: string, input: PieceListWrite): Promise<void> {
  await tx.insert(pieceListItems).values(
    input.items.map((it, i) => ({ organizationId: ORG, listId, position: i + 1, label: it.label, instructions: it.instructions, accept: it.accept, checks: it.checks })),
  );
  const cats = [...new Set(input.catalogItemIds)];
  if (cats.length > 0) await tx.insert(pieceListCatalog).values(cats.map((catalogItemId) => ({ organizationId: ORG, listId, catalogItemId })));
}

export async function createPieceList(tx: Tx, input: PieceListWrite, by: string, now: Date): Promise<{ id: string } | { error: "CATALOGUE_INTROUVABLE" }> {
  if (!(await catalogOk(tx, input.catalogItemIds))) return { error: "CATALOGUE_INTROUVABLE" };
  const [l] = await tx.insert(pieceLists).values({ organizationId: ORG, name: input.name, createdBy: by, createdAt: now, updatedAt: now }).returning({ id: pieceLists.id });
  await writeListContent(tx, l!.id, input);
  return { id: l!.id };
}

/** Remplace le contenu entier du modèle. Les dossiers déjà ouverts gardent leur copie des pièces. */
export async function updatePieceList(tx: Tx, id: string, input: PieceListWrite, now: Date): Promise<{ ok: true } | { error: "INTROUVABLE" | "CATALOGUE_INTROUVABLE" }> {
  if (!isUuid(id)) return { error: "INTROUVABLE" };
  const [l] = await tx.select({ id: pieceLists.id }).from(pieceLists).where(eq(pieceLists.id, id)).for("update");
  if (!l) return { error: "INTROUVABLE" };
  if (!(await catalogOk(tx, input.catalogItemIds))) return { error: "CATALOGUE_INTROUVABLE" };
  await tx.update(pieceLists).set({ name: input.name, updatedAt: now }).where(eq(pieceLists.id, id));
  await tx.delete(pieceListItems).where(eq(pieceListItems.listId, id));
  await tx.delete(pieceListCatalog).where(eq(pieceListCatalog.listId, id));
  await writeListContent(tx, id, input);
  return { ok: true };
}

export async function archivePieceList(tx: Tx, id: string, now: Date): Promise<{ ok: true } | { error: "INTROUVABLE" }> {
  if (!isUuid(id)) return { error: "INTROUVABLE" };
  const r = await tx.update(pieceLists).set({ archivedAt: now, updatedAt: now }).where(and(eq(pieceLists.id, id), isNull(pieceLists.archivedAt))).returning({ id: pieceLists.id });
  return r.length > 0 ? { ok: true } : { error: "INTROUVABLE" };
}

export async function listPieceLists(tx: Tx, o: { includeArchived?: boolean } = {}): Promise<PieceListRow[]> {
  const lists = await tx
    .select()
    .from(pieceLists)
    .where(o.includeArchived ? undefined : isNull(pieceLists.archivedAt))
    .orderBy(asc(pieceLists.name));
  if (lists.length === 0) return [];
  const ids = lists.map((l) => l.id);
  const items = await tx.select().from(pieceListItems).where(inArray(pieceListItems.listId, ids)).orderBy(asc(pieceListItems.position));
  const cats = await tx.select().from(pieceListCatalog).where(inArray(pieceListCatalog.listId, ids));
  return lists.map((l) => ({
    id: l.id,
    name: l.name,
    archivedAt: l.archivedAt,
    items: items.filter((i) => i.listId === l.id).map((i) => ({ label: i.label, instructions: i.instructions, accept: i.accept, checks: i.checks })),
    catalogItemIds: cats.filter((c) => c.listId === l.id).map((c) => c.catalogItemId),
  }));
}

// ——— Dossiers ———

export interface OpenFolderInput {
  clientId: string;
  listIds: readonly string[];
  title?: string;
  quoteId?: string | null;
  missionId?: string | null;
  by: string;
  now: Date;
}

export type OpenFolderError = "CLIENT_INTROUVABLE" | "LISTE_INTROUVABLE" | "TROP_DE_PIECES";

/** Ouvre un dossier (à la main ou à l'accord d'un devis). Un seul dossier par devis : le second appel rend le premier. */
export async function openFolder(tx: Tx, i: OpenFolderInput): Promise<{ id: string; created: boolean } | { error: OpenFolderError }> {
  if (!isUuid(i.clientId)) return { error: "CLIENT_INTROUVABLE" };
  const [c] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, i.clientId));
  if (!c) return { error: "CLIENT_INTROUVABLE" };
  if (i.quoteId) {
    // Verrou court sur le devis : deux accords simultanés n'ouvrent pas deux dossiers.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('folders:quote:' || ${i.quoteId}::text, 0))`);
    const [f] = await tx.select({ id: folders.id }).from(folders).where(eq(folders.quoteId, i.quoteId));
    if (f) return { id: f.id, created: false };
  }
  const listIds = [...new Set(i.listIds)];
  if (!listIds.every(isUuid)) return { error: "LISTE_INTROUVABLE" };
  const lists = listIds.length > 0 ? (await listPieceLists(tx, { includeArchived: true })).filter((l) => listIds.includes(l.id)) : [];
  if (lists.length !== listIds.length) return { error: "LISTE_INTROUVABLE" };
  const ordered = listIds.map((id) => lists.find((l) => l.id === id)!);
  const items = mergePieceLists(ordered.map((l) => l.items));
  if (items.length > FOLDER_LIMITS.piecesMax) return { error: "TROP_DE_PIECES" };
  const title = i.title ?? (ordered.length === 1 ? ordered[0]!.name : AUTO_FOLDER_TITLE);
  const [f] = await tx
    .insert(folders)
    .values({ organizationId: ORG, clientId: i.clientId, quoteId: i.quoteId ?? null, missionId: i.missionId ?? null, title, openedBy: i.by, openedAt: i.now })
    .returning({ id: folders.id });
  if (items.length > 0)
    await tx.insert(folderPieces).values(
      items.map((it, n) => ({ organizationId: ORG, folderId: f!.id, position: n + 1, label: it.label, instructions: it.instructions, accept: it.accept, checks: it.checks })),
    );
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: i.by, action: "FOLDER_OPENED", entityType: "FOLDER", entityId: f!.id, at: i.now });
  return { id: f!.id, created: true };
}

export async function folderIdForQuote(tx: Tx, quoteId: string): Promise<string | null> {
  const [f] = await tx.select({ id: folders.id }).from(folders).where(eq(folders.quoteId, quoteId));
  return f?.id ?? null;
}

/**
 * À l'accord d'un devis (même transaction) : les listes de pièces liées aux articles et prestations du devis ouvrent
 * un dossier. Aucune liste liée : rien. Déjà ouvert (accord rejoué) : le même dossier. Pas de mission à ce moment :
 * une mission ne se relie qu'à un devis déjà accepté et retrouve le dossier par le devis.
 */
export async function openFolderForQuote(tx: Tx, quoteId: string): Promise<{ folderId: string } | null> {
  const existing = await folderIdForQuote(tx, quoteId);
  if (existing) return { folderId: existing };
  const [q] = await tx.select({ clientId: quotes.clientId }).from(quotes).where(eq(quotes.id, quoteId));
  if (!q?.clientId) return null;
  const lists = await tx
    .selectDistinct({ id: pieceLists.id, name: pieceLists.name })
    .from(quoteLines)
    .innerJoin(pieceListCatalog, eq(pieceListCatalog.catalogItemId, quoteLines.catalogItemId))
    .innerJoin(pieceLists, eq(pieceLists.id, pieceListCatalog.listId))
    .where(and(eq(quoteLines.quoteId, quoteId), isNull(pieceLists.archivedAt)))
    .orderBy(asc(pieceLists.name), asc(pieceLists.id));
  if (lists.length === 0) return null;
  const [me] = await tx.execute<{ id: string }>(sql`select nullif(current_setting('app.user_id', true), '') as id`);
  if (!me?.id) return null;
  const r = await openFolder(tx, { clientId: q.clientId, listIds: lists.map((l) => l.id), quoteId, by: me.id, now: new Date() });
  return "error" in r ? null : { folderId: r.id };
}

async function lockFolder(tx: Tx, folderId: string) {
  const [f] = await tx.select().from(folders).where(eq(folders.id, folderId)).for("update");
  return f ?? null;
}

export async function addPiece(tx: Tx, folderId: string, it: PieceItem): Promise<{ id: string } | { error: "INTROUVABLE" | "DOSSIER_RANGE" | "TROP_DE_PIECES" }> {
  if (!isUuid(folderId)) return { error: "INTROUVABLE" };
  const f = await lockFolder(tx, folderId);
  if (!f) return { error: "INTROUVABLE" };
  if (f.archivedAt) return { error: "DOSSIER_RANGE" };
  const [r] = await tx
    .select({ n: sql<number>`count(*) filter (where ${folderPieces.status} <> 'RETIREE')::int`, max: sql<number>`coalesce(max(${folderPieces.position}), 0)::int` })
    .from(folderPieces)
    .where(eq(folderPieces.folderId, folderId));
  if ((r?.n ?? 0) >= FOLDER_LIMITS.piecesMax) return { error: "TROP_DE_PIECES" };
  const [p] = await tx
    .insert(folderPieces)
    .values({ organizationId: ORG, folderId, position: (r?.max ?? 0) + 1, label: it.label, instructions: it.instructions, accept: it.accept, checks: it.checks })
    .returning({ id: folderPieces.id });
  await withdrawStaleRelances(tx, folderId);
  return { id: p!.id };
}

/** Retire une pièce de la demande : elle est gardée (RETIREE) avec son historique, jamais effacée. */
export async function removePiece(tx: Tx, pieceId: string): Promise<{ ok: true } | { error: "INTROUVABLE" | "DOSSIER_RANGE" }> {
  const p = await pieceOf(tx, pieceId);
  if (!p) return { error: "INTROUVABLE" };
  const f = await lockFolder(tx, p.folderId);
  if (!f) return { error: "INTROUVABLE" };
  if (f.archivedAt) return { error: "DOSSIER_RANGE" };
  await tx.update(folderPieces).set({ status: "RETIREE", acceptedThroughSeq: null }).where(eq(folderPieces.id, pieceId));
  await withdrawStaleRelances(tx, p.folderId);
  return { ok: true };
}

/** Range le dossier : le lien est révoqué, les relances s'arrêtent. */
export async function archiveFolder(tx: Tx, folderId: string, now: Date): Promise<{ ok: true } | { error: "INTROUVABLE" }> {
  if (!isUuid(folderId)) return { error: "INTROUVABLE" };
  const f = await lockFolder(tx, folderId);
  if (!f) return { error: "INTROUVABLE" };
  if (!f.archivedAt) await tx.update(folders).set({ archivedAt: now }).where(eq(folders.id, folderId));
  await tx.update(folderLinks).set({ revokedAt: now }).where(and(eq(folderLinks.folderId, folderId), isNull(folderLinks.revokedAt)));
  await withdrawStaleRelances(tx, folderId, now);
  return { ok: true };
}

async function pieceOf(tx: Tx, pieceId: string) {
  if (!isUuid(pieceId)) return null;
  const [p] = await tx.select().from(folderPieces).where(eq(folderPieces.id, pieceId));
  return p ?? null;
}

/** Fichiers encore pris en compte : ni mis de côté, ni effacés. */
const active = and(isNull(folderFiles.supersededAt), isNull(folderFiles.purgedAt));

export type PieceDecision = "ACCEPTER" | { refaire: string };
export type PieceDecisionError = "INTROUVABLE" | "RIEN_A_ACCEPTER" | "DEJA_DECIDEE" | "DOSSIER_RANGE" | "FICHIER_NOUVEAU";

/**
 * Décision du dirigeant (jamais de l'assistant). Accepter couvre toutes les versions reçues non mises de côté ;
 * faire refaire met de côté les versions reçues et le client recommence.
 */
export async function decidePiece(tx: Tx, pieceId: string, d: PieceDecision, o: { by: string; now: Date; seenSeq?: number }): Promise<{ ok: true } | { error: PieceDecisionError }> {
  const p0 = await pieceOf(tx, pieceId);
  if (!p0) return { error: "INTROUVABLE" };
  const f = await lockFolder(tx, p0.folderId);
  if (!f) return { error: "INTROUVABLE" };
  if (f.archivedAt) return { error: "DOSSIER_RANGE" };
  const p = (await pieceOf(tx, pieceId))!;
  if (p.status === "RETIREE") return { error: "INTROUVABLE" };
  const [m] = await tx
    .select({ max: sql<number | null>`max(${folderFiles.seq})::int` })
    .from(folderFiles)
    .where(and(eq(folderFiles.pieceId, pieceId), active));
  if (d === "ACCEPTER") {
    if (p.status === "ACCEPTEE") return { error: "DEJA_DECIDEE" };
    if (m?.max == null) return { error: "RIEN_A_ACCEPTER" };
    // Jamais accepter un fichier que le dirigeant n'a pas vu (arrivé pendant qu'il regardait la pièce).
    if (o.seenSeq !== undefined && m.max > o.seenSeq) return { error: "FICHIER_NOUVEAU" };
    await tx
      .update(folderPieces)
      .set({ status: "ACCEPTEE", redoReason: null, decidedBy: o.by, decidedAt: o.now, acceptedThroughSeq: m.max })
      .where(eq(folderPieces.id, pieceId));
    await tx.insert(auditLogs).values({ organizationId: ORG, userId: o.by, action: "PIECE_ACCEPTED", entityType: "FOLDER_PIECE", entityId: pieceId, at: o.now });
    return { ok: true };
  }
  if (p.status === "A_REFAIRE" && m?.max == null) return { error: "DEJA_DECIDEE" };
  await tx.update(folderFiles).set({ supersededAt: o.now }).where(and(eq(folderFiles.pieceId, pieceId), isNull(folderFiles.supersededAt)));
  await tx
    .update(folderPieces)
    .set({ status: "A_REFAIRE", redoReason: d.refaire, decidedBy: o.by, decidedAt: o.now, acceptedThroughSeq: null })
    .where(eq(folderPieces.id, pieceId));
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: o.by, action: "PIECE_REDO", entityType: "FOLDER_PIECE", entityId: pieceId, at: o.now });
  await withdrawStaleRelances(tx, p.folderId, o.now);
  return { ok: true };
}

// ——— Dépôts ———

export interface FolderLimitsOverride {
  filesPerPiece?: number;
  depositsPerLinkPerDay?: number;
  folderQuotaBytes?: number;
  orgQuotaBytes?: number;
}

export interface AddPieceFileInput {
  pieceId: string;
  /** Dépôt par la page publique : le lien est revérifié ici, sous verrou. */
  linkId: string | null;
  source: FileSource;
  mime: FileMime;
  bytes: Buffer;
  now: Date;
  store: FolderStore;
  /** Tests : plafonds réduits. */
  limits?: FolderLimitsOverride;
}

export type AddPieceFileError =
  | "LIEN_INVALIDE"
  | "PIECE_INTROUVABLE"
  | "PIECE_FERMEE"
  | "FORMAT_REFUSE"
  | "TROP_DE_FICHIERS"
  | "TROP_DE_DEPOTS"
  | "DOSSIER_PLEIN"
  | "PLACE_PLEINE";

const ACCEPTS: Record<PieceAccept, readonly FileMime[]> = {
  PHOTO: ["image/jpeg", "image/png"],
  PDF: ["application/pdf"],
  LES_DEUX: ["image/jpeg", "image/png", "application/pdf"],
};

/**
 * Ajoute un fichier à une pièce. Pour un dépôt du client, appelée sous `SYSTEM` après `depot_resolve` (exception
 * d'ADR-042) : tout est revérifié ici, sous le verrou de l'entreprise puis du dossier (versions sans trou, plafonds
 * tenus même pour deux dépôts simultanés). L'empreinte est calculée par le serveur.
 */
export async function addPieceFile(tx: Tx, i: AddPieceFileInput): Promise<{ fileId: string; seq: number; aiStatus: AiStatus } | { error: AddPieceFileError }> {
  const lim = { ...FOLDER_LIMITS, ...i.limits };
  if (i.source === "CLIENT" && !i.linkId) return { error: "LIEN_INVALIDE" };
  if (i.linkId !== null && !isUuid(i.linkId)) return { error: "LIEN_INVALIDE" };
  const p0 = await pieceOf(tx, i.pieceId);
  if (!p0) return { error: i.linkId ? "PIECE_INTROUVABLE" : "PIECE_INTROUVABLE" };
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('folder_files:' || ${ORG}::text, 0))`);
  const f = await lockFolder(tx, p0.folderId);
  if (!f) return { error: "PIECE_INTROUVABLE" };
  if (i.linkId) {
    const [l] = await tx.select().from(folderLinks).where(eq(folderLinks.id, i.linkId));
    if (!l || l.revokedAt || l.expiresAt <= i.now || f.archivedAt) return { error: "LIEN_INVALIDE" };
    if (l.folderId !== f.id) return { error: "PIECE_INTROUVABLE" };
  } else if (f.archivedAt) return { error: "PIECE_FERMEE" };
  const p = (await pieceOf(tx, i.pieceId))!;
  if (p.status === "RETIREE") return { error: "PIECE_INTROUVABLE" };
  if (p.status === "ACCEPTEE") return { error: "PIECE_FERMEE" };
  if (!ACCEPTS[p.accept].includes(i.mime)) return { error: "FORMAT_REFUSE" };
  const hash = sha256(i.bytes);
  const [pc] = await tx
    .select({
      active: sql<number>`count(*) filter (where ${folderFiles.supersededAt} is null and ${folderFiles.purgedAt} is null)::int`,
      max: sql<number>`coalesce(max(${folderFiles.seq}), 0)::int`,
      same: sql<number>`count(*) filter (where ${folderFiles.sha256} = ${hash})::int`,
    })
    .from(folderFiles)
    .where(eq(folderFiles.pieceId, p.id));
  if ((pc?.active ?? 0) >= lim.filesPerPiece) return { error: "TROP_DE_FICHIERS" };
  if (i.linkId) {
    const [lc] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(folderFiles)
      .where(and(eq(folderFiles.linkId, i.linkId), sql`${folderFiles.receivedAt} > ${i.now.toISOString()}::timestamptz - interval '24 hours'`));
    if ((lc?.n ?? 0) >= lim.depositsPerLinkPerDay) return { error: "TROP_DE_DEPOTS" };
  }
  const [fq] = await tx
    .select({ n: sql<number>`coalesce(sum(${folderFiles.byteSize}), 0)::bigint` })
    .from(folderFiles)
    .innerJoin(folderPieces, eq(folderPieces.id, folderFiles.pieceId))
    .where(and(eq(folderPieces.folderId, f.id), isNull(folderFiles.purgedAt)));
  if (Number(fq?.n ?? 0) + i.bytes.length > lim.folderQuotaBytes) return { error: "DOSSIER_PLEIN" };
  const [oq] = await tx
    .select({ n: sql<number>`coalesce(sum(${folderFiles.byteSize}), 0)::bigint` })
    .from(folderFiles)
    .where(isNull(folderFiles.purgedAt));
  if (Number(oq?.n ?? 0) + i.bytes.length > lim.orgQuotaBytes) return { error: "PLACE_PLEINE" };
  // Avis de l'assistant : jamais deux fois le même fichier, plafonné par dossier (le budget ne se vide pas par un lien).
  const [np] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(folderPieces)
    .where(and(eq(folderPieces.folderId, f.id), sql`${folderPieces.status} <> 'RETIREE'`));
  const cap = 2 * (np?.n ?? 0) + 10;
  const skip = (pc?.same ?? 0) > 0 || f.checksUsed >= cap;
  const aiStatus: AiStatus = skip ? "SAUTEE" : "A_FAIRE";
  const seq = (pc?.max ?? 0) + 1;
  const [file] = await tx
    .insert(folderFiles)
    .values({
      organizationId: ORG,
      pieceId: p.id,
      seq,
      source: i.source,
      mime: i.mime,
      byteSize: i.bytes.length,
      sha256: hash,
      linkId: i.linkId,
      receivedAt: i.now,
      aiStatus,
      aiMotif: (pc?.same ?? 0) > 0 ? "Déjà reçu" : null,
    })
    .returning({ id: folderFiles.id });
  await i.store.put(tx, file!.id, i.bytes);
  if (p.status !== "RECUE") await tx.update(folderPieces).set({ status: "RECUE", redoReason: p.status === "A_REFAIRE" ? p.redoReason : null }).where(eq(folderPieces.id, p.id));
  if (!skip) await tx.update(folders).set({ checksUsed: sql`${folders.checksUsed} + 1` }).where(eq(folders.id, f.id));
  await withdrawStaleRelances(tx, f.id, i.now);
  return { fileId: file!.id, seq, aiStatus };
}

// ——— Version signée d'une pièce (tâche 12) ———

/**
 * Où est allée la version signée d'une pièce : dans la pièce, ou nulle part (elle reste dans « Documents signés »).
 * `FICHIER_REMPLACE` : le fichier que ce document avait mis dans la pièce n'y est plus actif (refait, remplacé, effacé).
 */
export type SignedPieceOutcome = "AJOUTE" | "PAS_DE_PLACE" | "DOSSIER_RANGE" | "PIECE_RETIREE" | "FICHIER_REMPLACE";

/**
 * Ajoute la version signée d'un fichier de pièce (source SIGNATURE, pas d'avis automatique) dans la transaction de la
 * signature. Elle REMPLACE le fichier que ce document a mis en dernier dans la pièce (`placedSha256` : l'original à la
 * 1re signature, sa version signée précédente ensuite), relu sous verrou : s'il n'est plus actif (pièce refaite,
 * fichier remplacé ou effacé), rien ne revient dans la pièce. Pièce acceptée : l'acceptation couvre la version signée.
 * Jamais d'erreur : la signature reste faite, hors du dossier, et le résultat le dit.
 */
export async function addSignedPieceFile(
  tx: Tx,
  i: { folderFileId: string; placedSha256: string; bytes: Uint8Array; now: Date; store: FolderStore; limits?: FolderLimitsOverride },
): Promise<SignedPieceOutcome> {
  const lim = { ...FOLDER_LIMITS, ...i.limits };
  const [src] = await tx.select({ pieceId: folderFiles.pieceId }).from(folderFiles).where(eq(folderFiles.id, i.folderFileId));
  if (!src) return "PIECE_RETIREE";
  const p0 = await pieceOf(tx, src.pieceId);
  if (!p0) return "PIECE_RETIREE";
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('folder_files:' || ${ORG}::text, 0))`);
  const f = await lockFolder(tx, p0.folderId);
  if (!f || f.archivedAt) return "DOSSIER_RANGE";
  const p = (await pieceOf(tx, src.pieceId))!;
  if (p.status === "RETIREE") return "PIECE_RETIREE";
  const [target] = await tx
    .select({ id: folderFiles.id })
    .from(folderFiles)
    .where(and(eq(folderFiles.pieceId, p.id), eq(folderFiles.sha256, i.placedSha256), active))
    .orderBy(desc(folderFiles.seq))
    .limit(1);
  if (!target) return "FICHIER_REMPLACE";
  const [pc] = await tx
    .select({
      active: sql<number>`count(*) filter (where ${folderFiles.supersededAt} is null and ${folderFiles.purgedAt} is null)::int`,
      max: sql<number>`coalesce(max(${folderFiles.seq}), 0)::int`,
    })
    .from(folderFiles)
    .where(eq(folderFiles.pieceId, p.id));
  if ((pc?.active ?? 0) >= lim.filesPerPiece) return "PAS_DE_PLACE";
  const [fq] = await tx
    .select({ n: sql<number>`coalesce(sum(${folderFiles.byteSize}), 0)::bigint` })
    .from(folderFiles)
    .innerJoin(folderPieces, eq(folderPieces.id, folderFiles.pieceId))
    .where(and(eq(folderPieces.folderId, f.id), isNull(folderFiles.purgedAt)));
  if (Number(fq?.n ?? 0) + i.bytes.length > lim.folderQuotaBytes) return "PAS_DE_PLACE";
  const [oq] = await tx.select({ n: sql<number>`coalesce(sum(${folderFiles.byteSize}), 0)::bigint` }).from(folderFiles).where(isNull(folderFiles.purgedAt));
  if (Number(oq?.n ?? 0) + i.bytes.length > lim.orgQuotaBytes) return "PAS_DE_PLACE";
  const seq = (pc?.max ?? 0) + 1;
  const [file] = await tx
    .insert(folderFiles)
    .values({ organizationId: ORG, pieceId: p.id, seq, source: "SIGNATURE", mime: "application/pdf", byteSize: i.bytes.length, sha256: sha256(i.bytes), linkId: null, receivedAt: i.now, aiStatus: "SAUTEE" })
    .returning({ id: folderFiles.id });
  await i.store.put(tx, file!.id, Buffer.from(i.bytes));
  await tx.update(folderFiles).set({ supersededAt: i.now }).where(eq(folderFiles.id, target.id));
  if (p.status === "ACCEPTEE") await tx.update(folderPieces).set({ acceptedThroughSeq: seq }).where(eq(folderPieces.id, p.id));
  else if (p.status !== "RECUE") await tx.update(folderPieces).set({ status: "RECUE" }).where(eq(folderPieces.id, p.id));
  return "AJOUTE";
}

/** Document « à signer » déjà créé pour ce fichier de pièce (deux clics sur « Signer ce document » = un seul document). */
export async function existingSignCopy(tx: Tx, folderFileId: string): Promise<string | null> {
  if (!isUuid(folderFileId)) return null;
  const rows = await tx.execute<{ id: string }>(sql`
    select id from external_documents where folder_file_id = ${folderFileId} and archived_at is null order by created_at desc limit 1`);
  return rows[0]?.id ?? null;
}

// ——— Effacement d'un fichier ———

export type EraseError = "INTROUVABLE" | "PAS_DIRIGEANT" | "PIECE_ACCEPTEE" | "DEJA_EFFACE";

/**
 * Efface les octets d'un fichier (mauvais document, demande du client). Réservé au dirigeant : son rôle est vérifié
 * en base, puis l'effacement se fait sous `SYSTEM` (seul rôle autorisé par le déclencheur), ligne gardée, journal.
 * L'avis de l'assistant n'est jamais lancé ni poursuivi ; une pièce reçue sans fichier restant repasse « à déposer ».
 */
export async function eraseFile(db: Db, who: { orgId: string; userId: string }, fileId: string, now: Date, store: FolderStore): Promise<{ ok: true } | { error: EraseError }> {
  if (!isUuid(fileId)) return { error: "INTROUVABLE" };
  return withOrgContext(db, { orgId: who.orgId, userId: who.userId, role: "SYSTEM" }, async (tx) => {
    const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, who.userId));
    if (u?.role !== "ADMIN") return { error: "PAS_DIRIGEANT" as const };
    const [file0] = await tx.select().from(folderFiles).where(eq(folderFiles.id, fileId));
    if (!file0) return { error: "INTROUVABLE" as const };
    const p0 = (await pieceOf(tx, file0.pieceId))!;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('folder_files:' || ${ORG}::text, 0))`);
    await lockFolder(tx, p0.folderId);
    const [file] = await tx.select().from(folderFiles).where(eq(folderFiles.id, fileId));
    const p = (await pieceOf(tx, file!.pieceId))!;
    if (file!.purgedAt) return { error: "DEJA_EFFACE" as const };
    if (p.status === "ACCEPTEE" && file!.supersededAt === null && p.acceptedThroughSeq !== null && file!.seq <= p.acceptedThroughSeq)
      return { error: "PIECE_ACCEPTEE" as const };
    await store.purge(tx, fileId, now);
    await tx
      .update(folderFiles)
      .set({ purgedAt: now, aiStatus: "SAUTEE", aiVerdict: null, aiMotif: null, aiClaimedAt: null, nextRetryAt: null })
      .where(eq(folderFiles.id, fileId));
    if (p.status === "RECUE") {
      const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(folderFiles).where(and(eq(folderFiles.pieceId, p.id), active));
      if ((left?.n ?? 0) === 0) await tx.update(folderPieces).set({ status: p.redoReason ? "A_REFAIRE" : "A_DEPOSER" }).where(eq(folderPieces.id, p.id));
    }
    await tx.insert(auditLogs).values({ organizationId: ORG, userId: who.userId, action: "FOLDER_FILE_ERASED", entityType: "FOLDER_FILE", entityId: fileId, sha256: file!.sha256, at: now });
    await withdrawStaleRelances(tx, p0.folderId, now);
    return { ok: true as const };
  });
}

// ——— Lecture ———

export interface FolderFileRow {
  id: string;
  seq: number;
  source: FileSource;
  mime: FileMime;
  byteSize: number;
  receivedAt: Date;
  supersededAt: Date | null;
  purgedAt: Date | null;
  aiStatus: AiStatus;
  aiVerdict: AiVerdict | null;
  aiMotif: string | null;
  aiReruns: number;
}

export interface FolderPieceRow {
  id: string;
  position: number;
  label: string;
  instructions: string;
  accept: PieceAccept;
  checks: PieceCheck[];
  status: PieceStatus;
  redoReason: string | null;
  acceptedThroughSeq: number | null;
  files: FolderFileRow[];
}

export interface FolderDetail {
  id: string;
  clientId: string;
  clientName: string;
  clientEmail: string | null;
  quoteId: string | null;
  /** Statut du devis d'origine (« Devis annulé » sur la fiche) ; null sans devis. */
  quoteStatus: string | null;
  missionId: string | null;
  title: string;
  state: FolderState;
  archivedAt: Date | null;
  openedAt: Date;
  firstLinkSharedAt: Date | null;
  link: { id: string; keyVersion: number; expiresAt: Date; createdAt: Date } | null;
  pieces: FolderPieceRow[];
}

export async function getFolder(tx: Tx, id: string): Promise<FolderDetail | null> {
  if (!isUuid(id)) return null;
  const [f] = await tx
    .select({ f: folders, clientName: clients.name, clientEmail: clients.email, quoteStatus: quotes.status })
    .from(folders)
    .innerJoin(clients, eq(clients.id, folders.clientId))
    .leftJoin(quotes, eq(quotes.id, folders.quoteId))
    .where(eq(folders.id, id));
  if (!f) return null;
  const pieces = await tx.select().from(folderPieces).where(eq(folderPieces.folderId, id)).orderBy(asc(folderPieces.position));
  const files =
    pieces.length === 0
      ? []
      : await tx
          .select({
            id: folderFiles.id,
            pieceId: folderFiles.pieceId,
            seq: folderFiles.seq,
            source: folderFiles.source,
            mime: folderFiles.mime,
            byteSize: folderFiles.byteSize,
            receivedAt: folderFiles.receivedAt,
            supersededAt: folderFiles.supersededAt,
            purgedAt: folderFiles.purgedAt,
            aiStatus: folderFiles.aiStatus,
            aiVerdict: folderFiles.aiVerdict,
            aiMotif: folderFiles.aiMotif,
            aiReruns: folderFiles.aiReruns,
          })
          .from(folderFiles)
          .where(inArray(folderFiles.pieceId, pieces.map((p) => p.id)))
          .orderBy(asc(folderFiles.seq));
  const [link] = await tx
    .select({ id: folderLinks.id, keyVersion: folderLinks.keyVersion, expiresAt: folderLinks.expiresAt, createdAt: folderLinks.createdAt })
    .from(folderLinks)
    .where(and(eq(folderLinks.folderId, id), isNull(folderLinks.revokedAt)));
  return {
    id: f.f.id,
    clientId: f.f.clientId,
    clientName: f.clientName,
    clientEmail: f.clientEmail,
    quoteId: f.f.quoteId,
    quoteStatus: f.quoteStatus ?? null,
    missionId: f.f.missionId,
    title: f.f.title,
    state: folderStateOf(pieces.map((p) => p.status)),
    archivedAt: f.f.archivedAt,
    openedAt: f.f.openedAt,
    firstLinkSharedAt: f.f.firstLinkSharedAt,
    link: link ?? null,
    pieces: pieces.map((p) => ({
      id: p.id,
      position: p.position,
      label: p.label,
      instructions: p.instructions,
      accept: p.accept,
      checks: p.checks,
      status: p.status,
      redoReason: p.redoReason,
      acceptedThroughSeq: p.acceptedThroughSeq,
      files: files.filter((x) => x.pieceId === p.id).map(({ pieceId: _p, ...rest }) => rest),
    })),
  };
}

export interface FolderListItem {
  id: string;
  title: string;
  clientName: string;
  state: FolderState;
  openedAt: Date;
  archivedAt: Date | null;
  piecesAsked: number;
  piecesAccepted: number;
}

export async function listFolders(tx: Tx, o: { archived: boolean; clientId?: string; missionId?: string }): Promise<FolderListItem[]> {
  const rows = await tx
    .select({ id: folders.id, title: folders.title, clientName: clients.name, openedAt: folders.openedAt, archivedAt: folders.archivedAt })
    .from(folders)
    .innerJoin(clients, eq(clients.id, folders.clientId))
    .where(and(o.archived ? isNotNull(folders.archivedAt) : isNull(folders.archivedAt), o.clientId && isUuid(o.clientId) ? eq(folders.clientId, o.clientId) : undefined, o.missionId && isUuid(o.missionId) ? eq(folders.missionId, o.missionId) : undefined))
    .orderBy(desc(folders.openedAt))
    .limit(200);
  if (rows.length === 0) return [];
  const pieces = await tx
    .select({ folderId: folderPieces.folderId, status: folderPieces.status })
    .from(folderPieces)
    .where(inArray(folderPieces.folderId, rows.map((r) => r.id)));
  return rows.map((r) => {
    const st = pieces.filter((p) => p.folderId === r.id).map((p) => p.status);
    const asked = st.filter((s) => s !== "RETIREE");
    return { ...r, state: folderStateOf(st), piecesAsked: asked.length, piecesAccepted: asked.filter((s) => s === "ACCEPTEE").length };
  });
}

// ——— Lien de dépôt (jeton calculé par l'API, seule l'empreinte est gardée) ———

export interface NewFolderLink {
  folderId: string;
  linkId: string;
  tokenSha256: string;
  keyVersion: number;
  expiresAt: Date;
  by: string;
  now: Date;
}

/** Crée ou renouvelle le lien : l'ancien est révoqué dans la même transaction (un seul lien actif). */
export async function createFolderLink(tx: Tx, l: NewFolderLink): Promise<{ ok: true } | { error: "INTROUVABLE" | "DOSSIER_RANGE" }> {
  if (!isUuid(l.folderId)) return { error: "INTROUVABLE" };
  const f = await lockFolder(tx, l.folderId);
  if (!f) return { error: "INTROUVABLE" };
  if (f.archivedAt) return { error: "DOSSIER_RANGE" };
  await tx.update(folderLinks).set({ revokedAt: l.now }).where(and(eq(folderLinks.folderId, l.folderId), isNull(folderLinks.revokedAt)));
  await tx.insert(folderLinks).values({
    id: l.linkId,
    organizationId: ORG,
    folderId: l.folderId,
    tokenSha256: l.tokenSha256,
    keyVersion: l.keyVersion,
    createdAt: l.now,
    expiresAt: l.expiresAt,
    createdBy: l.by,
  });
  await withdrawStaleRelances(tx, l.folderId, l.now);
  return { ok: true };
}

export async function revokeFolderLink(tx: Tx, folderId: string, now: Date): Promise<{ ok: true } | { error: "INTROUVABLE" }> {
  if (!isUuid(folderId)) return { error: "INTROUVABLE" };
  const f = await lockFolder(tx, folderId);
  if (!f) return { error: "INTROUVABLE" };
  await tx.update(folderLinks).set({ revokedAt: now }).where(and(eq(folderLinks.folderId, folderId), isNull(folderLinks.revokedAt)));
  await withdrawStaleRelances(tx, folderId, now);
  return { ok: true };
}

/** Lien actif (révoqué : aucun ; expiré : rendu avec sa date, l'écran propose d'en créer un nouveau). */
export async function activeFolderLink(tx: Tx, folderId: string): Promise<{ id: string; tokenSha256: string; keyVersion: number; expiresAt: Date } | null> {
  if (!isUuid(folderId)) return null;
  const [l] = await tx
    .select({ id: folderLinks.id, tokenSha256: folderLinks.tokenSha256, keyVersion: folderLinks.keyVersion, expiresAt: folderLinks.expiresAt })
    .from(folderLinks)
    .where(and(eq(folderLinks.folderId, folderId), isNull(folderLinks.revokedAt)));
  return l ?? null;
}

/** Premier partage du lien (copie ou email envoyé) : point de départ des relances, posé une seule fois. */
export async function markFolderLinkShared(tx: Tx, folderId: string, now: Date): Promise<void> {
  await tx.update(folders).set({ firstLinkSharedAt: now }).where(and(eq(folders.id, folderId), isNull(folders.firstLinkSharedAt)));
}

// ——— Fichiers pour le dirigeant ———

export async function readFolderFile(tx: Tx, folderId: string, fileId: string, store: FolderStore): Promise<{ mime: FileMime; label: string; seq: number; content: Buffer | null } | null> {
  if (!isUuid(folderId) || !isUuid(fileId)) return null;
  const [r] = await tx
    .select({ mime: folderFiles.mime, seq: folderFiles.seq, label: folderPieces.label, purgedAt: folderFiles.purgedAt })
    .from(folderFiles)
    .innerJoin(folderPieces, eq(folderPieces.id, folderFiles.pieceId))
    .where(and(eq(folderFiles.id, fileId), eq(folderPieces.folderId, folderId)));
  if (!r) return null;
  return { mime: r.mime, seq: r.seq, label: r.label, content: r.purgedAt ? null : await store.get(tx, fileId) };
}

export type RecheckError = "INTROUVABLE" | "FICHIER_EFFACE" | "DEJA_RECONTROLE" | "EN_COURS";

/** « Recontrôler » (dirigeant, une seule fois par fichier) : l'avis repart de zéro, hors plafond du dossier. */
export async function recheckFile(tx: Tx, folderId: string, fileId: string): Promise<{ ok: true } | { error: RecheckError }> {
  if (!isUuid(folderId) || !isUuid(fileId)) return { error: "INTROUVABLE" };
  const f = await lockFolder(tx, folderId);
  if (!f) return { error: "INTROUVABLE" };
  const [r] = await tx
    .select({ file: folderFiles })
    .from(folderFiles)
    .innerJoin(folderPieces, eq(folderPieces.id, folderFiles.pieceId))
    .where(and(eq(folderFiles.id, fileId), eq(folderPieces.folderId, folderId)));
  if (!r) return { error: "INTROUVABLE" };
  if (r.file.purgedAt) return { error: "FICHIER_EFFACE" };
  if (r.file.aiStatus === "A_FAIRE" || r.file.aiStatus === "EN_COURS") return { error: "EN_COURS" };
  if (r.file.aiReruns >= 1) return { error: "DEJA_RECONTROLE" };
  await tx
    .update(folderFiles)
    .set({ aiStatus: "A_FAIRE", aiVerdict: null, aiMotif: null, aiAttempts: 0, aiClaimedAt: null, nextRetryAt: null, aiReruns: r.file.aiReruns + 1 })
    .where(eq(folderFiles.id, fileId));
  return { ok: true };
}

// ——— Page publique de dépôt (sans session) ———

export interface DepotView {
  orgId: string;
  folderId: string;
  linkId: string;
  companyName: string;
  folderTitle: string;
  pieces: { id: string; label: string; instructions: string | null; accept: PieceAccept; state: PieceStatus; reason: string | null; files: number }[];
}

/**
 * Lien de la page publique : seule lecture permise, par `depot_private.depot_resolve` (SECURITY DEFINER, colonnes
 * listées). Inconnu, expiré, révoqué ou dossier rangé → null (une seule réponse, sans distinguer les cas).
 */
export async function resolveDepotLink(db: Db, tokenSha256: string): Promise<DepotView | null> {
  if (!/^[0-9a-f]{64}$/.test(tokenSha256)) return null;
  const rows = await db.execute<{ organization_id: string; folder_id: string; link_id: string; company_name: string; folder_title: string; pieces: DepotView["pieces"] }>(
    sql`select organization_id, folder_id, link_id, company_name, folder_title, pieces from depot_private.depot_resolve(${tokenSha256})`,
  );
  const r = rows[0];
  if (!r) return null;
  return { orgId: r.organization_id, folderId: r.folder_id, linkId: r.link_id, companyName: r.company_name, folderTitle: r.folder_title, pieces: r.pieces.map((p) => ({ ...p, files: Number(p.files) })) };
}

export type FileFieldPhotoError = AddPieceFileError | "INTROUVABLE" | "PAS_UNE_PHOTO" | "EFFACEE";

/**
 * Range une photo du terrain dans une pièce du dossier de SA mission (T3.3 PR 2b, tâche 13, ADR-042) : octets copiés
 * à l'identique (MediaStore → FolderStore), source TERRAIN, puis mêmes règles que tout ajout (`addPieceFile`).
 * Une pièce d'un dossier qui n'est pas relié à cette mission est introuvable.
 */
export async function fileFieldPhoto(
  tx: Tx,
  i: { missionId: string; reportId: string; pieceId: string; now: Date; media: MediaStore; store: FolderStore; limits?: FolderLimitsOverride },
): Promise<{ fileId: string; seq: number; aiStatus: AiStatus } | { error: FileFieldPhotoError }> {
  const meta = await reportMeta(tx, i.missionId, i.reportId);
  if (!meta) return { error: "INTROUVABLE" };
  if (meta.kind !== "PHOTO" || meta.mime !== "image/jpeg") return { error: "PAS_UNE_PHOTO" };
  const p = await pieceOf(tx, i.pieceId);
  if (!p) return { error: "INTROUVABLE" };
  const [f] = await tx.select({ missionId: folders.missionId }).from(folders).where(eq(folders.id, p.folderId));
  if (!f || f.missionId !== i.missionId) return { error: "INTROUVABLE" };
  if (meta.purgedAt) return { error: "EFFACEE" };
  const bytes = await i.media.get(tx, meta.id);
  if (!bytes) return { error: "EFFACEE" };
  return addPieceFile(tx, { pieceId: p.id, linkId: null, source: "TERRAIN", mime: "image/jpeg", bytes, now: i.now, store: i.store, ...(i.limits ? { limits: i.limits } : {}) });
}

/** Dépôt du client : écrit sous `SYSTEM` dans l'entreprise du lien, tout revérifié par `addPieceFile` sous verrou. */
export async function depositPieceFile(
  db: Db,
  view: Pick<DepotView, "orgId" | "linkId">,
  i: { pieceId: string; mime: FileMime; bytes: Buffer; now: Date; store: FolderStore; limits?: FolderLimitsOverride },
): Promise<{ fileId: string; seq: number; aiStatus: AiStatus } | { error: AddPieceFileError }> {
  if (!isUuid(i.pieceId)) return { error: "PIECE_INTROUVABLE" };
  return withOrgContext(db, { orgId: view.orgId, role: "SYSTEM" }, (tx) =>
    addPieceFile(tx, { pieceId: i.pieceId, linkId: view.linkId, source: "CLIENT", mime: i.mime, bytes: i.bytes, now: i.now, store: i.store, ...(i.limits ? { limits: i.limits } : {}) }),
  );
}
