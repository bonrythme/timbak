import {
  addDays,
  NOTICE_DAYS,
  retentionDueOn,
  TERRITORY_TIMEZONE,
  type ConservationItem,
  type ConservationLine,
  type Territory,
} from "@timbak/shared";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { externalDocumentFileStore } from "./file-stores/index.js";
import { PostgresFolderStore, type FolderStore } from "./folder-store.js";
import { PostgresMediaStore, type MediaStore } from "./media-store.js";
import { purgeReportContent } from "./missions.js";
import type { Db, Tx } from "./org-context.js";
import { conservationNotices, externalDocuments, folderFiles, folderPieces, folders, missions } from "./schema/index.js";

/*
 * Conservation (T4.3 1b, ADR-048) : ce qui arrive à sa date d'effacement, les avis au dirigeant et l'effacement
 * lui-même. Tout se fait sous SYSTEM, entreprise par entreprise. Jamais de facture, d'avoir, de devis signé, de
 * signature : aucune requête de ce fichier ne les vise (test de liste blanche du job).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
type Store = { media?: MediaStore; folder?: FolderStore };

/** Date locale (`AAAA-MM-JJ`) d'une colonne d'horodatage, au fuseau du territoire. */
const localDay = (col: unknown, tz: string) => sql<string | null>`to_char((${col} AT TIME ZONE ${tz})::date, 'YYYY-MM-DD')`;

/**
 * Éléments non encore effacés dont la date d'effacement tombe au plus tard `today + horizonDays` (0 : déjà dus).
 * Photos et vocaux regroupés par mission (tout vocal non effacé : ceux transcrits avec texte le sont déjà à 90 jours),
 * fichiers par dossier, versions par document. Un document rangé dans un dossier suit le dossier.
 */
export async function listConservationDue(tx: Tx, today: string, territory: Territory, horizonDays = NOTICE_DAYS): Promise<ConservationItem[]> {
  const tz = TERRITORY_TIMEZONE[territory];
  const limit = addDays(today, horizonDays);
  const out: ConservationItem[] = [];

  const reports = await tx.execute<{ id: string; kind: "PHOTO" | "VOCAL"; closed_on: string; n: number }>(sql`
    select m.id, r.kind::text as kind, ${localDay(sql`m.closed_at`, tz)} as closed_on, count(*)::int as n
    from missions m join field_reports r on r.organization_id = m.organization_id and r.mission_id = m.id
    where m.organization_id = ${ORG} and m.status in ('TERMINEE', 'ANNULEE') and m.closed_at is not null and r.purged_at is null
      and m.closed_at < (${limit}::date + 2) - interval '3 years'
    group by m.id, r.kind, m.closed_at order by m.id, r.kind`);
  for (const r of reports) {
    const kind = r.kind === "PHOTO" ? "PHOTOS" : "VOCAUX";
    const dueOn = retentionDueOn(kind, { closedOn: r.closed_on });
    if (dueOn && dueOn <= limit) out.push({ kind, id: r.id, count: r.n, dueOn });
  }

  const fl = await tx.execute<{ id: string; closed_on: string | null; archived_on: string | null; last_on: string; n: number }>(sql`
    select f.id,
      case when m.status in ('TERMINEE', 'ANNULEE') then ${localDay(sql`m.closed_at`, tz)} end as closed_on,
      ${localDay(sql`f.archived_at`, tz)} as archived_on,
      ${localDay(sql`max(ff.received_at)`, tz)} as last_on,
      count(*) filter (where ff.purged_at is null)::int as n
    from folders f
      join folder_pieces p on p.organization_id = f.organization_id and p.folder_id = f.id
      join folder_files ff on ff.organization_id = p.organization_id and ff.piece_id = p.id
      left join missions m on m.organization_id = f.organization_id and m.id = f.mission_id
    where f.organization_id = ${ORG}
    group by f.id, m.status, m.closed_at, f.archived_at
    having count(*) filter (where ff.purged_at is null) > 0 and max(ff.received_at) < (${limit}::date + 2) - interval '3 years'
    order by f.id`);
  for (const f of fl) {
    const dueOn = retentionDueOn("DOSSIER", { closedOn: f.closed_on, archivedOn: f.archived_on, lastReceivedOn: f.last_on });
    if (dueOn && dueOn <= limit) out.push({ kind: "DOSSIER", id: f.id, count: f.n, dueOn });
  }

  const docs = await tx.execute<{ id: string; signed_on: string | null; imported_on: string; n: number }>(sql`
    select d.id, ${localDay(sql`max(v.signed_at)`, tz)} as signed_on, ${localDay(sql`d.created_at`, tz)} as imported_on,
      count(*) filter (where x.purged_at is null)::int as n
    from external_documents d
      join external_document_versions v on v.organization_id = d.organization_id and v.document_id = d.id
      join external_document_files x on x.organization_id = v.organization_id and x.version_id = v.id
    where d.organization_id = ${ORG} and d.folder_file_id is null
    group by d.id, d.created_at
    having count(*) filter (where x.purged_at is null) > 0 and coalesce(max(v.signed_at), d.created_at) < (${limit}::date + 2) - interval '5 years'
    order by d.id`);
  for (const d of docs) {
    const dueOn = retentionDueOn("DOCUMENT", { lastSignedOn: d.signed_on, importedOn: d.imported_on });
    if (dueOn && dueOn <= limit) out.push({ kind: "DOCUMENT", id: d.id, count: d.n, dueOn });
  }
  return out;
}

