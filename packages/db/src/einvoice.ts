import { createHash } from "node:crypto";
import { activationDecision, stateFromEvents, statusAllowed, statusCodeFor, type ActivationRefusal, type ReceivedInvoiceFields, type ReceivedInvoiceState, type StatusKind } from "@timbak/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { withOrgContext, type Db, type OrgContext, type Tx } from "./org-context.js";
import {
  auditLogs,
  einvoiceActivationLinks,
  einvoiceConnections,
  einvoiceEvents,
  einvoiceStatusRequests,
  receivedInvoiceFiles,
  receivedInvoices,
  receivedInvoiceVat,
  users,
} from "./schema/index.js";

/*
 * Factures électroniques (T2.4 étape 3a, ADR-032) : branchement, réception, statuts. Les décisions (verrou
 * d'activation, état d'après les statuts, gestes permis) sont dans `@timbak/shared/einvoice` ; ici on lit et on écrit.
 * Les seules lectures hors entreprise passent par `einvoice_private` (oui/non, nombre, jamais de donnée d'une autre).
 * Les jetons arrivent déjà chiffrés et ne sortent jamais de ce module autrement que chiffrés.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const USER = sql`nullif(current_setting('app.user_id', true), '')::uuid`;
const LIVE_STATES = ["EN_VERIFICATION", "NON_INSCRIT", "ACTIF"] as const;
const STATUS_DELAY_MS = 5000;
const SYNC_MIN_INTERVAL_MS = 60_000;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
/** Clé de verrou stable, la même pour toutes les entreprises (verrou transactionnel PostgreSQL). */
const lockKey = (what: string) => sql`hashtextextended(${what}, 0)`;

// ---------------------------------------------------------------- Activation

export interface StartActivationInput {
  siren: string;
  /** Empreinte SHA-256 (hex) du `state` envoyé à la plateforme ; le `state` lui-même n'est jamais gardé. */
  stateHash: string;
  /** Vérificateur PKCE chiffré. */
  sealedVerifier: Uint8Array;
  sessionId: string;
  now: Date;
  /** Début du jour pour les plafonds (3 par entreprise, plafond global). */
  dayStart: Date;
  globalCap: number;
}

/**
 * Fabrique un lien d'activation si le verrou du contrôle d'identité le permet (§ 5.0). Verrou transactionnel sur le
 * SIREN (toutes entreprises), puis sur l'entreprise : deux clics, deux onglets ou deux entreprises au même SIREN ne
 * produisent jamais deux liens vivants. Chaque décision est journalisée.
 */
export async function startActivation(db: Db, ctx: OrgContext, input: StartActivationInput): Promise<{ ok: true } | { ok: false; reason: ActivationRefusal }> {
  if (!ctx.userId) throw new Error("startActivation : dirigeant requis");
  return withOrgContext(db, ctx, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(`einvoice:siren:${input.siren}`)})`);
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(`einvoice:org:${ctx.orgId}`)})`);
    const [me] = await tx.select({ email: users.email }).from(users).where(eq(users.id, ctx.userId!));
    const [conn] = await tx.select({ state: einvoiceConnections.state, siren: einvoiceConnections.siren }).from(einvoiceConnections);
    const day = input.dayStart.toISOString();
    const now = input.now.toISOString();
    const [counts] = await tx.execute<{ today: number; live: boolean; global: number; taken: boolean }>(sql`
      select
        (select count(*)::int from einvoice_activation_links where created_at >= ${day}::timestamptz) as today,
        exists (select 1 from einvoice_activation_links where used_at is null and expires_at > ${now}::timestamptz) as live,
        einvoice_private.activations_since(${day}::timestamptz) as global,
        einvoice_private.siren_taken(${input.siren}, ${ctx.orgId}::uuid, ${now}::timestamptz) as taken`);
    const sirenChanged = !!conn && conn.siren !== input.siren;
    const decision: { ok: true } | { ok: false; reason: ActivationRefusal } = sirenChanged ? { ok: false, reason: "SIRET_CHANGE" } : activationDecision({
      sirenOk: /^\d{9}$/.test(input.siren),
      emailConfirmed: !!me?.email,
      sirenTaken: counts!.taken,
      hasLiveConnection: !!conn && (LIVE_STATES as readonly string[]).includes(conn.state),
      ownLiveLink: counts!.live,
      linksToday: counts!.today,
      globalToday: counts!.global,
      globalCap: input.globalCap,
    });
    if (!decision.ok) {
      await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "EINVOICE_ACTIVATION_REFUSED", entityType: "EINVOICE_CONNECTION", entityId: ctx.orgId });
      return decision;
    }
    const [link] = await tx
      .insert(einvoiceActivationLinks)
      .values({
        organizationId: ORG,
        siren: input.siren,
        stateHash: input.stateHash,
        verifierCiphertext: Buffer.from(input.sealedVerifier),
        userId: ctx.userId!,
        sessionId: input.sessionId,
        createdAt: input.now,
        expiresAt: new Date(input.now.getTime() + 10 * 60_000),
      })
      .returning({ id: einvoiceActivationLinks.id });
    await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "EINVOICE_ACTIVATION_STARTED", entityType: "EINVOICE_CONNECTION", entityId: link!.id });
    return { ok: true };
  });
}

