import {
  conservationForScreen,
  createPendingAction,
  getWorkTime,
  hiddenSubjects,
  hideSubjects,
  listCalendarSources,
  lockMissionForNotice,
  missionsToday,
  newRequestIds,
  orgTerritory,
  orgTradePack,
  pendingForHome,
  radarFacts,
  recordHeartbeatDay,
  senderIdentity,
  todaysDelayNotice,
  withOrgContext,
  type Db,
  type OrgContext,
  type Role,
} from "@timbak/db";
import {
  addDays,
  dayBounds,
  delayNoticeEmail,
  delayNoticeSource,
  emailPayloadSchema,
  heartbeatMoment,
  homeHideSchema,
  radarCandidates,
  staleAgenda,
  TERRITORY_TIMEZONE,
  UNHIDEABLE_FAMILIES,
  type ConservationNoticeDto,
  type DelayNoticeDto,
  type HomeDto,
} from "@timbak/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";

/*
 * Accueil (T4.2, ADR-046) : briefing de 07 h 30 et radar de 16 h 30 calculés à l'ouverture, à l'heure locale du
 * territoire ; masquage jusqu'à demain ; [Prévenir le client] au clic. Dirigeant seul. Aucun appel à l'assistant.
 */
const ADMIN: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() }).strict();

export interface HomeDeps {
  db: Db;
  now: () => Date;
}

export function homeRoutes(app: FastifyInstance, deps: HomeDeps): void {
  app.get("/home", { config: ADMIN }, async (request): Promise<HomeDto> => {
    const a = authOf(request);
    const now = deps.now();
    // 1) Courte transaction : jour local, puis briefing / radar du jour enregistrés une seule fois (clé primaire).
    const day = await withOrgContext(deps.db, ctxOf(a), async (tx) => {
      const territory = await orgTerritory(tx);
      const work = await getWorkTime(tx);
      const moment = heartbeatMoment(now, territory, work.workDays);
      if (moment.briefing) await recordHeartbeatDay(tx, "BRIEFING", moment.today);
      if (moment.radar) await recordHeartbeatDay(tx, "RADAR", moment.today);
      return { territory, moment };
    });
    const { territory, moment } = day;
    // 2) Lecture des faits.
    return withOrgContext(
      deps.db,
      ctxOf(a),
      async (tx) => {
        const pack = await orgTradePack(tx);
        const facts = await radarFacts(tx, now, moment.today);
        const sources = await listCalendarSources(tx);
        return {
          today: moment.today,
          timeZone: TERRITORY_TIMEZONE[territory],
          workingDay: moment.workingDay,
          briefing: moment.briefing,
          radar: moment.radar,
          nextBoundary: moment.nextBoundary?.toISOString() ?? null,
          serverNow: now.toISOString(),
          missionsToday: await missionsToday(tx, moment.today),
          pendingActions: await pendingForHome(tx),
          newRequestIds: await newRequestIds(tx),
          radarCandidates: radarCandidates(facts, { now, today: moment.today, radar: moment.radar, pack, territory }),
          agendaStale: staleAgenda(sources, now),
          hidden: await hiddenSubjects(tx, a.userId, moment.today),
          conservation: await conservationForScreen(tx, moment.today, territory),
        };
      },
      { readOnly: true },
    );
  });

  /** Ce qui sera effacé (T4.3 1b, ADR-048) : avis ouverts, éléments et date. */
  app.get("/conservation", { config: ADMIN }, async (request): Promise<ConservationNoticeDto[]> =>
    withOrgContext(
      deps.db,
      ctxOf(authOf(request)),
      async (tx) => {
        const territory = await orgTerritory(tx);
        return conservationForScreen(tx, heartbeatMoment(deps.now(), territory, []).today, territory);
      },
      { readOnly: true },
    ),
  );

  /** Masquer une carte jusqu'à demain : ses sujets, pour ce dirigeant seulement. */
  app.post("/home/hide", { config: ADMIN }, async (request, reply) => {
    const body = homeHideSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    if (UNHIDEABLE_FAMILIES.includes(body.data.family)) return reply.code(400).send({ error: "NON_MASQUABLE" });
    const a = authOf(request);
    const now = deps.now();
    await withOrgContext(deps.db, ctxOf(a), async (tx) => {
      const territory = await orgTerritory(tx);
      const today = heartbeatMoment(now, territory, []).today;
      await hideSubjects(tx, a.userId, body.data.family, body.data.subjects, addDays(today, 1), today);
    });
    return reply.code(204).send();
  });

  /**
   * [Prévenir le client] (R5) : prépare au clic un email de report à valider (niveau 2). Un seul par mission et par
   * jour local : un message déjà préparé, validé ou parti aujourd'hui est rendu tel quel avec son statut.
   */
  app.post("/missions/:id/delay-notice", { config: ADMIN }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const a = authOf(request);
    const now = deps.now();
    type Out = { code: 400 | 404 | 409; error: string } | { code: 200 | 201; dto: DelayNoticeDto };
    const r = await withOrgContext(deps.db, ctxOf(a), async (tx): Promise<Out> => {
      const m = await lockMissionForNotice(tx, p.data.id);
      if (!m) return { code: 404, error: "INTROUVABLE" };
      const territory = await orgTerritory(tx);
      const today = heartbeatMoment(now, territory, []).today;
      const source = delayNoticeSource(p.data.id);
      const { start, end } = dayBounds(today, territory);
      const existing = await todaysDelayNotice(tx, source, start, end);
      if (existing) return { code: 200, dto: { actionId: existing.id, payloadSha256: existing.payloadSha256, status: existing.status as DelayNoticeDto["status"] } };
      if (m.status !== "A_FAIRE" && m.status !== "COMMENCEE") return { code: 409, error: "MISSION_CLOSE" };
      // Comme le radar (R5) : seulement le dernier jour prévu (revue Fable n° 6).
      if (m.lastDay !== today) return { code: 409, error: "PAS_AUJOURD_HUI" };
      const to = emailPayloadSchema.shape.to.safeParse((m.clientEmail ?? "").trim());
      if (!to.success) return { code: 400, error: "EMAIL_MANQUANT" };
      const who = await senderIdentity(tx, a.userId);
      const mail = delayNoticeEmail({ clientName: m.clientName, pack: await orgTradePack(tx), day: today, ...who });
      const payload = { to: to.data, ...(m.clientName ? { toName: m.clientName.slice(0, 100) } : {}), subject: mail.subject, text: mail.text };
      const created = await createPendingAction(tx, { orgId: a.orgId, kind: "EMAIL", payload, source });
      return { code: 201, dto: { actionId: created.id, payloadSha256: created.payloadSha256, status: "PENDING_APPROVAL" } };
    });
    if ("error" in r) return reply.code(r.code).send({ error: r.error });
    return reply.code(r.code).send(r.dto);
  });
}
