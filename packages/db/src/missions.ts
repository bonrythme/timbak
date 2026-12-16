import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  applyTransition,
  delayNoticeSource,
  OPEN_MISSION_STATUSES,
  TransitionError,
  type AdminMissionDTO,
  type AdminReportDTO,
  type ClientForMission,
  type FieldMissionDTO,
  type FieldReportKind,
  type MissionInput,
  type MissionStatus,
  type QuoteForMission,
  type Territory,
  localMinutes,
  MAX_MISSION_SPAN_DAYS,
  zonedToUtc,
} from "@timbak/shared";
import { withdrawDelayNotices } from "./heartbeat.js";
import { orgTerritory } from "./quotes.js";
import type { MediaStore } from "./media-store.js";
import type { Tx } from "./org-context.js";
import { catalogItems } from "./schema/catalog.js";
import { fieldReportTranscripts, missionSuggestions } from "./schema/field-ai.js";
import { fieldReports, missionAssignees, missions } from "./schema/missions.js";
import { clients, quoteLines, quotes } from "./schema/quotes.js";
import { users } from "./schema/users.js";

/*
 * Missions et remontées terrain (T3.1, ADR-038). Toutes les lectures passent sous la RLS : le dirigeant voit son
 * entreprise, le salarié ses missions assignées et ses propres envois. Aucune liste ne lit les octets.
 */
const orgId = sql<string>`nullif(current_setting('app.org_id', true), '')::uuid`;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export type MissionError = "INTROUVABLE" | "FERMEE" | "TRANSITION_INTERDITE" | "SALARIE_INVALIDE" | "LIEN_INVALIDE";

function isOpen(s: MissionStatus): boolean {
  return OPEN_MISSION_STATUSES.includes(s);
}

async function adminRows(tx: Tx, where: ReturnType<typeof sql>): Promise<AdminMissionDTO[]> {
  const rows = await tx
    .select({
      m: missions,
      clientName: clients.name,
      quoteNumber: quotes.number,
      reportCount: sql<number>`(select count(*)::int from field_reports r where r.mission_id = ${missions.id})`,
      toReview: sql<boolean>`exists (select 1 from mission_suggestions s where s.mission_id = ${missions.id} and s.state = 'PROPOSEE')`,
    })
    .from(missions)
    .leftJoin(clients, eq(clients.id, missions.clientId))
    .leftJoin(quotes, eq(quotes.id, missions.quoteId))
    .where(where)
    .orderBy(sql`${missions.scheduledOn} asc nulls last`, desc(missions.createdAt));
  if (rows.length === 0) return [];
  const territory = await orgTerritory(tx);
  const ids = rows.map((r) => r.m.id);
  const people = await tx
    .select({ missionId: missionAssignees.missionId, id: users.id, name: users.displayName })
    .from(missionAssignees)
    .innerJoin(users, eq(users.id, missionAssignees.userId))
    .where(inArray(missionAssignees.missionId, ids))
    .orderBy(asc(users.displayName));
  return rows.map(({ m, clientName, quoteNumber, reportCount, toReview }) => ({
    id: m.id,
    title: m.title,
    status: m.status,
    clientId: m.clientId,
    clientName: clientName ?? null,
    quoteId: m.quoteId,
    quoteNumber: quoteNumber ?? null,
    place: m.place,
    contactName: m.contactName,
    contactPhone: m.contactPhone,
    scheduledOn: m.scheduledOn,
    startsAt: iso(m.startsAt),
    startTime: m.startsAt ? hhmm(localMinutes(m.startsAt, territory)) : null,
    durationMinutes: m.durationMinutes,
    endsOn: m.endsOn,
    steps: m.steps,
    instructions: m.instructions,
    startedAt: iso(m.startedAt),
    closedAt: iso(m.closedAt),
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    assignees: people.filter((p) => p.missionId === m.id).map((p) => ({ id: p.id, name: p.name })),
    reportCount,
    toReview,
  }));
}