/**
 * Retour d'inscription : le lien doit être inconnu de personne d'autre, non expiré, non utilisé, et la session qui l'a
 * demandé encore active. Il est consommé une seule fois. Sinon `null`, sans rien écrire.
 */
export async function consumeActivationLink(db: Db, stateHash: string, now: Date): Promise<{ orgId: string; userId: string; siren: string; sealedVerifier: Uint8Array } | null> {
  if (!/^[0-9a-f]{64}$/.test(stateHash)) return null;
  const [found] = await db.execute<{ organization_id: string; user_id: string; link_id: string; siren: string }>(sql`select * from einvoice_private.resolve_activation(${stateHash}, ${now.toISOString()}::timestamptz)`);
  if (!found) return null;
  return withOrgContext(db, { orgId: found.organization_id, userId: found.user_id, role: "ADMIN" }, async (tx) => {
    const [used] = await tx
      .update(einvoiceActivationLinks)
      .set({ usedAt: now })
      .where(and(eq(einvoiceActivationLinks.id, found.link_id), isNull(einvoiceActivationLinks.usedAt)))
      .returning({ verifier: einvoiceActivationLinks.verifierCiphertext });
    return used ? { orgId: found.organization_id, userId: found.user_id, siren: found.siren, sealedVerifier: new Uint8Array(used.verifier) } : null;
  });
}

// ---------------------------------------------------------------- Branchement

export type ConnectionState = "EN_VERIFICATION" | "NON_INSCRIT" | "ACTIF" | "A_RECONNECTER" | "DEBRANCHE";
export interface EinvoiceConnection {
  id: string;
  siren: string;
  env: "SANDBOX" | "PRODUCTION";
  platformCompanyId: number | null;
  state: ConnectionState;
  hasToken: boolean;
  invoiceCursor: number | null;
  eventCursor: number | null;
  activatedAt: Date;
  lastSyncAt: Date | null;
  lastSyncRequestedAt: Date | null;
}

export async function getConnection(tx: Tx): Promise<EinvoiceConnection | null> {
  const [c] = await tx.select().from(einvoiceConnections);
  if (!c) return null;
  return {
    id: c.id,
    siren: c.siren,
    env: c.env,
    platformCompanyId: c.platformCompanyId,
    state: c.state,
    hasToken: c.tokenCiphertext !== null,
    invoiceCursor: c.invoiceCursor,
    eventCursor: c.eventCursor,
    activatedAt: c.activatedAt,
    lastSyncAt: c.lastSyncAt,
    lastSyncRequestedAt: c.lastSyncRequestedAt,
  };
}

/** Jetons chiffrés du branchement (tâche de fond et retour d'inscription seulement ; jamais renvoyés au client). */
export async function getSealedToken(tx: Tx): Promise<Uint8Array | null> {
  const [c] = await tx.select({ t: einvoiceConnections.tokenCiphertext }).from(einvoiceConnections);
  return c?.t ? new Uint8Array(c.t) : null;
}

/**
 * Branchement (ou rebranchement de son propre SIREN débranché : même ligne, mêmes curseurs, date d'activation
 * gardée). Un autre SIREN que celui déjà enregistré pour l'entreprise est refusé.
 */
