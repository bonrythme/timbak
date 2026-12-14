import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFakeEInvoicePlatform, DEMO_CLIENTS, DEMO_PDF, type PlatformTokens } from "./einvoice.js";
const DEMO_BYTES = DEMO_PDF;
import { createSuperPdpPlatform } from "./superpdp.js";

/** Appels HTTP simulés : aucune requête ne part (CLAUDE.md §8, tests sans appel réel). */
type Call = { url: URL; init: RequestInit };
function fakeFetch(...replies: (Response | Error | ((c: Call) => Response | Error))[]) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL, init: RequestInit = {}) => {
    const call = { url: new URL(String(input)), init };
    calls.push(call);
    const next = replies.shift();
    if (next === undefined) throw new Error("appel inattendu");
    const r = typeof next === "function" ? next(call) : next;
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  return { fn, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const bodyOf = (c: Call) => String(c.init.body ?? "");
const header = (c: Call, name: string) => new Headers(c.init.headers).get(name);

const SECRET = "secret-de-test-ne-doit-jamais-sortir";
function platform(fetchFn: typeof fetch, env: "sandbox" | "production" = "production") {
  return createSuperPdpPlatform({ mode: env, clientId: "timbak-app", clientSecret: SECRET, redirectUri: "https://app.timbak.fr/einvoice/callback", fetchFn, now: () => new Date("2026-12-14T10:00:00Z") });
}
const TOKENS: PlatformTokens = { accessToken: "acc-1", refreshToken: "ref-1", accessExpiresAt: "2026-12-14T10:30:00Z" };

describe("SuperPDP : adresse d'inscription", () => {
  it("contient l'email, le SIREN (fr_siren), l'inscription forcée à l'annuaire, l'état et le défi PKCE, jamais le secret", () => {
    const { fn } = fakeFetch();
    const url = new URL(platform(fn).authorizeUrl({ state: "st4te", codeChallenge: "ch4llenge", email: "lea@exemple.fr", siren: "732829320" }));
    expect(url.origin + url.pathname).toBe("https://api.superpdp.tech/oauth2/authorize");
    const q = Object.fromEntries(url.searchParams);
    expect(q).toMatchObject({
      response_type: "code",
      client_id: "timbak-app",
      redirect_uri: "https://app.timbak.fr/einvoice/callback",
      state: "st4te",
      code_challenge: "ch4llenge",
      code_challenge_method: "S256",
      login_hint: "lea@exemple.fr",
      superpdp_company_number: "732829320",
      superpdp_company_number_scheme: "fr_siren",
      superpdp_directory_entry_identifier: "732829320",
      superpdp_send_and_receive: "receive",
    });
    expect(url.toString()).not.toContain(SECRET);
  });
  it("bac à sable : numéro d'entreprise au format du bac à sable, pas d'adresse d'annuaire française", () => {
    const { fn } = fakeFetch();
    const q = new URL(platform(fn, "sandbox").authorizeUrl({ state: "s", codeChallenge: "c", email: "a@b.fr", siren: "000000002" })).searchParams;
    expect(q.get("superpdp_company_number_scheme")).toBe("sandbox");
    expect(q.has("superpdp_directory_entry_identifier")).toBe(false);
  });
});

describe("SuperPDP : jetons", () => {
  it("échange du code : secret dans l'en-tête Basic, jamais dans l'URL ; vérificateur PKCE envoyé ; expiration calculée", async () => {
    const { fn, calls } = fakeFetch(json(200, { access_token: "A", refresh_token: "R", expires_in: 1800, token_type: "Bearer" }));
    const t = await platform(fn).exchangeCode("le-code", "le-verificateur");
    expect(t).toEqual({ accessToken: "A", refreshToken: "R", accessExpiresAt: "2026-12-14T10:30:00.000Z" });
    const c = calls[0]!;
    expect(c.url.toString()).toBe("https://api.superpdp.tech/oauth2/token");
    expect(c.url.toString()).not.toContain(SECRET);
    expect(c.init.method).toBe("POST");
    expect(c.init.redirect).toBe("error");
    expect(header(c, "authorization")).toBe(`Basic ${Buffer.from(`timbak-app:${SECRET}`).toString("base64")}`);
    const form = new URLSearchParams(bodyOf(c));
    expect(Object.fromEntries(form)).toEqual({ grant_type: "authorization_code", code: "le-code", redirect_uri: "https://app.timbak.fr/einvoice/callback", code_verifier: "le-verificateur" });
  });
  it("renouvellement : jeton de renouvellement envoyé une fois, nouveau couple rendu (rotation)", async () => {
    const { fn, calls } = fakeFetch(json(200, { access_token: "A2", refresh_token: "R2", expires_in: 1800 }));
    expect(await platform(fn).refresh(TOKENS)).toEqual({ accessToken: "A2", refreshToken: "R2", accessExpiresAt: "2026-12-14T10:30:00.000Z" });
    expect(Object.fromEntries(new URLSearchParams(bodyOf(calls[0]!)))).toEqual({ grant_type: "refresh_token", refresh_token: "ref-1" });
  });
  it("jeton refusé (invalid_grant) → NON_AUTORISE ; panne → INDISPONIBLE ; réponse sans jeton → INDISPONIBLE", async () => {
    expect(await platform(fakeFetch(json(400, { error: "invalid_grant" })).fn).refresh(TOKENS)).toEqual({ error: "NON_AUTORISE" });
    // Secret de Timbak refusé ou requête mal formée : la faute est chez nous, jamais « à reconnecter » pour le dirigeant.
    expect(await platform(fakeFetch(json(401, { error: "invalid_client" })).fn).refresh(TOKENS)).toEqual({ error: "INDISPONIBLE" });
    expect(await platform(fakeFetch(json(400, { error: "invalid_request" })).fn).refresh(TOKENS)).toEqual({ error: "INDISPONIBLE" });
    expect(await platform(fakeFetch(json(400, { error: "invalid_grant" })).fn).exchangeCode("c", "v")).toEqual({ error: "NON_AUTORISE" });
    expect(await platform(fakeFetch(new TypeError("fetch failed")).fn).refresh(TOKENS)).toEqual({ error: "INDISPONIBLE" });
    expect(await platform(fakeFetch(json(503, {})).fn).refresh(TOKENS)).toEqual({ error: "INDISPONIBLE" });
    expect(await platform(fakeFetch(json(200, { access_token: "A" })).fn).refresh(TOKENS)).toEqual({ error: "INDISPONIBLE" });
  });
  it("révocation : envoie le jeton de renouvellement, ne lève jamais", async () => {
    const { fn, calls } = fakeFetch(json(200, {}));
    await platform(fn).revoke(TOKENS);
    expect(calls[0]!.url.toString()).toBe("https://api.superpdp.tech/oauth2/revoke");
    expect(Object.fromEntries(new URLSearchParams(bodyOf(calls[0]!)))).toEqual({ token: "ref-1", token_type_hint: "refresh_token" });
    await expect(platform(fakeFetch(new TypeError("x")).fn).revoke(TOKENS)).resolves.toBeUndefined();
  });
});

describe("SuperPDP : lectures", () => {
  it("session : vérifiée, en cours, refusée ; jeton Bearer", async () => {
    const { fn, calls } = fakeFetch(
      json(200, { client_id: "x", created_at: "2026-12-14T09:00:00Z", company_verification_status: "verified" }),
      json(200, { client_id: "x", created_at: "2026-12-14T09:00:00Z", company_verification_status: "needs_review" }),
      json(200, { client_id: "x", created_at: "2026-12-14T09:00:00Z", company_verification_status: "failed" }),
    );
    const p = platform(fn);
    expect(await p.session(TOKENS)).toEqual({ verification: "VERIFIEE" });
    expect(await p.session(TOKENS)).toEqual({ verification: "EN_COURS" });
    expect(await p.session(TOKENS)).toEqual({ verification: "REFUSEE" });
    expect(calls[0]!.url.toString()).toBe("https://api.superpdp.tech/v1.beta/oauth2_sessions/me");
    expect(header(calls[0]!, "authorization")).toBe("Bearer acc-1");
  });
  it("401 → NON_AUTORISE ; 5xx, 429 et réseau → INDISPONIBLE ; 403 et autre 4xx → REFUSE", async () => {
    const cases: [Response | Error, string][] = [
      [json(401, {}), "NON_AUTORISE"],
      [json(403, {}), "REFUSE"],
      [json(500, {}), "INDISPONIBLE"],
      [json(429, {}, { "retry-after": "3" }), "INDISPONIBLE"],
      [new TypeError("fetch failed"), "INDISPONIBLE"],
      [json(400, { message: "bad" }), "REFUSE"],
    ];
    for (const [reply, error] of cases) expect(await platform(fakeFetch(reply).fn).company(TOKENS)).toEqual({ error });
  });
  it("entreprise : identifiant et SIREN", async () => {
    const { fn, calls } = fakeFetch(json(200, { id: 42, number: "732829320", number_scheme: "fr_siren", env: "production", formal_name: "Durand" }));
    expect(await platform(fn).company(TOKENS)).toEqual({ id: 42, siren: "732829320" });
    expect(calls[0]!.url.pathname).toBe("/v1.beta/companies/me");
  });
  it("annuaire : aucune ligne, la nôtre (créée ou en cours), une autre plateforme (portabilité en erreur)", async () => {
    const entry = (identifier: string, status: string) => ({ id: 1, identifier, status, directory: "ppf", created_at: "2026-12-14T09:00:00Z", company: { id: 42 } });
    const p = platform(
      fakeFetch(
        json(200, { data: [] }),
        json(200, { data: [entry("732829320", "created")] }),
        json(200, { data: [entry("732829320", "pending")] }),
        json(200, { data: [entry("732829320", "error")] }),
        json(200, { data: [entry("999999999", "created")] }),
      ).fn,
    );
    expect(await p.directoryOwner(TOKENS, "732829320")).toBe("AUCUNE");
    expect(await p.directoryOwner(TOKENS, "732829320")).toBe("NOUS");
    expect(await p.directoryOwner(TOKENS, "732829320")).toBe("NOUS");
    expect(await p.directoryOwner(TOKENS, "732829320")).toBe("AUTRE");
    expect(await p.directoryOwner(TOKENS, "732829320")).toBe("AUCUNE");
  });
  it("inscription à l'annuaire : français en production, réseau européen en bac à sable", async () => {
    const prod = fakeFetch(json(200, { id: 5, identifier: "732829320", status: "pending", directory: "ppf", created_at: "x", company: {} }));
    expect(await platform(prod.fn).registerDirectory(TOKENS, "732829320", "2026-12-14")).toEqual({ ok: true });
    expect(JSON.parse(bodyOf(prod.calls[0]!))).toEqual({ directory: "ppf", identifier: "732829320", effective_date: "2026-12-14" });
    const sb = fakeFetch(json(200, { id: 5, identifier: "0225:000000002", status: "created", directory: "peppol", created_at: "x", company: {} }));
    await platform(sb.fn, "sandbox").registerDirectory(TOKENS, "000000002", "2026-12-14");
    expect(JSON.parse(bodyOf(sb.calls[0]!))).toEqual({ directory: "peppol", identifier: "0225:000000002" });
  });
  it("factures reçues : direction in, ordre croissant, pagination starting_after_id, champs détaillés, montants gardés en texte", async () => {
    const { fn, calls } = fakeFetch(
      json(200, {
        count: 1,
        has_after: true,
        has_before: false,
        data: [{ id: 77, company_id: 42, created_at: "2026-12-14T08:00:00Z", direction: "in", en_invoice: { number: "F-1", totals: { total_with_vat: "1254.10" } } }],
      }),
    );
    const r = await platform(fn).listIncoming(TOKENS, 76, 100);
    expect(r).toEqual({ hasAfter: true, invoices: [{ id: 77, createdAt: "2026-12-14T08:00:00Z", en: { number: "F-1", totals: { total_with_vat: "1254.10" } } }] });
    const q = calls[0]!.url.searchParams;
    expect(calls[0]!.url.pathname).toBe("/v1.beta/invoices");
    expect(q.get("direction")).toBe("in");
    expect(q.get("order")).toBe("asc");
    expect(q.get("starting_after_id")).toBe("76");
    expect(q.get("limit")).toBe("100");
    expect(q.getAll("expand[]")).toEqual(["en_invoice"]);
    const first = fakeFetch(json(200, { count: 0, has_after: false, has_before: false, data: [] }));
    await platform(first.fn).listIncoming(TOKENS, null, 100);
    expect(first.calls[0]!.url.searchParams.has("starting_after_id")).toBe(false);
  });
  it("facture sortante glissée dans la liste : ignorée", async () => {
    const { fn } = fakeFetch(json(200, { count: 1, has_after: false, has_before: false, data: [{ id: 9, company_id: 1, created_at: "2026-12-14T08:00:00Z", direction: "out" }] }));
    expect(await platform(fn).listIncoming(TOKENS, null, 100)).toEqual({ hasAfter: false, invoices: [] });
  });
  it("fichiers : format=original pour le fichier d'origine, format=factur-x pour le PDF lisible ; type reconnu ; trop gros → REFUSE", async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const { fn, calls } = fakeFetch(
      new Response(new Uint8Array([0x3c, 0x3f]), { status: 200, headers: { "content-type": "application/xml; charset=utf-8" } }),
      new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } }),
      new Response(new Uint8Array(10 * 1024 * 1024 + 1), { status: 200, headers: { "content-type": "application/pdf" } }),
      new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const p = platform(fn);
    expect(await p.file(TOKENS, 77, "ORIGINAL")).toEqual({ bytes: new Uint8Array([0x3c, 0x3f]), mediaType: "application/xml" });
    expect(await p.file(TOKENS, 77, "LISIBLE")).toEqual({ bytes: pdf, mediaType: "application/pdf" });
    expect(calls[0]!.url.pathname).toBe("/v1.beta/invoices/77");
    expect(calls[0]!.url.searchParams.get("format")).toBe("original");
    expect(calls[1]!.url.searchParams.get("format")).toBe("factur-x");
    expect(await p.file(TOKENS, 77, "LISIBLE")).toEqual({ error: "REFUSE" });
    expect(await p.file(TOKENS, 77, "LISIBLE")).toEqual({ error: "REFUSE" });
  });
  it("fichier vide → REFUSE ; 403 sur un fichier → REFUSE (jamais « à reconnecter »)", async () => {
    const { fn } = fakeFetch(new Response(new Uint8Array(0), { status: 200, headers: { "content-type": "application/pdf" } }), json(403, {}));
    expect(await platform(fn).file(TOKENS, 77, "ORIGINAL")).toEqual({ error: "REFUSE" });
    expect(await platform(fn).file(TOKENS, 77, "ORIGINAL")).toEqual({ error: "REFUSE" });
  });
  it("une ligne étrange dans une page ne bloque pas la page : facture gardée sans données, statut sauté mais curseur avancé", async () => {
    const inv = fakeFetch(json(200, { has_after: false, data: [{ id: 5, created_at: "2026-12-14T08:00:00Z", direction: "in", en_invoice: {} }, { id: 6, direction: "in" }, { nope: true }] }));
    expect(await platform(inv.fn).listIncoming(TOKENS, null, 100)).toEqual({
      hasAfter: false,
      invoices: [
        { id: 5, createdAt: "2026-12-14T08:00:00Z", en: {} },
        { id: 6, createdAt: "", en: null },
      ],
    });
    const ev = fakeFetch(json(200, { has_after: false, data: [{ id: 3, invoice_id: 77, status_code: "fr:212", created_at: "2026-12-14T09:00:00Z" }, { id: 4, invoice_id: null, status_code: "fr:205" }] }));
    expect(await platform(ev.fn).listEvents(TOKENS, null, 100)).toEqual({ hasAfter: false, lastId: 4, events: [{ id: 3, invoiceId: 77, code: "fr:212", at: "2026-12-14T09:00:00Z" }] });
  });
  it("statuts lus : pagination starting_after_id", async () => {
    const { fn, calls } = fakeFetch(json(200, { has_after: false, data: [{ id: 3, invoice_id: 77, status_code: "fr:212", status_text: "Encaissée", created_at: "2026-12-14T09:00:00Z" }] }));
    expect(await platform(fn).listEvents(TOKENS, 2, 100)).toEqual({ hasAfter: false, lastId: 3, events: [{ id: 3, invoiceId: 77, code: "fr:212", at: "2026-12-14T09:00:00Z" }] });
    expect(calls[0]!.url.pathname).toBe("/v1.beta/invoice_events");
    expect(calls[0]!.url.searchParams.get("starting_after_id")).toBe("2");
  });
});