export async function listMissions(tx: Tx, state: "OPEN" | "CLOSED"): Promise<AdminMissionDTO[]> {
  const open = sql`${missions.status} in ('A_FAIRE', 'COMMENCEE')`;
  return adminRows(tx, state === "OPEN" ? open : sql`not (${open})`);
}

/** Missions d'un client, ouvertes et closes (fiche client, ADR-043). */
export async function listMissionsForClient(tx: Tx, clientId: string): Promise<AdminMissionDTO[]> {
  return adminRows(tx, sql`${missions.clientId} = ${clientId}`);
}

export async function getMission(tx: Tx, id: string): Promise<AdminMissionDTO | null> {
  return (await adminRows(tx, sql`${missions.id} = ${id}`))[0] ?? null;
}

/**
 * Les liens vers un client ou un devis doivent viser une fiche visible de l'entreprise ; un devis nouvellement relié
 * doit être accepté (conception § 5). Un devis déjà relié reste permis s'il a changé d'état depuis.
 */
async function linksOk(tx: Tx, input: MissionInput, currentQuoteId: string | null = null): Promise<boolean> {
  if (input.clientId) {
    const c = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, input.clientId)).limit(1);
    if (c.length === 0) return false;
  }
  if (input.quoteId) {
    const q = await tx.select({ status: quotes.status }).from(quotes).where(eq(quotes.id, input.quoteId)).limit(1);
    if (q.length === 0) return false;
    if (input.quoteId !== currentQuoteId && q[0]!.status !== "ACCEPTE") return false;
  }
  return true;
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const minutesOfDay = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Heure, durée et dernier jour (T4.1) : l'instant est calculé ici, à l'heure locale du territoire. Lors d'une
 * modification, une heure absente (`undefined`) garde l'heure déjà posée (déplacée à la nouvelle date) et sa durée,
 * sauf si un dernier jour est envoyé ; `null` la retire. Le dernier jour absent est gardé s'il reste valable.
 */
function timing(input: MissionInput, territory: Territory, current: typeof missions.$inferSelect | null) {
  const date = input.scheduledOn ?? null;
  let startTime = input.startTime;
  let duration = input.durationMinutes;
  // Un dernier jour envoyé sans heure fait d'une mission à l'heure une mission sur plusieurs jours : l'heure part.
  if (startTime === undefined && current?.startsAt && !input.endsOn) {
    startTime = hhmm(localMinutes(current.startsAt, territory));
    if (duration === undefined) duration = current.durationMinutes;
  }
  if (!date || !startTime) {
    let endsOn = input.endsOn === undefined ? (current?.endsOn ?? null) : input.endsOn;
    if (!date || (endsOn && (endsOn < date || (Date.parse(endsOn) - Date.parse(date)) / 86_400_000 > MAX_MISSION_SPAN_DAYS))) endsOn = null;
    return { startsAt: null, durationMinutes: null, endsOn };
  }
  return { startsAt: zonedToUtc(date, minutesOfDay(startTime), territory), durationMinutes: duration ?? null, endsOn: null };
}

const fields = (input: MissionInput) => ({
  title: input.title,
  clientId: input.clientId ?? null,
  quoteId: input.quoteId ?? null,
  place: input.place ?? null,
  contactName: input.contactName ?? null,
  contactPhone: input.contactPhone ?? null,
  scheduledOn: input.scheduledOn ?? null,
  steps: input.steps,
  instructions: input.instructions ?? null,
});