export async function saveConnection(
  tx: Tx,
  input: { siren: string; env: "SANDBOX" | "PRODUCTION"; platformCompanyId: number; sealedToken: Uint8Array; state: Exclude<ConnectionState, "DEBRANCHE">; now: Date },
): Promise<"OK" | "AUTRE_SIREN"> {
  const [existing] = await tx.select({ id: einvoiceConnections.id, siren: einvoiceConnections.siren }).from(einvoiceConnections).for("update");
  let id: string;
  if (existing) {
    if (existing.siren !== input.siren) return "AUTRE_SIREN";
    await tx
      .update(einvoiceConnections)
      .set({ env: input.env, platformCompanyId: input.platformCompanyId, tokenCiphertext: Buffer.from(input.sealedToken), state: input.state, connectedBy: USER, connectedAt: input.now, disconnectedAt: null, updatedAt: input.now })
      .where(eq(einvoiceConnections.id, existing.id));
    id = existing.id;
  } else {
    const [row] = await tx
      .insert(einvoiceConnections)
      .values({
        organizationId: ORG,
        siren: input.siren,
        env: input.env,
        platformCompanyId: input.platformCompanyId,
        tokenCiphertext: Buffer.from(input.sealedToken),
        state: input.state,
        activatedAt: input.now,
        connectedBy: USER,
        connectedAt: input.now,
        updatedAt: input.now,
      })
      .returning({ id: einvoiceConnections.id });
    id = row!.id;
  }
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "EINVOICE_CONNECTED", entityType: "EINVOICE_CONNECTION", entityId: id });
  return "OK";
}

/** Nouvel état d'un branchement vivant (jamais vers ou depuis « débranché »). */
export async function setConnectionState(tx: Tx, state: Exclude<ConnectionState, "DEBRANCHE">, now: Date): Promise<void> {
  await tx.update(einvoiceConnections).set({ state, updatedAt: now }).where(sql`${einvoiceConnections.state} <> 'DEBRANCHE'`);
}

/**
 * Accès refusé par la plateforme : « à reconnecter », seulement si le jeton est encore celui avec lequel la lecture a
 * commencé (une vieille lecture ne casse jamais un branchement refait entre-temps).
 */
export async function markUnauthorizedIf(tx: Tx, sealedToken: Uint8Array, now: Date): Promise<void> {
  await tx
    .update(einvoiceConnections)
    .set({ state: "A_RECONNECTER", updatedAt: now })
    .where(and(sql`${einvoiceConnections.state} <> 'DEBRANCHE'`, eq(einvoiceConnections.tokenCiphertext, Buffer.from(sealedToken))));
}

/** Jetons renouvelés : écrits avant tout autre appel (le jeton de renouvellement précédent est déjà invalide). */
export async function saveToken(tx: Tx, sealedToken: Uint8Array, now: Date): Promise<void> {
  await tx.update(einvoiceConnections).set({ tokenCiphertext: Buffer.from(sealedToken), updatedAt: now }).where(sql`${einvoiceConnections.state} <> 'DEBRANCHE'`);
}

/** Débranchement : jeton effacé, curseurs et inscription à l'annuaire gardés, SIREN toujours réservé à l'entreprise. */
export async function disconnectConnection(tx: Tx, now: Date): Promise<"OK" | "AUCUNE"> {
  const r = await tx
    .update(einvoiceConnections)
    .set({ state: "DEBRANCHE", tokenCiphertext: null, disconnectedAt: now, updatedAt: now })
    .where(sql`${einvoiceConnections.state} <> 'DEBRANCHE'`)
    .returning({ id: einvoiceConnections.id });
  if (!r[0]) return "AUCUNE";
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "EINVOICE_DISCONNECTED", entityType: "EINVOICE_CONNECTION", entityId: r[0].id });
  return "OK";
}

/** [Actualiser] : une demande par minute au plus. */
export async function requestSync(tx: Tx, now: Date): Promise<"OK" | "TROP_TOT" | "AUCUNE"> {
  const [c] = await tx.select({ state: einvoiceConnections.state, last: einvoiceConnections.lastSyncRequestedAt }).from(einvoiceConnections).for("update");
  if (!c || !(LIVE_STATES as readonly string[]).includes(c.state)) return "AUCUNE";
  if (c.last && now.getTime() - c.last.getTime() < SYNC_MIN_INTERVAL_MS) return "TROP_TOT";
  await tx.update(einvoiceConnections).set({ lastSyncRequestedAt: now, updatedAt: now });
  return "OK";
}

const systemCtx = (orgId: string): OrgContext => ({ orgId, role: "SYSTEM" });

/** Entreprises à lire (branchées, en vérification ou à inscrire), par la fonction privée : aucune donnée d'entreprise. */
export async function listOrgsToSync(db: Db): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`select o as id from einvoice_private.orgs_to_sync() o`);
  return rows.map((r) => r.id);
}

/** Fin d'une lecture complète chez la plateforme (sert au déblocage d'un envoi incertain). */
export async function markSynced(db: Db, orgId: string, now: Date): Promise<void> {
  await withOrgContext(db, systemCtx(orgId), (tx) => tx.update(einvoiceConnections).set({ lastSyncAt: now, updatedAt: now }));
}

// ---------------------------------------------------------------- Réception