describe("SuperPDP : statut envoyé", () => {
  const ok = json(200, { id: 900, invoice_id: 77, status_code: "fr:210", status_text: "Refusée", created_at: "2026-12-14T10:00:00Z" });
  it("refus : motif et note dans details ; identifiant de l'événement rendu", async () => {
    const { fn, calls } = fakeFetch(ok);
    expect(await platform(fn).sendStatus(TOKENS, { invoiceId: 77, code: "fr:210", reasonCode: "TX_TVA_ERR", note: "Taux 20 % au lieu de 10 %" })).toEqual({ ok: true, eventId: 900 });
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(bodyOf(calls[0]!))).toEqual({ invoice_id: 77, status_code: "fr:210", details: [{ reason: "TX_TVA_ERR", notes: [{ contents: [{ content: "Taux 20 % au lieu de 10 %" }] }] }] });
  });
  it("validée ou payée : aucun détail", async () => {
    const { fn, calls } = fakeFetch(json(200, { id: 901, invoice_id: 77, status_code: "fr:211", status_text: "x", created_at: "x" }));
    await platform(fn).sendStatus(TOKENS, { invoiceId: 77, code: "fr:211", paidOn: "2026-12-13" });
    expect(JSON.parse(bodyOf(calls[0]!))).toEqual({ invoice_id: 77, status_code: "fr:211" });
  });
  it("délai dépassé, panne réseau ou 5xx → INCERTAIN ; 400 → REFUSE ; 429 → INDISPONIBLE (rien de traité) ; 401 → NON_AUTORISE", async () => {
    const send = (r: Response | Error) => platform(fakeFetch(r).fn).sendStatus(TOKENS, { invoiceId: 77, code: "fr:205" });
    expect(await send(new DOMException("The operation was aborted due to timeout", "TimeoutError"))).toEqual({ error: "INCERTAIN" });
    expect(await send(new TypeError("fetch failed"))).toEqual({ error: "INCERTAIN" });
    expect(await send(json(502, {}))).toEqual({ error: "INCERTAIN" });
    expect(await send(json(400, {}))).toEqual({ error: "REFUSE" });
    expect(await send(json(429, {}))).toEqual({ error: "INDISPONIBLE" });
    expect(await send(json(401, {}))).toEqual({ error: "NON_AUTORISE" });
  });
  it("chaque appel porte un délai (signal) et refuse les redirections", async () => {
    const { fn, calls } = fakeFetch(ok);
    await platform(fn).sendStatus(TOKENS, { invoiceId: 77, code: "fr:205" });
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.init.redirect).toBe("error");
  });
});