export async function createMission(tx: Tx, input: MissionInput, by: string): Promise<{ id: string } | { error: MissionError }> {
  if (!(await linksOk(tx, input))) return { error: "LIEN_INVALIDE" };
  // Salariés vérifiés avant toute écriture : une erreur ne laisse jamais de mission à moitié créée.
  if (input.assignees && !(await fieldUsersOk(tx, input.assignees))) return { error: "SALARIE_INVALIDE" };
  const [row] = await tx
    .insert(missions)
    .values({ ...fields(input), ...timing(input, await orgTerritory(tx), null), organizationId: orgId, createdBy: by })
    .returning({ id: missions.id });
  if (!row) throw new Error("createMission : mission non créée");
  if (input.assignees && input.assignees.length > 0) {
    const r = await writeAssignees(tx, row.id, input.assignees, by);
    if (r) return { error: r };
  }
  return { id: row.id };
}

async function lockMission(tx: Tx, id: string) {
  const rows = await tx.select().from(missions).where(eq(missions.id, id)).for("update").limit(1);
  return rows[0] ?? null;
}

export async function updateMission(tx: Tx, id: string, input: MissionInput, by: string): Promise<AdminMissionDTO | { error: MissionError }> {
  const m = await lockMission(tx, id);
  if (!m) return { error: "INTROUVABLE" };
  if (!isOpen(m.status)) return { error: "FERMEE" };
  if (!(await linksOk(tx, input, m.quoteId))) return { error: "LIEN_INVALIDE" };
  if (input.assignees && !(await fieldUsersOk(tx, input.assignees))) return { error: "SALARIE_INVALIDE" };
  const lastDay = async () => [...(await tx.execute<{ d: string | null }>(sql`SELECT coalesce(ends_on, scheduled_on)::text AS d FROM missions WHERE id = ${id}::uuid`))][0]?.d ?? null;
  const before = await lastDay();
  await tx
    .update(missions)
    .set({ ...fields(input), ...timing(input, await orgTerritory(tx), m), updatedAt: sql`now()` })
    .where(eq(missions.id, id));
  // Replanifiée : le message de report encore à valider ne correspond plus (revue Fable n° 8).
  if ((await lastDay()) !== before) await withdrawDelayNotices(tx, delayNoticeSource(id));
  if (input.assignees) {
    const r = await writeAssignees(tx, id, input.assignees, by);
    if (r) return { error: r };
  }
  return (await getMission(tx, id))!;
}

export async function changeStatus(tx: Tx, id: string, to: MissionStatus, now: Date): Promise<AdminMissionDTO | { error: MissionError }> {
  const m = await lockMission(tx, id);
  if (!m) return { error: "INTROUVABLE" };
  let next;
  try {
    next = applyTransition({ status: m.status, startedAt: m.startedAt, closedAt: m.closedAt }, to, now);
  } catch (e) {
    if (e instanceof TransitionError) return { error: "TRANSITION_INTERDITE" };
    throw e;
  }
  await tx.update(missions).set({ ...next, updatedAt: sql`now()` }).where(eq(missions.id, id));
  // Mission close : le message de report du jour encore à valider n'a plus lieu d'être (T4.2, R5).
  if (next.status === "TERMINEE" || next.status === "ANNULEE") await withdrawDelayNotices(tx, delayNoticeSource(id));
  return (await getMission(tx, id))!;
}

/** Remplace la liste des salariés assignés. Seuls des salariés (FIELD) actifs de l'entreprise sont acceptés. */
async function fieldUsersOk(tx: Tx, userIds: readonly string[]): Promise<boolean> {
  const wanted = [...new Set(userIds)];
  if (wanted.length === 0) return true;
  const ok = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, wanted), eq(users.role, "FIELD"), eq(users.status, "ACTIVE")));
  return ok.length === wanted.length;
}

async function writeAssignees(tx: Tx, missionId: string, userIds: readonly string[], by: string): Promise<MissionError | null> {
  const wanted = [...new Set(userIds)];
  if (!(await fieldUsersOk(tx, wanted))) return "SALARIE_INVALIDE";
  const current = (await tx.select({ userId: missionAssignees.userId }).from(missionAssignees).where(eq(missionAssignees.missionId, missionId))).map((r) => r.userId);
  const gone = current.filter((u) => !wanted.includes(u));
  const added = wanted.filter((u) => !current.includes(u));
  if (gone.length > 0) await tx.delete(missionAssignees).where(and(eq(missionAssignees.missionId, missionId), inArray(missionAssignees.userId, gone)));
  if (added.length > 0) await tx.insert(missionAssignees).values(added.map((userId) => ({ organizationId: orgId, missionId, userId, assignedBy: by })));
  return null;
}

