import { randomUUID } from "node:crypto";
import {
  adjustPendingAction,
  approvePendingAction,
  activeFolderLink,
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
  type Tx,
} from "@timbak/db";
import { actionListSchema, adjustRequestSchema, approveRequestSchema, approveResponseSchema, CANCEL_WINDOW_MS, parseActionPayload, pendingActionDtoSchema, type PendingActionDto } from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ActionScheduler } from "../actions/scheduler.js";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { validLinkUrl, type DepotLinkConfig } from "../folders/depot-link.js";
import { replySlotStillFree } from "../requests/evaluate.js";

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
  depot?: DepotLinkConfig | null;
}

function toDto(row: PendingActionRow, linkUrl?: string | null): PendingActionDto {
  return pendingActionDtoSchema.parse({
    ...(row.kind === "DEPOT_EMAIL" ? { linkUrl: linkUrl ?? null } : {}),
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

const STATUS_OF: Record<string, number> = { CRENEAU_PRIS: 409, LIEN_MANQUANT: 400, INTROUVABLE: 404, DEJA_TRAITEE: 409, CONTENU_MODIFIE: 409, TROP_TARD: 409 };
const refuse = (reply: FastifyReply, reason: string) => reply.code(STATUS_OF[reason] ?? 409).send({ error: reason });
const idOf = (params: unknown): string | null => {
  const id = (params as { id?: unknown }).id;
  return typeof id === "string" && UUID.test(id) ? id : null;
};

/**
 * Adresse du lien de dépôt d'une action `DEPOT_EMAIL` (ADR-042), calculée à la lecture pour le dirigeant seulement.
 * Ne lève jamais : lien révoqué, renouvelé, expiré, secret changé ou contenu illisible → null (« Ce lien n'est plus
 * valable », sans bouton [Valider]).
 */
async function depotLinkUrl(tx: Tx, row: PendingActionRow, depot: DepotLinkConfig | null | undefined, now: Date): Promise<string | null> {
  try {
    const p = row.payload as { folderId?: unknown; linkId?: unknown } | null;
    if (typeof p?.folderId !== "string" || typeof p.linkId !== "string") return null;
    const link = await activeFolderLink(tx, p.folderId);
    return link && link.id === p.linkId ? validLinkUrl(depot, link, now) : null;
  } catch {
    return null;
  }
}

async function toDtoIn(tx: Tx, row: PendingActionRow, deps: ActionRoutesDeps): Promise<PendingActionDto> {
  return toDto(row, row.kind === "DEPOT_EMAIL" ? await depotLinkUrl(tx, row, deps.depot, deps.now()) : null);
}

/** Levée dans la transaction pour l'annuler quand la file ne répond pas. */
class QueueUnavailable extends Error {}

export function actionRoutes(app: FastifyInstance, deps: ActionRoutesDeps): void {
  app.get("/actions", { config: ADMIN_ONLY }, async (request) => {
    return withOrgContext(deps.db, ctxOf(authOf(request)), async (tx) => {
      const list = await listPendingActions(tx, deps.now());
      const toApprove = [];
      for (const row of list.toApprove) toApprove.push(await toDtoIn(tx, row, deps));
      const failed = [];
      for (const row of list.failed) failed.push(await toDtoIn(tx, row, deps));
      return actionListSchema.parse({ toApprove, failed });
    });
  });

  app.get("/actions/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params);
    if (!id) return refuse(reply, "INTROUVABLE");
    const dto = await withOrgContext(deps.db, ctxOf(authOf(request)), async (tx) => {
      const row = await getPendingAction(tx, id);
      return row ? toDtoIn(tx, row, deps) : null;
    });
    return dto ?? refuse(reply, "INTROUVABLE");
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
        // Réponse à une demande (T4.1 PR 2b) : le créneau proposé est revérifié ici, pas pendant les 5 s.
        const current = await getPendingAction(tx, id);
        if (current?.kind === "REQUEST_REPLY" && current.status === "PENDING_APPROVAL" && current.payloadSha256 === body.data.payloadSha256) {
          const p = parseActionPayload("REQUEST_REPLY", current.payload);
          if (!p.ok) return { ok: false as const, reason: "DEJA_TRAITEE" };
          if (p.payload.slot && !(await replySlotStillFree(tx, p.payload.slot, deps.now(), p.payload.requestId))) return { ok: false as const, reason: "CRENEAU_PRIS" };
        }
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
    const res = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      const out = await adjustPendingAction(tx, { id, userId: auth.userId, subject: body.data.subject, text: body.data.text });
      return out.ok ? { ok: true as const, dto: await toDtoIn(tx, out.row, deps) } : out;
    });
    return res.ok ? res.dto : refuse(reply, res.reason);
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
