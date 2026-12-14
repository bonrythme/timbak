import { z } from "zod";
import { MAX_RECEIVED_FILE_BYTES, type EInvoicePlatform, type PlatformError, type PlatformTokens } from "./einvoice.js";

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
 * Les secrets ne vont jamais dans une adresse ; aucun corps de réponse n'est repris dans une erreur.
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
const eventRow = z.object({ id: z.number().int(), invoice_id: z.number().int(), status_code: z.string(), created_at: z.string() });
const eventSchema = z.object({ id: z.number().int() });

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
      const events: { id: number; invoiceId: number; code: string; at: string }[] = [];
      let lastId: number | null = null;
      for (const raw of l.data) {
        const id = idOnly.safeParse(raw);
        if (id.success) lastId = Math.max(lastId ?? 0, id.data.id);
        const e = eventRow.safeParse(raw);
        if (e.success) events.push({ id: e.data.id, invoiceId: e.data.invoice_id, code: e.data.status_code, at: e.data.created_at });
      }
      return { hasAfter: l.has_after, events, lastId };
    },
    async sendStatus(t, p) {
      // fr:211 (payée) part sans détail : la date de paiement reste dans Timbak (ruling tâche 4).
      const details = p.reasonCode ? [{ reason: p.reasonCode, ...(p.note ? { notes: [{ contents: [{ content: p.note }] }] } : {}) }] : undefined;
      let res: Response;
      try {
        res = await fetchFn(`${BASE}/v1.beta/invoice_events`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${t.accessToken}` },
          body: JSON.stringify({ invoice_id: p.invoiceId, status_code: p.code, ...(details ? { details } : {}) }),
        });
      } catch {
        // Délai dépassé ou panne réseau : la plateforme a pu enregistrer le statut. Jamais renvoyé tout seul.
        return { error: "INCERTAIN" };
      }
      if (res.status === 401) return { error: "NON_AUTORISE" };
      if (res.status === 429) return { error: "INDISPONIBLE" };
      if (res.status >= 500) return { error: "INCERTAIN" };
      if (!res.ok) return { error: "REFUSE" };
      const e = await readJson({ ok: true, res }, eventSchema);
      // Statut accepté (2xx) mais réponse illisible : il est parti, son identifiant viendra avec les statuts lus.
      return "error" in e ? { error: "INCERTAIN" } : { ok: true, eventId: e.id };
    },
  };
}
