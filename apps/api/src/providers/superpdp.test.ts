import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFakeEInvoicePlatform, type PlatformTokens } from "./einvoice.js";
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
});
