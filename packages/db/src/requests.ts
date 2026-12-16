import { and, desc, eq, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { Db, Tx } from "./org-context.js";
import { openRequestReplies, withdrawPendingAction } from "./pending-actions.js";
import { catalogItems } from "./schema/catalog.js";
import { clients } from "./schema/quotes.js";
import { clientRequests, inboundAddresses, inboundEmails, inboundSenders, requestDailyCounts, requestLinks } from "./schema/requests.js";
import { users } from "./schema/users.js";

/*
 * Demandes entrantes (T4.1 étape 2, ADR-045). Ce module écrit et lit sous le contexte déjà posé (ADMIN ou SYSTEM) :
 * la RLS de la migration 0030 garde l'entreprise. Les contenus JSON (formulaire, lecture, détail de la couleur) sont
 * validés par Zod dans l'API avant d'arriver ici.
 */
const orgId = sql<string>`nullif(current_setting('app.org_id', true), '')::uuid`;

export type RequestSource = "LIEN" | "EMAIL" | "COLLE";
export type RequestStatus = "NOUVELLE" | "A_TRAITER" | "TRAITEE" | "IGNOREE";
export type RequestReadingState = "A_LIRE" | "EN_COURS" | "LUE" | "A_LIRE_VOUS_MEME" | "INDESIRABLE";
export type RequestLight = "VERT" | "ORANGE" | "ROUGE";
export type WishedKind = "ASAP" | "SEMAINE" | "MOIS" | "DATE";

export interface RequestContact {
  name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
}

export interface NewClientRequest {
  source: RequestSource;
  receivedAt: Date;
  contact: RequestContact;
  wanted: string;
  form: unknown | null;
  wishedKind: WishedKind;
  wishedDate: string | null;
  wishedFrom: string;
  wishedTo: string;
  readingState: "A_LIRE" | "LUE" | "A_LIRE_VOUS_MEME" | "INDESIRABLE";
  attachmentsCount?: number;
  spamScore?: number | null;
}

export interface ClientRequestRow {
  id: string;
  source: RequestSource;
  receivedAt: Date;
  contact: RequestContact;
  contactConfirmed: boolean;
  wanted: string;
  form: unknown | null;
  wishedKind: WishedKind;
  wishedDate: string | null;
  wishedFrom: string;
  wishedTo: string;
  status: RequestStatus;
  readingState: RequestReadingState;
  readAttempts: number;
  reading: unknown | null;
  light: RequestLight | null;
  lightDetail: unknown | null;
  quoteId: string | null;
  clientId: string | null;
  attachmentsCount: number;
}

type Raw = typeof clientRequests.$inferSelect;
const toRow = (r: Raw): ClientRequestRow => ({
  id: r.id,
  source: r.source as RequestSource,
  receivedAt: r.receivedAt,
  contact: { name: r.contactName, email: r.contactEmail, phone: r.contactPhone, address: r.contactAddress },
  contactConfirmed: r.contactConfirmed,
  wanted: r.wanted,
  form: r.form ?? null,
  wishedKind: r.wishedKind as WishedKind,
  wishedDate: r.wishedDate,
  wishedFrom: r.wishedFrom,
  wishedTo: r.wishedTo,
  status: r.status as RequestStatus,
  readingState: r.readingState as RequestReadingState,
  readAttempts: r.readAttempts,
  reading: r.reading ?? null,
  light: (r.light as RequestLight | null) ?? null,
  lightDetail: r.lightDetail ?? null,
  quoteId: r.quoteId,
  clientId: r.clientId,
  attachmentsCount: r.attachmentsCount,
});

export async function insertClientRequest(tx: Tx, input: NewClientRequest): Promise<{ id: string }> {
  const [row] = await tx
    .insert(clientRequests)
    .values({
      organizationId: orgId,
      source: input.source,
      receivedAt: input.receivedAt,
      contactName: input.contact.name,
      contactEmail: input.contact.email,
      contactPhone: input.contact.phone,
      contactAddress: input.contact.address,
      wanted: input.wanted,
      form: input.form,
      wishedKind: input.wishedKind,
      wishedDate: input.wishedDate,
      wishedFrom: input.wishedFrom,
      wishedTo: input.wishedTo,
      readingState: input.readingState,
      attachmentsCount: input.attachmentsCount ?? 0,
      spamScore: input.spamScore ?? null,
    })
    .returning({ id: clientRequests.id });
  if (!row) throw new Error("insertClientRequest : demande non créée");
  return { id: row.id };
}

export type DailyField = "link" | "email" | "reading";

/**
 * Compte un envoi, un email ou une lecture du jour `day` (date locale du territoire) ; vrai tant que le plafond n'est
 * pas atteint. Une seule requête : deux appels simultanés ne peuvent pas dépasser le plafond.
 */
export async function bumpDailyCount(tx: Tx, day: string, field: DailyField, max: number): Promise<boolean> {
  const col = field === "link" ? sql.raw("link_count") : field === "email" ? sql.raw("email_count") : sql.raw("reading_count");
  const rows = await tx.execute<{ ok: number }>(sql`
    insert into request_daily_counts (organization_id, day, ${col}) values (${orgId}, ${day}, 1)
    on conflict (organization_id, day) do update set ${col} = request_daily_counts.${col} + 1
    where request_daily_counts.${col} < ${max}
    returning 1 as ok`);
  return [...rows].length > 0 && max >= 1;
}

export async function listRequests(tx: Tx, o: { ignored: boolean; limit?: number }): Promise<ClientRequestRow[]> {
  const rows = await tx
    .select()
    .from(clientRequests)
    .where(o.ignored ? eq(clientRequests.status, "IGNOREE") : sql`${clientRequests.status} <> 'IGNOREE'`)
    .orderBy(sql`(${clientRequests.status} = 'NOUVELLE') desc`, desc(clientRequests.receivedAt))
    .limit(o.limit ?? 200);
  return rows.map(toRow);
}

export async function getRequest(tx: Tx, id: string): Promise<ClientRequestRow | null> {
  const [r] = await tx.select().from(clientRequests).where(eq(clientRequests.id, id)).limit(1);
  return r ? toRow(r) : null;
}

/** Même demande, verrouillée le temps de la transaction (deux clics « Préparer le devis » : un seul devis). */
export async function lockRequest(tx: Tx, id: string): Promise<ClientRequestRow | null> {
  const [r] = await tx.select().from(clientRequests).where(eq(clientRequests.id, id)).for("update").limit(1);
  return r ? toRow(r) : null;
}

/** Nouvelles demandes de la carte d'accueil : les « probablement indésirables » ne comptent pas. */
export async function countNewRequests(tx: Tx): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(clientRequests)
    .where(and(eq(clientRequests.status, "NOUVELLE"), ne(clientRequests.readingState, "INDESIRABLE")));
  return r?.n ?? 0;
}

