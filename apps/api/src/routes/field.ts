import { createHash } from "node:crypto";
import {
  ensureTranscript,
  fieldReports,
  getFieldMission,
  insertReport,
  listFieldMissions,
  PostgresMediaStore,
  withOrgContext,
  type Db,
  type MediaStore,
  type OrgContext,
  type Role,
  type Tx,
} from "@timbak/db";
import {
  AUDIO_TYPES,
  fieldMissionSchema,
  fieldReportSchema,
  jpegSize,
  MAX_PHOTO_BYTES,
  MAX_PHOTO_SIDE,
  MAX_VOCAL_BYTES,
  MAX_VOCAL_MS,
  missionLabel,
  normalizeMime,
  sniffMediaType,
  TRADE_PACKS,
  capturedAtProblem,
  type TradePack,
} from "@timbak/shared";
import { and, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import type { FieldEnqueue } from "../field-ai/jobs.js";

/*
 * Mode Terrain (T3.1, ADR-038). Le salarié lit ses missions assignées, réduites à `fieldMissionSchema` (ni client,
 * ni devis, ni montant, ni collègues). Photo et vocal envoyés en octets bruts, contrôlés ici : type réel par les
 * premiers octets, taille (arrêt dès le dépassement), dimensions de la photo, durée du vocal, heure de prise.
 */
const FIELD_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["FIELD"] };
const UPLOADERS: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN", "FIELD"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() }).strict();
const uuid = z.uuid();
const durationHeader = z.string().regex(/^[0-9]{1,9}$/).transform(Number);

export const MAX_REPORTS_PER_HOUR = 60;
const refuse = (reply: FastifyReply, code: number, error: string) => reply.code(code).send({ error });

export interface FieldDeps {
  db: Db;
  now: () => Date;
  store?: MediaStore;
  /** File « terrain » (T3.2 étape 2) : un vocal neuf est mis par écrit puis rangé. */
  fieldEnqueue?: FieldEnqueue | null;
}

async function labelOf(tx: Tx): Promise<string> {
  const [p] = await tx.execute<{ trade_pack: string | null }>(sql`select trade_pack from field_private.org_profile()`);
  const pack = p?.trade_pack && (TRADE_PACKS as readonly string[]).includes(p.trade_pack) ? (p.trade_pack as TradePack) : null;
  return missionLabel(pack).singular;
}

