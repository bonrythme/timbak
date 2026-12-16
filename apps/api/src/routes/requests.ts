import {
  countNewRequests,
  createClient,
  createDraft,
  getCatalogItem,
  getClient,
  getQuoteSettings,
  getRequest,
  insertClientRequest,
  linkRequestQuote,
  listRequests,
  lockRequest,
  openRequestReplies,
  createPendingAction,
  organizations,
  withdrawPendingAction,
  orgTerritory,
  saveContact,
  saveLight,
  setRequestStatus,
  withOrgContext,
  type ClientRequestRow,
  type Db,
  type OrgContext,
  type RequestStatus,
  type Role,
  type Tx,
} from "@timbak/db";
import {
  clientInputSchema,
  clientRequestDetailSchema,
  clientRequestListItemSchema,
  isWholeForUnit,
  lightDetailSchema,
  localDate,
  pasteRequestSchema,
  quoteDraftInputSchema,
  requestContactInputSchema,
  requestReplyInputSchema,
  requestReplyNextSchema,
  requestReplyProposalSchema,
  requestReplyText,
  slotText,
  storedRequestFormSchema,
  TERRITORY_TIMEZONE,
  UNIT_LABELS,
  wishedWindow,
  type ClientRequestDetail,
  type LightDetail,
  type QuoteLineInput,
  type RequestReplyProposal,
  type RequestReplySlot,
  type StockUnit,
} from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { evaluateRequest, toLocalSlot } from "../requests/evaluate.js";
import type { RequestEnqueue } from "../requests/jobs.js";

/*
 * Demandes entrantes, côté dirigeant (T4.1 étape 2, ADR-045). Le salarié n'y a jamais accès (403) ; la RLS de 0030
 * garde l'entreprise. Ce qui vient du client ou de l'assistant n'est jamais envoyé sans le dirigeant.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ etat: z.enum(["actives", "ignorees"]).default("actives") });
const unitLabel = (u: string | null) => (u && Object.hasOwn(UNIT_LABELS, u) ? UNIT_LABELS[u as StockUnit].plural : u);

/** Résumé d'une ligne de liste : début du texte du client, sinon les articles cochés. */
function summaryOf(r: ClientRequestRow, detail: LightDetail | null): string {
  const text = r.wanted.replace(/\s+/g, " ").trim();
  if (text) return Array.from(text).length > 120 ? `${Array.from(text).slice(0, 119).join("")}…` : text;
  const labels = detail?.lines.map((l) => l.label) ?? [];
  return labels.length ? labels.join(", ") : "Demande sans précision";
}

const parsedDetail = (v: unknown): LightDetail | null => {
  const d = lightDetailSchema.safeParse(v);
  return d.success ? d.data : null;
};

/** Adresse sur une ligne → champs de la fiche client, si elle finit par « code postal + ville ». */
function splitAddress(a: string | null): { addressLine1: string | null; postalCode: string | null; city: string | null } {
  if (!a) return { addressLine1: null, postalCode: null, city: null };
  const m = /^(.*?)[,\s]+(\d{5})\s+([^\d,]{1,80})$/.exec(a.trim());
  const line1 = (m ? m[1]! : a).trim().slice(0, 120) || null;
  return m ? { addressLine1: line1, postalCode: m[2]!, city: m[3]!.trim() } : { addressLine1: line1, postalCode: null, city: null };
}

export interface RequestsDeps {
  db: Db;
  now: () => Date;
  /** Lecture par l'assistant ; absente = assistant indisponible (le texte reste lisible). */
  requestEnqueue: RequestEnqueue | null;
}

