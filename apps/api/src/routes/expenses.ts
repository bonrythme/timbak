import { addEntry, classifyExpense, deleteEntry, getAnalytics, getExpenseRegister, linkExpense, unlinkExpense, withOrgContext, type ClassifyError, type Db, type LinkError, type OrgContext, type Tx } from "@timbak/db";
import { classifyInputSchema, entryInputSchema, expenseRegisterDtoSchema, expenseSourceParamSchema, linkInputSchema, within } from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { expensesCsv } from "../pdf/analytics-export.js";
import { ANALYTICS_ADMIN_ONLY, periodOf } from "./analytics.js";
import { todayFor } from "./tax-data.js";

/**
 * « Mes frais » (T2.6 étape 2, ADR-037) : registre, classement en 1 clic, saisie rapide, liens sortie ↔ document,
 * tableur des frais. Dirigeant seulement (le salarié reçoit 403). Aucun appel à l'assistant : propositions du code seul.
 */
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() }).strict();
const lineParams = z.object({ bankLineId: z.uuid() }).strict();

export interface ExpensesDeps {
  db: Db;
  now: () => Date;
}

const CLASSIFY_STATUS: Record<ClassifyError, number> = {
  INTROUVABLE: 404,
  DEJA_POINTEE: 409,
  TVA_REQUISE: 400,
  TVA_INVALIDE: 400,
  TAUX_INCONNU: 400,
  MONTANTS_REQUIS: 400,
  MONTANTS_INTERDITS: 400,
};
const LINK_STATUS: Record<LinkError, number> = { INTROUVABLE: 404, DEJA_POINTEE: 409, DEJA_RELIEE: 409, MONTANTS_DIFFERENTS: 400, AVOIR: 400 };
const bad = (reply: FastifyReply) => reply.code(400).send({ error: "DONNEES_INVALIDES" });

export function expensesRoutes(app: FastifyInstance, deps: ExpensesDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);

  app.get("/expenses", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const p = periodOf(request, reply);
    if (!p) return reply;
    return expenseRegisterDtoSchema.parse(await run(authOf(request), (tx) => getExpenseRegister(tx, p)));
  });

  app.post("/expenses/entries", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const body = entryInputSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    // Saisie et fiche écrites dans la même transaction (ajustement 3 de Nicolas).
    const r = await run(auth, (tx) => addEntry(tx, body.data, auth.userId));
    if ("error" in r) return reply.code(CLASSIFY_STATUS[r.error]).send({ error: r.error });
    return reply.code(201).send({ id: r.id });
  });

  app.delete("/expenses/entries/:id", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const r = await run(authOf(request), (tx) => deleteEntry(tx, p.data.id));
    if ("error" in r) return reply.code(r.error === "INTROUVABLE" ? 404 : 409).send({ error: r.error });
    return reply.code(204).send();
  });

  app.put("/expenses/:source/:id/classification", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const p = expenseSourceParamSchema.safeParse(request.params);
    const body = classifyInputSchema.safeParse(request.body);
    if (!p.success || !body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, (tx) => classifyExpense(tx, p.data.source, p.data.id, body.data, auth.userId));
    if ("error" in r) return reply.code(CLASSIFY_STATUS[r.error]).send({ error: r.error });
    return { ok: true };
  });

  app.post("/expenses/links", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const body = linkInputSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, (tx) => linkExpense(tx, body.data, auth.userId));
    if ("error" in r) return reply.code(LINK_STATUS[r.error]).send({ error: r.error });
    return { ok: true };
  });

  app.delete("/expenses/links/:bankLineId", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const p = lineParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const r = await run(authOf(request), (tx) => unlinkExpense(tx, p.data.bankLineId));
    if ("error" in r) return reply.code(404).send({ error: r.error });
    return reply.code(204).send();
  });

  app.get("/analytics/export-frais.csv", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const p = periodOf(request, reply);
    if (!p) return reply;
    const r = await run(authOf(request), async (tx) => getAnalytics(tx, p, await todayFor(tx, deps.now())));
    const rows = (r.facts.expenses ?? []).filter((x) => within(x.on, p) && x.countedCents !== null && x.category !== "PAS_UN_FRAIS");
    const key = p.kind === "MOIS" ? p.start.slice(0, 7) : `${p.start.slice(0, 4)}-T${(Number(p.start.slice(5, 7)) + 2) / 3}`;
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="mes-frais-${key}.csv"`)
      .header("cache-control", "no-store")
      .send(expensesCsv({ company: { legalName: r.profile.companyName, siret: r.profile.siret }, period: p, rows, chargesVat: r.profile.chargesVat }));
  });
}
