import { addReceipt, cancelReceipt, getDeclaration, getThresholds, listLedger, organizations, recordDeclaration, withOrgContext, type Db, type OrgContext, type Role, type Tx } from "@timbak/db";
import { declarationDtoSchema, declarationRequestSchema, isoDateSchema, ledgerDtoSchema, receiptInputSchema, thresholdsDtoSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { ledgerCsv, ledgerPdf } from "../pdf/micro-export.js";
import { todayFor } from "./tax-data.js";

/**
 * Mes chiffres (T2.4 étape 1, ADR-030) : livre des recettes, déclaration URSSAF, seuils. Dirigeant d'une
 * micro-entreprise seulement : le salarié reçoit 403 (aucune donnée), une entreprise qui n'est pas micro aussi.
 * « J'ai déclaré » note des chiffres recalculés ici ; rien n'est déclaré ni payé par Timbak (niveau 3).
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });
const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2999).optional() }).strict();
const periodQuery = z.object({ period: isoDateSchema.optional() }).strict();

export interface MicroDeps {
  db: Db;
  now: () => Date;
}

const STATUS: Record<string, number> = {
  PAS_MICRO: 403,
  INTROUVABLE: 404,
  FACTURE_INTROUVABLE: 400,
  FACTURE_ATTENDUE: 400,
  FACTURE_INTERDITE: 400,
  DATE_FUTURE: 400,
  TAUX_REQUIS: 400,
  TAUX_NON_CONFIRME: 400,
  TAUX_INTERDIT: 400,
  PERIODE_INVALIDE: 400,
  ANNEE_FUTURE: 400,
};
const fail = (reply: FastifyReply, error: string) => reply.code(STATUS[error] ?? 409).send({ error });
const bad = (reply: FastifyReply) => reply.code(400).send({ error: "DONNEES_INVALIDES" });

export function microRoutes(app: FastifyInstance, deps: MicroDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  const today = (tx: Tx) => todayFor(tx, deps.now());
  const yearOf = async (tx: Tx, y: number | undefined) => y ?? Number((await today(tx)).slice(0, 4));

  app.get("/micro/receipts", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = yearQuery.safeParse(request.query);
    if (!q.success) return bad(reply);
    const r = await run(authOf(request), async (tx) => listLedger(tx, await yearOf(tx, q.data.year)));
    return "error" in r ? fail(reply, r.error) : ledgerDtoSchema.parse(r);
  });

  app.post("/micro/receipts", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = receiptInputSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, async (tx) => addReceipt(tx, body.data, auth.userId, await today(tx)));
    return "error" in r ? fail(reply, r.error) : reply.code(201).send({ id: r.id });
  });

  app.post("/micro/receipts/:id/cancel", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return fail(reply, "INTROUVABLE");
    const auth = authOf(request);
    const r = await run(auth, (tx) => cancelReceipt(tx, p.data.id, auth.userId));
    return r === "OK" ? reply.code(204).send() : fail(reply, r);
  });

  for (const format of ["pdf", "csv"] as const) {
    app.get(`/micro/receipts/export.${format}`, { config: ADMIN_ONLY }, async (request, reply) => {
      const q = yearQuery.safeParse(request.query);
      if (!q.success) return bad(reply);
      const auth = authOf(request);
      const r = await run(auth, async (tx) => {
        const l = await listLedger(tx, await yearOf(tx, q.data.year));
        if ("error" in l) return l;
        const [o] = await tx.select({ legalName: organizations.legalName, name: organizations.name, siret: organizations.siret }).from(organizations).where(eq(organizations.id, auth.orgId));
        return { ledger: ledgerDtoSchema.parse(l), company: { legalName: o?.legalName ?? o?.name ?? "", siret: o?.siret ?? null } };
      });
      if ("error" in r) return fail(reply, r.error);
      const name = `livre-des-recettes-${r.ledger.year}.${format}`;
      const body = format === "pdf" ? Buffer.from(await ledgerPdf(r.ledger, r.company, deps.now())) : ledgerCsv(r.ledger, r.company);
      return reply
        .header("content-type", format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="${name}"`)
        .header("cache-control", "no-store")
        .send(body);
    });
  }

  app.get("/micro/declaration", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = periodQuery.safeParse(request.query);
    if (!q.success) return bad(reply);
    const r = await run(authOf(request), async (tx) => getDeclaration(tx, q.data.period ?? null, await today(tx)));
    return "error" in r ? fail(reply, r.error) : declarationDtoSchema.parse(r);
  });

  app.post("/micro/declarations", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = declarationRequestSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, async (tx) => {
      const t = await today(tx);
      const rec = await recordDeclaration(tx, body.data.periodStart, auth.userId, t);
      if ("error" in rec) return rec;
      return getDeclaration(tx, body.data.periodStart, t);
    });
    return "error" in r ? fail(reply, r.error) : reply.code(201).send(declarationDtoSchema.parse(r));
  });

  app.get("/micro/thresholds", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = yearQuery.safeParse(request.query);
    if (!q.success) return bad(reply);
    const r = await run(authOf(request), async (tx) => {
      const t = await today(tx);
      const current = Number(t.slice(0, 4));
      const year = q.data.year ?? current;
      if (year > current) return { error: "ANNEE_FUTURE" as const };
      // Année passée : cumul arrêté au 31 décembre.
      return getThresholds(tx, year === current ? t : `${year}-12-31`);
    });
    return "error" in r ? fail(reply, r.error) : thresholdsDtoSchema.parse(r);
  });
}

