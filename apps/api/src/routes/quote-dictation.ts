import { createDraft, getQuoteSettings, markOpportunityDone, listCatalog, listClients, withOrgContext, type Db, type Role } from "@timbak/db";
import { buildDraftFromDictation, dictationAudioQuerySchema, dictationResponseSchema, dictationTextRequestSchema, quoteDraftInputSchema, type DictationResult } from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { meteredTranscriber } from "../ai/metered.js";
import { runAgent } from "../ai/run-agent.js";
import { QUOTE_DICTATION } from "../ai/tasks.js";
import { authOf, type AuthContext } from "../auth/plugin.js";
import type { Llm } from "../providers/llm.js";
import { MAX_AUDIO_BYTES, MAX_AUDIO_SECONDS, type Transcriber } from "../providers/transcriber.js";

/**
 * Dictée d'un devis (T2.2 étape 2, ADR-027). Dirigeant uniquement. La voix est transcrite, l'assistant relie ce qui
 * a été dit au catalogue (sans voir aucun prix), puis **le code** crée un brouillon interne : sans numéro, sans envoi,
 * modifiable et supprimable. Ni l'audio ni la transcription ne sont conservés ou journalisés.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-m4a", "audio/aac"];

export interface DictationDeps {
  db: Db;
  now: () => Date;
  llm: Llm | null;
  transcriber: Transcriber | null;
}

export function quoteDictationRoutes(app: FastifyInstance, deps: DictationDeps): void {
  const refuse = (reply: FastifyReply, status: number, error: string) => reply.code(status).send({ error });

  async function draftFrom(auth: AuthContext, heard: string, reply: FastifyReply, suggestionId?: string) {
    if (!deps.llm) return refuse(reply, 503, "DICTEE_INDISPONIBLE");
    const ctx = { orgId: auth.orgId, userId: auth.userId, role: auth.role };
    const { catalog, clients, settings } = await withOrgContext(deps.db, ctx, async (tx) => ({
      catalog: await listCatalog(tx, { archived: false }),
      clients: await listClients(tx, { archived: false }),
      settings: await getQuoteSettings(tx),
    }));
    // Catalogue écrit par le dirigeant : contexte de confiance, sans aucun prix.
    const trusted = `Catalogue (identifiant | nom | unité) :\n${catalog.map((c) => `${c.id} | ${c.label} | ${c.unit}`).join("\n") || "(vide)"}`;
    const r = await runAgent(
      { db: deps.db, llm: deps.llm, now: deps.now, log: (event, fields) => reply.log.info(fields, event) },
      { orgId: auth.orgId, task: QUOTE_DICTATION, trusted, untrusted: [{ origin: "vocal", text: heard }] },
    );
    if (!r.ok) {
      if (r.reason === "BUDGET") return refuse(reply, 429, "DICTEE_EN_PAUSE");
      if (r.reason === "INDISPONIBLE") return refuse(reply, 503, "DICTEE_INDISPONIBLE");
      return refuse(reply, 422, "DICTEE_INCOMPRISE");
    }
    const built = buildDraftFromDictation(r.value as DictationResult, catalog, clients, settings);
    // Rien de facturable entendu (bruit, phrase hors sujet) : aucun brouillon vide n'est créé.
    if (built.draft.lines.length === 0) return refuse(reply, 422, "DICTEE_INCOMPRISE");
    const draft = quoteDraftInputSchema.safeParse(built.draft);
    if (!draft.success) return refuse(reply, 422, "DICTEE_INCOMPRISE");
    const created = await withOrgContext(deps.db, ctx, async (tx) => {
      const c = await createDraft(tx, draft.data, auth.userId);
      if (!("error" in c) && suggestionId) await markOpportunityDone(tx, { suggestionId, by: auth.userId, now: deps.now() });
      return c;
    });
    if ("error" in created) return refuse(reply, 422, "DICTEE_INCOMPRISE");
    reply.log.info({ lignes: built.draft.lines.length, aVerifier: built.unmatchedLines }, "devis dicté");
    return reply.code(201).send(dictationResponseSchema.parse({ quoteId: created.id, heard, unmatchedLines: built.unmatchedLines, clientHeard: built.clientHeard }));
  }

  app.post("/quotes/dictation", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = dictationTextRequestSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    return draftFrom(authOf(req), body.data.text, reply, body.data.suggestionId);
  });

  void app.register(async (scope) => {
    // Analyseur limité à ce périmètre : le reste de l'API n'accepte toujours que du JSON.
    scope.addContentTypeParser(AUDIO_TYPES, { parseAs: "buffer", bodyLimit: MAX_AUDIO_BYTES }, (_req, body, done) => done(null, body));

    /** Audio brut ; durée annoncée par l'appareil dans `x-audio-seconds` (refus avant envoi au-delà de 5 min). */
    scope.post("/quotes/dictation/audio", { config: ADMIN_ONLY, bodyLimit: MAX_AUDIO_BYTES }, async (req, reply) => {
      const query = dictationAudioQuerySchema.safeParse(req.query);
      if (!query.success) return refuse(reply, 400, "DONNEES_INVALIDES");
      const audio = req.body;
      const rawSeconds = req.headers["x-audio-seconds"];
      const seconds = typeof rawSeconds === "string" && /^\d+(\.\d+)?$/.test(rawSeconds.trim()) ? Number(rawSeconds) : NaN;
      const mimeType = String(req.headers["content-type"] ?? "").split(";")[0]!.trim();
      if (!Buffer.isBuffer(audio) || audio.length === 0) return refuse(reply, 415, "PAS_UN_AUDIO");
      if (!(seconds > 0)) return refuse(reply, 400, "DONNEES_INVALIDES");
      if (seconds > MAX_AUDIO_SECONDS) return refuse(reply, 413, "TROP_LONG");
      if (!deps.transcriber || !deps.llm) return refuse(reply, 503, "DICTEE_INDISPONIBLE");
      const auth = authOf(req);
      const t = await meteredTranscriber({ db: deps.db, now: deps.now, transcriber: deps.transcriber }, { orgId: auth.orgId, task: QUOTE_DICTATION }).transcribe({
        audio,
        mimeType,
        durationSeconds: seconds,
      });
      if (!t.ok) {
        if (t.reason === "BUDGET") return refuse(reply, 429, "DICTEE_EN_PAUSE");
        if (t.reason === "TROP_LONG") return refuse(reply, 413, "TROP_LONG");
        return refuse(reply, 503, "DICTEE_INDISPONIBLE");
      }
      const heard = t.text.trim();
      if (!heard) return refuse(reply, 422, "DICTEE_INCOMPRISE");
      return draftFrom(auth, heard, reply, query.data.suggestionId);
    });
  });
}