export interface IncomingFile {
  bytes: Uint8Array;
  mediaType: "application/pdf" | "application/xml";
}
export interface IncomingItem {
  platformInvoiceId: number;
  receivedAt: string;
  fields: ReceivedInvoiceFields;
  /** Absents quand la plateforme ne les a pas rendus : la facture est gardée, les fichiers repris plus tard. */
  original?: IncomingFile;
  readable?: IncomingFile;
}

/** Codes qui comptent pour l'état : statuts lus + nos envois confirmés (pas encore relus). */
async function recomputeState(tx: Tx, invoiceId: string, now: Date): Promise<void> {
  const [inv] = await tx
    .select({ state: receivedInvoices.state, receivedAt: receivedInvoices.receivedAt, activatedAt: einvoiceConnections.activatedAt })
    .from(receivedInvoices)
    .leftJoin(einvoiceConnections, sql`true`)
    .where(eq(receivedInvoices.id, invoiceId));
  if (!inv) return;
  const read = await tx.select({ code: einvoiceEvents.statusCode }).from(einvoiceEvents).where(eq(einvoiceEvents.invoiceId, invoiceId));
  const sent = await tx
    .select({ kind: einvoiceStatusRequests.kind })
    .from(einvoiceStatusRequests)
    .where(and(eq(einvoiceStatusRequests.invoiceId, invoiceId), eq(einvoiceStatusRequests.state, "ENVOYEE")));
  const codes = [...read.map((r) => r.code), ...sent.map((s) => statusCodeFor(s.kind))];
  const before = inv.activatedAt !== null && inv.receivedAt < inv.activatedAt;
  const next = stateFromEvents(codes, before);
  if (next !== inv.state) await tx.update(receivedInvoices).set({ state: next, stateChangedAt: now }).where(eq(receivedInvoices.id, invoiceId));
}

/**
 * Écrit une page de factures reçues (idempotent : une facture déjà connue est ignorée) puis avance le curseur, dans la
 * même transaction : une page interrompue ne laisse rien et sera relue entière.
 */
export async function ingestReceived(db: Db, orgId: string, items: IncomingItem[], cursor: number): Promise<{ inserted: number }> {
  return withOrgContext(db, systemCtx(orgId), async (tx) => {
    const [conn] = await tx.select({ activatedAt: einvoiceConnections.activatedAt }).from(einvoiceConnections).for("update");
    if (!conn) throw new Error("ingestReceived : aucun branchement");
    let inserted = 0;
    for (const it of items) {
      const f = it.fields;
      const receivedAt = new Date(it.receivedAt);
      if (Number.isNaN(receivedAt.getTime())) throw new Error("ingestReceived : date de réception illisible");
      const state: ReceivedInvoiceState = receivedAt < conn.activatedAt ? "ANCIENNE" : "A_REGARDER";
      const [row] = await tx
        .insert(receivedInvoices)
        .values({
          organizationId: ORG,
          platformInvoiceId: it.platformInvoiceId,
          receivedAt,
          isCreditNote: f.isCreditNote,
          sellerName: f.sellerName,
          sellerSiren: f.sellerSiren,
          number: f.number,
          issueDate: f.issueDate,
          dueDate: f.dueDate,
          currency: f.currency,
          totalHtCents: f.totalHtCents,
          totalVatCents: f.totalVatCents,
          totalTtcCents: f.totalTtcCents,
          amountsToCheck: f.amountsToCheck,
          state,
          stateChangedAt: receivedAt,
        })
        .onConflictDoNothing()
        .returning({ id: receivedInvoices.id });
      if (!row) continue;
      inserted++;
      if (it.original) await insertFiles(tx, row.id, it.original, it.readable ?? it.original);
      if (f.vat.length) await tx.insert(receivedInvoiceVat).values(f.vat.map((v) => ({ organizationId: ORG, invoiceId: row.id, rateBp: v.rateBp, baseCents: v.baseCents, vatCents: v.vatCents })));
    }
    await tx.update(einvoiceConnections).set({ invoiceCursor: sql`greatest(coalesce(${einvoiceConnections.invoiceCursor}, 0), ${cursor})` });
    return { inserted };
  });
}

async function insertFiles(tx: Tx, invoiceId: string, original: IncomingFile, readable: IncomingFile): Promise<void> {
  const originalHash = sha256(original.bytes);
  const readableHash = sha256(readable.bytes);
  await tx
    .insert(receivedInvoiceFiles)
    .values([
      { organizationId: ORG, invoiceId, kind: "ORIGINAL", content: Buffer.from(original.bytes), mediaType: original.mediaType, sha256: originalHash },
      // PDF lisible identique au fichier d'origine : pas recopié, l'origine sert de lisible.
      { organizationId: ORG, invoiceId, kind: "LISIBLE", content: readableHash === originalHash ? null : Buffer.from(readable.bytes), mediaType: readable.mediaType, sha256: readableHash },
    ])
    .onConflictDoNothing();
}