const touch = { updatedAt: sql`now()` };

/** Cycle de vie : ouvrir (`NOUVELLE` → `A_TRAITER`), ignorer, rouvrir, traiter. Faux si la transition n'a pas lieu. */
export async function setRequestStatus(tx: Tx, id: string, to: RequestStatus, from: readonly RequestStatus[]): Promise<boolean> {
  const rows = await tx
    .update(clientRequests)
    .set({ status: to, ...touch })
    .where(and(eq(clientRequests.id, id), inArray(clientRequests.status, [...from])))
    .returning({ id: clientRequests.id });
  return rows.length > 0;
}

export async function saveContact(tx: Tx, id: string, contact: RequestContact, confirmed: boolean): Promise<boolean> {
  const rows = await tx
    .update(clientRequests)
    // Le client reconnu sur les anciennes coordonnées (peut-être saisies par un inconnu) est délié tant qu'aucun devis
    // n'est préparé ; il sera reconnu à nouveau sur les coordonnées corrigées.
    .set({
      contactName: contact.name,
      contactEmail: contact.email,
      contactPhone: contact.phone,
      contactAddress: contact.address,
      contactConfirmed: confirmed,
      clientId: sql`case when ${clientRequests.quoteId} is null then null else ${clientRequests.clientId} end`,
      ...touch,
    })
    .where(eq(clientRequests.id, id))
    .returning({ id: clientRequests.id });
  return rows.length > 0;
}

export async function saveLight(tx: Tx, id: string, light: RequestLight, detail: unknown, clientId: string | null): Promise<void> {
  await tx.update(clientRequests).set({ light, lightDetail: detail, clientId, ...touch }).where(eq(clientRequests.id, id));
}

