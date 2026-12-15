import {
  applyStatusSuggestion,
  changeStatus,
  decideSuggestion,
  fileFieldPhoto,
  PostgresFolderStore,
  type FileFieldPhotoError,
  retryTranscript,
  type DecideError,
  createMission,
  getMission,
  listMissions,
  listReports,
  PostgresMediaStore,
  quoteForMission,
  reportMeta,
  setAssignees,
  updateMission,
  withOrgContext,
  type Db,
  type MediaStore,
  type MissionError,
  type OrgContext,
  type Role,
  type Tx,
} from "@timbak/db";
import { adminMissionSchema, adminReportSchema, suggestionSchema, assigneesSchema, draftFromQuote, missionInputSchema, statusChangeSchema } from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import type { FieldEnqueue } from "../field-ai/jobs.js";
import type { FolderEnqueue } from "../folders/jobs.js";

/*
 * Missions, côté dirigeant (T3.1, ADR-038) : liste, fiche, création (aussi depuis un devis accepté), statut,
 * assignation, fil des remontées et fichiers. Dirigeant seul : le salarié a ses propres routes (/field/missions).
 */
export const MISSIONS_ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() }).strict();
const reportParams = z.object({ id: z.uuid(), reportId: z.uuid() }).strict();
const suggestionParams = z.object({ id: z.uuid(), sid: z.uuid() }).strict();
const DECIDE_STATUS: Record<DecideError, number> = { INTROUVABLE: 404, DEJA_DECIDEE: 409, STATUT_IMPOSSIBLE: 409 };

class DecideAbort extends Error {
  constructor(readonly code: DecideError) {
    super(code);
  }
}
const applyBody = z.object({ action: z.enum(["MARQUER_TERMINEE", "MARQUER_COMMENCEE", "NOTER"]) }).strict();
const listQuery = z.object({ state: z.enum(["OPEN", "CLOSED"]) }).strict();

const STATUS: Record<MissionError, number> = { INTROUVABLE: 404, FERMEE: 409, TRANSITION_INTERDITE: 409, SALARIE_INVALIDE: 400, LIEN_INVALIDE: 400 };
const fileBody = z.object({ pieceId: z.uuid() }).strict();
const FILE_STATUS: Record<FileFieldPhotoError, number> = {
  INTROUVABLE: 404,
  PIECE_INTROUVABLE: 404,
  LIEN_INVALIDE: 404,
  PAS_UNE_PHOTO: 400,
  FORMAT_REFUSE: 400,
  EFFACEE: 410,
  PIECE_FERMEE: 409,
  TROP_DE_FICHIERS: 409,
  DOSSIER_PLEIN: 409,
  PLACE_PLEINE: 409,
  TROP_DE_DEPOTS: 429,
};
const bad = (reply: FastifyReply) => reply.code(400).send({ error: "DONNEES_INVALIDES" });

/** Erreur métier remontée hors de la transaction : tout ce qui a été écrit avant est annulé. */
class Abort extends Error {
  constructor(readonly code: MissionError) {
    super(code);
  }
}

export interface MissionsDeps {
  db: Db;
  now: () => Date;
  store?: MediaStore;
  /** File « terrain » (T3.2 étape 2) : relancer un vocal dont la mise par écrit a échoué. */
  fieldEnqueue?: FieldEnqueue | null;
  /** File « dossiers » (T3.3) : avis automatique sur la photo rangée dans une pièce. */
  folderEnqueue?: FolderEnqueue | null;
}