export async function setAssignees(tx: Tx, missionId: string, userIds: readonly string[], by: string): Promise<{ ok: true } | { error: MissionError }> {
  const m = await lockMission(tx, missionId);
  if (!m) return { error: "INTROUVABLE" };
  if (!isOpen(m.status)) return { error: "FERMEE" };
  const r = await writeAssignees(tx, missionId, userIds, by);
  return r ? { error: r } : { ok: true };
}

/* ---------- Salarié ---------- */

const reportCols = {
  id: fieldReports.id,
  missionId: fieldReports.missionId,
  kind: fieldReports.kind,
  capturedAt: fieldReports.capturedAt,
  durationMs: fieldReports.durationMs,
  receivedAt: fieldReports.receivedAt,
  purgedAt: fieldReports.purgedAt,
};
type ReportRow = { id: string; kind: FieldReportKind; capturedAt: Date; durationMs: number | null; receivedAt: Date; purgedAt: Date | null };
const toReport = (r: ReportRow) => ({
  id: r.id,
  kind: r.kind,
  capturedAt: r.capturedAt.toISOString(),
  durationMs: r.durationMs,
  receivedAt: r.receivedAt.toISOString(),
  purged: r.purgedAt !== null,
});

async function fieldRows(tx: Tx, userId: string, label: string, where: ReturnType<typeof sql>): Promise<FieldMissionDTO[]> {
  // Assignation vérifiée ici en plus de la RLS : `userId` est celui de la session.
  const rows = await tx
    .select({
      id: missions.id,
      title: missions.title,
      status: missions.status,
      scheduledOn: missions.scheduledOn,
      place: missions.place,
      contactName: missions.contactName,
      contactPhone: missions.contactPhone,
      steps: missions.steps,
      instructions: missions.instructions,
      startsAt: missions.startsAt,
      durationMinutes: missions.durationMinutes,
      endsOn: missions.endsOn,
    })
    .from(missions)
    .innerJoin(missionAssignees, and(eq(missionAssignees.missionId, missions.id), eq(missionAssignees.userId, userId)))
    .where(where);
  if (rows.length === 0) return [];
  const reports = await tx
    .select(reportCols)
    .from(fieldReports)
    .where(and(inArray(fieldReports.missionId, rows.map((r) => r.id)), eq(fieldReports.authorId, userId)))
    .orderBy(desc(fieldReports.capturedAt));
  // Reconstruit clé par clé : rien d'autre ne peut sortir vers le salarié.
  return rows.map((m) => ({
    id: m.id,
    label,
    title: m.title,
    status: m.status,
    scheduledOn: m.scheduledOn,
    place: m.place,
    contactName: m.contactName,
    contactPhone: m.contactPhone,
    steps: m.steps,
    instructions: m.instructions,
    myReports: reports.filter((r) => r.missionId === m.id).map(toReport),
    startsAt: iso(m.startsAt),
    durationMinutes: m.durationMinutes,
    endsOn: m.endsOn,
  }));
}

/** Missions ouvertes assignées au salarié (l'ordre se fait sur le téléphone, avec sa date). */
export async function listFieldMissions(tx: Tx, userId: string, label: string): Promise<FieldMissionDTO[]> {
  return fieldRows(tx, userId, label, sql`${missions.status} in ('A_FAIRE', 'COMMENCEE')`);
}

/** Une mission ouverte assignée au salarié ; close, elle n'est plus lisible (la base le garantit aussi). */
export async function getFieldMission(tx: Tx, id: string, userId: string, label: string): Promise<FieldMissionDTO | null> {
  return (await fieldRows(tx, userId, label, sql`${missions.id} = ${id} and ${missions.status} in ('A_FAIRE', 'COMMENCEE')`))[0] ?? null;
}