export async function linkRequestQuote(tx: Tx, id: string, quoteId: string, clientId: string | null): Promise<void> {
  await tx.update(clientRequests).set({ quoteId, clientId, status: "TRAITEE", ...touch }).where(eq(clientRequests.id, id));
}

/**
 * Prend la lecture d'une demande (ajustement 2 de Nicolas) : une seule prise réussit, même sous appels simultanés
 * (lecture à l'arrivée, rattrapage, double clic). Une prise `EN_COURS` plus vieille que `staleMs` est reprenable.
 * `manual` : clic « Lire avec l'assistant » sur une demande « À lire vous-même ».
 */
export async function claimReading(tx: Tx, id: string, now: Date, o: { staleMs: number; manual: boolean }): Promise<ClientRequestRow | null> {
  const stale = new Date(now.getTime() - o.staleMs);
  const states = o.manual ? ["A_LIRE", "A_LIRE_VOUS_MEME"] : ["A_LIRE"];
  const rows = await tx
    .update(clientRequests)
    // Reprise d'une prise abandonnée (processus coupé entre l'appel et l'écriture) : comptée comme un essai.
    .set({ readingState: "EN_COURS", readClaimedAt: now, readAttempts: sql`case when ${clientRequests.readingState} = 'EN_COURS' then least(${clientRequests.readAttempts} + 1, 10) else ${clientRequests.readAttempts} end`, ...touch })
    .where(
      and(
        eq(clientRequests.id, id),
        or(
          and(inArray(clientRequests.readingState, states), or(isNull(clientRequests.nextRetryAt), lte(clientRequests.nextRetryAt, now))),
          and(eq(clientRequests.readingState, "EN_COURS"), lt(clientRequests.readClaimedAt, stale)),
        ),
      ),
    )
    .returning();
  return rows[0] ? toRow(rows[0]) : null;
}

/** Fin d'une lecture prise : lue, à lire soi-même, ou échec (nouvel essai plus tard). */
export async function finishReading(
  tx: Tx,
  id: string,
  out: { kind: "LUE"; reading: unknown; contact: RequestContact } | { kind: "A_LIRE_VOUS_MEME" } | { kind: "ECHEC"; nextRetryAt: Date; maxAttempts: number },
): Promise<void> {
  if (out.kind === "LUE") {
    await tx
      .update(clientRequests)
      .set({
        readingState: "LUE",
        readClaimedAt: null,
        nextRetryAt: null,
        reading: out.reading,
        // Coordonnées lues : proposées seulement, jamais confirmées par l'assistant ; celles déjà connues restent, et
        // rien n'est ajouté à des coordonnées déjà confirmées par le dirigeant (relecture Fable PR 2b).
        contactName: sql`case when ${clientRequests.contactConfirmed} then ${clientRequests.contactName} else coalesce(${clientRequests.contactName}, ${out.contact.name}) end`,
        contactEmail: sql`case when ${clientRequests.contactConfirmed} then ${clientRequests.contactEmail} else coalesce(${clientRequests.contactEmail}, ${out.contact.email}) end`,
        contactPhone: sql`case when ${clientRequests.contactConfirmed} then ${clientRequests.contactPhone} else coalesce(${clientRequests.contactPhone}, ${out.contact.phone}) end`,
        contactAddress: sql`case when ${clientRequests.contactConfirmed} then ${clientRequests.contactAddress} else coalesce(${clientRequests.contactAddress}, ${out.contact.address}) end`,
        ...touch,
      })
      .where(and(eq(clientRequests.id, id), eq(clientRequests.readingState, "EN_COURS")));
    return;
  }
  if (out.kind === "A_LIRE_VOUS_MEME") {
    await tx
      .update(clientRequests)
      .set({ readingState: "A_LIRE_VOUS_MEME", readClaimedAt: null, nextRetryAt: null, ...touch })
      .where(and(eq(clientRequests.id, id), eq(clientRequests.readingState, "EN_COURS")));
    return;
  }
  await tx
    .update(clientRequests)
    .set({
      readAttempts: sql`least(${clientRequests.readAttempts} + 1, 10)`,
      readingState: sql`case when ${clientRequests.readAttempts} + 1 >= ${out.maxAttempts} then 'A_LIRE_VOUS_MEME' else 'A_LIRE' end`,
      readClaimedAt: null,
      // Dernier essai : « à lire vous-même », sans délai (la lecture au clic doit rester possible tout de suite).
      nextRetryAt: sql`case when ${clientRequests.readAttempts} + 1 >= ${out.maxAttempts} then null else ${out.nextRetryAt.toISOString()}::timestamptz end`,
      ...touch,
    })
    .where(and(eq(clientRequests.id, id), eq(clientRequests.readingState, "EN_COURS")));
}