describe("faux fournisseur", () => {
  const challenge = (v: string) => createHash("sha256").update(v).digest("base64url");
  async function connect(p = createFakeEInvoicePlatform()) {
    const url = new URL(p.authorizeUrl({ state: "st", codeChallenge: challenge("verif"), email: "a@b.fr", siren: "732829320" }), "http://api.local");
    expect(url.pathname).toBe("/einvoice/callback");
    expect(url.searchParams.get("state")).toBe("st");
    const t = await p.exchangeCode(url.searchParams.get("code")!, "verif");
    if ("error" in t) throw new Error("échange refusé");
    return { p, t };
  }
  it("parcours : adresse de retour locale, PKCE vérifié, entreprise au bon SIREN, vérifiée", async () => {
    const { p, t } = await connect();
    expect(await p.company(t)).toEqual({ id: expect.any(Number), siren: "732829320" });
    expect(await p.session(t)).toEqual({ verification: "VERIFIEE" });
    const url = new URL(p.authorizeUrl({ state: "st", codeChallenge: challenge("verif"), email: "a@b.fr", siren: "732829320" }), "http://api.local");
    expect(await p.exchangeCode(url.searchParams.get("code")!, "mauvais")).toEqual({ error: "NON_AUTORISE" });
  });
  it("jeton de renouvellement à usage unique : le second usage est refusé", async () => {
    const { p, t } = await connect();
    const t2 = await p.refresh(t);
    expect("error" in t2).toBe(false);
    expect(await p.refresh(t)).toEqual({ error: "NON_AUTORISE" });
    expect(p.calls.refresh).toBe(2);
  });
  it("factures ajoutées, paginées, fichiers, statuts envoyés relus ; pannes programmées", async () => {
    const { p, t } = await connect();
    for (let i = 0; i < 3; i++) p.addIncoming({ number: `F-${i}` });
    const a = await p.listIncoming(t, null, 2);
    expect("error" in a ? a : a.invoices.map((x) => x.id)).toEqual([1, 2]);
    expect("error" in a ? null : a.hasAfter).toBe(true);
    const b = await p.listIncoming(t, 2, 2);
    expect("error" in b ? b : [b.invoices.map((x) => x.id), b.hasAfter]).toEqual([[3], false]);
    expect(await p.file(t, 1, "ORIGINAL")).toMatchObject({ mediaType: "application/pdf" });
    const sent = await p.sendStatus(t, { invoiceId: 1, code: "fr:205" });
    expect(sent).toMatchObject({ ok: true });
    const ev = await p.listEvents(t, null, 100);
    expect("error" in ev ? ev : ev.events.map((e) => [e.invoiceId, e.code])).toEqual([[1, "fr:205"]]);
    p.failNext("sendStatus", "INCERTAIN");
    expect(await p.sendStatus(t, { invoiceId: 2, code: "fr:210", reasonCode: "DOUBLE_FACT" })).toEqual({ error: "INCERTAIN" });
    expect(p.calls.sendStatus).toBe(2);
  });
  it("mode démonstration (plusieurs processus) : jetons acceptés sans mémoire commune, factures de démonstration", async () => {
    const api = createFakeEInvoicePlatform({ demo: true });
    const { t } = await connect(api);
    const worker = createFakeEInvoicePlatform({ demo: true });
    const r = await worker.refresh(t);
    if ("error" in r) throw new Error("renouvellement refusé");
    const list = await worker.listIncoming(r, null, 100);
    expect("error" in list ? 0 : list.invoices.length).toBeGreaterThan(0);
  });
  it("mode démonstration : chaque entreprise a ses factures, et ses statuts ne touchent pas les autres", async () => {
    const p = createFakeEInvoicePlatform({ demo: true });
    const a = { accessToken: "fake-a.111111111.1", refreshToken: "fake-r.111111111.1.x", accessExpiresAt: new Date(Date.now() + 60_000).toISOString() };
    const b = { accessToken: "fake-a.222222222.2", refreshToken: "fake-r.222222222.2.y", accessExpiresAt: a.accessExpiresAt };
    const la = await p.listIncoming(a, null, 100);
    const lb = await p.listIncoming(b, null, 100);
    if ("error" in la || "error" in lb) throw new Error("lecture refusée");
    expect(la.invoices).toHaveLength(2);
    expect(lb.invoices).toHaveLength(2);
    expect(lb.invoices.map((i) => i.id)).not.toEqual(la.invoices.map((i) => i.id));
    await p.sendStatus(a, { invoiceId: la.invoices[0]!.id, code: "fr:205" });
    const eb = await p.listEvents(b, null, 100);
    const ea = await p.listEvents(a, null, 100);
    expect("error" in eb ? null : eb.events).toEqual([]);
    expect("error" in ea ? null : ea.events.map((e) => e.code)).toEqual(["fr:205"]);
  });
  it("mode démonstration : clients de démonstration (annuaire en panne, hors annuaire, refus) pour les parcours à l'écran", async () => {
    const p = createFakeEInvoicePlatform({ demo: true });
    const a = { accessToken: "fake-a.111111111.1", refreshToken: "fake-r.111111111.1.x", accessExpiresAt: new Date(Date.now() + 60_000).toISOString() };
    expect(await p.directoryActive(a, DEMO_CLIENTS.offline)).toEqual({ error: "INDISPONIBLE" });
    expect(await p.directoryActive(a, DEMO_CLIENTS.outside)).toBe(false);
    expect(await p.directoryActive(a, DEMO_CLIENTS.refuses)).toBe(true);
    const file = new TextEncoder().encode(`%PDF\n%donnees {"buyer":"315143296_${DEMO_CLIENTS.refuses}"}`);
    const sent = await p.send(a, file, "x");
    if ("error" in sent) throw new Error("dépôt refusé");
    const ev = await p.listEvents(a, null, 100);
    expect("error" in ev ? null : ev.events.map((e) => [e.invoiceId, e.code, e.reasonCode ?? null])).toEqual([
      [sent.id, "fr:202", null],
      [sent.id, "fr:210", "TX_TVA_ERR"],
    ]);
    // Hors démonstration : rien de tout cela.
    const plain = createFakeEInvoicePlatform();
    expect(await plain.directoryActive({ ...a }, DEMO_CLIENTS.offline)).toBe(true);
  });
});

