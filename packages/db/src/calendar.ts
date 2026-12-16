import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import type { Db, Tx } from "./org-context.js";
import { missions } from "./schema/missions.js";
import { agendaFeeds, calendarBusy, calendarSources } from "./schema/planning.js";

/*
 * Agendas lus (T4.1, ADR-044). L'adresse chiffrée n'est lue que par la lecture de l'agenda (`sourceForRefresh`) ;
 * aucune autre fonction ne la renvoie. Les heures occupées sont remplacées en entier à chaque lecture réussie.
 */
const orgId = sql<string>`nullif(current_setting('app.org_id', true), '')::uuid`;

export type CalendarSourceKind = "GOOGLE" | "OUTLOOK";
export type CalendarError = "INJOIGNABLE" | "TROP_GROS" | "PAS_UN_AGENDA" | "ADRESSE_REFUSEE" | "TROP_LENT" | "ILLISIBLE" | "CLE";
export const MAX_CALENDAR_SOURCES = 3;

export interface CalendarSourceRow {
  id: string;
  kind: CalendarSourceKind;
  label: string;
  createdAt: Date;
  refreshedAt: Date | null;
  lastOkAt: Date | null;
  lastError: CalendarError | null;
  truncated: boolean;
}

const publicCols = {
  id: calendarSources.id,
  kind: calendarSources.kind,
  label: calendarSources.label,
  createdAt: calendarSources.createdAt,
  refreshedAt: calendarSources.refreshedAt,
  lastOkAt: calendarSources.lastOkAt,
  lastError: calendarSources.lastError,
  truncated: calendarSources.truncated,
};

/** Agendas de l'entreprise, sans leur adresse. */
export async function listCalendarSources(tx: Tx): Promise<CalendarSourceRow[]> {
  const rows = await tx.select(publicCols).from(calendarSources).orderBy(asc(calendarSources.createdAt));
  return rows.map((r) => ({ ...r, kind: r.kind as CalendarSourceKind, lastError: r.lastError as CalendarError | null }));
}

export async function getCalendarSource(tx: Tx, id: string): Promise<CalendarSourceRow | null> {
  const [r] = await tx.select(publicCols).from(calendarSources).where(eq(calendarSources.id, id)).limit(1);
  return r ? { ...r, kind: r.kind as CalendarSourceKind, lastError: r.lastError as CalendarError | null } : null;
}

