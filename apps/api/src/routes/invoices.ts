import {
  InvoiceStockError,
  cancelPayment,
  correctInvoice,
  createInvoiceDraft,
  deleteInvoiceDraft,
  draftDepositFromQuote,
  draftFromQuote,
  getInvoice,
  getInvoiceEmailDraft,
  getInvoicePdf,
  getInvoiceSettingsDto,
  issueCreditNote,
  issueInvoice,
  listInvoices,
  outgoingForInvoices,
  prepareInvoiceEmail,
  queueOutgoing,
  settleOutgoing,
  putInvoiceSettings,
  recordPayment,
  reminderCandidates,
  saveDepositDraft,
  setRemindersStopped,
  saveInvoiceDraft,
  setCounterStart,
  withOrgContext,
  type Db,
  type IssueDeps,
  type OrgContext,
  type Role,
  type Tx,
  invoices,
} from "@timbak/db";
import {
  remindersMissingEmailSchema,
  remindersStopRequestSchema,
  counterStartSchema,
  creditNoteRequestSchema,
  depositDraftInputSchema,
  invoiceDetailDtoSchema,
  invoiceEmailDraftSchema,
  invoiceDraftInputSchema,
  invoiceListDtoSchema,
  invoiceSettingsDtoSchema,
  invoiceSettingsSchema,
  issueRequestSchema,
  paymentRequestSchema,
  quoteEmailRequestSchema,
  quoteEmailResponseSchema,
  explainValidation,
  outgoingLabel,
  type FrozenInvoice,
} from "@timbak/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import type { EinvoiceQueue } from "../einvoice/bull-einvoice.js";
import { decideRoute, enInvoiceOf } from "../einvoice/outgoing-input.js";
import type { EInvoicePlatform } from "../providers/einvoice.js";
import { todayFor } from "./tax-data.js";

/**
 * Factures et avoirs (T2.3, ADR-028). Dirigeant uniquement ; la base le garantit aussi (RLS entreprise + rôle).
 * Émission, avoir, correction et paiement ne passent que par ces routes, au clic du dirigeant connecté : aucun outil
 * de l'assistant n'y a accès (niveau 3, CLAUDE.md §6). Journaux : identifiants seulement.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });
const paymentParams = z.object({ id: z.uuid(), pid: z.uuid() });

export interface InvoiceDeps {
  db: Db;
  now: () => Date;
  buildPdf: IssueDeps["buildPdf"];
  /** Envoi électronique (T2.4 étape 3b, ADR-033) ; absent = factures envoyées par email seulement. */
  einvoice?: { platform: EInvoicePlatform | null; tokenKey: Buffer; queue: EinvoiceQueue | null };
}

/** Raison montrée quand l'annuaire n'a pas répondu à l'émission (le dirigeant peut renvoyer à la main). */
const DIRECTORY_DOWN = "La plateforme n'a pas répondu au moment de l'émission.";
/** Transaction d'essai annulée exprès (vérification à blanc) : rien n'est gardé, aucun numéro consommé. */
class TrialRollback extends Error {
  constructor(readonly frozen: FrozenInvoice, readonly pdf: Uint8Array) {
    super("essai annulé");
  }
}

const STATUS: Record<string, number> = {
  INTROUVABLE: 404,
  CLIENT_ANONYMISE: 409,
  CLIENT_INTROUVABLE: 400,
  ARTICLE_INTROUVABLE: 400,
  TOTAL_TROP_GRAND: 400,
  QUANTITE_TROP_GRANDE: 400,
  PAIEMENT_INTROUVABLE: 404,
};
const fail = (reply: FastifyReply, error: string) => reply.code(STATUS[error] ?? 409).send({ error });