/** Période lue dans un email ou un texte collé, fixée par rapport au jour de réception (jamais pour le lien). */
export async function saveWished(tx: Tx, id: string, w: { kind: WishedKind; date: string | null; from: string; to: string }): Promise<void> {
  await tx
    .update(clientRequests)
    .set({ wishedKind: w.kind, wishedDate: w.date, wishedFrom: w.from, wishedTo: w.to, ...touch })
    .where(and(eq(clientRequests.id, id), sql`${clientRequests.source} <> 'LIEN'`));
}

/** Entreprises qui ont des demandes (rattrapage, effacements) : sous SYSTEM seulement (`orgs_with_request_work`). */
export async function listOrgsWithRequestWork(db: Db): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const rows = await tx.execute<{ id: string }>(sql`select o as id from request_private.orgs_with_request_work() o`);
    return [...rows].map((r) => r.id);
  });
}

/**
 * Entreprises qui ont une lecture de demande due (à lire, tentative suivante passée, ou prise en cours) : le rattrapage ne
 * parcourt qu'elles (T4.2, accord de Nicolas du 16/12, modèle ADR-040). Sous SYSTEM seulement (`orgs_with_request_reading`).
 */
export async function listOrgsWithRequestReading(db: Db, now: Date): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const rows = await tx.execute<{ id: string }>(sql`select o as id from request_private.orgs_with_request_reading(${now.toISOString()}::timestamptz) o`);
    return [...rows].map((r) => r.id);
  });
}

/** Demandes à lire (rattrapage) : à lire depuis plus de `olderMs`, ou prise abandonnée. */
export async function requestsToRead(tx: Tx, now: Date, o: { olderMs: number; staleMs: number; limit: number }): Promise<string[]> {
  const older = new Date(now.getTime() - o.olderMs);
  const stale = new Date(now.getTime() - o.staleMs);
  const rows = await tx
    .select({ id: clientRequests.id })
    .from(clientRequests)
    .where(
      or(
        and(eq(clientRequests.readingState, "A_LIRE"), lt(clientRequests.receivedAt, older), or(isNull(clientRequests.nextRetryAt), lte(clientRequests.nextRetryAt, now))),
        and(eq(clientRequests.readingState, "EN_COURS"), lt(clientRequests.readClaimedAt, stale)),
      ),
    )
    .limit(o.limit);
  return rows.map((r) => r.id);
}

/* Lien de demande public : une ligne par entreprise, jamais supprimée (couper = `revoked_at`). */

export interface RequestLinkView {
  orgId: string;
  companyName: string;
}

/**
 * Seule lecture permise depuis la page publique : `request_private.link_resolve` (SECURITY DEFINER, colonnes accordées
 * une à une). Empreinte inconnue ou lien coupé → null. La suite (articles, écriture) se fait sous SYSTEM.
 */
export async function resolveRequestLink(db: Db, tokenSha256: string): Promise<RequestLinkView | null> {
  if (!/^[0-9a-f]{64}$/.test(tokenSha256)) return null;
  const rows = await db.execute<{ organization_id: string; company_name: string }>(sql`select organization_id, company_name from request_private.link_resolve(${tokenSha256})`);
  const r = [...rows][0];
  return r ? { orgId: r.organization_id, companyName: r.company_name } : null;
}

/** Articles proposés sur le lien (cochés, non archivés) : libellé et unité seulement, jamais un prix. */
export async function requestLinkItems(tx: Tx): Promise<{ id: string; label: string; unit: string }[]> {
  return tx
    .select({ id: catalogItems.id, label: catalogItems.label, unit: catalogItems.unit })
    .from(catalogItems)
    .where(and(eq(catalogItems.onRequestLink, true), isNull(catalogItems.archivedAt)))
    .orderBy(catalogItems.label)
    .limit(200);
}