const pdfReply = (bytes: Uint8Array, headers: Record<string, string> = {}) =>
  new Response(bytes, { status: 200, headers: { "content-type": "application/pdf", ...headers } });
const FX = new TextEncoder().encode("%PDF-1.7 facture officielle");
const EN = { number: "F-2026-0001", type_code: 380 };

describe("SuperPDP : envoi de nos factures (étape 3b)", () => {
  it("adresse électronique : SIREN en production, 315143296_SIREN en bac à sable", async () => {
    const { electronicAddress } = await import("./einvoice.js");
    expect(electronicAddress("PRODUCTION", "732829320")).toBe("732829320");
    expect(electronicAddress("SANDBOX", "000000002")).toBe("315143296_000000002");
  });
  it("annuaire officiel : ligne active 0225:SIREN → oui ; inactive ou absente → non ; bac à sable : 0225:315143296_SIREN", async () => {
    const entry = (identifier: string, is_active: boolean) => ({ identifier, is_active, company: { number: "732829320", formal_name: "X" } });
    const { fn, calls } = fakeFetch(
      json(200, { data: [entry("0225:732829320", true)] }),
      json(200, { data: [entry("0225:732829320", false)] }),
      json(200, { data: [] }),
      json(200, { data: [entry("0225:999999999", true)] }),
    );
    const p = platform(fn);
    expect(await p.directoryActive(TOKENS, "732829320")).toBe(true);
    expect(await p.directoryActive(TOKENS, "732829320")).toBe(false);
    expect(await p.directoryActive(TOKENS, "732829320")).toBe(false);
    expect(await p.directoryActive(TOKENS, "732829320")).toBe(false);
    expect(calls[0]!.url.pathname).toBe("/v1.beta/french_directory/entries");
    expect(calls[0]!.url.searchParams.get("number")).toBe("732829320");
    const sb = fakeFetch(json(200, { data: [entry("0225:315143296_000000002", true)] }));
    expect(await platform(sb.fn, "sandbox").directoryActive(TOKENS, "000000002")).toBe(true);
    expect(await platform(fakeFetch(json(503, {})).fn).directoryActive(TOKENS, "732829320")).toEqual({ error: "INDISPONIBLE" });
    expect(await platform(fakeFetch(json(401, {})).fn).directoryActive(TOKENS, "732829320")).toEqual({ error: "NON_AUTORISE" });
  });
  it("conversion : données + PDF en multipart (invoice JSON, pdf), from=en16931&to=factur-x ; PDF rendu", async () => {
    const { fn, calls } = fakeFetch(pdfReply(FX));
    const r = await platform(fn).convert(TOKENS, EN, DEMO_BYTES);
    expect(r).toEqual({ bytes: FX });
    const c = calls[0]!;
    expect(c.url.pathname).toBe("/v1.beta/invoices/convert");
    expect(Object.fromEntries(c.url.searchParams)).toEqual({ from: "en16931", to: "factur-x" });
    expect(c.init.method).toBe("POST");
    const form = c.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const inv = form.get("invoice") as Blob;
    expect(inv.type).toBe("application/json");
    expect(JSON.parse(await inv.text())).toEqual(EN);
    const pdf = form.get("pdf") as Blob;
    expect(pdf.type).toBe("application/pdf");
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(DEMO_BYTES);
  });
  it("conversion : 400 → REFUSE ; 5xx ou réseau → INDISPONIBLE ; réponse vide, pas un PDF ou trop grosse → REFUSE", async () => {
    const conv = (r: Response | Error) => platform(fakeFetch(r).fn).convert(TOKENS, EN, DEMO_BYTES);
    expect(await conv(json(400, { http_status_code: 400, message: "BR-CO-10" }))).toEqual({ error: "REFUSE" });
    expect(await conv(json(500, {}))).toEqual({ error: "INDISPONIBLE" });
    expect(await conv(new TypeError("fetch failed"))).toEqual({ error: "INDISPONIBLE" });
    expect(await conv(pdfReply(new Uint8Array(0)))).toEqual({ error: "REFUSE" });
    expect(await conv(json(200, EN))).toEqual({ error: "REFUSE" });
    expect(await conv(pdfReply(FX, { "content-length": String(11 * 1024 * 1024) }))).toEqual({ error: "REFUSE" });
  });
  it("vérification à blanc : conversion puis rapport de validation du fichier converti ; valide → ok", async () => {
    const { fn, calls } = fakeFetch(pdfReply(FX), json(200, { data: [{ file_name: "facture.pdf", file_size: 10, is_valid: true, duration: 1, format: "x", conformance_level: "x", subreports: [] }] }));
    expect(await platform(fn).validate(TOKENS, EN, DEMO_BYTES)).toEqual({ ok: true });
    expect(calls[1]!.url.pathname).toBe("/v1.beta/validation_reports");
    const f = (calls[1]!.init.body as FormData).get("file_name") as Blob;
    expect(new Uint8Array(await f.arrayBuffer())).toEqual(FX);
  });
  it("vérification à blanc : invalide → messages des échecs ; conversion refusée (400) → message de la plateforme", async () => {
    const report = {
      data: [
        {
          file_name: "f.pdf", file_size: 1, is_valid: false, duration: 1, format: "x", conformance_level: "x",
          subreports: [
            { validator: "a", checks_count: 3, messages: [], failures: [{ message: "[BR-CO-15] total with VAT", raw: "r" }] },
            { validator: "b", checks_count: 3, messages: [{ message: "info", raw: "r" }], failures: [{ message: "[BR-FR-10] siren", raw: "r" }] },
          ],
        },
      ],
    };
    expect(await platform(fakeFetch(pdfReply(FX), json(200, report)).fn).validate(TOKENS, EN, DEMO_BYTES)).toEqual({ ok: false, messages: ["[BR-CO-15] total with VAT", "[BR-FR-10] siren"] });
    expect(await platform(fakeFetch(json(400, { http_status_code: 400, message: "invalid seller" })).fn).validate(TOKENS, EN, DEMO_BYTES)).toEqual({ ok: false, messages: ["invalid seller"] });
    expect(await platform(fakeFetch(pdfReply(FX), json(502, {})).fn).validate(TOKENS, EN, DEMO_BYTES)).toEqual({ error: "INDISPONIBLE" });
    expect(await platform(fakeFetch(new TypeError("x")).fn).validate(TOKENS, EN, DEMO_BYTES)).toEqual({ error: "INDISPONIBLE" });
  });
  it("dépôt : PDF officiel en corps, external_id et processing_rule=B2B ; identifiant rendu", async () => {
    const { fn, calls } = fakeFetch(json(201, { id: 4242, external_id: "ext-1", direction: "out", created_at: "2026-12-14T10:00:00Z" }));
    expect(await platform(fn).send(TOKENS, FX, "ext-1")).toEqual({ id: 4242 });
    const c = calls[0]!;
    expect(c.url.pathname).toBe("/v1.beta/invoices");
    expect(Object.fromEntries(c.url.searchParams)).toEqual({ external_id: "ext-1", processing_rule: "B2B" });
    expect(header(c, "content-type")).toBe("application/pdf");
    expect(c.init.body).toEqual(FX);
    expect(c.init.redirect).toBe("error");
  });
  it("dépôt : délai, réseau, 5xx ou réponse illisible → INCERTAIN ; 429 → INDISPONIBLE ; 400 → REFUSE ; 401 → NON_AUTORISE", async () => {
    const send = (r: Response | Error) => platform(fakeFetch(r).fn).send(TOKENS, FX, "ext-1");
    expect(await send(new DOMException("timeout", "TimeoutError"))).toEqual({ error: "INCERTAIN" });
    expect(await send(new TypeError("fetch failed"))).toEqual({ error: "INCERTAIN" });
    expect(await send(json(500, {}))).toEqual({ error: "INCERTAIN" });
    expect(await send(json(200, { nope: 1 }))).toEqual({ error: "INCERTAIN" });
    expect(await send(json(429, {}))).toEqual({ error: "INDISPONIBLE" });
    expect(await send(json(400, {}))).toEqual({ error: "REFUSE" });
    expect(await send(json(401, {}))).toEqual({ error: "NON_AUTORISE" });
  });
  it("dépôt : external_id > 64 caractères, fichier vide ou > 10 Mo refusés sans appel", async () => {
    const { fn, calls } = fakeFetch();
    const p = platform(fn);
    expect(await p.send(TOKENS, FX, "x".repeat(65))).toEqual({ error: "REFUSE" });
    expect(await p.send(TOKENS, new Uint8Array(0), "ext")).toEqual({ error: "REFUSE" });
    expect(await p.send(TOKENS, new Uint8Array(10 * 1024 * 1024 + 1), "ext")).toEqual({ error: "REFUSE" });
    expect(calls).toHaveLength(0);
  });
  it("factures déposées relues : direction=out, ordre croissant, curseur ; external_id rendu ; ligne étrange sautée, curseur avancé", async () => {
    const { fn, calls } = fakeFetch(
      json(200, { has_after: true, data: [{ id: 10, direction: "out", external_id: "a", created_at: "2026-12-14T10:00:00Z" }, { id: 11, direction: "out", created_at: "x" }, { id: 12 }] }),
    );
    expect(await platform(fn).listOutgoing(TOKENS, 9, 50)).toEqual({
      hasAfter: true,
      lastId: 12,
      invoices: [
        { id: 10, externalId: "a", createdAt: "2026-12-14T10:00:00Z" },
        { id: 11, externalId: null, createdAt: "x" },
      ],
    });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ direction: "out", order: "asc", starting_after_id: "9", limit: "50" });
  });
  it("« Encaissée » : fr:212 avec montant encaissé (MEN), devise et date ; INCERTAIN si réseau ou 5xx", async () => {
    const { fn, calls } = fakeFetch(json(200, { id: 950, invoice_id: 4242, status_code: "fr:212", status_text: "Encaissée", created_at: "x" }));
    expect(await platform(fn).reportPayment(TOKENS, 4242, { amountCents: 123456, paidOn: "2026-12-13" })).toEqual({ ok: true, eventId: 950 });
    expect(JSON.parse(bodyOf(calls[0]!))).toEqual({
      invoice_id: 4242,
      status_code: "fr:212",
      details: [{ reported_data: [{ type_code: "MEN", amount: "1234.56", currency_code: "EUR", date: "2026-12-13" }] }],
    });
    expect(await platform(fakeFetch(new TypeError("x")).fn).reportPayment(TOKENS, 1, { amountCents: 1, paidOn: "2026-12-13" })).toEqual({ error: "INCERTAIN" });
    expect(await platform(fakeFetch(json(400, {})).fn).reportPayment(TOKENS, 1, { amountCents: 1, paidOn: "2026-12-13" })).toEqual({ error: "REFUSE" });
  });
  it("statuts lus : motif et note du détail rendus (refus du client)", async () => {
    const { fn } = fakeFetch(
      json(200, {
        has_after: false,
        data: [{ id: 5, invoice_id: 4242, status_code: "fr:210", status_text: "Refusée", created_at: "2026-12-14T11:00:00Z", details: [{ reason: "TX_TVA_ERR", notes: [{ contents: [{ content: "Mauvais taux" }] }] }] }],
      }),
    );
    expect(await platform(fn).listEvents(TOKENS, null, 100)).toEqual({
      hasAfter: false,
      lastId: 5,
      events: [{ id: 5, invoiceId: 4242, code: "fr:210", at: "2026-12-14T11:00:00Z", reasonCode: "TX_TVA_ERR", note: "Mauvais taux" }],
    });
  });
});

