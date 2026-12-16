import {
  ensureAgendaFeed,
  feedMissions,
  getPlanningRules,
  orgTerritory,
  orgTradePack,
  renewAgendaFeed,
  resolveAgendaFeed,
  revokeAgendaFeed,
  setAgendaFeedTitles,
  withOrgContext,
  type AgendaFeedRow,
  type Db,
} from "@timbak/db";
import { addDays, localDate, missionLabel } from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { createBoundedRateLimiter } from "../auth/rate-limit.js";
import { FEED_FILE, feedToken, feedTokenHash, feedUrl, writeIcs, type FeedEvent } from "../calendar/feed.js";
import type { AgendaConfig } from "../config.js";

/*
 * Flux publié des missions (T4.1, ADR-044). Routes du dirigeant : adresse à copier, nouveau lien, lien coupé, titres
 * affichés ou non. Route publique `GET /agenda/<jeton>.ics` : jeton vérifié par sa forme puis par son empreinte (une
 * seule fonction SECURITY DEFINER), limite par adresse IP, 404 identique pour tout refus, en-têtes noindex /
 * no-referrer / no-store ; contenu minimal (horaires et titre). Le chemin n'est jamais journalisé (sérialiseur).
 */
export interface AgendaFeedDeps {
  db: Db;
  now: () => Date;
  agenda: AgendaConfig;
}

export const FEED_PAST_DAYS = 30;
export const FEED_FUTURE_DAYS = 120;
const ADMIN = { access: "auth" as const, roles: ["ADMIN" as const] };
const titlesBody = z.object({ showTitles: z.boolean() }).strict();
const MIN = 60_000;

function secure(reply: FastifyReply): FastifyReply {
  return reply
    .header("x-robots-tag", "noindex, nofollow")
    .header("referrer-policy", "no-referrer")
    .header("cache-control", "no-store")
    .header("x-content-type-options", "nosniff");
}

export function agendaFeedRoutes(app: FastifyInstance, deps: AgendaFeedDeps): void {
  const clock = () => deps.now().getTime();
  // Limite par adresse, en mémoire, bornée (ajustement 1 de Nicolas). Google relit le flux à son rythme.
  const limiter = createBoundedRateLimiter({ max: 60, windowMs: 60_000, maxKeys: 20_000, now: clock });
  const hashFor = (orgId: string) => (v: number) => feedTokenHash(feedToken(deps.agenda.feedSecret, orgId, v));
  const view = (orgId: string, f: AgendaFeedRow) => ({
    url: deps.agenda.publicUrl && f.revokedAt === null ? feedUrl(deps.agenda.publicUrl, feedToken(deps.agenda.feedSecret, orgId, f.keyVersion)) : null,
    active: f.revokedAt === null,
    available: deps.agenda.publicUrl !== null,
    showTitles: f.showTitles,
  });
  const admin = <T>(a: AuthContext, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(deps.db, { orgId: a.orgId, userId: a.userId, role: a.role }, fn);

  app.get("/agenda/feed", { config: ADMIN }, async (request, reply) => {
    const a = authOf(request);
    const f = await admin(a, (tx) => ensureAgendaFeed(tx, hashFor(a.orgId)));
    return secure(reply).send(view(a.orgId, f));
  });
  app.post("/agenda/feed/renew", { config: ADMIN }, async (request, reply) => {
    const a = authOf(request);
    const f = await admin(a, (tx) => renewAgendaFeed(tx, hashFor(a.orgId)));
    return secure(reply).send(view(a.orgId, f));
  });
  app.post("/agenda/feed/revoke", { config: ADMIN }, async (request, reply) => {
    const a = authOf(request);
    const f = await admin(a, (tx) => revokeAgendaFeed(tx, hashFor(a.orgId), deps.now()));
    return secure(reply).send(view(a.orgId, f));
  });
  app.put("/agenda/feed", { config: ADMIN }, async (request, reply) => {
    const body = titlesBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const a = authOf(request);
    const f = await admin(a, (tx) => setAgendaFeedTitles(tx, hashFor(a.orgId), body.data.showTitles));
    return secure(reply).send(view(a.orgId, f));
  });

  app.get<{ Params: { file: string } }>("/agenda/:file", { config: { access: "public" } }, async (request, reply) => {
    const notFound = () => secure(reply).code(404).send({ error: "INTROUVABLE" });
    if (!limiter.hit(request.ip)) return secure(reply).code(429).send({ error: "TROP_D_ESSAIS" });
    const m = FEED_FILE.exec(request.params.file);
    if (!m) return notFound();
    const found = await resolveAgendaFeed(deps.db, feedTokenHash(m[1]!));
    if (!found) return notFound();
    const now = deps.now();
    const events = await withOrgContext(deps.db, { orgId: found.orgId, role: "SYSTEM" }, async (tx) => {
      const territory = await orgTerritory(tx);
      const rules = await getPlanningRules(tx);
      const label = missionLabel(await orgTradePack(tx)).singular;
      const today = localDate(now, territory);
      const rows = await feedMissions(tx, addDays(today, -FEED_PAST_DAYS), addDays(today, FEED_FUTURE_DAYS));
      return rows.map((r): FeedEvent => {
        const title = found.showTitles ? r.title : `${label} · Timbak`;
        if (r.startsAt) return { uid: `timbak-${r.id}`, title, start: r.startsAt, end: new Date(r.startsAt.getTime() + (r.durationMinutes ?? rules.defaultDurationMinutes) * MIN), allDay: false };
        return { uid: `timbak-${r.id}`, title, start: r.scheduledOn, end: addDays(r.endsOn ?? r.scheduledOn, 1), allDay: true };
      });
    });
    return secure(reply).header("content-type", "text/calendar; charset=utf-8").header("content-disposition", 'inline; filename="timbak.ics"').send(writeIcs(events, now));
  });
}
