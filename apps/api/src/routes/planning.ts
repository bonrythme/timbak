import {
  addCalendarSource,
  busyBetween,
  claimRefresh,
  getCalendarSource,
  getPlanningRules,
  getWorkTime,
  listCalendarSources,
  orgTerritory,
  planningMissions,
  putPlanningRules,
  putWorkTime,
  removeCalendarSource,
  withOrgContext,
  type CalendarSourceRow,
  type Db,
  type OrgContext,
  type Role,
} from "@timbak/db";
import { addDays, buildWeek, TERRITORY_TIMEZONE, calendarAddSchema, dayBounds, localDate, NEXT_FREE_DAYS, planningSettingsSchema, planningWeekQuerySchema, staleAgenda, type CalendarSourceView } from "@timbak/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import type { CalendarEnqueue } from "../calendar/bull-calendar.js";
import { normalizeCalendarUrl } from "../calendar/fetch-ics.js";
import type { AgendaConfig } from "../config.js";
import { sealToken } from "../crypto/seal.js";

/*
 * Planning (T4.1, ADR-044), dirigeant seul : semaine, règles, agendas lus. L'adresse d'un agenda est vérifiée
 * (hôte autorisé, https), chiffrée avec l'entreprise en données associées, puis jamais renvoyée ni journalisée : le
 * corps de la requête n'est pas journalisé (sérialiseur du serveur) et les erreurs ne la répètent pas.
 */
export interface PlanningDeps {
  db: Db;
  now: () => Date;
  agenda: AgendaConfig;
  /** Lecture d'un agenda en file (une par agenda) ; la tâche toutes les 15 minutes fait le reste. */
  calendarEnqueue: CalendarEnqueue;
}

const ADMIN: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const idParams = z.object({ id: z.uuid() }).strict();
const REFRESH_GAP_MS = 60_000;
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const DEFAULT_LABEL = { GOOGLE: "Agenda Google", OUTLOOK: "Agenda Outlook" } as const;

export function calendarView(s: CalendarSourceRow): CalendarSourceView {
  return {
    id: s.id,
    kind: s.kind,
    label: s.label,
    createdAt: s.createdAt.toISOString(),
    lastOkAt: s.lastOkAt?.toISOString() ?? null,
    refreshedAt: s.refreshedAt?.toISOString() ?? null,
    lastError: s.lastError,
    truncated: s.truncated,
  };
}

const WEEK_RANGE_DAYS = 731;

export function planningRoutes(app: FastifyInstance, deps: PlanningDeps): void {
  const enqueue = (orgId: string, id: string, log: (e: string) => void) =>
    deps.calendarEnqueue(orgId, id).catch(() => log("agenda_file_injoignable"));

  app.get("/planning/week", { config: ADMIN }, async (request, reply) => {
    const q = planningWeekQuerySchema.safeParse(request.query);
    if (!q.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const now = deps.now();
    return withOrgContext(deps.db, ctxOf(authOf(request)), async (tx) => {
      const territory = await orgTerritory(tx);
      const today = localDate(now, territory);
      const start = q.data.start;
      // Deux ans avant ou après aujourd'hui au plus : la lecture reste bornée.
      if (start < addDays(today, -WEEK_RANGE_DAYS) || start > addDays(today, WEEK_RANGE_DAYS)) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
      // Fenêtre lue : la semaine affichée et les 60 jours du prochain créneau libre (plus un jour de marge).
      const from = [start, today].sort()[0]!;
      const to = [addDays(start, 6), addDays(today, NEXT_FREE_DAYS)].sort().at(-1)!;
      const [rules, work, missions, sources] = [await getPlanningRules(tx), await getWorkTime(tx), await planningMissions(tx, addDays(from, -1), addDays(to, 1)), await listCalendarSources(tx)];
      const agendaBusy = await busyBetween(tx, dayBounds(addDays(from, -1), territory).start, dayBounds(addDays(to, 1), territory).end);
      const week = buildWeek({ start, now, territory, rules, workDays: work.workDays, workHours: work.workHours, missions, agendaBusy });
      return { ...week, agendaStale: staleAgenda(sources, now), timeZone: TERRITORY_TIMEZONE[territory] };
    });
  });

  app.get("/planning/settings", { config: ADMIN }, async (request) =>
    withOrgContext(deps.db, ctxOf(authOf(request)), async (tx) => {
      const work = await getWorkTime(tx);
      return { rules: await getPlanningRules(tx), workDays: work.workDays, workHours: work.workHours };
    }),
  );

  app.put("/planning/settings", { config: ADMIN }, async (request, reply) => {
    const body = planningSettingsSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const a = authOf(request);
    return withOrgContext(deps.db, ctxOf(a), async (tx) => {
      const rules = await putPlanningRules(tx, body.data.rules);
      const work = await putWorkTime(tx, { workDays: body.data.workDays, workHours: body.data.workHours }, { userId: a.userId, now: deps.now() });
      return { rules, workDays: work.workDays, workHours: work.workHours };
    });
  });

  app.get("/planning/calendars", { config: ADMIN }, async (request) => (await withOrgContext(deps.db, ctxOf(authOf(request)), listCalendarSources)).map(calendarView));

  app.post("/planning/calendars", { config: ADMIN }, async (request, reply) => {
    const body = calendarAddSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "ADRESSE_REFUSEE" });
    const checked = normalizeCalendarUrl(body.data.url);
    if ("error" in checked) return reply.code(400).send({ error: "ADRESSE_REFUSEE" });
    const a = authOf(request);
    const urlSealed = sealToken(checked.url.href, deps.agenda.urlKey, a.orgId);
    const added = await withOrgContext(deps.db, ctxOf(a), async (tx) => {
      const r = await addCalendarSource(tx, { kind: checked.kind, label: body.data.label ?? DEFAULT_LABEL[checked.kind], urlSealed });
      return "error" in r ? r : { source: (await getCalendarSource(tx, r.id))! };
    });
    if ("error" in added) return reply.code(409).send({ error: added.error });
    await enqueue(a.orgId, added.source.id, (e) => request.log.warn(e));
    return reply.code(201).send(calendarView(added.source));
  });

  app.post("/planning/calendars/:id/remove", { config: ADMIN }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const ok = await withOrgContext(deps.db, ctxOf(authOf(request)), (tx) => removeCalendarSource(tx, p.data.id));
    return ok ? reply.code(204).send() : reply.code(404).send({ error: "INTROUVABLE" });
  });

  app.post("/planning/calendars/:id/refresh", { config: ADMIN }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const a = authOf(request);
    const r = await withOrgContext(deps.db, ctxOf(a), async (tx) => {
      if (!(await getCalendarSource(tx, p.data.id))) return "INTROUVABLE" as const;
      return (await claimRefresh(tx, p.data.id, deps.now(), REFRESH_GAP_MS)) ? ("OK" as const) : ("TROP_TOT" as const);
    });
    if (r === "INTROUVABLE") return reply.code(404).send({ error: r });
    if (r === "TROP_TOT") return reply.code(429).send({ error: "TROP_TOT" });
    await enqueue(a.orgId, p.data.id, (e) => request.log.warn(e));
    return reply.code(202).send({ ok: true });
  });
}
