import { getRequest, insertClientRequest, orgTerritory, withOrgContext, type Db, type OrgContext, type Role, type Tx } from "@timbak/db";
import { localDate, pasteRequestSchema, wishedWindow } from "@timbak/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import type { RequestEnqueue } from "../requests/jobs.js";

/*
 * Demandes entrantes, côté dirigeant (T4.1 étape 2, ADR-045). Le salarié n'y a jamais accès (403) ; la RLS de 0030
 * garde l'entreprise. Ce qui vient du client ou de l'assistant n'est jamais envoyé sans le dirigeant.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });

export interface RequestsDeps {
  db: Db;
  now: () => Date;
  /** Lecture par l'assistant ; absente = assistant indisponible (le texte reste lisible). */
  requestEnqueue: RequestEnqueue | null;
}

export function requestRoutes(app: FastifyInstance, deps: RequestsDeps): void {
  const run = <T>(a: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext(deps.db, ctxOf(a), fn);

  /** « Coller un email » : le texte devient une demande à lire ; rien n'est envoyé. */
  app.post("/requests/paste", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    const body = pasteRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const now = deps.now();
    const { id } = await run(a, async (tx) => {
      const today = localDate(now, await orgTerritory(tx));
      const w = wishedWindow({ kind: "ASAP" }, today);
      return insertClientRequest(tx, {
        source: "COLLE",
        receivedAt: now,
        contact: { name: null, email: null, phone: null, address: null },
        wanted: body.data.text,
        form: null,
        wishedKind: w.kind,
        wishedDate: w.date,
        wishedFrom: w.from,
        wishedTo: w.to,
        readingState: deps.requestEnqueue ? "A_LIRE" : "A_LIRE_VOUS_MEME",
      });
    });
    if (deps.requestEnqueue) await deps.requestEnqueue({ orgId: a.orgId, requestId: id }).catch(() => request.log.warn({ code: "LECTURE_NON_PROGRAMMEE" }, "lecture non programmée"));
    return reply.code(201).send({ id });
  });

  /** [Lire avec l'assistant] sur une demande « à lire vous-même » : compte dans le budget du mois, pas dans les 20 du jour. */
  app.post("/requests/:id/read", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const r = await run(a, (tx) => getRequest(tx, p.data.id));
    if (!r) return reply.code(404).send({ error: "INTROUVABLE" });
    if (!deps.requestEnqueue) return reply.code(409).send({ error: "ASSISTANT_INDISPONIBLE" });
    if (r.readingState !== "A_LIRE_VOUS_MEME") return reply.code(409).send({ error: r.readingState === "EN_COURS" || r.readingState === "A_LIRE" ? "LECTURE_EN_COURS" : "DEJA_LUE" });
    try {
      await deps.requestEnqueue({ orgId: a.orgId, requestId: r.id, manual: true });
    } catch {
      return reply.code(503).send({ error: "ASSISTANT_INDISPONIBLE" });
    }
    return reply.code(202).send({ state: "EN_COURS" });
  });
}