export function missionRoutes(app: FastifyInstance, deps: MissionsDeps): void {
  const store = deps.store ?? new PostgresMediaStore();
  const folderStore = new PostgresFolderStore();
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  /** Exécute une écriture ; une erreur métier annule la transaction et devient une réponse (null : réponse envoyée). */
  const write = async <T extends object>(reply: FastifyReply, auth: AuthContext, fn: (tx: Tx) => Promise<T | { error: MissionError }>): Promise<T | null> => {
    try {
      return await run(auth, async (tx) => {
        const r = await fn(tx);
        if (r && typeof r === "object" && "error" in r) throw new Abort(r.error);
        return r as T;
      });
    } catch (e) {
      if (e instanceof Abort) {
        await reply.code(STATUS[e.code]).send({ error: e.code });
        return null;
      }
      throw e;
    }
  };

  app.get("/missions", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const q = listQuery.safeParse(request.query);
    if (!q.success) return bad(reply);
    const rows = await run(authOf(request), (tx) => listMissions(tx, q.data.state));
    return rows.map((r) => adminMissionSchema.parse(r));
  });

  app.post("/missions", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const body = missionInputSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await write(reply, auth, (tx) => createMission(tx, body.data, auth.userId));
    if (r === null) return reply;
    return reply.code(201).send(r);
  });

  app.get("/missions/:id", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const m = await run(authOf(request), (tx) => getMission(tx, p.data.id));
    if (!m) return reply.code(404).send({ error: "INTROUVABLE" });
    return adminMissionSchema.parse(m);
  });

  app.put("/missions/:id", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    const body = missionInputSchema.safeParse(request.body);
    if (!p.success || !body.success) return bad(reply);
    const auth = authOf(request);
    const r = await write(reply, auth, (tx) => updateMission(tx, p.data.id, body.data, auth.userId));
    if (r === null) return reply;
    return adminMissionSchema.parse(r);
  });

  app.post("/missions/:id/status", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    const body = statusChangeSchema.safeParse(request.body);
    if (!p.success || !body.success) return bad(reply);
    const r = await write(reply, authOf(request), (tx) => changeStatus(tx, p.data.id, body.data.to, deps.now()));
    if (r === null) return reply;
    return adminMissionSchema.parse(r);
  });

  app.put("/missions/:id/assignees", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    const body = assigneesSchema.safeParse(request.body);
    if (!p.success || !body.success) return bad(reply);
    const auth = authOf(request);
    const r = await write(reply, auth, (tx) => setAssignees(tx, p.data.id, body.data.userIds, auth.userId));
    if (r === null) return reply;
    return { ok: true };
  });

  app.get("/quotes/:id/mission-draft", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const q = await run(authOf(request), (tx) => quoteForMission(tx, p.data.id));
    if (!q) return reply.code(404).send({ error: "INTROUVABLE" });
    return draftFromQuote(q.quote, q.client);
  });

  app.get("/missions/:id/reports", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const r = await run(authOf(request), async (tx) => ((await getMission(tx, p.data.id)) ? listReports(tx, p.data.id) : null));
    if (!r) return reply.code(404).send({ error: "INTROUVABLE" });
    return r.map((x) => adminReportSchema.parse(x));
  });

  app.get("/missions/:id/reports/:reportId/content", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = reportParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const r = await run(authOf(request), async (tx) => {
      const meta = await reportMeta(tx, p.data.id, p.data.reportId);
      if (!meta || meta.purgedAt) return meta;
      return { ...meta, bytes: await store.get(tx, meta.id) };
    });
    if (!r) return reply.code(404).send({ error: "INTROUVABLE" });
    if (r.purgedAt || !("bytes" in r) || !r.bytes) return reply.code(410).send({ error: "EFFACEE" });
    return reply.header("content-type", r.mime).header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").send(r.bytes);
  });

  /* ---------- Photo du terrain rangée dans le dossier administratif de la mission (T3.3 PR 2b, ADR-042) ---------- */
  app.post("/missions/:id/reports/:reportId/file-to-folder", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = reportParams.safeParse(request.params);
    const body = fileBody.safeParse(request.body);
    if (!p.success || !body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, (tx) => fileFieldPhoto(tx, { missionId: p.data.id, reportId: p.data.reportId, pieceId: body.data.pieceId, now: deps.now(), media: store, store: folderStore }));
    if ("error" in r) return reply.code(FILE_STATUS[r.error]).send({ error: r.error === "PIECE_INTROUVABLE" || r.error === "LIEN_INVALIDE" ? "INTROUVABLE" : r.error });
    if (r.aiStatus === "A_FAIRE") await deps.folderEnqueue?.({ orgId: auth.orgId, fileId: r.fileId }).catch(() => request.log.warn({ code: "AVIS_NON_PROGRAMME" }, "avis non programmé"));
    return reply.code(201).send({ fileId: r.fileId });
  });

  /* ---------- Cartes à valider (T3.2 étape 2, ADR-040) : dirigeant seul ; rien ne s'exécute sans son clic ---------- */

  const decide = async <T>(reply: FastifyReply, auth: AuthContext, fn: (tx: Tx) => Promise<T | { error: DecideError }>): Promise<T | null> => {
    try {
      return await run(auth, async (tx) => {
        const r = await fn(tx);
        if (r && typeof r === "object" && "error" in r) throw new DecideAbort(r.error);
        return r as T;
      });
    } catch (e) {
      if (e instanceof DecideAbort) {
        await reply.code(DECIDE_STATUS[e.code]).send({ error: e.code });
        return null;
      }
      throw e;
    }
  };

  /** Bouton principal de la carte. Statut : changement de la mission et décision dans la même transaction. */
  app.post("/missions/:id/suggestions/:sid/apply", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = suggestionParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    // L'écran envoie ce qu'il a affiché (revue I1) : « Marquer … » change le statut, « Noter » jamais.
    const body = applyBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    const action = body.data.action;
    const auth = authOf(request);
    const r = await decide(reply, auth, async (tx) => {
      if (action !== "NOTER") return applyStatusSuggestion(tx, p.data.id, p.data.sid, action === "MARQUER_TERMINEE" ? "TERMINEE" : "COMMENCEE", auth.userId, deps.now());
      const s = await decideSuggestion(tx, p.data.id, p.data.sid, "FAITE", auth.userId, deps.now());
      return "error" in s ? s : { mission: null, suggestion: s };
    });
    if (r === null) return reply;
    return { mission: r.mission ? adminMissionSchema.parse(r.mission) : null, suggestion: suggestionSchema.parse(r.suggestion) };
  });

  app.post("/missions/:id/suggestions/:sid/dismiss", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = suggestionParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const auth = authOf(request);
    const r = await decide(reply, auth, (tx) => decideSuggestion(tx, p.data.id, p.data.sid, "ECARTEE", auth.userId, deps.now()));
    if (r === null) return reply;
    return suggestionSchema.parse(r);
  });

  /** « Réessayer » : une fois par vocal, verrouillé en base ; le vocal doit être celui de la mission de l'adresse. */
  app.post("/missions/:id/reports/:reportId/transcript/retry", { config: MISSIONS_ADMIN_ONLY }, async (request, reply) => {
    const p = reportParams.safeParse(request.params);
    if (!p.success) return bad(reply);
    const auth = authOf(request);
    // Contrôle de visibilité sous le rôle du dirigeant, puis écriture par la tâche de fond (seule à écrire dans cette table).
    const seen = await run(auth, (tx) => reportMeta(tx, p.data.id, p.data.reportId));
    if (!seen) return reply.code(404).send({ error: "INTROUVABLE" });
    const r = await withOrgContext(deps.db, { orgId: auth.orgId, role: "SYSTEM" }, (tx) => retryTranscript(tx, p.data.id, p.data.reportId, deps.now()));
    if (r === "INTROUVABLE") return reply.code(404).send({ error: r });
    if (r !== "RELANCE") return reply.code(409).send({ error: r });
    try {
      await deps.fieldEnqueue?.transcribe(auth.orgId, p.data.reportId);
    } catch {
      // File injoignable : le rattrapage (5 min) reprendra le vocal.
      request.log.warn({ reportId: p.data.reportId }, "terrain : file injoignable à la relance");
    }
    return reply.code(202).send({ status: "RELANCE" });
  });

}
