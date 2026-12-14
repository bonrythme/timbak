import { z } from "zod";
import type { B2cPaymentBody, B2cTransactionBody } from "@timbak/shared";
import {
  decimalToCents,
  electronicAddress,
  MAX_EXTERNAL_ID,
  MAX_RECEIVED_FILE_BYTES,
  MAX_SENT_FILE_BYTES,
  type EInvoicePlatform,
  type PlatformError,
  type PlatformTokens,
  type ReportedPayment,
  type ReportedTransaction,
  type ReportFailure,
} from "./einvoice.js";

/**
 * Seul point d'entrée vers SuperPDP, plateforme agréée de facture électronique (CLAUDE.md §8, ADR-015, ADR-032).
 * Documentation officielle relue le 2026-12-14 (api.superpdp.tech/openapi/superpdp.json 1.42.0.beta et articles
 * « Authentification », « Erreurs », « Annuaire ») :
 * - OAuth 2.1, code d'autorisation : /oauth2/authorize et /oauth2/token, aucun scope ; jeton d'accès 30 min,
 *   jeton de renouvellement 1 an, renouvelé à chaque usage (rotation) ; révocation /oauth2/revoke (RFC 7009).
 *   Pré-remplissage : login_hint, superpdp_company_number(+_scheme : fr_siren | sandbox),
 *   superpdp_directory_entry_identifier (fr_siren seulement), superpdp_send_and_receive=receive (inscription
 *   à l'annuaire forcée dans leur parcours). PKCE non documenté : défi S256 toujours envoyé (exigé par OAuth 2.1).
 * - API sous /v1.beta ; listes avec has_after et starting_after_id ; GET /invoices/{id}?format=original|factur-x.
 * - Limites : 20 requêtes/s par adresse, 86 400 par 24 h et par entreprise ; 429 + Retry-After.
 * - Données hébergées en France.
 * Étape 3b (ADR-033), relue le 2026-12-14 : POST /invoices/convert?from=en16931&to=factur-x (multipart invoice + pdf) ;
 * POST /validation_reports (multipart file_name) ; POST /invoices?external_id (≤ 64)&processing_rule=B2B, corps PDF ;
 * aucun filtre external_id en lecture (dépôt incertain tranché en relisant direction=out) ; GET /french_directory/entries
 * ?number=SIREN (is_active, identifiant 0225:…) ; fr:212 avec details[].reported_data (montant MEN, date ; partiel
 * permis depuis le 26/01/2026, forme exacte à confirmer sur le bac à sable). Bac à sable : adresses 315143296_….
 * Étape 3c (ADR-034), relue le 2026-12-14 (OpenAPI 1.42.0.beta inchangée, article « E-reporting ») : POST
 * /b2c_transactions et /b2c_payments, corps { data: [...] }, montants en texte décimal, réponse { data: [{ id, … }] } ;
 * aucun external_id (envoi incertain tranché en relisant les derniers envois, order=desc) ; montants négatifs non
 * décrits (à confirmer sur le bac à sable) ; PATCH /companies { vat_regime, has_vat_on_debits } ; GET /ereportings
 * (order, starting_after_id, limit, role_code ; has_more ; events[].status_code ppf:ereporting…). Données agrégées et
 * transmises par la plateforme au rythme du régime de TVA ; au moins une ligne par jour.
 * Les secrets ne vont jamais dans une adresse ; aucun corps de réponse n'est repris dans une erreur (seuls les
 * messages de validation, faits pour être lus, remontent et sont traduits par le code partagé).
 */
const BASE = "https://api.superpdp.tech";
const TIMEOUT_MS = 20_000;

const tokenSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1), expires_in: z.number().int().positive() });
const sessionSchema = z.object({ company_verification_status: z.enum(["verified", "needs_review", "failed"]) });
const companySchema = z.object({ id: z.number().int(), number: z.string() });
const directorySchema = z.object({ data: z.array(z.object({ identifier: z.string(), status: z.string() })) });
/** Pages lues ligne par ligne : une ligne étrange ne bloque jamais la page (ni la lecture des suivantes). */
const pageSchema = z.object({ has_after: z.boolean(), data: z.array(z.unknown()) });
const idOnly = z.object({ id: z.number().int().positive() });
const invoiceRow = z.object({ id: z.number().int().positive(), created_at: z.string(), direction: z.enum(["in", "out"]), en_invoice: z.unknown().optional() });
const eventRow = z.object({
  id: z.number().int(),
  invoice_id: z.number().int(),
  status_code: z.string(),
  created_at: z.string(),
  details: z.array(z.object({ reason: z.string().optional(), notes: z.array(z.object({ contents: z.array(z.object({ content: z.string() })).optional() })).optional() }).passthrough()).nullish().catch(null),
});
const frenchDirectorySchema = z.object({ data: z.array(z.object({ identifier: z.string(), is_active: z.boolean() })) });
const outRow = z.object({ id: z.number().int().positive(), direction: z.literal("out"), external_id: z.string().nullish(), created_at: z.string() });
const sentSchema = z.object({ id: z.number().int().positive() });
const koSchema = z.object({ message: z.string() });
const reportSchema = z.object({
  data: z.array(z.object({ is_valid: z.boolean(), error: z.string().nullish(), subreports: z.array(z.object({ failures: z.array(z.object({ message: z.string() })).nullish() })).nullish() })).min(1),
});
const eventSchema = z.object({ id: z.number().int() });
const idsSchema = z.object({ data: z.array(z.object({ id: z.number().int().positive() })) });
const listSchema = z.object({ data: z.array(z.unknown()) });
const dec = z.string().transform((v, ctx) => {
  const c = decimalToCents(v);
  if (c === null) ctx.addIssue({ code: "custom", message: "décimal" });
  return c ?? 0;
});
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const txRow = z.object({
  id: z.number().int().positive(),
  date: day,
  category_code: z.string(),
  tax_exclusive_amount: dec,
  tax_total: dec,
  tax_subtotals: z.array(z.object({ tax_percent: dec, taxable_amount: dec, tax_total: dec })),
});
const payRow = z.object({ id: z.number().int().positive(), date: day, subtotals: z.array(z.object({ tax_percent: dec, amount: dec })) });
const ereportingRow = z.object({
  id: z.number().int().positive(),
  kind: z.enum(["transaction", "payment"]),
  start_period: day,
  end_period: day,
  events: z.array(z.object({ id: z.number().int(), status_code: z.string(), created_at: z.string() })).min(1),
});
const ereportingPage = z.object({ has_more: z.boolean(), data: z.array(z.unknown()) });

type Reply = { ok: true; res: Response } | PlatformError;