describe("faux fournisseur : envoi (étape 3b)", () => {
  const tok = { accessToken: "fake-a.732829320.1", refreshToken: "fake-r.732829320.1.x", accessExpiresAt: new Date(Date.now() + 60_000).toISOString() };
  it("annuaire : actif sauf SIREN marqué inactif ; panne programmée", async () => {
    const p = createFakeEInvoicePlatform();
    expect(await p.directoryActive(tok, "552100554")).toBe(true);
    p.inactiveSirens.add("552100554");
    expect(await p.directoryActive(tok, "552100554")).toBe(false);
    p.failNext("directoryActive", "INDISPONIBLE");
    expect(await p.directoryActive(tok, "552100554")).toEqual({ error: "INDISPONIBLE" });
  });
  it("vérification à blanc : valide par défaut, rejet programmé avec messages", async () => {
    const p = createFakeEInvoicePlatform();
    expect(await p.validate(tok, EN, DEMO_BYTES)).toEqual({ ok: true });
    p.rejectNext(["[BR-FR-10] siren"]);
    expect(await p.validate(tok, EN, DEMO_BYTES)).toEqual({ ok: false, messages: ["[BR-FR-10] siren"] });
    expect(await p.validate(tok, EN, DEMO_BYTES)).toEqual({ ok: true });
  });
  it("conversion, dépôt, relecture des dépôts, statut posé de l'extérieur, « Encaissée »", async () => {
    const p = createFakeEInvoicePlatform();
    const c = await p.convert(tok, EN, DEMO_BYTES);
    if ("error" in c) throw new Error("conversion refusée");
    expect(c.bytes.length).toBeGreaterThan(0);
    const s = await p.send(tok, c.bytes, "out-1");
    if ("error" in s) throw new Error("dépôt refusé");
    expect(p.deposits).toEqual([{ id: s.id, externalId: "out-1", siren: "732829320", bytes: c.bytes }]);
    const l = await p.listOutgoing(tok, null, 10);
    expect("error" in l ? l : l.invoices).toEqual([{ id: s.id, externalId: "out-1", createdAt: expect.any(String) }]);
    p.addEvent(s.id, "fr:210", undefined, { reasonCode: "DOUBLE_FACT", note: "déjà reçue" });
    const r = await p.reportPayment(tok, s.id, { amountCents: 5000, paidOn: "2026-12-13" });
    expect(r).toMatchObject({ ok: true });
    expect(p.payments).toEqual([{ invoiceId: s.id, amountCents: 5000, paidOn: "2026-12-13" }]);
    const ev = await p.listEvents(tok, null, 10);
    expect("error" in ev ? ev : ev.events.map((e) => [e.code, e.reasonCode ?? null, e.note ?? null])).toEqual([
      ["fr:210", "DOUBLE_FACT", "déjà reçue"],
      ["fr:212", null, null],
    ]);
  });
  it("pannes programmées : dépôt incertain mais gardé (relu ensuite), « Encaissée » indisponible", async () => {
    const p = createFakeEInvoicePlatform();
    p.failNext("send", "INCERTAIN", { applied: true });
    expect(await p.send(tok, FX, "out-2")).toEqual({ error: "INCERTAIN" });
    const l = await p.listOutgoing(tok, null, 10);
    expect("error" in l ? l : l.invoices.map((i) => i.externalId)).toEqual(["out-2"]);
    p.failNext("send", "INCERTAIN");
    expect(await p.send(tok, FX, "out-3")).toEqual({ error: "INCERTAIN" });
    expect(p.deposits.map((d) => d.externalId)).toEqual(["out-2"]);
    p.failNext("reportPayment", "INDISPONIBLE");
    expect(await p.reportPayment(tok, 1, { amountCents: 1, paidOn: "2026-12-13" })).toEqual({ error: "INDISPONIBLE" });
  });
});