export function invoiceRoutes(app: FastifyInstance, deps: InvoiceDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  const idOf = (params: unknown, reply: FastifyReply): string | null => {
    const p = idParams.safeParse(params);
    if (!p.success) {
      void reply.code(404).send({ error: "INTROUVABLE" });
      return null;
    }
    return p.data.id;
  };
  const detail = async (auth: AuthContext, id: string) => {
    const i = await run(auth, async (tx) => getInvoice(tx, id, await todayFor(tx, deps.now())));
    return i ? invoiceDetailDtoSchema.parse(i) : null;
  };
  /** Un mouvement de stock hors bornes annule toute l'émission : message précis, rien n'est émis. */
  const guarded = async <T>(fn: () => Promise<T>): Promise<T | { error: "STOCK_HORS_BORNES" }> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof InvoiceStockError) return { error: "STOCK_HORS_BORNES" };
      throw e;
    }
  };

  const ein = deps.einvoice;
  const routeDeps = { db: deps.db, platform: ein?.platform ?? null, tokenKey: ein?.tokenKey ?? Buffer.alloc(32), now: deps.now };
  /** Dépôt demandé dans la transaction d'émission : mis en file aussitôt après ; file injoignable → repris à la lecture. */
  const startDeposit = async (orgId: string, outgoingId: string | null) => {
    if (outgoingId) await ein?.queue?.scheduleDeposit(orgId, outgoingId).catch(() => {});
  };

  /** Un avoir suit sa facture : déposé par la plateforme si, et seulement si, la facture d'origine l'a été. */
  const followDeposit = async (tx: Tx, originalId: string, avoirId: string, userId: string): Promise<string | null> => {
    if (!ein?.platform) return null;
    const orig = (await outgoingForInvoices(tx, [originalId])).get(originalId);
    if (orig?.state !== "DEPOSEE") return null;
    // Facture rejetée par la plateforme (même après dépôt) : jamais arrivée chez le client, son avoir reste interne (14/12).
    if (outgoingLabel(orig.state, orig.codes) === "REJETEE") return null;
    const q = await queueOutgoing(tx, avoirId, userId, deps.now());
    return "error" in q ? null : q.id;
  };

  // ------------------------------------------------------------ Réglages

  app.get("/invoice-settings", { config: ADMIN_ONLY }, async (request) =>
    invoiceSettingsDtoSchema.parse(await run(authOf(request), async (tx) => getInvoiceSettingsDto(tx, Number((await todayFor(tx, deps.now())).slice(0, 4))))),
  );

  app.put("/invoice-settings", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = invoiceSettingsSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    return invoiceSettingsDtoSchema.parse(
      await run(authOf(request), async (tx) => {
        await putInvoiceSettings(tx, body.data);
        return getInvoiceSettingsDto(tx, Number((await todayFor(tx, deps.now())).slice(0, 4)));
      }),
    );
  });

  /** Numéro de départ de l'année en cours (série des factures), une seule fois avant la première facture. */
  app.post("/invoice-settings/counter-start", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = counterStartSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const r = await run(authOf(request), async (tx) => {
      const year = Number((await todayFor(tx, deps.now())).slice(0, 4));
      const res = await setCounterStart(tx, { series: "F", year, lastNumber: body.data.lastNumber });
      return res === "OK" ? getInvoiceSettingsDto(tx, year) : res;
    });
    return typeof r === "string" ? fail(reply, r) : invoiceSettingsDtoSchema.parse(r);
  });

  // ------------------------------------------------------------ Brouillons et lecture

  app.get("/invoices", { config: ADMIN_ONLY }, async (request) =>
    invoiceListDtoSchema.parse({ invoices: await run(authOf(request), async (tx) => listInvoices(tx, await todayFor(tx, deps.now()))) }),
  );

  app.post("/invoices", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = invoiceDraftInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => createInvoiceDraft(tx, body.data, auth.userId));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(await detail(auth, r.id));
  });

  /** « Facturer ce devis » : brouillon recopié du devis accepté (un seul à la fois). */
  app.post("/quotes/:id/invoice", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    const r = await run(auth, async (tx) => draftFromQuote(tx, id, auth.userId, await todayFor(tx, deps.now())));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(await detail(auth, r.id));
  });

  /** « Demander un acompte » : brouillon de facture d'acompte sur un devis accepté (plusieurs possibles). */
  app.post("/quotes/:id/deposit-invoice", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    const r = await run(auth, async (tx) => draftDepositFromQuote(tx, id, auth.userId, await todayFor(tx, deps.now())));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(await detail(auth, r.id));
  });

  app.get("/invoices/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    return (await detail(authOf(request), id)) ?? fail(reply, "INTROUVABLE");
  });

  app.put("/invoices/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    // Facture d'acompte : on enregistre son mode (devis, pourcentage ou montant), jamais des lignes.
    const isDeposit = typeof request.body === "object" && request.body !== null && "mode" in request.body;
    if (isDeposit) {
      const dep = depositDraftInputSchema.safeParse(request.body);
      if (!dep.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
      const r = await run(auth, (tx) => saveDepositDraft(tx, id, dep.data));
      return r === "OK" ? await detail(auth, id) : fail(reply, r);
    }
    const body = invoiceDraftInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const r = await run(auth, (tx) => saveInvoiceDraft(tx, id, body.data));
    return r === "OK" ? await detail(auth, id) : fail(reply, r);
  });

  app.post("/invoices/:id/discard", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const r = await run(authOf(request), (tx) => deleteInvoiceDraft(tx, id));
    return r === "OK" ? reply.code(204).send() : fail(reply, r);
  });

  // ------------------------------------------------------------ Niveau 3 : clic du dirigeant uniquement

  app.post("/invoices/:id/issue", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const seen = issueRequestSchema.safeParse(request.body);
    if (!seen.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    // Étape 3b : l'annuaire est lu AVANT la transaction (jamais d'appel réseau sous le verrou du compteur ou du stock).
    const before = await detail(auth, id);
    const decision = before?.status === "BROUILLON" ? await decideRoute(routeDeps, auth.orgId, { kind: before.client?.kind ?? null, siren: before.client?.siren ?? null }) : null;
    let outgoingId: string | null = null;
    const r = await guarded(() =>
      run(auth, async (tx) => {
        const issued = await issueInvoice(tx, id, { now: deps.now(), userId: auth.userId, seen: seen.data, buildPdf: deps.buildPdf });
        if ("error" in issued || !decision || decision.route === "EMAIL") return issued;
        const q = await queueOutgoing(tx, id, auth.userId, deps.now());
        if ("error" in q) return issued;
        if (decision.route === "A_VERIFIER") await settleOutgoing(tx, q.id, { failed: DIRECTORY_DOWN }, deps.now());
        else outgoingId = q.id;
        return issued;
      }),
    );
    const res = r;
    if ("error" in res) return fail(reply, res.error);
    request.log.info({ invoiceId: id, einvoice: decision?.route ?? "EMAIL" }, "facture émise");
    await startDeposit(auth.orgId, outgoingId);
    return await detail(auth, id);
  });

  /**
   * Vérification à blanc (étape 3b) : la facture est émise dans une transaction aussitôt annulée (aucun numéro
   * consommé, rien gardé), puis ses données officielles sont vérifiées par la plateforme, hors transaction.
   */
  app.post("/invoices/:id/einvoice-check", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const seen = issueRequestSchema.safeParse(request.body);
    if (!seen.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const d = await detail(auth, id);
    if (!d) return fail(reply, "INTROUVABLE");
    if (d.status !== "BROUILLON") return fail(reply, "PAS_UN_BROUILLON");
    const decision = await decideRoute(routeDeps, auth.orgId, { kind: d.client?.kind ?? null, siren: d.client?.siren ?? null });
    // Branchée mais client absent de l'annuaire : l'aperçu le dit (« envoyez-la par email »).
    const outsideDirectory = decision.route === "EMAIL" && decision.connSiren !== null;
    if (decision.route !== "PLATEFORME" || !ein?.platform || !decision.tokens || !decision.connSiren) return { route: decision.route, problems: [], outsideDirectory };
    let trial: TrialRollback | null = null;
    try {
      await guarded(() =>
        run(auth, async (tx) => {
          let captured: { frozen: FrozenInvoice; pdf: Uint8Array } | null = null;
          const r = await issueInvoice(tx, id, {
            now: deps.now(),
            userId: auth.userId,
            seen: seen.data,
            buildPdf: async (frozen) => {
              const pdf = await deps.buildPdf(frozen);
              captured = { frozen, pdf };
              return pdf;
            },
          });
          if ("error" in r || !captured) return r;
          const c: { frozen: FrozenInvoice; pdf: Uint8Array } = captured;
          throw new TrialRollback(c.frozen, c.pdf);
        }),
      );
    } catch (e) {
      if (!(e instanceof TrialRollback)) throw e;
      trial = e;
    }
    // Émission refusée telle quelle (blocage, facture changée) : l'aperçu le montre déjà ; rien à vérifier.
    if (!trial) return { route: decision.route, problems: [], outsideDirectory };
    const v = await ein.platform.validate(decision.tokens, enInvoiceOf(trial.frozen, decision.env, decision.connSiren, "PROVISOIRE"), trial.pdf);
    if ("error" in v) return { route: "A_VERIFIER", problems: [], outsideDirectory };
    if (!v.ok) request.log.info({ invoiceId: id, count: v.messages.length }, "vérification à blanc refusée");
    return { route: decision.route, problems: v.ok ? [] : explainValidation(v.messages), outsideDirectory };
  });

  /** « Envoyer par la plateforme » : nouvel essai après « pas envoyée », ou facture émise avant le branchement. */
  app.post("/invoices/:id/einvoice/send", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    const d = await detail(auth, id);
    if (!d || d.status === "BROUILLON") return fail(reply, "INTROUVABLE");
    const decision = await decideRoute(routeDeps, auth.orgId, { kind: d.client?.kind ?? null, siren: d.client?.siren ?? null });
    if (!decision.connSiren) return fail(reply, "NON_BRANCHEE");
    if (decision.route === "EMAIL") return fail(reply, "CLIENT_HORS_ANNUAIRE");
    const q = await run(auth, (tx) => queueOutgoing(tx, id, auth.userId, deps.now()));
    if ("error" in q) return fail(reply, q.error);
    await startDeposit(auth.orgId, q.id);
    return reply.code(202).send({ ok: true });
  });

  app.post("/invoices/:id/credit-notes", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const body = creditNoteRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    let outgoingId: string | null = null;
    const r = await guarded(() =>
      run(auth, async (tx) => {
        const c = await issueCreditNote(tx, id, body.data, { now: deps.now(), userId: auth.userId, buildPdf: deps.buildPdf });
        if (!("error" in c)) outgoingId = await followDeposit(tx, id, c.id, auth.userId);
        return c;
      }),
    );
    const res = r;
    if ("error" in res) return fail(reply, res.error);
    request.log.info({ invoiceId: id, creditNoteId: res.id }, "avoir émis");
    await startDeposit(auth.orgId, outgoingId);
    return reply.code(201).send(await detail(auth, res.id));
  });

  /** « Corriger cette facture » : avoir de tout le reste, puis copie en brouillon (renvoyée). */
  app.post("/invoices/:id/correct", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    let outgoingId: string | null = null;
    const r = await guarded(() =>
      run(auth, async (tx) => {
        const c = await correctInvoice(tx, id, { now: deps.now(), userId: auth.userId, buildPdf: deps.buildPdf });
        if ("error" in c) return c;
        const [avoir] = await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.number, c.creditNoteNumber));
        if (avoir) outgoingId = await followDeposit(tx, id, avoir.id, auth.userId);
        return c;
      }),
    );
    const res = r;
    if ("error" in res) return fail(reply, res.error);
    request.log.info({ invoiceId: id, draftId: res.draftId }, "facture corrigée");
    await startDeposit(auth.orgId, outgoingId);
    return reply.code(201).send(await detail(auth, res.draftId));
  });

  app.post("/invoices/:id/payments", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const body = paymentRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => recordPayment(tx, id, body.data, auth.userId));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(await detail(auth, id));
  });

  app.post("/invoices/:id/payments/:pid/cancel", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = paymentParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => cancelPayment(tx, p.data.id, p.data.pid, auth.userId));
    return r === "OK" ? await detail(auth, p.data.id) : fail(reply, r);
  });

  /** Relances d'impayé (T2.5, ADR-035) : « Ne plus relancer cette facture » / « Reprendre les relances ». */
  app.put("/invoices/:id/reminders", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const body = remindersStopRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => setRemindersStopped(tx, id, body.data.stopped, auth.userId));
    return r === "OK" ? reply.code(204).send() : fail(reply, r);
  });

  /** Carte d'accueil « relance attend l'email du client » : exactement la sélection de la préparation (ajustement 3). */
  app.get("/reminders/missing-email", { config: ADMIN_ONLY }, async (request) =>
    remindersMissingEmailSchema.parse({
      items: (await run(authOf(request), async (tx) => reminderCandidates(tx, await todayFor(tx, deps.now()))))
        .filter((c) => c.to === null)
        .slice(0, 100)
        .map((c) => ({ invoiceId: c.invoiceId, number: c.number, clientId: c.clientId })),
    }),
  );

  /** Envoi au client (ADR-028, comme le devis) : texte proposé, adresse de la fiche client, nom de la pièce jointe. */
  app.get("/invoices/:id/email-draft", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const auth = authOf(request);
    const r = await run(auth, async (tx) => getInvoiceEmailDraft(tx, id, await todayFor(tx, deps.now()), auth.userId));
    return "error" in r ? fail(reply, r.error) : invoiceEmailDraftSchema.parse(r);
  });

  /**
   * Prépare l'envoi (action « à valider », niveau 2) ; l'écran la valide aussitôt par `POST /actions/:id/approve`
   * avec l'empreinte renvoyée. Rien ne part sans cette validation, puis 5 s d'annulation.
   */
  app.post("/invoices/:id/email", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const body = quoteEmailRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => prepareInvoiceEmail(tx, { orgId: auth.orgId, userId: auth.userId, invoiceId: id, req: body.data }));
    if ("error" in r) return fail(reply, r.error);
    return reply.code(201).send(quoteEmailResponseSchema.parse(r));
  });

  /** Le PDF tel qu'il a été émis : ses octets sont ceux dont l'empreinte est au journal. */
  app.get("/invoices/:id/pdf", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = idOf(request.params, reply);
    if (!id) return reply;
    const doc = await run(authOf(request), (tx) => getInvoicePdf(tx, id));
    if (!doc) return fail(reply, "INTROUVABLE");
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `attachment; filename="${doc.number}.pdf"`)
      .header("cache-control", "no-store")
      .send(doc.pdf);
  });
}