const key = (i: Pick<ConservationItem, "kind" | "id">) => `${i.kind}:${i.id}`;

export interface NoticeRow {
  id: string;
  createdOn: string;
  purgeOn: string;
  items: ConservationItem[];
  emailStatus: "A_ENVOYER" | "ENVOYE" | "ECHEC" | "ABANDON";
  emailAttempts: number;
  emailedAt: Date | null;
}

/** Avis ni annulés ni terminés, plus anciens d'abord. */
export async function openNotices(tx: Tx): Promise<NoticeRow[]> {
  const rows = await tx
    .select()
    .from(conservationNotices)
    .where(and(isNull(conservationNotices.cancelledAt), isNull(conservationNotices.doneAt)))
    .orderBy(asc(conservationNotices.purgeOn), asc(conservationNotices.createdAt));
  return rows.map((r) => ({ id: r.id, createdOn: r.createdOn, purgeOn: r.purgeOn, items: r.items, emailStatus: r.emailStatus, emailAttempts: r.emailAttempts, emailedAt: r.emailedAt }));
}

/** Jour du dernier avis créé (annulés compris : un par semaine au plus). */
export async function lastNoticeCreatedOn(tx: Tx): Promise<string | null> {
  const [r] = await tx.select({ d: conservationNotices.createdOn }).from(conservationNotices).orderBy(desc(conservationNotices.createdOn)).limit(1);
  return r?.d ?? null;
}

/** Nouvel avis pour les éléments qui ne sont dans aucun avis ouvert ; null s'il n'en reste aucun. */
export async function createNotice(tx: Tx, items: readonly ConservationItem[], today: string): Promise<string | null> {
  const taken = new Set((await openNotices(tx)).flatMap((n) => n.items.map(key)));
  const fresh = items.filter((i) => !taken.has(key(i))).slice(0, 500);
  if (fresh.length === 0) return null;
  const [r] = await tx
    .insert(conservationNotices)
    .values({ organizationId: ORG, createdOn: today, purgeOn: addDays(today, NOTICE_DAYS), items: fresh.map((i) => ({ kind: i.kind, id: i.id, count: i.count, dueOn: i.dueOn })) })
    .returning({ id: conservationNotices.id });
  return r!.id;
}

export const MAX_NOTICE_EMAILS = 30;

/**
 * Résultat d'un envoi : parti → ENVOYE, et la date annoncée repoussée à « jour de l'email + 30 » si l'email part en
 * retard (revue Fable, petit 3) ; sinon un essai de plus. Au 30e : ABANDON et avis annulé, ses éléments repartent dans
 * l'avis suivant avec un nouveau délai de 30 jours (revue Fable I3).
 */