export async function getRequestLink(tx: Tx): Promise<{ keyVersion: number; tokenSha256: string; revokedAt: Date | null } | null> {
  const [r] = await tx.select().from(requestLinks).limit(1);
  return r ? { keyVersion: r.keyVersion, tokenSha256: r.tokenSha256, revokedAt: r.revokedAt } : null;
}

/** Active le lien (première fois) ou le renouvelle (version suivante) : l'ancien jeton ne marche plus. */
export async function renewRequestLink(tx: Tx, hashFor: (version: number) => string): Promise<number> {
  const cur = await getRequestLink(tx);
  const version = cur ? cur.keyVersion + 1 : 1;
  if (cur) await tx.update(requestLinks).set({ keyVersion: version, tokenSha256: hashFor(version), revokedAt: null });
  else await tx.insert(requestLinks).values({ organizationId: orgId, keyVersion: version, tokenSha256: hashFor(version) });
  return version;
}

export async function revokeRequestLink(tx: Tx, now: Date): Promise<boolean> {
  const rows = await tx.update(requestLinks).set({ revokedAt: now }).where(isNull(requestLinks.revokedAt)).returning({ v: requestLinks.keyVersion });
  return rows.length > 0;
}

/**
 * Effacements (SYSTEM seulement, déclencheur de 0030) : brut des emails à 30 jours ; demandes indésirables à 30 jours ;
 * demandes sans suite (sans devis, même répondues — choix de Nicolas du 16/12) à 12 mois ; compteurs de plus de 7 jours.
 * Relecture Fable : une indésirable que le dirigeant a reprise (à traiter, traitée) n'est plus effacée à 30 jours ;
 * les traces d'emails (sans brut) partent à 12 mois ; les réponses en attente d'une demande effacée sont retirées.
 */
export async function purgeRequests(tx: Tx, now: Date): Promise<{ raw: number; requests: number; counts: number; emails: number }> {
  const d30 = new Date(now.getTime() - 30 * 86_400_000);
  const m12 = new Date(now);
  m12.setUTCFullYear(m12.getUTCFullYear() - 1);
  const d7 = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const raw = await tx.update(inboundEmails).set({ raw: null }).where(and(lt(inboundEmails.receivedAt, d30), sql`${inboundEmails.raw} IS NOT NULL`)).returning({ id: inboundEmails.id });
  const reqs = await tx
    .delete(clientRequests)
    .where(
      or(
        and(eq(clientRequests.readingState, "INDESIRABLE"), inArray(clientRequests.status, ["NOUVELLE", "IGNOREE"]), lt(clientRequests.receivedAt, d30), isNull(clientRequests.quoteId)),
        and(inArray(clientRequests.status, ["IGNOREE", "NOUVELLE", "A_TRAITER", "TRAITEE"]), isNull(clientRequests.quoteId), lt(clientRequests.receivedAt, m12)),
      ),
    )
    .returning({ id: clientRequests.id });
  for (const r of reqs) for (const a of await openRequestReplies(tx, r.id)) if (a.status === "PENDING_APPROVAL") await withdrawPendingAction(tx, a.id);
  const emails = await tx.delete(inboundEmails).where(and(lt(inboundEmails.receivedAt, m12), isNull(inboundEmails.raw))).returning({ id: inboundEmails.id });
  const counts = await tx.delete(requestDailyCounts).where(lt(requestDailyCounts.day, d7)).returning({ d: requestDailyCounts.day });
  return { raw: raw.length, requests: reqs.length, counts: counts.length, emails: emails.length };
}

/**
 * Clients actifs dont l'email (sans casse) est celui donné, ou dont le téléphone finit par les mêmes 9 chiffres :
 * recherche ciblée, sans limite de nombre de clients ; le téléphone est revérifié exactement par l'appelant.
 */