/* ---------- Remontées ---------- */

export interface NewReport {
  id: string;
  missionId: string;
  authorId: string;
  kind: FieldReportKind;
  mime: string;
  byteSize: number;
  durationMs: number | null;
  sha256: Buffer;
  capturedAt: Date;
}
export type InsertReportResult =
  | { status: "CREE" | "DEJA_RECU"; report: ReturnType<typeof toReport> }
  | { status: "CONFLIT" | "FERMEE" | "INTROUVABLE" };

async function sameReport(tx: Tx, r: NewReport): Promise<InsertReportResult | null> {
  const prev = await tx.select({ ...reportCols, authorId: fieldReports.authorId, sha256: fieldReports.sha256 }).from(fieldReports).where(eq(fieldReports.id, r.id)).limit(1);
  const p = prev[0];
  if (!p) return null;
  if (p.missionId === r.missionId && p.authorId === r.authorId && Buffer.compare(p.sha256, r.sha256) === 0) return { status: "DEJA_RECU", report: toReport(p) };
  return { status: "CONFLIT" };
}

async function missionState(tx: Tx, r: NewReport): Promise<"OUVERTE" | "FERMEE" | "INTROUVABLE"> {
  const m = await tx.select({ status: missions.status }).from(missions).where(eq(missions.id, r.missionId)).limit(1);
  if (!m[0]) return "INTROUVABLE";
  return isOpen(m[0].status) ? "OUVERTE" : "FERMEE";
}

/**
 * Enregistre une remontée et ses octets. Idempotent sur l'id créé par le téléphone : même id, même mission, même
 * auteur, même empreinte → DEJA_RECU ; même id avec autre chose → CONFLIT. Mission close → FERMEE ; mission
 * invisible (autre entreprise, salarié non assigné) → INTROUVABLE.
 */
export async function insertReport(tx: Tx, r: NewReport, bytes: Buffer, store: MediaStore): Promise<InsertReportResult> {
  const known = await sameReport(tx, r);
  if (known) return known;
  const state = await missionState(tx, r);
  if (state !== "OUVERTE") return { status: state };
  try {
    return await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(fieldReports)
        .values({ ...r, organizationId: orgId })
        .returning(reportCols);
      await store.put(sp, r.id, bytes);
      return { status: "CREE" as const, report: toReport(row!) };
    });
  } catch (e) {
    // Course : même id reçu entre-temps (ou par un collègue), ou mission close juste avant l'insertion.
    const again = await sameReport(tx, r);
    if (again) return again;
    if (isUniqueViolation(e)) return { status: "CONFLIT" };
    const s = await missionState(tx, r);
    if (s !== "OUVERTE") return { status: s };
    throw e;
  }
}

function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === "23505";
}

/**
 * Fil des remontées d'une mission, pour le dirigeant (avec l'auteur ; jamais les octets). T3.2 étape 2 : avec le
 * vocal mis par écrit et sa proposition (tables lisibles par le dirigeant seulement, RLS).
 */