/** Factures gardées sans leur document (plateforme en panne ou refus) : reprises à chaque lecture, les plus anciennes d'abord. */
export async function listMissingFiles(db: Db, orgId: string, since: Date, limit: number): Promise<{ id: string; platformInvoiceId: number }[]> {
  return withOrgContext(db, systemCtx(orgId), (tx) =>
    tx
      .select({ id: receivedInvoices.id, platformInvoiceId: receivedInvoices.platformInvoiceId })
      .from(receivedInvoices)
      .where(
        and(
          sql`${receivedInvoices.receivedAt} >= ${since.toISOString()}::timestamptz`,
          sql`not exists (select 1 from received_invoice_files f where f.invoice_id = ${receivedInvoices.id} and f.kind = 'ORIGINAL')`,
        ),
      )
      .orderBy(receivedInvoices.platformInvoiceId)
      .limit(limit),
  );
}

export async function storeReceivedFiles(db: Db, orgId: string, invoiceId: string, original: IncomingFile, readable: IncomingFile): Promise<void> {
  await withOrgContext(db, systemCtx(orgId), (tx) => insertFiles(tx, invoiceId, original, readable));
}

export interface IncomingEvent {
  platformEventId: number;
  platformInvoiceId: number;
  code: string;
  at: string;
}

/**
 * Statuts lus : écrits (idempotent), état recalculé pour chaque facture touchée ; un envoi « à vérifier » dont le
 * statut apparaît devient « envoyé ». Les statuts d'une facture inconnue (factures émises, plus tard) sont ignorés.
 */
export async function ingestEvents(db: Db, orgId: string, events: IncomingEvent[], cursor: number): Promise<{ inserted: number }> {
  return withOrgContext(db, systemCtx(orgId), async (tx) => {
    await tx.select({ id: einvoiceConnections.id }).from(einvoiceConnections).for("update");
    const now = new Date();
    const ids = [...new Set(events.map((e) => e.platformInvoiceId))];
    const known = ids.length ? await tx.select({ id: receivedInvoices.id, pid: receivedInvoices.platformInvoiceId }).from(receivedInvoices).where(inArray(receivedInvoices.platformInvoiceId, ids)) : [];
    const byPid = new Map(known.map((k) => [k.pid, k.id]));
    const touched = new Set<string>();
    let inserted = 0;
    for (const e of events) {
      const invoiceId = byPid.get(e.platformInvoiceId);
      if (!invoiceId || !/^[a-z]{2,4}:[a-z0-9_]{1,40}$/.test(e.code)) continue;
      const at = new Date(e.at);
      const [row] = await tx
        .insert(einvoiceEvents)
        .values({ organizationId: ORG, invoiceId, platformEventId: e.platformEventId, statusCode: e.code, occurredAt: Number.isNaN(at.getTime()) ? now : at })
        .onConflictDoNothing()
        .returning({ id: einvoiceEvents.id });
      if (!row) continue;
      inserted++;
      touched.add(invoiceId);
      const [unsure] = await tx
        .select({ id: einvoiceStatusRequests.id, kind: einvoiceStatusRequests.kind })
        .from(einvoiceStatusRequests)
        .where(and(eq(einvoiceStatusRequests.invoiceId, invoiceId), eq(einvoiceStatusRequests.state, "INCERTAINE")));
      if (unsure && statusCodeFor(unsure.kind) === e.code) await settle(tx, unsure.id, { state: "ENVOYEE", eventId: e.platformEventId }, now);
    }
    for (const id of touched) await recomputeState(tx, id, now);
    await tx.update(einvoiceConnections).set({ eventCursor: sql`greatest(coalesce(${einvoiceConnections.eventCursor}, 0), ${cursor})` });
    return { inserted };
  });
}

// ---------------------------------------------------------------- Lecture

export interface ReceivedSummary {
  id: string;
  sellerName: string | null;
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  totalTtcCents: number | null;
  isCreditNote: boolean;
  amountsToCheck: boolean;
  state: ReceivedInvoiceState;
  receivedAt: string;
  request: { id: string; kind: StatusKind; state: "EN_ATTENTE" | "ANNULEE" | "ENVOYEE" | "REFUSEE_PAR_PLATEFORME" | "INCERTAINE" } | null;
}
export interface ReceivedDetail extends ReceivedSummary {
  sellerSiren: string | null;
  currency: string | null;
  totalHtCents: number | null;
  totalVatCents: number | null;
  vat: { rateBp: number; baseCents: number; vatCents: number }[];
  canUnblock: boolean;
}