export async function clientsMatchingContact(tx: Tx, o: { email: string | null; phoneTail: string | null }): Promise<{ id: string; email: string | null; phone: string | null }[]> {
  if (!o.email && !o.phoneTail) return [];
  const conds = [];
  if (o.email) conds.push(sql`lower(trim(${clients.email})) = ${o.email}`);
  if (o.phoneTail) conds.push(sql`right(regexp_replace(coalesce(${clients.phone}, ''), '[^0-9]', '', 'g'), 9) = ${o.phoneTail}`);
  return tx
    .select({ id: clients.id, email: clients.email, phone: clients.phone })
    .from(clients)
    .where(and(isNull(clients.archivedAt), or(...conds)))
    .orderBy(clients.createdAt)
    .limit(20);
}

/* ——— Adresse de transfert des emails (T4.1 PR 2b, ADR-045) ——— */

/** Entreprise d'une adresse de transfert active, par son empreinte (fonction `inbound_resolve`, lecture seule). */
export async function resolveInbound(db: Db, tokenSha256: string): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/.test(tokenSha256)) return null;
  const rows = await db.execute<{ org: string | null }>(sql`select request_private.inbound_resolve(${tokenSha256}) as org`);
  return [...rows][0]?.org ?? null;
}

export async function getInboundAddress(tx: Tx): Promise<{ sealed: Buffer; revokedAt: Date | null } | null> {
  const [r] = await tx.select({ sealed: inboundAddresses.sealed, revokedAt: inboundAddresses.revokedAt }).from(inboundAddresses);
  return r ? { sealed: Buffer.from(r.sealed), revokedAt: r.revokedAt } : null;
}

/** Nouvelle adresse (ou la première) : l'ancienne ne marche plus. */
export async function renewInboundAddress(tx: Tx, tokenSha256: string, sealed: Buffer, now: Date): Promise<void> {
  const cur = await getInboundAddress(tx);
  if (cur) await tx.update(inboundAddresses).set({ tokenSha256, sealed, createdAt: now, revokedAt: null });
  else await tx.insert(inboundAddresses).values({ organizationId: orgId, tokenSha256, sealed, createdAt: now });
}

export async function revokeInboundAddress(tx: Tx, now: Date): Promise<boolean> {
  const rows = await tx.update(inboundAddresses).set({ revokedAt: now }).where(isNull(inboundAddresses.revokedAt)).returning({ o: inboundAddresses.organizationId });
  return rows.length > 0;
}

export async function listInboundSenders(tx: Tx): Promise<string[]> {
  const rows = await tx.select({ email: inboundSenders.email }).from(inboundSenders).orderBy(inboundSenders.createdAt);
  return rows.map((r) => r.email);
}

/** Remplace la liste (3 au plus, contrôlé aussi par la base) ; adresses en minuscules sans espaces. */
export async function replaceInboundSenders(tx: Tx, emails: readonly string[]): Promise<void> {
  await tx.delete(inboundSenders);
  const clean = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e !== ""))];
  for (const email of clean) await tx.insert(inboundSenders).values({ organizationId: orgId, email });
}

/** Expéditeurs acceptés : l'email de chaque dirigeant et les adresses ajoutées (minuscules, sans espaces). */
export async function allowedInboundSenders(tx: Tx): Promise<Set<string>> {
  const admins = await tx.select({ email: users.email }).from(users).where(eq(users.role, "ADMIN"));
  const extra = await listInboundSenders(tx);
  return new Set([...admins.map((a) => a.email?.trim().toLowerCase() ?? ""), ...extra].filter((e) => e !== ""));
}

/** Email reçu, écrit une fois par `MessageId` : `null` si déjà reçu (réessai de Brevo). */
export async function insertInboundEmail(tx: Tx, o: { messageId: string; raw: unknown; receivedAt: Date }): Promise<string | null> {
  const rows = await tx
    .insert(inboundEmails)
    .values({ organizationId: orgId, messageId: o.messageId, raw: o.raw, receivedAt: o.receivedAt })
    .onConflictDoNothing()
    .returning({ id: inboundEmails.id });
  return rows[0]?.id ?? null;
}

export async function deleteInboundEmail(tx: Tx, id: string): Promise<void> {
  await tx.delete(inboundEmails).where(eq(inboundEmails.id, id));
}

export async function linkInboundEmail(tx: Tx, id: string, requestId: string): Promise<void> {
  await tx.update(inboundEmails).set({ requestId }).where(eq(inboundEmails.id, id));
}
