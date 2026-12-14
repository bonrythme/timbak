import { randomUUID } from "node:crypto";
import {
  adjustPendingAction,
  approvePendingAction,
  cancelPendingAction,
  createPendingAction,
  getPendingAction,
  listPendingActions,
  rejectPendingAction,
  withOrgContext,
  type Db,
  type OrgContext,
  type PendingActionRow,
  type Role,
} from "@timbak/db";
import { actionListSchema, adjustRequestSchema, approveRequestSchema, approveResponseSchema, CANCEL_WINDOW_MS, pendingActionDtoSchema, type PendingActionDto } from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ActionScheduler } from "../actions/scheduler.js";
import { authOf, type AuthContext } from "../auth/plugin.js";

/**
 * Actions à valider (T1.2, CLAUDE.md §6 niveau 2, ADR-010, ADR-022). Dirigeant uniquement ; la base le garantit
 * aussi (RLS entreprise + rôle). Aucune route ne crée d'action : seules les fonctions internes du serveur le font.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });

export interface ActionRoutesDeps {
  db: Db;
  scheduler: ActionScheduler;
  now: () => Date;
}

function toDto(row: PendingActionRow): PendingActionDto {
  return pendingActionDtoSchema.parse({
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    payloadSha256: row.payloadSha256,
    status: row.status,
    executeAt: row.executeAt?.toISOString() ?? null,
    outcome: row.outcome,
    createdAt: row.createdAt.toISOString(),
  });
}

const STATUS_OF: Record<string, number> = { INTROUVABLE: 404, DEJA_TRAITEE: 409, CONTENU_MODIFIE: 409, TROP_TARD: 409 };
const refuse = (reply: FastifyReply, reason: string) => reply.code(STATUS_OF[reason] ?? 409).send({ error: reason });
const idOf = (params: unknown): string | null => {
  const id = (params as { id?: unknown }).id;
  return typeof id === "string" && UUID.test(id) ? id : null;
};

/** Levée dans la transaction pour l'annuler quand la file ne répond pas. */
class QueueUnavailable extends Error {}

export function actionRoutes(app: FastifyInstance, deps: ActionRoutesDeps): void {
  app.get("/actions", { config: ADMIN_ONLY }, async (request) => {
    const list = await withOrgContext(deps.db, ctxOf(authOf(request)), (tx) => listPendingActions(tx, deps.now()));
    return actionListSchema.parse({ toApprove: list.toApprove.map(toDto), failed: list.failed.map(toDto) });
  });

  app.get("/actions/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params);
    if (!id) return refuse(reply, "INTROUVABLE");
    const row = await withOrgContext(deps.db, ctxOf(authOf(request)), (tx) => getPendingAction(tx, id));
    return row ? toDto(row) : refuse(reply, "INTROUVABLE");
  });

  app.post("/actions/:id/approve", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params);
    if (!id) return refuse(reply, "INTROUVABLE");
    const body = approveRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    try {
      const res = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
        const approvalId = randomUUID();
        const out = await approvePendingAction(tx, { id, userId: auth.userId, payloadSha256: body.data.payloadSha256, now: deps.now(), approvalId });
        if (!out.ok) return out;
        // Le réveil est ajouté avant la fin de la transaction : si la file ne répond pas, rien n'est validé.
        // Si la transaction échoue après coup, le worker relira la base et ne trouvera rien à faire.
        try {
          await deps.scheduler.schedule({ orgId: auth.orgId, actionId: id, approvalId }, CANCEL_WINDOW_MS);
        } catch {
          throw new QueueUnavailable();
        }
        return out;
      });
      if (!res.ok) return refuse(reply, res.reason);
      return approveResponseSchema.parse({ executeAt: res.executeAt.toISOString() });
    } catch (error) {
      if (error instanceof QueueUnavailable) {
        request.log.warn({ code: "FILE_INDISPONIBLE" }, "action non validée");
        return reply.code(503).send({ error: "ENVOI_INDISPONIBLE" });
      }
      throw error;
    }
  });

  app.post("/actions/:id/cancel", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params);
    if (!id) return refuse(reply, "INTROUVABLE");
    const auth = authOf(request);
    const res = await withOrgContext(deps.db, ctxOf(auth), (tx) => cancelPendingAction(tx, { id, userId: auth.userId }));
    if (!res.ok) return refuse(reply, res.reason);
    // Au mieux : même si le réveil reste dans la file, le worker ne trouvera plus cette validation.
    await deps.scheduler.unschedule(res.approvalId).catch(() => request.log.warn({ code: "RETRAIT_REVEIL_ECHOUE" }, "réveil non retiré"));
    return { status: "PENDING_APPROVAL" as const };
  });

  app.post("/actions/:id/reject", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params);
    if (!id) return refuse(reply, "INTROUVABLE");
    const auth = authOf(request);
    const res = await withOrgContext(deps.db, ctxOf(auth), (tx) => rejectPendingAction(tx, { id, userId: auth.userId }));
    return res.ok ? { status: "REJECTED" as const } : refuse(reply, res.reason);
  });

  app.put("/actions/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params);
    if (!id) return refuse(reply, "INTROUVABLE");
    const body = adjustRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const res = await withOrgContext(deps.db, ctxOf(auth), (tx) => adjustPendingAction(tx, { id, userId: auth.userId, subject: body.data.subject, text: body.data.text }));
    return res.ok ? toDto(res.row) : refuse(reply, res.reason);
  });

  /** Une action qui n'est pas partie peut être préparée à nouveau : nouvelle action, à valider elle aussi. */
  app.post("/actions/:id/prepare-again", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params);
    if (!id) return refuse(reply, "INTROUVABLE");
    const auth = authOf(request);
    const res = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      const row = await getPendingAction(tx, id);
      if (!row) return { ok: false as const, reason: "INTROUVABLE" };
      // Un devis se renvoie par « Envoyer au client » (texte et PDF relus à neuf), jamais par une copie de l'action.
      if (row.status !== "FAILED" || row.kind !== "EMAIL") return { ok: false as const, reason: "DEJA_TRAITEE" };
      return { ok: true as const, ...(await createPendingAction(tx, { orgId: auth.orgId, kind: row.kind, payload: row.payload, source: "relance" })) };
    });
    return res.ok ? { id: res.id } : refuse(reply, res.reason);
  });
}