export function requestRoutes(app: FastifyInstance, deps: RequestsDeps): void {
  const run = <T>(a: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext(deps.db, ctxOf(a), fn);

  /** Fiche complète ; la couleur et le créneau sont recalculés (jamais un créneau passé ou pris). */
  async function detailOf(tx: Tx, id: string): Promise<ClientRequestDetail | null> {
    if (!(await getRequest(tx, id))) return null;
    await evaluateRequest(tx, id, deps.now());
    const r = await getRequest(tx, id);
    if (!r) return null;
    const form = r.form ? storedRequestFormSchema.safeParse(r.form) : null;
    const formItems: ClientRequestDetail["formItems"] = [];
    if (form?.success) {
      for (const it of form.data.items) {
        const row = await getCatalogItem(tx, it.itemId);
        formItems.push({ label: row?.label ?? "Article retiré du catalogue", qty: it.qty, unit: unitLabel(row?.unit ?? null) });
      }
    }
    const client = r.clientId ? await getClient(tx, r.clientId) : null;
    return clientRequestDetailSchema.parse({
      id: r.id,
      source: r.source,
      receivedAt: r.receivedAt.toISOString(),
      timeZone: TERRITORY_TIMEZONE[await orgTerritory(tx)],
      status: r.status,
      readingState: r.readingState,
      contact: r.contact,
      contactConfirmed: r.contactConfirmed,
      wanted: r.wanted,
      formItems,
      wished: { kind: r.wishedKind, date: r.wishedDate, from: r.wishedFrom, to: r.wishedTo },
      light: r.light,
      detail: parsedDetail(r.lightDetail),
      quoteId: r.quoteId,
      clientId: r.clientId,
      clientName: client?.name ?? null,
      attachmentsCount: r.attachmentsCount,
    });
  }

  app.get("/requests", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = listQuery.safeParse(request.query);
    if (!q.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const { rows, timeZone } = await run(authOf(request), async (tx) => ({
      rows: await listRequests(tx, { ignored: q.data.etat === "ignorees" }),
      timeZone: TERRITORY_TIMEZONE[await orgTerritory(tx)],
    }));
    return rows.map((r) =>
      clientRequestListItemSchema.parse({
        id: r.id,
        source: r.source,
        receivedAt: r.receivedAt.toISOString(),
        timeZone,
        name: r.contact.name,
        summary: summaryOf(r, parsedDetail(r.lightDetail)),
        status: r.status,
        readingState: r.readingState,
        light: r.light,
        attachmentsCount: r.attachmentsCount,
      }),
    );
  });

  /** Carte d'accueil « N nouvelles demandes » (sans pastille rouge). */
  app.get("/requests/count", { config: ADMIN_ONLY }, async (request) => ({ nouvelles: await run(authOf(request), (tx) => countNewRequests(tx)) }));

  app.get("/requests/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const d = await run(authOf(request), (tx) => detailOf(tx, p.data.id));
    return d ?? reply.code(404).send({ error: "INTROUVABLE" });
  });

  const transitions: [string, RequestStatus, RequestStatus[]][] = [
    ["open", "A_TRAITER", ["NOUVELLE"]],
    ["ignore", "IGNOREE", ["NOUVELLE", "A_TRAITER"]],
    ["reopen", "A_TRAITER", ["IGNOREE"]],
  ];
  for (const [path, to, from] of transitions) {
    app.post(`/requests/:id/${path}`, { config: ADMIN_ONLY }, async (request, reply) => {
      const p = idParams.safeParse(request.params);
      if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
      const r = await run(authOf(request), async (tx) => {
        const cur = await lockRequest(tx, p.data.id);
        if (!cur) return null;
        // Ouvrir une demande déjà ouverte ou traitée ne change rien (l'écran l'appelle à chaque ouverture).
        if (!(await setRequestStatus(tx, cur.id, to, from)) && path !== "open") return "ETAT";
        return detailOf(tx, cur.id);
      });
      if (r === null) return reply.code(404).send({ error: "INTROUVABLE" });
      if (r === "ETAT") return reply.code(409).send({ error: "ETAT_CHANGE" });
      return r;
    });
  }

  /** Le dirigeant vérifie ou corrige les coordonnées : elles deviennent confirmées (lui seul le fait). */
  app.put("/requests/:id/contact", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    const body = requestContactInputSchema.safeParse(request.body);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const r = await run(authOf(request), async (tx) => ((await saveContact(tx, p.data.id, body.data, true)) ? detailOf(tx, p.data.id) : null));
    return r ?? reply.code(404).send({ error: "INTROUVABLE" });
  });

  /** Fiche client créée depuis des coordonnées confirmées seulement. */
  async function clientFrom(tx: Tx, r: ClientRequestRow, userId: string): Promise<string | null | "A_CONFIRMER" | "INCOMPLET"> {
    if (r.clientId) return r.clientId;
    if (!r.contactConfirmed || !r.contact.name) return "A_CONFIRMER";
    const input = clientInputSchema.safeParse({ name: r.contact.name, email: r.contact.email, phone: r.contact.phone, addressLine2: null, ...splitAddress(r.contact.address) });
    if (!input.success) return "INCOMPLET";
    const c = await createClient(tx, input.data, userId);
    return c.id;
  }

  app.post("/requests/:id/client", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const r = await run(a, async (tx) => {
      const cur = await lockRequest(tx, p.data.id);
      if (!cur) return null;
      const id = await clientFrom(tx, cur, a.userId);
      if (id === "A_CONFIRMER" || id === "INCOMPLET" || id === null) return id ?? "A_CONFIRMER";
      await saveLight(tx, cur.id, cur.light ?? "ROUGE", cur.lightDetail, id);
      return detailOf(tx, cur.id);
    });
    if (r === null) return reply.code(404).send({ error: "INTROUVABLE" });
    if (r === "A_CONFIRMER") return reply.code(409).send({ error: "COORDONNEES_A_CONFIRMER" });
    if (r === "INCOMPLET") return reply.code(409).send({ error: "COORDONNEES_INCOMPLETES" });
    return reply.code(201).send(r);
  });

  /**
   * [Préparer le devis] : brouillon aux prix du catalogue (jamais venus de la lecture), créneau recalculé dans la note.
   * Une seule fois (demande verrouillée) : un deuxième appel rend le même devis.
   */
  app.post("/requests/:id/quote", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    type Out = { status: 404 | 409; error: string } | { quoteId: string; created: boolean };
    const r = await run(a, async (tx): Promise<Out> => {
      const cur = await lockRequest(tx, p.data.id);
      if (!cur) return { status: 404, error: "INTROUVABLE" };
      if (cur.quoteId) return { quoteId: cur.quoteId, created: false };
      const ev = await evaluateRequest(tx, cur.id, deps.now());
      // Jamais bloqué (demande de Nicolas, 16/12) : « à préciser » ou « à lire vous-même » donnent un brouillon avec les
      // seules lignes reconnues (ou vide), à compléter par le dirigeant. Seule une lecture en cours fait attendre.
      if (!ev && (cur.readingState === "A_LIRE" || cur.readingState === "EN_COURS")) return { status: 409, error: "A_LIRE" };
      const lines: QuoteLineInput[] = [];
      for (const l of ev?.detail.lines ?? []) {
        const row = l.itemId ? await getCatalogItem(tx, l.itemId) : null;
        // Ligne inconnue ou quantité à préciser : laissée de côté, jamais de prix ni de quantité inventés.
        if (!row || l.qtyMilli === null || !isWholeForUnit(l.qtyMilli, row.unit)) continue;
        lines.push({ catalogItemId: row.id, label: row.label, unit: row.unit, qtyMilli: l.qtyMilli, unitPriceCents: row.unitPriceCents, vatCategory: row.vatCategory });
      }
      const client = await clientFrom(tx, cur, a.userId);
      const clientId = typeof client === "string" && client !== "A_CONFIRMER" && client !== "INCOMPLET" ? client : null;
      const notes = [
        ev && ev.result.light !== "ROUGE" && ev.detail.slot ? `Créneau possible : ${slotText(ev.detail.slot)}.` : null,
        ev?.result.light === "ORANGE" && ev.detail.reason === "STOCK" && !ev.detail.restockKnown ? "Délai de livraison à confirmer." : null,
      ].filter((n): n is string => n !== null);
      const settings = await getQuoteSettings(tx);
      const draft = quoteDraftInputSchema.safeParse({ clientId, site: cur.contactConfirmed ? cur.contact.address : null, note: notes.join("\n") || null, validityDays: settings.validityDays, depositBp: settings.depositBp, lines });
      if (!draft.success) return { status: 409, error: "A_PRECISER" };
      const created = await createDraft(tx, draft.data, a.userId);
      if ("error" in created) return { status: 409, error: "A_PRECISER" };
      await linkRequestQuote(tx, cur.id, created.id, clientId);
      return { quoteId: created.id, created: true };
    });
    if ("status" in r) return reply.code(r.status).send({ error: r.error });
    return reply.code(r.created ? 201 : 200).send({ quoteId: r.quoteId });
  });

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

  /**
   * Réponse proposée au client (T4.1 PR 2b) : créneau recalculé à l'instant (jamais passé ni pris), ou la question
   * filtrée de l'assistant. Rien n'est créé : le dirigeant relit et retouche avant [Mettre à valider].
   */
  async function replyProposal(tx: Tx, id: string): Promise<RequestReplyProposal | "INTROUVABLE" | "EMAIL_A_CONFIRMER"> {
    const r = await getRequest(tx, id);
    if (!r) return "INTROUVABLE";
    if (!r.contactConfirmed || !r.contact.email) return "EMAIL_A_CONFIRMER";
    const ev = await evaluateRequest(tx, id, deps.now());
    const territory = await orgTerritory(tx);
    const utc = ev && "slot" in ev.result && ev.result.slot ? ev.result.slot : null;
    const slot: RequestReplySlot | null =
      utc && ev?.result.light !== "ROUGE"
        ? { ...toLocalSlot(utc, territory), ...(ev?.detail.slot?.jours ? { jours: ev.detail.slot.jours } : {}), startsAt: utc.start.toISOString(), endsAt: utc.end.toISOString() }
        : null;
    const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName }).from(organizations);
    const t = requestReplyText({ name: r.contact.name, light: ev?.result.light ?? null, slot, question: ev?.detail.question ?? null, signature: org?.legalName || org?.name || "" });
    return requestReplyProposalSchema.parse({ kind: t.kind, to: r.contact.email, toName: r.contact.name, subject: t.subject, text: t.text, slot });
  }
  const proposalError = (reply: FastifyReply, e: "INTROUVABLE" | "EMAIL_A_CONFIRMER") => reply.code(e === "INTROUVABLE" ? 404 : 400).send({ error: e });

  app.get("/requests/:id/reply", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const r = await run(authOf(request), (tx) => replyProposal(tx, p.data.id));
    return typeof r === "string" ? proposalError(reply, r) : r;
  });

  /**
   * [Mettre à valider] : crée l'action `REQUEST_REPLY` (niveau 2) avec l'objet et le texte relus par le dirigeant, et
   * le créneau recalculé : s'il n'est plus celui relu → 409 CRENEAU_PRIS (l'écran recharge la proposition). Une
   * réponse précédente pas encore validée est retirée ; une réponse validée pas encore partie → 409 REPONSE_EN_COURS.
   */
  app.post("/requests/:id/reply", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const body = requestReplyInputSchema.safeParse(request.body);
    type Out = { status: 400 | 404 | 409; error: string } | { actionId: string; payloadSha256: string };
    const r = await run(a, async (tx): Promise<Out> => {
      if (!(await lockRequest(tx, p.data.id))) return { status: 404, error: "INTROUVABLE" };
      const proposal = await replyProposal(tx, p.data.id);
      if (proposal === "INTROUVABLE") return { status: 404, error: proposal };
      if (proposal === "EMAIL_A_CONFIRMER") return { status: 400, error: proposal };
      if (!body.success) return { status: 400, error: "DONNEES_INVALIDES" };
      if ((proposal.slot?.startsAt ?? null) !== body.data.slotStartsAt) return { status: 409, error: "CRENEAU_PRIS" };
      const open = await openRequestReplies(tx, p.data.id);
      if (open.some((x) => x.status !== "PENDING_APPROVAL")) return { status: 409, error: "REPONSE_EN_COURS" };
      // Validée entre la lecture et le retrait (relecture Fable) : on ne crée pas une 2e réponse.
      for (const x of open) if (!(await withdrawPendingAction(tx, x.id))) return { status: 409, error: "REPONSE_EN_COURS" };
      const payload = { requestId: p.data.id, to: proposal.to, ...(proposal.toName ? { toName: proposal.toName.slice(0, 100) } : {}), subject: body.data.subject, text: body.data.text, slot: proposal.slot };
      const created = await createPendingAction(tx, { orgId: a.orgId, kind: "REQUEST_REPLY", payload, source: "demande" });
      return { actionId: created.id, payloadSha256: created.payloadSha256 };
    });
    if ("status" in r) return reply.code(r.status).send({ error: r.error });
    return reply.code(201).send(r);
  });

  /** [Proposer le créneau suivant] après un 409 CRENEAU_PRIS : retire la réponse en attente, rend la nouvelle proposition. */
  app.post("/requests/:id/reply/next", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const body = requestReplyNextSchema.safeParse(request.body);
    type Out = { status: 400 | 404 | 409; error: string } | { proposal: RequestReplyProposal };
    const r = await run(a, async (tx): Promise<Out> => {
      if (!(await lockRequest(tx, p.data.id))) return { status: 404, error: "INTROUVABLE" };
      if (!body.success) return { status: 400, error: "DONNEES_INVALIDES" };
      const open = await openRequestReplies(tx, p.data.id);
      const target = open.find((x) => x.id === body.data.actionId);
      if (!target || target.status !== "PENDING_APPROVAL" || !(await withdrawPendingAction(tx, target.id))) return { status: 409, error: "DEJA_TRAITEE" };
      const proposal = await replyProposal(tx, p.data.id);
      if (proposal === "INTROUVABLE") return { status: 404, error: proposal };
      if (proposal === "EMAIL_A_CONFIRMER") return { status: 400, error: proposal };
      return { proposal };
    });
    if ("status" in r) return reply.code(r.status).send({ error: r.error });
    return r.proposal;
  });
}