export async function listReports(tx: Tx, missionId: string): Promise<AdminReportDTO[]> {
  const rows = await tx
    .select({
      ...reportCols,
      authorId: fieldReports.authorId,
      authorName: users.displayName,
      tStatus: fieldReportTranscripts.status,
      tText: fieldReportTranscripts.text,
      tManualRetryAt: fieldReportTranscripts.manualRetryAt,
      s: {
        id: missionSuggestions.id,
        intent: missionSuggestions.intent,
        summary: missionSuggestions.summary,
        statusHint: missionSuggestions.statusHint,
        incident: missionSuggestions.incident,
        catalogItemId: missionSuggestions.catalogItemId,
        state: missionSuggestions.state,
      },
      itemLabel: catalogItems.label,
    })
    .from(fieldReports)
    .innerJoin(users, eq(users.id, fieldReports.authorId))
    .leftJoin(fieldReportTranscripts, eq(fieldReportTranscripts.reportId, fieldReports.id))
    .leftJoin(missionSuggestions, eq(missionSuggestions.reportId, fieldReports.id))
    .leftJoin(catalogItems, eq(catalogItems.id, missionSuggestions.catalogItemId))
    .where(eq(fieldReports.missionId, missionId))
    .orderBy(desc(fieldReports.capturedAt));
  return rows.map((r) => ({
    ...toReport(r),
    authorId: r.authorId,
    authorName: r.authorName,
    transcript: r.tStatus
      ? {
          status: r.tStatus === "FAITE" || r.tStatus === "ECHEC" ? r.tStatus : ("EN_ATTENTE" as const),
          text: r.tStatus === "FAITE" ? r.tText : null,
          canRetry: r.tStatus === "ECHEC" && r.tManualRetryAt === null,
        }
      : null,
    suggestion: r.s?.id ? { ...r.s, catalogItemLabel: r.itemLabel ?? null } : null,
  }));
}

export async function reportMeta(tx: Tx, missionId: string, reportId: string): Promise<{ id: string; kind: FieldReportKind; mime: string; purgedAt: string | null } | null> {
  const rows = await tx
    .select({ id: fieldReports.id, kind: fieldReports.kind, mime: fieldReports.mime, purgedAt: fieldReports.purgedAt })
    .from(fieldReports)
    .where(and(eq(fieldReports.id, reportId), eq(fieldReports.missionId, missionId)))
    .limit(1);
  const r = rows[0];
  return r ? { id: r.id, kind: r.kind, mime: r.mime, purgedAt: iso(r.purgedAt) } : null;
}

/**
 * Purge (ADR-013, garde-fou 2 de Nicolas), en tâche de fond (SYSTEM) : efface les octets, garde la ligne et pose
 * `purged_at`, dans la même transaction. Sans effet si déjà purgée.
 */
export async function purgeReportContent(tx: Tx, reportId: string, now: Date, store: MediaStore): Promise<boolean> {
  const rows = await tx.select({ id: fieldReports.id }).from(fieldReports).where(and(eq(fieldReports.id, reportId), isNull(fieldReports.purgedAt))).for("update").limit(1);
  if (rows.length === 0) return false;
  await store.delete(tx, reportId);
  await tx.update(fieldReports).set({ purgedAt: now }).where(eq(fieldReports.id, reportId));
  return true;
}

/** Devis accepté → de quoi préremplir une mission : libellés des lignes seulement, jamais de prix ni de quantité. */
export async function quoteForMission(tx: Tx, quoteId: string): Promise<{ quote: QuoteForMission; client: ClientForMission | null } | null> {
  const q = await tx
    .select({ id: quotes.id, number: quotes.number, site: quotes.site, status: quotes.status, clientId: quotes.clientId })
    .from(quotes)
    .where(eq(quotes.id, quoteId))
    .limit(1);
  const quote = q[0];
  if (!quote || quote.status !== "ACCEPTE" || !quote.number) return null;
  const lines = await tx.select({ label: quoteLines.label }).from(quoteLines).where(eq(quoteLines.quoteId, quoteId)).orderBy(asc(quoteLines.position));
  let client: ClientForMission | null = null;
  if (quote.clientId) {
    const c = await tx
      .select({ id: clients.id, name: clients.name, phone: clients.phone, addressLine1: clients.addressLine1, addressLine2: clients.addressLine2, postalCode: clients.postalCode, city: clients.city })
      .from(clients)
      .where(eq(clients.id, quote.clientId))
      .limit(1);
    client = c[0] ?? null;
  }
  return { quote: { id: quote.id, number: quote.number, site: quote.site, lines: lines.map((l) => ({ label: l.label })) }, client };
}
