import {
  anonymizeClient,
  getClient,
  orgTradePack,
  acceptQuote,
  clientSummaries,
  cancelQuote,
  correctQuote,
  createClient,
  createDraft,
  createDraftOnce,
  deleteDraft,
  getQuote,
  getQuoteEmailDraft,
  getQuotePdf,
  getQuoteSettings,
  listClients,
  listQuotes,
  prepareQuoteEmail,
  putQuoteSettings,
  QuoteStockError,
  refuseQuote,
  saveDraft,
  setClientArchived,
  signQuote,
  updateClient,
  withOrgContext,
  type Db,
  type OrgContext,
  type Role,
  type SignDeps,
  type Tx,
} from "@timbak/db";
import {
  acceptResultDtoSchema,
  clientDtoSchema,
  clientSummarySchema,
  clientInputSchema,
  quoteDetailDtoSchema,
  quoteDraftInputSchema,
  quoteEmailDraftSchema,
  quoteEmailRequestSchema,
  quoteEmailResponseSchema,
  quoteListDtoSchema,
  quoteSaveSyncInputSchema,
  quoteSyncInputSchema,
  quoteSettingsSchema,
  signRequestSchema,
} from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { todayFor } from "./tax-data.js";

/**
 * Devis et clients (T2.2, ADR-026). Dirigeant uniquement ; la base le garantit aussi (RLS entreprise + rôle).
 * Tous les montants viennent de `@timbak/shared` (règle 4). La signature et le tampon ne sont apposés que par
 * `POST /quotes/:id/sign`, appelé par le dirigeant connecté : aucun outil de l'assistant n'y a accès (niveau 3).
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ archived: z.enum(["0", "1"]).optional(), summary: z.enum(["0", "1"]).optional() });

export interface QuoteDeps {
  db: Db;
  now: () => Date;
  buildPdf: SignDeps["buildPdf"];
}

const STATUS: Record<string, number> = {
  INTROUVABLE: 404,
  CLIENT_ANONYMISE: 409,
  FACTURE_EN_COURS: 409,
  MISSION_EN_COURS: 409,
  ACTION_EN_COURS: 409,
  CLIENT_INTROUVABLE: 400,
  ARTICLE_INTROUVABLE: 400,
  TOTAL_TROP_GRAND: 400,
  PAS_UN_BROUILLON: 409,
  CORRECTION: 409,
  STATUT_INCOMPATIBLE: 409,
  FACTURE_EXISTE: 409,
  DEVIS_CHANGE: 409,
  SIGNATURE_MANQUANTE: 409,
  TAUX_A_CONFIRMER: 409,
  TVA_INDISPONIBLE: 409,
  SANS_CLIENT: 409,
  SANS_LIGNE: 409,
  IDENTITE_MANQUANTE: 409,
  PAS_ENVOYABLE: 409,
  ENVOI_EN_COURS: 409,
  // T3.2 (ADR-039) : brouillons venus d'un appareil.
  BROUILLON_ABANDONNE: 409,
  VERSION_PLUS_RECENTE: 409,
};
const fail = (reply: FastifyReply, error: string) => reply.code(STATUS[error] ?? 400).send({ error });

export function quoteRoutes(app: FastifyInstance, deps: QuoteDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  const idOf = (params: unknown, reply: FastifyReply): string | null => {
    const p = idParams.safeParse(params);
    if (!p.success) {
      void reply.code(404).send({ error: "INTROUVABLE" });
      return null;
    }
    return p.data.id;
  };

  // ------------------------------------------------------------ Clients

  app.get("/clients", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = listQuery.safeParse(request.query);
    if (!q.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const { rows, summaries } = await run(authOf(request), async (tx) => ({
      rows: await listClients(tx, { archived: q.data.archived === "1" }),
      // « Mes clients » (ADR-043) : factures à payer et dernière activité de chaque client, en une requête agrégée.
      summaries: q.data.summary === "1" ? await clientSummaries(tx) : null,
    }));
    return { clients: rows.map((c) => clientDtoSchema.parse(c)), ...(summaries ? { summaries: summaries.map((x) => clientSummarySchema.parse(x)) } : {}) };
  });

  app.post("/clients", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = clientInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const c = await run(auth, (tx) => createClient(tx, body.data, auth.userId));
    return reply.code(201).send(clientDtoSchema.parse(c));
  });

  app.put("/clients/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const body = clientInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const c = await run(authOf(request), async (tx) => {
      // Client anonymisé (ADR-048) : plus jamais modifiable ni ressorti des archives.
      if ((await getClient(tx, id))?.anonymizedAt) return "CLIENT_ANONYMISE" as const;
      return updateClient(tx, id, body.data);
    });
    if (c === "CLIENT_ANONYMISE") return fail(reply, c);
    return c ? clientDtoSchema.parse(c) : fail(reply, "INTROUVABLE");
  });

  for (const [path, archived] of [
    ["archive", true],
    ["restore", false],
  ] as const) {
    app.post(`/clients/:id/${path}`, { config: ADMIN_ONLY }, async (request, reply) => {
      const id = idOf(request.params, reply);
      if (!id) return reply;
      const c = await run(authOf(request), async (tx) => {
        if (!archived && (await getClient(tx, id))?.anonymizedAt) return "CLIENT_ANONYMISE" as const;
        return setClientArchived(tx, id, archived);
      });
      if (c === "CLIENT_ANONYMISE") return fail(reply, c);
      return c ? clientDtoSchema.parse(c) : fail(reply, "INTROUVABLE");
    });
  }

  // Anonymiser un client (T4.3 1b, ADR-048) : geste du dirigeant, après confirmation à l'écran.
  app.post("/clients/:id/anonymize", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    const r = await run(auth, async (tx) => {
      const out = await anonymizeClient(tx, id, { userId: auth.userId, now: deps.now(), pack: await orgTradePack(tx) });
      return "error" in out ? out : { client: await getClient(tx, id) };
    });
    if ("error" in r) return fail(reply, r.error);
    return clientDtoSchema.parse(r.client);
  });

  // ------------------------------------------------------------ Réglages des devis

  app.get("/quote-settings", { config: ADMIN_ONLY }, async (request) => quoteSettingsSchema.parse(await run(authOf(request), getQuoteSettings)));

  app.put("/quote-settings", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = quoteSettingsSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    await run(authOf(request), (tx) => putQuoteSettings(tx, body.data));
    return body.data;
  });

  // ------------------------------------------------------------ Devis

  const detail = async (auth: AuthContext, id: string) => {
    const q = await run(auth, async (tx) => getQuote(tx, id, await todayFor(tx, deps.now())));
    return q ? quoteDetailDtoSchema.parse({ ...q, serverTime: deps.now().toISOString() }) : null;
  };

  app.get("/quotes", { config: ADMIN_ONLY }, async (request) => quoteListDtoSchema.parse({ quotes: await run(authOf(request), async (tx) => listQuotes(tx, await todayFor(tx, deps.now()))) }));

  app.post("/quotes", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    // T3.2 (ADR-039) : brouillon fait sur un appareil → création idempotente par son identifiant local.
    const sync = quoteSyncInputSchema.safeParse(request.body);
    if (sync.success) {
      const { localDraftId, editedAt, baseEditedAt, ...input } = sync.data;
      const r = await run(auth, (tx) =>
        createDraftOnce(tx, input, auth.userId, { localDraftId, editedAt: new Date(editedAt), baseEditedAt: baseEditedAt ? new Date(baseEditedAt) : null }),
      );
      if ("error" in r) return fail(reply, r.error);
      return reply.code(r.created ? 201 : 200).send(await detail(auth, r.id));
    }
    const body = quoteDraftInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const r = await run(auth, (tx) => createDraft(tx, body.data, auth.userId));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(await detail(auth, r.id));
  });

  app.get("/quotes/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    return (await detail(authOf(request), id)) ?? fail(reply, "INTROUVABLE");
  });

  app.put("/quotes/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    // T3.2 (ADR-039) : enregistrement venu d'un appareil → dernier modifié gagnant et garde de version.
    const sync = quoteSaveSyncInputSchema.safeParse(request.body);
    if (sync.success) {
      const { editedAt, baseEditedAt, ...input } = sync.data;
      const r = await run(auth, (tx) => saveDraft(tx, id, input, { editedAt: new Date(editedAt), baseEditedAt: baseEditedAt ? new Date(baseEditedAt) : null }));
      return r === "OK" ? await detail(auth, id) : fail(reply, r);
    }
    const body = quoteDraftInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const r = await run(auth, (tx) => saveDraft(tx, id, body.data));
    return r === "OK" ? await detail(auth, id) : fail(reply, r);
  });

  /** Abandon d'un brouillon (POST : seules GET, POST et PUT sont ouvertes aux écrans). */
  app.post("/quotes/:id/discard", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const r = await run(authOf(request), (tx) => deleteDraft(tx, id));
    return r === "OK" ? reply.code(204).send() : fail(reply, r);
  });

  /** Niveau 3 : seul le clic du dirigeant connecté signe et tamponne (ADR-016). */
  app.post("/quotes/:id/sign", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const seen = signRequestSchema.safeParse(request.body);
    if (!seen.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => signQuote(tx, id, { now: deps.now(), buildPdf: deps.buildPdf, seen: seen.data }));
    if ("error" in r) return fail(reply, r.error);
    request.log.info({ quoteId: id }, "devis signé");
    return await detail(auth, id);
  });

  app.post("/quotes/:id/accept", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    let r: Awaited<ReturnType<typeof acceptQuote>>;
    try {
      r = await run(authOf(request), (tx) => acceptQuote(tx, id));
    } catch (e) {
      if (e instanceof QuoteStockError) return reply.code(409).send({ error: "STOCK_HORS_BORNES" });
      throw e;
    }
    return "error" in r ? fail(reply, r.error) : acceptResultDtoSchema.parse(r);
  });

  for (const [path, fn] of [
    ["refuse", refuseQuote],
    ["cancel", cancelQuote],
  ] as const) {
    app.post(`/quotes/:id/${path}`, { config: ADMIN_ONLY }, async (request, reply) => {
      const id = idOf(request.params, reply);
      if (!id) return reply;
      const auth = authOf(request);
      const r = await run(auth, (tx) => fn(tx, id));
      return r === "OK" ? await detail(auth, id) : fail(reply, r);
    });
  }

  app.post("/quotes/:id/correct", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    const r = await run(auth, (tx) => correctQuote(tx, id, auth.userId));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(await detail(auth, r.id));
  });

  /** Envoi au client (T2.2 étape 2, ADR-027) : texte proposé, adresse de la fiche client, nom de la pièce jointe. */
  app.get("/quotes/:id/email-draft", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    const r = await run(auth, async (tx) => getQuoteEmailDraft(tx, id, await todayFor(tx, deps.now()), auth.userId));
    return "error" in r ? fail(reply, r.error) : quoteEmailDraftSchema.parse(r);
  });

  /**
   * Prépare l'envoi (action « à valider », niveau 2) ; l'écran la valide aussitôt par `POST /actions/:id/approve`
   * avec l'empreinte renvoyée. Rien ne part sans cette validation, puis 5 s d'annulation.
   */
  app.post("/quotes/:id/email", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const body = quoteEmailRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => prepareQuoteEmail(tx, { orgId: auth.orgId, userId: auth.userId, quoteId: id, req: body.data }));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(quoteEmailResponseSchema.parse(r));
  });

  /** Le PDF tel qu'il a été signé : ses octets sont ceux dont l'empreinte est au journal. */
  app.get("/quotes/:id/pdf", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const doc = await run(authOf(request), (tx) => getQuotePdf(tx, id));
    if (!doc) return fail(reply, "INTROUVABLE");
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `attachment; filename="${doc.number}.pdf"`)
      .header("cache-control", "no-store")
      .send(doc.pdf);
  });
}