export function createSuperPdpPlatform(o: {
  mode: "sandbox" | "production";
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchFn?: typeof fetch;
  now?: () => Date;
}): EInvoicePlatform {
  const fetchFn = o.fetchFn ?? fetch;
  const now = o.now ?? (() => new Date());
  const production = o.mode === "production";
  const basic = `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString("base64")}`;

  /** Lecture ou écriture sans effet incertain : 401/403 → reconnexion, 429/5xx/réseau → réessayer plus tard. */
  async function call(path: string, init: RequestInit, t?: PlatformTokens): Promise<Reply> {
    let res: Response;
    try {
      res = await fetchFn(`${BASE}${path}`, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json", ...(t ? { authorization: `Bearer ${t.accessToken}` } : {}), ...(init.headers as Record<string, string>) },
      });
    } catch {
      return { error: "INDISPONIBLE" };
    }
    if (res.ok) return { ok: true, res };
    // 401 seulement : accès retiré. 403 sur une ressource (un fichier, l'annuaire) n'est pas un accès retiré.
    if (res.status === 401) return { error: "NON_AUTORISE" };
    if (res.status === 429 || res.status >= 500) return { error: "INDISPONIBLE" };
    return { error: "REFUSE" };
  }
  async function readJson<T>(r: Reply, schema: z.ZodType<T>): Promise<T | PlatformError> {
    if (!("ok" in r)) return r;
    try {
      const parsed = schema.safeParse(await r.res.json());
      return parsed.success ? parsed.data : { error: "INDISPONIBLE" };
    } catch {
      return { error: "INDISPONIBLE" };
    }
  }
  const getJson = <T>(path: string, schema: z.ZodType<T>, t: PlatformTokens) => call(path, { method: "GET" }, t).then((r) => readJson(r, schema));

  async function token(form: Record<string, string>): Promise<PlatformTokens | PlatformError> {
    let res: Response;
    try {
      res = await fetchFn(`${BASE}/oauth2/token`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json", authorization: basic, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      });
    } catch {
      return { error: "INDISPONIBLE" };
    }
    if (!res.ok) {
      // Seul invalid_grant (code ou jeton de renouvellement refusé) rend la connexion à refaire. Secret de Timbak refusé
      // (invalid_client, 401) ou autre 400 : la faute est chez Timbak, jamais le dirigeant à reconnecter.
      const err = await res.json().then((b: unknown) => (typeof b === "object" && b !== null && "error" in b ? String(b.error) : ""), () => "");
      return res.status === 400 && err === "invalid_grant" ? { error: "NON_AUTORISE" } : { error: "INDISPONIBLE" };
    }
    const body = await readJson({ ok: true, res }, tokenSchema);
    if ("error" in body) return body;
    return { accessToken: body.access_token, refreshToken: body.refresh_token, accessExpiresAt: new Date(now().getTime() + body.expires_in * 1000).toISOString() };
  }

  /** Écriture dont l'effet peut être incertain (statut, dépôt) : réseau ou 5xx → INCERTAIN, 429 → rien de traité. */
  async function writeUncertain(path: string, init: RequestInit, t: PlatformTokens): Promise<Reply> {
    let res: Response;
    try {
      res = await fetchFn(`${BASE}${path}`, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json", authorization: `Bearer ${t.accessToken}`, ...(init.headers as Record<string, string>) },
      });
    } catch {
      // Délai dépassé ou panne réseau : la plateforme a pu enregistrer. Jamais renvoyé tout seul.
      return { error: "INCERTAIN" };
    }
    if (res.status === 401) return { error: "NON_AUTORISE" };
    if (res.status === 429) return { error: "INDISPONIBLE" };
    if (res.status >= 500) return { error: "INCERTAIN" };
    if (!res.ok) return { error: "REFUSE" };
    return { ok: true, res };
  }
  /** Envoi de déclarations : 400 → refus avec le message de la plateforme ; 2xx illisible → INCERTAIN. */
  async function postReport(path: string, t: PlatformTokens, body: B2cTransactionBody[] | B2cPaymentBody[]): Promise<{ ids: number[] } | ReportFailure> {
    if (body.length === 0) return { ids: [] };
    let res: Response;
    try {
      res = await fetchFn(`${BASE}${path}`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json", authorization: `Bearer ${t.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ data: body }),
      });
    } catch {
      return { error: "INCERTAIN" };
    }
    if (res.status === 401) return { error: "NON_AUTORISE" };
    if (res.status === 429) return { error: "INDISPONIBLE" };
    if (res.status >= 500) return { error: "INCERTAIN" };
    if (!res.ok) {
      const ko = await res.json().then((b: unknown) => koSchema.safeParse(b), () => null);
      const message = ko?.success ? ko.data.message.replace(/[\p{Cc}]/gu, " ").trim().slice(0, 300) : "";
      return message ? { error: "REFUSE", message } : { error: "REFUSE" };
    }
    const ids = await readJson({ ok: true, res }, idsSchema);
    return "error" in ids ? { error: "INCERTAIN" } : { ids: ids.data.map((x) => x.id) };
  }
  async function postEvent(t: PlatformTokens, body: unknown): Promise<{ ok: true; eventId: number } | PlatformError> {
    const r = await writeUncertain("/v1.beta/invoice_events", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, t);
    if (!("ok" in r)) return r;
    const e = await readJson(r, eventSchema);
    // Accepté (2xx) mais réponse illisible : il est parti, son identifiant viendra avec les statuts lus.
    return "error" in e ? { error: "INCERTAIN" } : { ok: true, eventId: e.id };
  }
  /** Fichier officiel converti : un PDF non vide d'au plus 10 Mo, sinon REFUSE. Conversion refusée (400) : message rendu. */
  async function convertRaw(t: PlatformTokens, en: unknown, pdf: Uint8Array): Promise<{ bytes: Uint8Array } | { refused: string | null } | PlatformError> {
    const form = new FormData();
    form.append("invoice", new Blob([JSON.stringify(en)], { type: "application/json" }), "invoice.json");
    form.append("pdf", new Blob([pdf], { type: "application/pdf" }), "facture.pdf");
    let res: Response;
    try {
      res = await fetchFn(`${BASE}/v1.beta/invoices/convert?${new URLSearchParams({ from: "en16931", to: "factur-x" })}`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/pdf", authorization: `Bearer ${t.accessToken}` },
        body: form,
      });
    } catch {
      return { error: "INDISPONIBLE" };
    }
    if (res.status === 401) return { error: "NON_AUTORISE" };
    if (res.status === 429 || res.status >= 500) return { error: "INDISPONIBLE" };
    if (!res.ok) {
      const ko = await res.json().then((b: unknown) => koSchema.safeParse(b), () => null);
      return { refused: ko?.success ? ko.data.message : null };
    }
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "application/pdf" || Number(res.headers.get("content-length") ?? 0) > MAX_SENT_FILE_BYTES) return { error: "REFUSE" };
    try {
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.length === 0 || bytes.length > MAX_SENT_FILE_BYTES ? { error: "REFUSE" } : { bytes };
    } catch {
      return { error: "INDISPONIBLE" };
    }
  }

  const page = (afterId: number | null, limit: number) => ({ ...(afterId === null ? {} : { starting_after_id: String(afterId) }), limit: String(limit) });

  return {
    env: production ? "PRODUCTION" : "SANDBOX",
    authorizeUrl({ state, codeChallenge, email, siren }) {
      const q = new URLSearchParams({
        response_type: "code",
        client_id: o.clientId,
        redirect_uri: o.redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        login_hint: email,
        superpdp_company_number: siren,
        superpdp_company_number_scheme: production ? "fr_siren" : "sandbox",
        ...(production ? { superpdp_directory_entry_identifier: siren } : {}),
        superpdp_send_and_receive: "receive",
      });
      return `${BASE}/oauth2/authorize?${q}`;
    },
    exchangeCode: (code, codeVerifier) => token({ grant_type: "authorization_code", code, redirect_uri: o.redirectUri, code_verifier: codeVerifier }),
    refresh: (t) => token({ grant_type: "refresh_token", refresh_token: t.refreshToken }),
    async revoke(t) {
      await call("/oauth2/revoke", {
        method: "POST",
        headers: { authorization: basic, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: t.refreshToken, token_type_hint: "refresh_token" }).toString(),
      });
    },
    async session(t) {
      const s = await getJson("/v1.beta/oauth2_sessions/me", sessionSchema, t);
      if ("error" in s) return s;
      return { verification: s.company_verification_status === "verified" ? "VERIFIEE" : s.company_verification_status === "failed" ? "REFUSEE" : "EN_COURS" };
    },
    async company(t) {
      const c = await getJson("/v1.beta/companies/me", companySchema, t);
      return "error" in c ? c : { id: c.id, siren: c.number };
    },
    async directoryOwner(t, siren) {
      const d = await getJson("/v1.beta/directory_entries", directorySchema, t);
      if ("error" in d) return d;
      const mine = d.data.filter((e) => e.identifier === siren || e.identifier === `0225:${siren}` || e.identifier.startsWith(`${siren}_`));
      if (mine.length === 0) return "AUCUNE";
      // « error » : la ligne existe chez une autre plateforme, la reprise est en cours (email au dirigeant, 5 jours).
      return mine.some((e) => e.status === "created" || e.status === "pending") ? "NOUS" : "AUTRE";
    },
    async registerDirectory(t, siren, effectiveDate) {
      const body = production ? { directory: "ppf", identifier: siren, effective_date: effectiveDate } : { directory: "peppol", identifier: `0225:${siren}` };
      const r = await call("/v1.beta/directory_entries", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, t);
      return "ok" in r ? { ok: true } : r;
    },
    async listIncoming(t, afterId, limit) {
      const q = new URLSearchParams({ direction: "in", order: "asc", ...page(afterId, limit) });
      q.append("expand[]", "en_invoice");
      const l = await getJson(`/v1.beta/invoices?${q}`, pageSchema, t);
      if ("error" in l) return l;
      const invoices: { id: number; createdAt: string; en: unknown }[] = [];
      for (const raw of l.data) {
        const row = invoiceRow.safeParse(raw);
        if (row.success) {
          if (row.data.direction === "in") invoices.push({ id: row.data.id, createdAt: row.data.created_at, en: row.data.en_invoice ?? null });
          continue;
        }
        // Ligne étrange mais identifiable : gardée (« montants à vérifier »), pour ne jamais perdre une facture.
        const id = idOnly.safeParse(raw);
        if (id.success && (raw as { direction?: unknown }).direction !== "out") invoices.push({ id: id.data.id, createdAt: "", en: null });
      }
      return { hasAfter: l.has_after, invoices };
    },
    async file(t, id, kind) {
      const q = new URLSearchParams({ format: kind === "ORIGINAL" ? "original" : "factur-x" });
      const r = await call(`/v1.beta/invoices/${id}?${q}`, { method: "GET", headers: { accept: "application/pdf, application/xml" } }, t);
      if (!("ok" in r)) return r;
      const type = (r.res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      const mediaType = type === "application/pdf" ? "application/pdf" : type === "application/xml" || type === "text/xml" ? "application/xml" : null;
      const length = Number(r.res.headers.get("content-length") ?? 0);
      if (!mediaType || length > MAX_RECEIVED_FILE_BYTES) return { error: "REFUSE" };
      try {
        const bytes = new Uint8Array(await r.res.arrayBuffer());
        return bytes.length === 0 || bytes.length > MAX_RECEIVED_FILE_BYTES ? { error: "REFUSE" } : { bytes, mediaType };
      } catch {
        return { error: "INDISPONIBLE" };
      }
    },
    async listEvents(t, afterId, limit) {
      const l = await getJson(`/v1.beta/invoice_events?${new URLSearchParams(page(afterId, limit))}`, pageSchema, t);
      if ("error" in l) return l;
      const events: { id: number; invoiceId: number; code: string; at: string; reasonCode?: string; note?: string }[] = [];
      let lastId: number | null = null;
      for (const raw of l.data) {
        const id = idOnly.safeParse(raw);
        if (id.success) lastId = Math.max(lastId ?? 0, id.data.id);
        const e = eventRow.safeParse(raw);
        if (!e.success) continue;
        const d = e.data.details?.[0];
        const reasonCode = d?.reason;
        const note = d?.notes?.flatMap((n) => n.contents ?? []).map((c) => c.content).join(" ").trim().slice(0, 500);
        events.push({ id: e.data.id, invoiceId: e.data.invoice_id, code: e.data.status_code, at: e.data.created_at, ...(reasonCode ? { reasonCode } : {}), ...(note ? { note } : {}) });
      }
      return { hasAfter: l.has_after, events, lastId };
    },
    sendStatus(t, p) {
      // fr:211 (payée) part sans détail : la date de paiement reste dans Timbak (ruling tâche 4, étape 3a).
      const details = p.reasonCode ? [{ reason: p.reasonCode, ...(p.note ? { notes: [{ contents: [{ content: p.note }] }] } : {}) }] : undefined;
      return postEvent(t, { invoice_id: p.invoiceId, status_code: p.code, ...(details ? { details } : {}) });
    },
    async directoryActive(t, siren) {
      const d = await getJson(`/v1.beta/french_directory/entries?${new URLSearchParams({ number: siren })}`, frenchDirectorySchema, t);
      if ("error" in d) return d;
      const address = `0225:${electronicAddress(production ? "PRODUCTION" : "SANDBOX", siren)}`;
      // Une adresse française a la forme 0225:{siren}* (suffixe possible pour un service ou un établissement).
      return d.data.some((e) => e.is_active && (e.identifier === address || e.identifier.startsWith(`${address}_`)));
    },
    async validate(t, en, pdf) {
      const c = await convertRaw(t, en, pdf);
      if ("refused" in c) return { ok: false, messages: c.refused ? [c.refused] : [] };
      if ("error" in c) return c;
      const form = new FormData();
      form.append("file_name", new Blob([c.bytes], { type: "application/pdf" }), "facture.pdf");
      const r = await readJson(await call("/v1.beta/validation_reports", { method: "POST", body: form }, t), reportSchema);
      if ("error" in r) return r.error === "REFUSE" ? { error: "INDISPONIBLE" } : r;
      const report = r.data[0]!;
      if (report.is_valid) return { ok: true };
      const messages = (report.subreports ?? []).flatMap((s) => s.failures ?? []).map((f) => f.message);
      return { ok: false, messages: messages.length > 0 ? messages : report.error ? [report.error] : [] };
    },
    async convert(t, en, pdf) {
      const c = await convertRaw(t, en, pdf);
      return "refused" in c ? { error: "REFUSE" } : c;
    },
    async send(t, file, externalId) {
      if (externalId.length === 0 || externalId.length > MAX_EXTERNAL_ID || file.length === 0 || file.length > MAX_SENT_FILE_BYTES) return { error: "REFUSE" };
      const q = new URLSearchParams({ external_id: externalId, processing_rule: "B2B" });
      const r = await writeUncertain(`/v1.beta/invoices?${q}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: file }, t);
      if (!("ok" in r)) return r;
      const sent = await readJson(r, sentSchema);
      return "error" in sent ? { error: "INCERTAIN" } : { id: sent.id };
    },
    async listOutgoing(t, afterId, limit) {
      const l = await getJson(`/v1.beta/invoices?${new URLSearchParams({ direction: "out", order: "asc", ...page(afterId, limit) })}`, pageSchema, t);
      if ("error" in l) return l;
      const invoices: { id: number; externalId: string | null; createdAt: string }[] = [];
      let lastId: number | null = null;
      for (const raw of l.data) {
        const id = idOnly.safeParse(raw);
        if (id.success) lastId = Math.max(lastId ?? 0, id.data.id);
        const row = outRow.safeParse(raw);
        if (row.success) invoices.push({ id: row.data.id, externalId: row.data.external_id ?? null, createdAt: row.data.created_at });
      }
      return { hasAfter: l.has_after, invoices, lastId };
    },
    async setVatRegime(t, p) {
      const r = await call("/v1.beta/companies", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ vat_regime: p.vatRegime, has_vat_on_debits: p.hasVatOnDebits }) }, t);
      return "ok" in r ? { ok: true } : r;
    },
    postB2cTransactions: (t, body) => postReport("/v1.beta/b2c_transactions", t, body),
    postB2cPayments: (t, body) => postReport("/v1.beta/b2c_payments", t, body),
    async listB2cTransactions(t, limit) {
      const l = await getJson(`/v1.beta/b2c_transactions?${new URLSearchParams({ order: "desc", limit: String(limit) })}`, listSchema, t);
      if ("error" in l) return l;
      const out: ReportedTransaction[] = [];
      for (const raw of l.data) {
        const r = txRow.safeParse(raw);
        if (!r.success) continue;
        const x = r.data;
        out.push({
          id: x.id,
          date: x.date,
          category: x.category_code,
          htCents: x.tax_exclusive_amount,
          vatCents: x.tax_total,
          subtotals: x.tax_subtotals.map((s) => ({ vatBp: s.tax_percent, htCents: s.taxable_amount, vatCents: s.tax_total })),
        });
      }
      return out;
    },
    async listB2cPayments(t, limit) {
      const l = await getJson(`/v1.beta/b2c_payments?${new URLSearchParams({ order: "desc", role_code: "SE", limit: String(limit) })}`, listSchema, t);
      if ("error" in l) return l;
      const out: ReportedPayment[] = [];
      for (const raw of l.data) {
        const r = payRow.safeParse(raw);
        if (r.success) out.push({ id: r.data.id, date: r.data.date, subtotals: r.data.subtotals.map((s) => ({ vatBp: s.tax_percent, amountCents: s.amount })) });
      }
      return out;
    },
    async listEreportings(t, afterId, limit) {
      const q = new URLSearchParams({ order: "asc", role_code: "SE", ...page(afterId, limit) });
      const l = await getJson(`/v1.beta/ereportings?${q}`, ereportingPage, t);
      if ("error" in l) return l;
      const items = [];
      let lastId: number | null = null;
      for (const raw of l.data) {
        const id = idOnly.safeParse(raw);
        if (id.success) lastId = Math.max(lastId ?? 0, id.data.id);
        const r = ereportingRow.safeParse(raw);
        if (!r.success) continue;
        const last = [...r.data.events].sort((a, b) => b.id - a.id)[0]!;
        items.push({ id: r.data.id, kind: r.data.kind, start: r.data.start_period, end: r.data.end_period, status: last.status_code, at: last.created_at });
      }
      return { items, hasMore: l.has_more, lastId };
    },
    reportPayment(t, platformInvoiceId, p) {
      const amount = `${Math.trunc(p.amountCents / 100)}.${String(Math.abs(p.amountCents) % 100).padStart(2, "0")}`;
      return postEvent(t, {
        invoice_id: platformInvoiceId,
        status_code: "fr:212",
        details: [{ reported_data: [{ type_code: "MEN", amount, currency_code: "EUR", date: p.paidOn }] }],
      });
    },
  };
}