export async function markNoticeEmail(tx: Tx, id: string, sent: boolean, now: Date, today: string): Promise<NoticeRow["emailStatus"]> {
  if (sent) {
    await tx
      .update(conservationNotices)
      .set({ emailStatus: "ENVOYE", emailedAt: now, purgeOn: sql`greatest(${conservationNotices.purgeOn}, ${addDays(today, NOTICE_DAYS)}::date)` })
      .where(eq(conservationNotices.id, id));
    return "ENVOYE";
  }
  const [r] = await tx
    .update(conservationNotices)
    .set({
      emailAttempts: sql`least(${conservationNotices.emailAttempts} + 1, ${MAX_NOTICE_EMAILS})`,
      emailStatus: sql`case when ${conservationNotices.emailAttempts} + 1 >= ${MAX_NOTICE_EMAILS} then 'ABANDON' else 'ECHEC' end`,
      cancelledAt: sql`case when ${conservationNotices.emailAttempts} + 1 >= ${MAX_NOTICE_EMAILS} then ${now.toISOString()}::timestamptz else null end`,
    })
    .where(eq(conservationNotices.id, id))
    .returning({ s: conservationNotices.emailStatus });
  return r!.s;
}

/** Annule les avis ouverts dont plus aucun élément n'est dû dans la fenêtre (mission ou dossier rouvert). */
export async function refreshNotices(tx: Tx, today: string, territory: Territory, now: Date): Promise<number> {
  const due = new Set((await listConservationDue(tx, today, territory)).map(key));
  let cancelled = 0;
  for (const n of await openNotices(tx)) {
    if (n.items.some((i) => due.has(key(i)))) continue;
    await tx.update(conservationNotices).set({ cancelledAt: now }).where(eq(conservationNotices.id, n.id));
    cancelled++;
  }
  return cancelled;
}

export interface PurgeCounts {
  photos: number;
  vocaux: number;
  fichiers: number;
  documents: number;
}

/**
 * Efface les éléments de l'avis qui sont encore dus aujourd'hui (revérifiés un à un), puis le termine. Un élément
 * devenu inéligible (mission rouverte) n'est pas touché.
 */
export async function purgeNoticeItems(tx: Tx, notice: NoticeRow, today: string, territory: Territory, now: Date, store: Store = {}): Promise<PurgeCounts> {
  const media = store.media ?? new PostgresMediaStore();
  const folderStore = store.folder ?? new PostgresFolderStore();
  const due = new Set((await listConservationDue(tx, today, territory, 0)).map(key));
  const counts: PurgeCounts = { photos: 0, vocaux: 0, fichiers: 0, documents: 0 };
  for (const item of notice.items) {
    if (!due.has(key(item))) continue;
    if (item.kind === "PHOTOS" || item.kind === "VOCAUX") {
      const ids = await tx.execute<{ id: string }>(sql`
        select id from field_reports where organization_id = ${ORG} and mission_id = ${item.id} and purged_at is null and kind = ${item.kind === "PHOTOS" ? "PHOTO" : "VOCAL"}`);
      for (const r of ids) if (await purgeReportContent(tx, r.id, now, media)) counts[item.kind === "PHOTOS" ? "photos" : "vocaux"]++;
    } else if (item.kind === "DOSSIER") {
      counts.fichiers += await purgeFolderFiles(tx, item.id, now, folderStore);
    } else {
      counts.documents += await purgeDocumentVersions(tx, [item.id], now);
    }
  }
  await tx.update(conservationNotices).set({ doneAt: now }).where(eq(conservationNotices.id, notice.id));
  return counts;
}

/** Fichiers d'un dossier : octets effacés, ligne gardée avec `purged_at` (comme « Effacer ce fichier »), et les
 *  documents signés tirés de ces fichiers. L'état des pièces ne change pas (dossier clos). */
async function purgeFolderFiles(tx: Tx, folderId: string, now: Date, store: FolderStore): Promise<number> {
  const files = await tx
    .select({ id: folderFiles.id })
    .from(folderFiles)
    .innerJoin(folderPieces, eq(folderPieces.id, folderFiles.pieceId))
    .where(and(eq(folderPieces.folderId, folderId), isNull(folderFiles.purgedAt)))
    .for("update", { of: folderFiles });
  for (const f of files) {
    await store.purge(tx, f.id, now);
    await tx.update(folderFiles).set({ purgedAt: now, aiStatus: "SAUTEE", aiVerdict: null, aiMotif: null, aiClaimedAt: null, nextRetryAt: null }).where(eq(folderFiles.id, f.id));
  }
  const allFiles = await tx.select({ id: folderFiles.id }).from(folderFiles).innerJoin(folderPieces, eq(folderPieces.id, folderFiles.pieceId)).where(eq(folderPieces.folderId, folderId));
  if (allFiles.length > 0) {
    const docs = await tx.select({ id: externalDocuments.id }).from(externalDocuments).where(inArray(externalDocuments.folderFileId, allFiles.map((f) => f.id)));
    await purgeDocumentVersions(tx, docs.map((d) => d.id), now);
  }
  return files.length;
}

