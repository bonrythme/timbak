import { createHash } from "node:crypto";
import { beginInsightsAttempt, MAX_INSIGHT_ATTEMPTS, countInsightRejections, finishInsightsAttempt, getAnalytics, latestInsights, withOrgContext, type Db, type OrgContext, type Role, type Tx } from "@timbak/db";
import {
  activityInsightsSchema,
  analyticsDtoSchema,
  analyticsPeriodQuerySchema,
  checkInsightNumbers,
  insightsInput,
  mayRun,
  parsePeriod,
  periodTotals,
  previousMonths,
  sameMonthLastYear,
  within,
  type AnalyticsPeriod,
} from "@timbak/shared";
import { computeBudget } from "../ai/metered.js";
import { runAgent } from "../ai/run-agent.js";
import { ACTIVITY_ANALYSIS } from "../ai/tasks.js";
import type { Llm } from "../providers/llm.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { analyticsCsv, analyticsPdf } from "../pdf/analytics-export.js";
import { todayFor } from "./tax-data.js";

/**
 * Analyse d'activité (T2.6 étape 1, ADR-036) : chiffres calculés par le code, export pour le comptable. Dirigeant
 * seulement : le salarié reçoit 403 (règle 2, aucune donnée). Période = un mois ou un trimestre civil entier.
 */
export const ANALYTICS_ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });

export interface AnalyticsDeps {
  db: Db;
  now: () => Date;
  llm: Llm | null;
}

/** Période de la requête, ou 400 envoyé. */
export function periodOf(request: FastifyRequest, reply: FastifyReply, input: unknown = request.query): AnalyticsPeriod | null {
  const q = analyticsPeriodQuerySchema.safeParse(input);
  const p = q.success ? parsePeriod(q.data.from, q.data.to) : null;
  if (!p) void reply.code(400).send({ error: "PERIODE_INVALIDE" });
  return p;
}

export function analyticsRoutes(app: FastifyInstance, deps: AnalyticsDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);

  app.get("/analytics", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const p = periodOf(request, reply);
    if (!p) return reply;
    const r = await run(authOf(request), async (tx) => getAnalytics(tx, p, await todayFor(tx, deps.now())));
    return analyticsDtoSchema.parse({ figures: r.figures, profile: { territory: r.profile.territory, isMicro: r.profile.isMicro, chargesVat: r.profile.chargesVat, hasAccountant: r.profile.hasAccountant } });
  });

  /** Mois visé par l'analyse : un trimestre se lit sur son dernier mois. */
  const monthOf = (p: AnalyticsPeriod): AnalyticsPeriod => (p.kind === "MOIS" ? p : parsePeriod(`${p.end.slice(0, 7)}-01`, p.end)!);

  /** Chiffres du mois, entrée de l'assistant et empreinte ; null si le mois n'a ni pièce ni mouvement. */
  async function prepare(tx: Tx, p: AnalyticsPeriod) {
    const r = await getAnalytics(tx, p, await todayFor(tx, deps.now()));
    if (!r.facts.docs.some((d) => within(d.issuedOn, p)) && !r.facts.movements.some((m) => within(m.date, p))) return null;
    const input = insightsInput({ figures: r.figures, previous: periodTotals(r.facts, previousMonths(p, 1)[0]!), lastYear: periodTotals(r.facts, sameMonthLastYear(p)), profile: r.profile });
    return { input, key: { periodStart: p.start, periodEnd: p.end, sha256: createHash("sha256").update(input.sha256Input).digest("hex") } };
  }

  app.get("/analytics/insights", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const q = periodOf(request, reply);
    if (!q) return reply;
    const p = monthOf(q);
    return run(authOf(request), async (tx) => {
      const last = await latestInsights(tx, p.start);
      if (!last) return { insights: null, stale: false };
      const now = await prepare(tx, p);
      return { insights: activityInsightsSchema.parse(last.insights).insights, stale: now?.key.sha256 !== last.sha256 };
    });
  });

  app.post("/analytics/insights", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const q = periodOf(request, reply, request.body);
    if (!q) return reply;
    const p = monthOf(q);
    const auth = authOf(request);
    const prep = await run(auth, (tx) => prepare(tx, p));
    if (!prep) return { status: "VIDE" };
    if (!deps.llm) return { status: "INDISPONIBLE" };
    // Transaction courte : verrou, essai réservé, validée avant l'appel (aucune transaction ouverte pendant l'appel).
    const begun = await run(auth, (tx) => beginInsightsAttempt(tx, prep.key, auth.userId, async () => mayRun((await computeBudget(tx, deps.now())).state, false)));
    if (begun.status === "OK") return { status: "OK", insights: activityInsightsSchema.parse(begun.insights).insights };
    if (begun.status !== "GO") return { status: begun.status };
    const finish = (end: Parameters<typeof finishInsightsAttempt>[4]) => run(auth, (tx) => finishInsightsAttempt(tx, prep.key, begun.attemptId, auth.userId, end));
    let r: Awaited<ReturnType<typeof runAgent>>;
    try {
      r = await runAgent(
        { db: deps.db, llm: deps.llm, now: deps.now, log: (event, fields) => request.log.info(fields, event) },
        { orgId: auth.orgId, task: ACTIVITY_ANALYSIS, trusted: `Chiffres du mois (déjà calculés) :\n${JSON.stringify(prep.input.json)}` },
      );
    } catch (e) {
      await finish({ outcome: "ECHEC" });
      throw e;
    }
    const model = deps.llm.model;
    if (r.ok) {
      const value = activityInsightsSchema.parse(r.value);
      if (checkInsightNumbers(value, prep.input) === "OK") {
        await finish({ outcome: "OK", insights: value, model });
        return { status: "OK", insights: value.insights };
      }
    }
    if (!r.ok && (r.reason === "INDISPONIBLE" || r.reason === "BUDGET")) {
      await finish({ outcome: "ECHEC", model });
      return { status: r.reason === "BUDGET" ? "BUDGET" : "INDISPONIBLE" };
    }
    // Réponse hors format ou nombre inventé : refusée, l'essai compte.
    await finish({ outcome: "REJETE", model });
    const rejected = await run(auth, (tx) => countInsightRejections(tx, prep.key));
    request.log.info({ tache: ACTIVITY_ANALYSIS.name, refus: rejected }, "constats refusés");
    return { status: rejected >= MAX_INSIGHT_ATTEMPTS ? "PAS_DE_CONSTAT" : "INDISPONIBLE" };
  });

  for (const format of ["pdf", "csv"] as const) {
    app.get(`/analytics/export.${format}`, { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
      const p = periodOf(request, reply);
      if (!p) return reply;
      const r = await run(authOf(request), async (tx) => getAnalytics(tx, p, await todayFor(tx, deps.now())));
      const e = {
        company: { legalName: r.profile.companyName, siret: r.profile.siret },
        figures: r.figures,
        docs: r.facts.docs.filter((d) => within(d.issuedOn, p)),
        chargesVat: r.profile.chargesVat,
      };
      const key = p.kind === "MOIS" ? p.start.slice(0, 7) : `${p.start.slice(0, 4)}-T${(Number(p.start.slice(5, 7)) + 2) / 3}`;
      const body = format === "pdf" ? Buffer.from(await analyticsPdf(e, deps.now())) : analyticsCsv(e);
      return reply
        .header("content-type", format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="analyse-activite-${key}.${format}"`)
        .header("cache-control", "no-store")
        .send(body);
    });
  }
}