describe("SuperPDP : déclarations des ventes aux particuliers (étape 3c)", () => {
  const TX = [
    {
      date: "2027-09-01",
      category_code: "TPS1" as const,
      currency: "EUR" as const,
      role_code: "SE" as const,
      tax_exclusive_amount: "500.00",
      tax_total: "50.00",
      tax_subtotals: [{ tax_percent: "10.00", taxable_amount: "500.00", tax_total: "50.00" }],
    },
  ];
  const PAY = [{ date: "2027-09-02", subtotals: [{ tax_percent: "10.00", amount: "302.20", currency_code: "EUR" as const }] }];

  it("régime de TVA : PATCH /companies avec vat_regime et has_vat_on_debits", async () => {
    const { fn, calls } = fakeFetch(json(200, { vat_regime: "monthly", has_vat_on_debits: false }));
    expect(await platform(fn).setVatRegime(TOKENS, { vatRegime: "monthly", hasVatOnDebits: false })).toEqual({ ok: true });
    expect(calls[0]!.init.method).toBe("PATCH");
    expect(calls[0]!.url.pathname).toBe("/v1.beta/companies");
    expect(JSON.parse(bodyOf(calls[0]!))).toEqual({ vat_regime: "monthly", has_vat_on_debits: false });
    expect(header(calls[0]!, "authorization")).toBe("Bearer acc-1");
    expect(header(calls[0]!, "x-impersonate-company")).toBeNull();
    expect(await platform(fakeFetch(json(401, {})).fn).setVatRegime(TOKENS, { vatRegime: "vat_exemption", hasVatOnDebits: false })).toEqual({ error: "NON_AUTORISE" });
    expect(await platform(fakeFetch(json(429, {})).fn).setVatRegime(TOKENS, { vatRegime: "quarterly", hasVatOnDebits: true })).toEqual({ error: "INDISPONIBLE" });
  });

  it("totaux par jour : corps { data: [...] } exact, identifiants rendus", async () => {
    const { fn, calls } = fakeFetch(json(200, { data: [{ id: 71, ...TX[0] }] }));
    expect(await platform(fn).postB2cTransactions(TOKENS, TX)).toEqual({ ids: [71] });
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/v1.beta/b2c_transactions");
    expect(JSON.parse(bodyOf(calls[0]!))).toEqual({ data: TX });
    expect(header(calls[0]!, "content-type")).toBe("application/json");
  });

  it("encaissements : corps { data: [...] } exact, identifiants rendus", async () => {
    const { fn, calls } = fakeFetch(json(200, { has_more: false, data: [{ id: 81, ...PAY[0] }] }));
    expect(await platform(fn).postB2cPayments(TOKENS, PAY)).toEqual({ ids: [81] });
    expect(calls[0]!.url.pathname).toBe("/v1.beta/b2c_payments");
    expect(JSON.parse(bodyOf(calls[0]!))).toEqual({ data: PAY });
  });

  it("envoi : réseau, 5xx ou réponse illisible → INCERTAIN ; 429 → INDISPONIBLE ; 400 → REFUSE avec message ; 401 → NON_AUTORISE", async () => {
    const post = (r: Response | Error) => platform(fakeFetch(r).fn).postB2cTransactions(TOKENS, TX);
    expect(await post(new TypeError("fetch failed"))).toEqual({ error: "INCERTAIN" });
    expect(await post(json(502, {}))).toEqual({ error: "INCERTAIN" });
    expect(await post(json(200, { nope: 1 }))).toEqual({ error: "INCERTAIN" });
    expect(await post(json(429, {}))).toEqual({ error: "INDISPONIBLE" });
    expect(await post(json(400, { message: "tax_percent is invalid" }))).toEqual({ error: "REFUSE", message: "tax_percent is invalid" });
    expect(await post(json(400, {}))).toEqual({ error: "REFUSE" });
    expect(await post(json(401, {}))).toEqual({ error: "NON_AUTORISE" });
    expect(await platform(fakeFetch().fn).postB2cTransactions(TOKENS, [])).toEqual({ ids: [] });
  });

  it("derniers envois relus (ordre décroissant) : montants en centimes, lignes étranges sautées", async () => {
    const { fn, calls } = fakeFetch(
      json(200, {
        has_more: false,
        data: [
          { id: 72, date: "2027-09-01", category_code: "TPS1", currency: "EUR", role_code: "SE", tax_exclusive_amount: "-500.0", tax_total: "-50", tax_subtotals: [{ tax_percent: "10.0", taxable_amount: "-500.0", tax_total: "-50" }] },
          { id: 73, date: "x" },
        ],
      }),
    );
    expect(await platform(fn).listB2cTransactions(TOKENS, 100)).toEqual([
      { id: 72, date: "2027-09-01", category: "TPS1", htCents: -50_000, vatCents: -5_000, subtotals: [{ vatBp: 1000, htCents: -50_000, vatCents: -5_000 }] },
    ]);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ order: "desc", limit: "100" });
    const p = fakeFetch(json(200, { has_more: false, data: [{ id: 82, date: "2027-09-02", subtotals: [{ tax_percent: "10.00", amount: "302.20", currency_code: "EUR" }] }] }));
    expect(await platform(p.fn).listB2cPayments(TOKENS, 100)).toEqual([{ id: 82, date: "2027-09-02", subtotals: [{ vatBp: 1000, amountCents: 30_220 }] }]);
    expect(Object.fromEntries(p.calls[0]!.url.searchParams)).toEqual({ order: "desc", role_code: "SE", limit: "100" });
  });

  it("transmissions : ordre croissant, curseur, dernier statut, has_more", async () => {
    const { fn, calls } = fakeFetch(
      json(200, {
        has_more: true,
        data: [
          {
            id: 5,
            company_id: 1,
            kind: "transaction",
            role_code: "SE",
            start_period: "2027-09-01",
            end_period: "2027-09-10",
            events: [
              { id: 2, status_code: "ppf:ereporting-ack", created_at: "2027-09-12T08:00:00Z" },
              { id: 1, status_code: "ppf:ereporting", created_at: "2027-09-11T08:00:00Z" },
            ],
          },
          { id: 6, kind: "payment" },
        ],
      }),
    );
    expect(await platform(fn).listEreportings(TOKENS, 4, 50)).toEqual({
      hasMore: true,
      lastId: 6,
      items: [{ id: 5, kind: "transaction", start: "2027-09-01", end: "2027-09-10", status: "ppf:ereporting-ack", at: "2027-09-12T08:00:00Z" }],
    });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ order: "asc", role_code: "SE", starting_after_id: "4", limit: "50" });
  });
});