/** Versions des documents : octets effacés une fois ; renvoie le nombre de documents touchés. */
async function purgeDocumentVersions(tx: Tx, documentIds: string[], now: Date): Promise<number> {
  let touched = 0;
  for (const id of documentIds) {
    const versions = await tx.execute<{ id: string }>(sql`
      select v.id from external_document_versions v join external_document_files x on x.organization_id = v.organization_id and x.version_id = v.id
      where v.organization_id = ${ORG} and v.document_id = ${id} and x.purged_at is null`);
    let any = false;
    for (const v of versions) if (await externalDocumentFileStore.purge(tx, v.id, now)) any = true;
    if (any) touched++;
  }
  return touched;
}

/** Libellés relus pour l'affichage (titres actuels de la mission, du dossier, du document). */
export async function noticeLines(tx: Tx, items: readonly ConservationItem[]): Promise<ConservationLine[]> {
  const ids = (k: ConservationItem["kind"][]) => items.filter((i) => k.includes(i.kind)).map((i) => i.id);
  const label = new Map<string, string>();
  const m = ids(["PHOTOS", "VOCAUX"]);
  if (m.length) for (const r of await tx.select({ id: missions.id, t: missions.title }).from(missions).where(inArray(missions.id, m))) label.set(r.id, r.t);
  const f = ids(["DOSSIER"]);
  if (f.length) for (const r of await tx.select({ id: folders.id, t: folders.title }).from(folders).where(inArray(folders.id, f))) label.set(r.id, r.t);
  const d = ids(["DOCUMENT"]);
  if (d.length) for (const r of await tx.select({ id: externalDocuments.id, t: externalDocuments.title }).from(externalDocuments).where(inArray(externalDocuments.id, d))) label.set(r.id, r.t);
  return items.filter((i) => label.has(i.id)).map((i) => ({ ...i, label: label.get(i.id)! }));
}

/** Entreprises qui ont quelque chose d'ancien à annoncer ou à effacer (fonction minimale, ADR-048). */
export async function listOrgsWithConservationWork(db: Db, now: Date): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const rows = await tx.execute<{ id: string }>(sql`select conservation_private.orgs_with_conservation_work(${now.toISOString()}::timestamptz) as id`);
    return rows.map((r) => r.id);
  });
}

/** Comptes jamais confirmés (ADR-019, ADR-048) : nombres seulement. */
export async function purgeUnconfirmedAccounts(db: Db, now: Date): Promise<{ deleted: number; kept: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const [r] = await tx.execute<{ deleted: number; kept: number }>(sql`select * from auth_private.purge_unconfirmed_accounts(${now.toISOString()}::timestamptz)`);
    return { deleted: r?.deleted ?? 0, kept: r?.kept ?? 0 };
  });
}

/** Adresses des dirigeants actifs de l'entreprise (destinataires des avis). */
export async function activeAdminEmails(tx: Tx): Promise<string[]> {
  const rows = await tx.execute<{ email: string }>(sql`
    select email from users where organization_id = ${ORG} and role = 'ADMIN' and status = 'ACTIVE' and email is not null order by created_at`);
  return rows.map((r) => r.email);
}

/**
 * Avis ouverts prêts à afficher (accueil, écran « Ce qui sera effacé ») : dirigeant seul, libellés du moment, et
 * seulement les éléments encore dus (une mission rouverte disparaît tout de suite de la carte, revue Fable petit 6).
 */
export async function conservationForScreen(tx: Tx, today: string, territory: Territory): Promise<{ id: string; purgeOn: string; lines: ConservationLine[] }[]> {
  const notices = await openNotices(tx);
  if (notices.length === 0) return [];
  const due = new Set((await listConservationDue(tx, today, territory)).map(key));
  const out: { id: string; purgeOn: string; lines: ConservationLine[] }[] = [];
  for (const n of notices) out.push({ id: n.id, purgeOn: n.purgeOn, lines: await noticeLines(tx, n.items.filter((i) => due.has(key(i)))) });
  return out;
}