/** Dernière demande d'envoi de chaque facture (la plus récente). */
const lastRequest = sql`(select json_build_object('id', r.id, 'kind', r.kind, 'state', r.state, 'settledAt', r.settled_at)
  from einvoice_status_requests r where r.invoice_id = ${receivedInvoices.id} order by r.requested_at desc, r.id desc limit 1)`;

type RequestState = NonNullable<ReceivedSummary["request"]>["state"];
type LastRequest = { id: string; kind: StatusKind; state: RequestState; settledAt: string | null } | null;
type Row = typeof receivedInvoices.$inferSelect & { req: LastRequest };
const summary = (r: Row): ReceivedSummary => ({
  id: r.id,
  sellerName: r.sellerName,
  number: r.number,
  issueDate: r.issueDate,
  dueDate: r.dueDate,
  totalTtcCents: r.totalTtcCents,
  isCreditNote: r.isCreditNote,
  amountsToCheck: r.amountsToCheck,
  state: r.state,
  receivedAt: r.receivedAt.toISOString(),
  request: r.req ? { id: r.req.id, kind: r.req.kind, state: r.req.state } : null,
});

export async function listReceived(tx: Tx, limit = 200): Promise<ReceivedSummary[]> {
  const rows = await tx
    .select({ inv: receivedInvoices, req: sql<LastRequest>`${lastRequest}` })
    .from(receivedInvoices)
    .orderBy(desc(receivedInvoices.receivedAt), desc(receivedInvoices.platformInvoiceId))
    .limit(limit);
  return rows.map((r) => summary({ ...r.inv, req: r.req }));
}

/** Un envoi « à vérifier » se débloque seulement après une lecture complète postérieure, qui ne l'a pas montré. */
const unblockable = (req: LastRequest, lastSyncAt: Date | null) => req?.state === "INCERTAINE" && req.settledAt !== null && lastSyncAt !== null && lastSyncAt > new Date(req.settledAt);

export async function getReceived(tx: Tx, id: string): Promise<ReceivedDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [r] = await tx.select({ inv: receivedInvoices, req: sql<LastRequest>`${lastRequest}` }).from(receivedInvoices).where(eq(receivedInvoices.id, id));
  if (!r) return null;
  const vat = await tx
    .select({ rateBp: receivedInvoiceVat.rateBp, baseCents: receivedInvoiceVat.baseCents, vatCents: receivedInvoiceVat.vatCents })
    .from(receivedInvoiceVat)
    .where(eq(receivedInvoiceVat.invoiceId, id))
    .orderBy(desc(receivedInvoiceVat.rateBp));
  const [conn] = await tx.select({ lastSyncAt: einvoiceConnections.lastSyncAt }).from(einvoiceConnections);
  return {
    ...summary({ ...r.inv, req: r.req }),
    sellerSiren: r.inv.sellerSiren,
    currency: r.inv.currency,
    totalHtCents: r.inv.totalHtCents,
    totalVatCents: r.inv.totalVatCents,
    vat,
    canUnblock: unblockable(r.req, conn?.lastSyncAt ?? null),
  };
}

/** Fichier gardé ; le lisible non recopié (identique à l'origine) rend le fichier d'origine. */
export async function getReceivedFile(tx: Tx, id: string, kind: "ORIGINAL" | "LISIBLE"): Promise<IncomingFile | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const files = await tx.select().from(receivedInvoiceFiles).where(eq(receivedInvoiceFiles.invoiceId, id));
  const wanted = files.find((f) => f.kind === kind);
  const src = wanted?.content ? wanted : files.find((f) => f.kind === "ORIGINAL");
  if (!wanted || !src?.content) return null;
  return { bytes: new Uint8Array(src.content), mediaType: src.mediaType as IncomingFile["mediaType"] };
}

export async function countToReview(tx: Tx): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(receivedInvoices).where(eq(receivedInvoices.state, "A_REGARDER"));
  return r?.n ?? 0;
}

// ---------------------------------------------------------------- Statuts envoyés

export interface StatusInput {
  kind: StatusKind;
  reasonCode?: string;
  note?: string | null;
  paidOn?: string;
}