/** Ajout d'un agenda (adresse déjà chiffrée). 3 au plus (vérifié aussi en base, sous verrou). */
export async function addCalendarSource(tx: Tx, s: { kind: CalendarSourceKind; label: string; urlSealed: Buffer }): Promise<{ id: string } | { error: "TROP_D_AGENDAS" }> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('calendar_sources:' || ${orgId}::text, 0))`);
  const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(calendarSources);
  if ((n?.n ?? 0) >= MAX_CALENDAR_SOURCES) return { error: "TROP_D_AGENDAS" };
  const [row] = await tx.insert(calendarSources).values({ organizationId: orgId, kind: s.kind, label: s.label, urlSealed: s.urlSealed }).returning({ id: calendarSources.id });
  if (!row) throw new Error("addCalendarSource : agenda non ajouté");
  return { id: row.id };
}

/** Retire l'agenda et sa copie des heures occupées. */
export async function removeCalendarSource(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.delete(calendarSources).where(eq(calendarSources.id, id)).returning({ id: calendarSources.id });
  return rows.length > 0;
}

/** Adresse chiffrée d'un agenda, pour sa lecture seulement. */
export async function sourceForRefresh(tx: Tx, id: string): Promise<{ id: string; kind: CalendarSourceKind; urlSealed: Buffer; refreshedAt: Date | null } | null> {
  const [r] = await tx
    .select({ id: calendarSources.id, kind: calendarSources.kind, urlSealed: calendarSources.urlSealed, refreshedAt: calendarSources.refreshedAt })
    .from(calendarSources)
    .where(eq(calendarSources.id, id))
    .limit(1);
  return r ? { ...r, kind: r.kind as CalendarSourceKind } : null;
}

/** Remplacement complet de la copie (une transaction) et lecture réussie notée. */
export async function replaceBusy(tx: Tx, sourceId: string, busy: readonly { start: Date; end: Date; allDay: boolean }[], o: { now: Date; truncated: boolean }): Promise<boolean> {
  const [locked] = await tx.select({ id: calendarSources.id }).from(calendarSources).where(eq(calendarSources.id, sourceId)).for("update").limit(1);
  if (!locked) return false;
  await tx.delete(calendarBusy).where(eq(calendarBusy.sourceId, sourceId));
  for (let i = 0; i < busy.length; i += 500) {
    await tx.insert(calendarBusy).values(busy.slice(i, i + 500).map((b) => ({ organizationId: orgId, sourceId, startsAt: b.start, endsAt: b.end, allDay: b.allDay })));
  }
  await tx.update(calendarSources).set({ refreshedAt: o.now, lastOkAt: o.now, lastError: null, truncated: o.truncated }).where(eq(calendarSources.id, sourceId));
  return true;
}

/** Lecture ratée : l'ancienne copie reste ; l'erreur est notée par un code court. */
export async function markCalendarFailure(tx: Tx, sourceId: string, error: CalendarError, now: Date): Promise<void> {
  await tx.update(calendarSources).set({ refreshedAt: now, lastError: error }).where(eq(calendarSources.id, sourceId));
}

/** Tentative notée avant la lecture ([Actualiser] : 1 par minute et par agenda). Faux si une tentative est trop récente. */
export async function claimRefresh(tx: Tx, sourceId: string, now: Date, minGapMs: number): Promise<boolean> {
  const rows = await tx
    .update(calendarSources)
    .set({ refreshedAt: now })
    .where(and(eq(calendarSources.id, sourceId), sql`(${calendarSources.refreshedAt} IS NULL OR ${calendarSources.refreshedAt} <= ${new Date(now.getTime() - minGapMs).toISOString()}::timestamptz)`))
    .returning({ id: calendarSources.id });
  return rows.length > 0;
}

/** Heures occupées de l'agenda qui recoupent [from, to). */
export async function busyBetween(tx: Tx, from: Date, to: Date): Promise<{ start: Date; end: Date; allDay: boolean }[]> {
  const rows = await tx
    .select({ start: calendarBusy.startsAt, end: calendarBusy.endsAt, allDay: calendarBusy.allDay })
    .from(calendarBusy)
    .where(and(lt(calendarBusy.startsAt, to), gt(calendarBusy.endsAt, from)))
    .orderBy(asc(calendarBusy.startsAt));
  return rows;
}

/** Entreprises ayant au moins un agenda (fonction `calendar_private`, SYSTEM seulement). */
export async function listOrgsWithCalendars(db: Db): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const rows = await tx.execute<{ id: string }>(sql`select o as id from calendar_private.orgs_with_sources() o`);
    return rows.map((r) => r.id);
  });
}

// ---------------------------------------------------------------- Flux publié des missions

export interface AgendaFeedRow {
  keyVersion: number;
  tokenSha256: string;
  showTitles: boolean;
  revokedAt: Date | null;
}

export async function getAgendaFeed(tx: Tx): Promise<AgendaFeedRow | null> {
  const [r] = await tx
    .select({ keyVersion: agendaFeeds.keyVersion, tokenSha256: agendaFeeds.tokenSha256, showTitles: agendaFeeds.showTitles, revokedAt: agendaFeeds.revokedAt })
    .from(agendaFeeds)
    .limit(1);
  return r ?? null;
}

/** Premier lien (version 1) ; rien si un flux existe déjà. `hashFor` calcule l'empreinte du jeton d'une version. */
export async function ensureAgendaFeed(tx: Tx, hashFor: (keyVersion: number) => string): Promise<AgendaFeedRow> {
  await tx.insert(agendaFeeds).values({ organizationId: orgId, keyVersion: 1, tokenSha256: hashFor(1) }).onConflictDoNothing();
  return (await getAgendaFeed(tx))!;
}

/** [Nouveau lien] : version suivante, l'ancien lien ne marche plus ; le lien coupé redevient actif. */
export async function renewAgendaFeed(tx: Tx, hashFor: (keyVersion: number) => string): Promise<AgendaFeedRow> {
  const cur = await ensureAgendaFeed(tx, hashFor);
  const v = cur.keyVersion + 1;
  await tx.update(agendaFeeds).set({ keyVersion: v, tokenSha256: hashFor(v), revokedAt: null }).where(eq(agendaFeeds.organizationId, orgId));
  return (await getAgendaFeed(tx))!;
}

/** [Couper le lien]. */
export async function revokeAgendaFeed(tx: Tx, hashFor: (keyVersion: number) => string, now: Date): Promise<AgendaFeedRow> {
  await ensureAgendaFeed(tx, hashFor);
  await tx.update(agendaFeeds).set({ revokedAt: now }).where(and(eq(agendaFeeds.organizationId, orgId), sql`${agendaFeeds.revokedAt} IS NULL`));
  return (await getAgendaFeed(tx))!;
}

export async function setAgendaFeedTitles(tx: Tx, hashFor: (keyVersion: number) => string, showTitles: boolean): Promise<AgendaFeedRow> {
  await ensureAgendaFeed(tx, hashFor);
  await tx.update(agendaFeeds).set({ showTitles }).where(eq(agendaFeeds.organizationId, orgId));
  return (await getAgendaFeed(tx))!;
}

/**
 * Entreprise d'un jeton (route publique, sans entreprise déclarée) : une seule fonction SECURITY DEFINER minimale,
 * qui cherche l'empreinte dans l'index unique (ajustement 1 de Nicolas). Flux coupé ou inconnu : `null`.
 */
export async function resolveAgendaFeed(db: Db, tokenSha256: string): Promise<{ orgId: string; showTitles: boolean } | null> {
  const rows = await db.execute<{ organization_id: string; show_titles: boolean }>(sql`select organization_id, show_titles from calendar_private.resolve_feed(${tokenSha256})`);
  const r = rows[0];
  return r ? { orgId: r.organization_id, showTitles: r.show_titles } : null;
}

export interface FeedMissionRow {
  id: string;
  title: string;
  status: string;
  scheduledOn: string;
  startsAt: Date | null;
  durationMinutes: number | null;
  endsOn: string | null;
}

/** Missions du flux : non annulées, datées, qui recoupent [from, to] (dates locales). */
export async function feedMissions(tx: Tx, from: string, to: string): Promise<FeedMissionRow[]> {
  const rows = await tx
    .select({
      id: missions.id,
      title: missions.title,
      status: missions.status,
      scheduledOn: missions.scheduledOn,
      startsAt: missions.startsAt,
      durationMinutes: missions.durationMinutes,
      endsOn: missions.endsOn,
    })
    .from(missions)
    .where(and(sql`${missions.status} <> 'ANNULEE'`, sql`${missions.scheduledOn} IS NOT NULL`, sql`${missions.scheduledOn} <= ${to}::date`, sql`coalesce(${missions.endsOn}, ${missions.scheduledOn}) >= ${from}::date`))
    .orderBy(asc(missions.scheduledOn), asc(missions.startsAt))
    .limit(2000);
  return rows.map((r) => ({ ...r, scheduledOn: r.scheduledOn! }));
}