export function fieldRoutes(app: FastifyInstance, deps: FieldDeps): void {
  const store = deps.store ?? new PostgresMediaStore();
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);

  app.get("/field/missions", { config: FIELD_ONLY }, async (request) => {
    const auth = authOf(request);
    const rows = await run(auth, async (tx) => listFieldMissions(tx, auth.userId, await labelOf(tx)));
    return rows.map((r) => fieldMissionSchema.parse(r));
  });

  app.get("/field/missions/:id", { config: FIELD_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const auth = authOf(request);
    const m = await run(auth, async (tx) => getFieldMission(tx, p.data.id, auth.userId, await labelOf(tx)));
    if (!m) return refuse(reply, 404, "INTROUVABLE");
    return fieldMissionSchema.parse(m);
  });

  void app.register(async (scope) => {
    // Analyseurs limités à ce périmètre, plafond par type : la lecture s'arrête dès le dépassement (413).
    // Pas de bodyLimit sur la route : il remplacerait celui de chaque analyseur.
    scope.addContentTypeParser("image/jpeg", { parseAs: "buffer", bodyLimit: MAX_PHOTO_BYTES }, (_req, body, done) => done(null, body));
    scope.addContentTypeParser([...AUDIO_TYPES], { parseAs: "buffer", bodyLimit: MAX_VOCAL_BYTES }, (_req, body, done) => done(null, body));

    scope.post("/missions/:id/reports", { config: UPLOADERS }, async (request, reply) => {
      const p = idParams.safeParse(request.params);
      const reportId = uuid.safeParse(request.headers["x-report-id"]);
      const capturedAt = request.headers["x-captured-at"];
      const now = deps.now();
      if (!p.success || !reportId.success || typeof capturedAt !== "string") return refuse(reply, 400, "DONNEES_INVALIDES");
      // T3.2 : codes distincts pour que l'appareil dise pourquoi la prise n'est pas partie.
      const timeProblem = capturedAtProblem(capturedAt, now);
      if (timeProblem) return refuse(reply, 400, timeProblem === "INVALIDE" ? "DONNEES_INVALIDES" : timeProblem);
      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) return refuse(reply, 415, "FICHIER_INVALIDE");
      // Type déclaré ramené avant le « ; » (ajustement 2 de Nicolas), comparé au type réel.
      const declared = normalizeMime(request.headers["content-type"]);
      const real = sniffMediaType(body);
      if (!real || real !== declared) return refuse(reply, 415, "FICHIER_INVALIDE");

      const rawDuration = request.headers["x-duration-ms"];
      let durationMs: number | null = null;
      if (real === "image/jpeg") {
        if (rawDuration !== undefined) return refuse(reply, 400, "DONNEES_INVALIDES");
        const size = jpegSize(body);
        if (!size) return refuse(reply, 415, "FICHIER_INVALIDE");
        if (size.width > MAX_PHOTO_SIDE || size.height > MAX_PHOTO_SIDE) return refuse(reply, 400, "PHOTO_TROP_GRANDE");
      } else {
        const d = durationHeader.safeParse(rawDuration);
        if (!d.success || d.data < 1) return refuse(reply, 400, "DONNEES_INVALIDES");
        if (d.data > MAX_VOCAL_MS) return refuse(reply, 400, "TROP_LONG");
        durationMs = d.data;
      }

      const auth = authOf(request);
      const r = await run(auth, async (tx) => {
        const since = new Date(now.getTime() - 3_600_000);
        const [n] = await tx
          .select({ n: sql<number>`count(*)::int`, oldest: sql<string | null>`min(${fieldReports.receivedAt})` })
          .from(fieldReports)
          .where(and(eq(fieldReports.authorId, auth.userId), gte(fieldReports.receivedAt, since)));
        if ((n?.n ?? 0) >= MAX_REPORTS_PER_HOUR) {
          // Un renvoi d'un envoi déjà reçu reste permis : il ne crée rien.
          const known = await tx.select({ id: fieldReports.id }).from(fieldReports).where(eq(fieldReports.id, reportId.data)).limit(1);
          if (known.length === 0) {
            // T3.2 : pause de l'appareil jusqu'à la sortie du plus ancien envoi de l'heure glissante (1 s à 1 h).
            const oldest = n?.oldest ? Date.parse(n.oldest) : now.getTime();
            const retryAfter = Math.min(3600, Math.max(1, Math.ceil((oldest + 3_600_000 - now.getTime()) / 1000)));
            return { status: "TROP_D_ENVOIS" as const, retryAfter };
          }
        }
        return insertReport(
          tx,
          {
            id: reportId.data,
            missionId: p.data.id,
            authorId: auth.userId,
            kind: real === "image/jpeg" ? "PHOTO" : "VOCAL",
            mime: real,
            byteSize: body.length,
            durationMs,
            sha256: createHash("sha256").update(body).digest(),
            capturedAt: new Date(capturedAt),
          },
          body,
          store,
        );
      });
      switch (r.status) {
        case "CREE":
          // Seulement à la vraie création d'un vocal (jamais au rejeu ni pour une photo). Une panne ici ne fait pas
          // échouer l'envoi : le rattrapage (5 min) reprendra le vocal.
          if (r.report.kind === "VOCAL") {
            try {
              await withOrgContext(deps.db, { orgId: auth.orgId, role: "SYSTEM" }, (tx) => ensureTranscript(tx, r.report.id));
              await deps.fieldEnqueue?.transcribe(auth.orgId, r.report.id);
            } catch {
              request.log.warn({ reportId: r.report.id }, "terrain : mise en file impossible, reprise par le rattrapage");
            }
          }
          return reply.code(201).send(fieldReportSchema.parse(r.report));
        case "DEJA_RECU":
          return reply.code(200).send(fieldReportSchema.parse(r.report));
        case "CONFLIT":
        case "FERMEE":
          return refuse(reply, 409, r.status);
        case "INTROUVABLE":
          return refuse(reply, 404, "INTROUVABLE");
        case "TROP_D_ENVOIS":
          return reply.header("retry-after", String(r.retryAfter)).code(429).send({ error: "TROP_D_ENVOIS" });
      }
    });
  });
}