/** Nouvelle demande : envoi dans 5 secondes (bandeau [Annuler]). L'état de la facture ne bouge qu'à l'envoi. */
export async function requestStatus(
  tx: Tx,
  invoiceId: string,
  input: StatusInput,
  now: Date,
): Promise<{ ok: true; requestId: string; executeAt: Date } | { ok: false; reason: "INTROUVABLE" | "EN_COURS" | "NON_PERMIS" }> {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) return { ok: false, reason: "INTROUVABLE" };
  const [inv] = await tx.select({ state: receivedInvoices.state }).from(receivedInvoices).where(eq(receivedInvoices.id, invoiceId)).for("update");
  if (!inv) return { ok: false, reason: "INTROUVABLE" };
  const [open] = await tx
    .select({ id: einvoiceStatusRequests.id })
    .from(einvoiceStatusRequests)
    .where(and(eq(einvoiceStatusRequests.invoiceId, invoiceId), inArray(einvoiceStatusRequests.state, ["EN_ATTENTE", "INCERTAINE"])));
  if (open) return { ok: false, reason: "EN_COURS" };
  if (!statusAllowed(inv.state, input.kind)) return { ok: false, reason: "NON_PERMIS" };
  const executeAt = new Date(now.getTime() + STATUS_DELAY_MS);
  const [row] = await tx
    .insert(einvoiceStatusRequests)
    .values({
      organizationId: ORG,
      invoiceId,
      kind: input.kind,
      reasonCode: input.kind === "REFUSEE" ? (input.reasonCode ?? null) : null,
      note: input.kind === "REFUSEE" ? (input.note ?? null) : null,
      paidOn: input.kind === "PAYEE" ? (input.paidOn ?? null) : null,
      state: "EN_ATTENTE",
      requestedBy: USER,
      requestedAt: now,
      executeAt,
    })
    .returning({ id: einvoiceStatusRequests.id });
  return { ok: true, requestId: row!.id, executeAt };
}

/** [Annuler] : seulement avant l'heure d'envoi. */
export async function cancelStatusRequest(tx: Tx, requestId: string, now: Date): Promise<"OK" | "TROP_TARD" | "INTROUVABLE"> {
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return "INTROUVABLE";
  const [r] = await tx.select({ state: einvoiceStatusRequests.state, executeAt: einvoiceStatusRequests.executeAt }).from(einvoiceStatusRequests).where(eq(einvoiceStatusRequests.id, requestId)).for("update");
  if (!r) return "INTROUVABLE";
  if (r.state !== "EN_ATTENTE" || now >= r.executeAt) return "TROP_TARD";
  await tx.update(einvoiceStatusRequests).set({ state: "ANNULEE", settledAt: now }).where(eq(einvoiceStatusRequests.id, requestId));
  return "OK";
}

export interface DueStatusRequest {
  id: string;
  invoiceId: string;
  platformInvoiceId: number;
  kind: StatusKind;
  reasonCode: string | null;
  note: string | null;
  paidOn: string | null;
  state: "EN_ATTENTE" | "ANNULEE" | "ENVOYEE" | "REFUSEE_PAR_PLATEFORME" | "INCERTAINE";
  executeAt: Date;
}

/** Demande relue par la tâche d'envoi, verrouillée jusqu'à la fin de la transaction. */
export async function loadStatusRequest(tx: Tx, requestId: string): Promise<DueStatusRequest | null> {
  const [r] = await tx
    .select({ req: einvoiceStatusRequests, pid: receivedInvoices.platformInvoiceId })
    .from(einvoiceStatusRequests)
    .innerJoin(receivedInvoices, eq(receivedInvoices.id, einvoiceStatusRequests.invoiceId))
    .where(eq(einvoiceStatusRequests.id, requestId))
    .for("update", { of: einvoiceStatusRequests });
  if (!r) return null;
  const q = r.req;
  return { id: q.id, invoiceId: q.invoiceId, platformInvoiceId: r.pid, kind: q.kind, reasonCode: q.reasonCode, note: q.note, paidOn: q.paidOn, state: q.state, executeAt: q.executeAt };
}

export type StatusOutcome = { state: "ENVOYEE"; eventId: number | null } | { state: "REFUSEE_PAR_PLATEFORME" } | { state: "INCERTAINE" };
const AUDIT_FOR: Record<StatusKind, "RECEIVED_INVOICE_APPROVED" | "RECEIVED_INVOICE_PAID" | "RECEIVED_INVOICE_REFUSED"> = {
  VALIDEE: "RECEIVED_INVOICE_APPROVED",
  PAYEE: "RECEIVED_INVOICE_PAID",
  REFUSEE: "RECEIVED_INVOICE_REFUSED",
};