describe("faux fournisseur : déclarations", () => {
  const t = { accessToken: "fake-a.732829320.1", refreshToken: "r", accessExpiresAt: "2099-01-01T00:00:00Z" };
  it("garde ce qu'il reçoit, rend des identifiants, simule panne, refus et réponse perdue ; transmission rejetée sur demande", async () => {
    const p = createFakeEInvoicePlatform();
    expect(await p.setVatRegime(t, { vatRegime: "vat_exemption", hasVatOnDebits: false })).toEqual({ ok: true });
    expect(p.vatRegimes.get("732829320")).toEqual({ vatRegime: "vat_exemption", hasVatOnDebits: false });
    const body = [{ date: "2027-09-01", category_code: "TPS1" as const, currency: "EUR" as const, role_code: "SE" as const, tax_exclusive_amount: "1.00", tax_total: "0.00", tax_subtotals: [{ tax_percent: "0.00", taxable_amount: "1.00", tax_total: "0.00" }] }];
    const r = await p.postB2cTransactions(t, body);
    expect("ids" in r ? r.ids.length : r).toBe(1);
    expect(p.b2cTransactions.map((x) => x.body)).toEqual(body);
    p.failNext("postB2cTransactions", "INCERTAIN", { applied: true });
    expect(await p.postB2cTransactions(t, body)).toEqual({ error: "INCERTAIN" });
    expect(p.b2cTransactions).toHaveLength(2);
    expect(await p.listB2cTransactions(t, 10)).toHaveLength(2);
    p.failNext("postB2cPayments", "REFUSE");
    expect(await p.postB2cPayments(t, [{ date: "2027-09-01", subtotals: [{ tax_percent: "0.00", amount: "1.00", currency_code: "EUR" }] }])).toEqual({ error: "REFUSE" });
    expect(p.b2cPayments).toHaveLength(0);
    const id = p.addEreporting("732829320", { kind: "transaction", start: "2027-09-01", end: "2027-09-10", status: "ppf:ereporting-rejected" });
    const l = await p.listEreportings(t, null, 10);
    expect("error" in l ? l : l.items).toEqual([{ id, kind: "transaction", start: "2027-09-01", end: "2027-09-10", status: "ppf:ereporting-rejected", at: expect.any(String) }]);
    expect(await p.listEreportings({ ...t, accessToken: "fake-a.111111111.1" }, null, 10)).toMatchObject({ items: [] });
  });
});