async function settle(tx: Tx, requestId: string, outcome: StatusOutcome, now: Date): Promise<void> {
  const [r] = await tx
    .update(einvoiceStatusRequests)
    .set({ state: outcome.state, platformEventId: outcome.state === "ENVOYEE" ? outcome.eventId : null, settledAt: now })
    .where(and(eq(einvoiceStatusRequests.id, requestId), inArray(einvoiceStatusRequests.state, outcome.state === "INCERTAINE" ? ["EN_ATTENTE"] : ["EN_ATTENTE", "INCERTAINE"])))
    .returning({ invoiceId: einvoiceStatusRequests.invoiceId, kind: einvoiceStatusRequests.kind, by: einvoiceStatusRequests.requestedBy });
  if (!r || outcome.state !== "ENVOYEE") return;
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: r.by, action: AUDIT_FOR[r.kind], entityType: "RECEIVED_INVOICE", entityId: r.invoiceId });
  await recomputeState(tx, r.invoiceId, now);
}

/**
 * Filet (à chaque lecture) : une demande encore « en attente » bien après son heure a perdu son réveil, ou la tâche
 * s'est arrêtée pendant l'envoi. Elle devient « à vérifier » : jamais renvoyée seule, tranchée par les statuts lus.
 */
export async function markStaleRequestsUncertain(db: Db, orgId: string, before: Date, now: Date): Promise<number> {
  return withOrgContext(db, systemCtx(orgId), async (tx) => {
    const r = await tx
      .update(einvoiceStatusRequests)
      .set({ state: "INCERTAINE", settledAt: now })
      .where(and(eq(einvoiceStatusRequests.state, "EN_ATTENTE"), sql`${einvoiceStatusRequests.executeAt} < ${before.toISOString()}::timestamptz`))
      .returning({ id: einvoiceStatusRequests.id });
    return r.length;
  });
}

/** Demande encore en attente d'une facture (pour [Annuler]). */
export async function pendingRequestOf(tx: Tx, invoiceId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) return null;
  const [r] = await tx
    .select({ id: einvoiceStatusRequests.id })
    .from(einvoiceStatusRequests)
    .where(and(eq(einvoiceStatusRequests.invoiceId, invoiceId), eq(einvoiceStatusRequests.state, "EN_ATTENTE")));
  return r?.id ?? null;
}

/**
 * Avant l'unique essai d'envoi : la demande passe « à vérifier » (personne d'autre ne la touche plus : ni [Annuler],
 * ni une tâche rejouée après un arrêt brutal). Faux si elle n'est plus en attente ou pas encore à l'heure.
 */
export async function claimStatusRequest(tx: Tx, requestId: string, now: Date): Promise<boolean> {
  const r = await tx
    .update(einvoiceStatusRequests)
    .set({ state: "INCERTAINE", settledAt: now })
    .where(and(eq(einvoiceStatusRequests.id, requestId), eq(einvoiceStatusRequests.state, "EN_ATTENTE"), sql`${einvoiceStatusRequests.executeAt} <= ${now.toISOString()}::timestamptz`))
    .returning({ id: einvoiceStatusRequests.id });
  return r.length === 1;
}

/** Résultat de l'unique essai d'envoi (tâche de fond). */
export async function settleStatusRequest(tx: Tx, requestId: string, outcome: StatusOutcome, now: Date): Promise<void> {
  await settle(tx, requestId, outcome, now);
}

/**
 * Déblocage d'un envoi « à vérifier » : seulement si une lecture complète a eu lieu depuis, sans que notre statut
 * apparaisse. La demande devient « pas envoyée » et [Réessayer] redevient possible. Journalisé.
 */
export async function unblockStatusRequest(tx: Tx, invoiceId: string, now: Date): Promise<"OK" | "TROP_TOT" | "INTROUVABLE"> {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) return "INTROUVABLE";
  const [r] = await tx
    .select({ id: einvoiceStatusRequests.id, settledAt: einvoiceStatusRequests.settledAt })
    .from(einvoiceStatusRequests)
    .where(and(eq(einvoiceStatusRequests.invoiceId, invoiceId), eq(einvoiceStatusRequests.state, "INCERTAINE")))
    .for("update");
  if (!r) return "INTROUVABLE";
  const [conn] = await tx.select({ lastSyncAt: einvoiceConnections.lastSyncAt }).from(einvoiceConnections);
  if (!unblockable({ id: r.id, kind: "VALIDEE", state: "INCERTAINE", settledAt: r.settledAt?.toISOString() ?? null }, conn?.lastSyncAt ?? null)) return "TROP_TOT";
  await tx.update(einvoiceStatusRequests).set({ state: "REFUSEE_PAR_PLATEFORME", settledAt: now }).where(eq(einvoiceStatusRequests.id, r.id));
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "EINVOICE_STATUS_UNBLOCKED", entityType: "RECEIVED_INVOICE", entityId: invoiceId });
  return "OK";
}
