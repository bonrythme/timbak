import { organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { receivedInvoiceDetailSchema, receivedInvoiceListSchema } from "@timbak/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeEInvoicePlatform, type FakeEInvoicePlatform } from "../providers/einvoice.js";
import { testServer } from "../test-support.js";
import { createMemoryEinvoiceQueue } from "./bull-einvoice.js";
import { runStatusRequest } from "./status-job.js";
import { syncOrg } from "./sync.js";

/*
 * T2.4 étape 3a (ADR-032) — statuts envoyés depuis « Factures reçues » : C'est bon, Refuser (motif), Je l'ai payée.
 * Envoi 5 secondes après le clic ([Annuler]), un seul essai ; un envoi incertain n'est jamais refait tout seul.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});
const KEY = Buffer.alloc(32, 8);
let sirenSeq = 700_000_000 + Math.floor(Math.random() * 200_000) * 1000;
function newSiret(): string {
  for (;;) {
    const siren = String(++sirenSeq);
    for (let n = 0; n < 100_000; n++) {
      const s = siren + String(n).padStart(5, "0");
      const sum = [...s].reverse().reduce((acc, c, i) => {
        let d = Number(c) * (i % 2 ? 2 : 1);
        if (d > 9) d -= 9;
        return acc + d;
      }, 0);
      if (sum % 10 === 0) return s;
    }
  }
}
const en = { number: "F-77", issue_date: "2026-12-10", currency_code: "EUR", type_code: 380, seller: { name: "Leroy Pro" }, totals: { total_without_vat: "100.00", total_vat_amount: "20.00", total_with_vat: "120.00" } };

async function setup() {
  const fake = createFakeEInvoicePlatform();
  const queue = createMemoryEinvoiceQueue();
  const t = Object.assign(testServer(app.db, new Date(), { einvoice: { platform: fake, tokenKey: KEY, dailyActivations: 10_000, queue } }), { queue, fake });
  const email = `statuts-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", token)).json().organization.id as string;
  await owner.db.update(organizations).set({ siret: newSiret(), identitySource: "SIRENE" }).where(eq(organizations.id, orgId));
  const url = new URL((await req(t, "POST", "/einvoice/activation", token)).json().url as string);
  await t.server.inject({ method: "GET", url: url.pathname + url.search, remoteAddress: `10.1.${Math.floor(Math.random() * 250)}.1` });
  t.clock.now = new Date(t.clock.now.getTime() + 1000);
  fake.addIncoming(en);
  const deps = { db: app.db, platform: fake, tokenKey: KEY, now: () => t.clock.now };
  await syncOrg(deps, orgId);
  const list = receivedInvoiceListSchema.parse((await req(t, "GET", "/received-invoices", token)).json());
  return { t, token, orgId, deps, id: list.invoices[0]!.id };
}
type T = Awaited<ReturnType<typeof setup>>["t"];
const req = (t: { server: ReturnType<typeof testServer>["server"] }, method: "GET" | "POST", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const detail = async (t: T, token: string, id: string) => receivedInvoiceDetailSchema.parse((await req(t, "GET", `/received-invoices/${id}`, token)).json());
const later = (t: T, ms: number) => {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
};
const lastRequestId = (t: T) => [...t.queue.statuses.keys()].at(-1)!;

describe("statuts envoyés", () => {
  it("C'est bon : envoi 5 s plus tard, état « validée », puis Je l'ai payée ; PDF lisible servi", async () => {
    const { t, token, orgId, deps, id } = await setup();
    const pdf = await req(t, "GET", `/received-invoices/${id}/pdf`, token);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    const r = await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" });
    expect(r.statusCode).toBe(202);
    expect(t.queue.statuses.get(r.json().requestId)).toEqual({ orgId, delayMs: 5000 });
    expect(await runStatusRequest(deps, orgId, r.json().requestId)).toEqual({ retryAt: new Date(t.clock.now.getTime() + 5000) });
    later(t, 5000);
    expect(await runStatusRequest(deps, orgId, r.json().requestId)).toBe("ENVOYEE");
    expect(t.fake.sent).toEqual([{ invoiceId: 1, code: "fr:205" }]);
    expect(await detail(t, token, id)).toMatchObject({ state: "VALIDEE", request: { kind: "VALIDEE", state: "ENVOYEE" } });
    const paid = await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "PAYEE", paidOn: "2026-12-14" });
    later(t, 5000);
    expect(await runStatusRequest(deps, orgId, paid.json().requestId)).toBe("ENVOYEE");
    expect(t.fake.sent.at(-1)).toEqual({ invoiceId: 1, code: "fr:211", paidOn: "2026-12-14" });
    expect((await detail(t, token, id)).state).toBe("PAYEE");
    expect((await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "PAYEE", paidOn: "2026-12-14" })).statusCode).toBe(409);
  });
  it("[Annuler] à temps → aucun envoi ; trop tard → refusé", async () => {
    const { t, token, orgId, deps, id } = await setup();
    const r = (await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "REFUSEE", reason: "DEJA_RECUE" })).json();
    later(t, 2000);
    expect((await req(t, "POST", `/received-invoices/${id}/status/cancel`, token)).statusCode).toBe(204);
    expect(t.queue.statuses.has(r.requestId)).toBe(false);
    later(t, 5000);
    expect(await runStatusRequest(deps, orgId, r.requestId)).toBe("SKIPPED");
    expect(t.fake.calls.sendStatus).toBe(0);
    expect((await detail(t, token, id)).state).toBe("A_REGARDER");
    await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" });
    later(t, 6000);
    expect((await req(t, "POST", `/received-invoices/${id}/status/cancel`, token)).statusCode).toBe(409);
  });
  it("refus : motif obligatoire, envoyé avec la note ; refus de la plateforme → facture inchangée, « Pas envoyé »", async () => {
    const { t, token, orgId, deps, id } = await setup();
    expect((await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "REFUSEE" })).statusCode).toBe(400);
    expect((await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "REFUSEE", reason: "AUTRE" })).statusCode).toBe(400);
    const r = (await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "REFUSEE", reason: "TVA_FAUSSE", note: "Taux réduit attendu" })).json();
    later(t, 5000);
    t.fake.failNext("sendStatus", "REFUSE");
    expect(await runStatusRequest(deps, orgId, r.requestId)).toBe("REFUSEE_PAR_PLATEFORME");
    expect(await detail(t, token, id)).toMatchObject({ state: "A_REGARDER", request: { state: "REFUSEE_PAR_PLATEFORME" } });
    const again = (await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "REFUSEE", reason: "TVA_FAUSSE", note: "Taux réduit attendu" })).json();
    later(t, 5000);
    expect(await runStatusRequest(deps, orgId, again.requestId)).toBe("ENVOYEE");
    expect(t.fake.sent.at(-1)).toEqual({ invoiceId: 1, code: "fr:210", reasonCode: "TX_TVA_ERR", note: "Taux réduit attendu" });
    expect((await detail(t, token, id)).state).toBe("REFUSEE");
  });
  it("Review Focus 5 : délai dépassé → « à vérifier », aucun second appel, puis statut lu → envoyé", async () => {
    const { t, token, orgId, deps, id } = await setup();
    const r = (await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" })).json();
    later(t, 5000);
    t.fake.failNext("sendStatus", "INCERTAIN");
    expect(await runStatusRequest(deps, orgId, r.requestId)).toBe("INCERTAINE");
    expect(await runStatusRequest(deps, orgId, r.requestId)).toBe("SKIPPED");
    expect(t.fake.calls.sendStatus).toBe(1);
    expect((await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" })).statusCode).toBe(409);
    expect(await detail(t, token, id)).toMatchObject({ state: "A_REGARDER", request: { state: "INCERTAINE" }, canUnblock: false });
    t.fake.addEvent(1, "fr:205");
    later(t, 1000);
    await syncOrg(deps, orgId);
    expect(await detail(t, token, id)).toMatchObject({ state: "VALIDEE", request: { state: "ENVOYEE" } });
  });
  it("tâche tuée pendant l'envoi → rejouée par la file : jamais renvoyé ; [Annuler] trop tard", async () => {
    const { t, token, orgId, deps, id } = await setup();
    const r = (await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" })).json();
    later(t, 5000);
    const crash = { ...deps, platform: { ...t.fake, sendStatus: async () => Promise.reject(new Error("processus tué")) } };
    await expect(runStatusRequest(crash, orgId, r.requestId)).rejects.toThrow();
    expect(await runStatusRequest(deps, orgId, r.requestId)).toBe("SKIPPED");
    expect(t.fake.calls.sendStatus).toBe(0);
    expect((await req(t, "POST", `/received-invoices/${id}/status/cancel`, token)).statusCode).toBe(409);
    expect((await detail(t, token, id)).request).toMatchObject({ state: "INCERTAINE" });
  });
  it("déblocage : refusé avant une actualisation, accepté après une actualisation sans notre statut", async () => {
    const { t, token, orgId, deps, id } = await setup();
    const r = (await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" })).json();
    later(t, 5000);
    t.fake.failNext("sendStatus", "INCERTAIN");
    await runStatusRequest(deps, orgId, r.requestId);
    expect((await req(t, "POST", `/received-invoices/${id}/status/unblock`, token)).statusCode).toBe(409);
    later(t, 1000);
    await syncOrg(deps, orgId);
    expect((await detail(t, token, id)).canUnblock).toBe(true);
    expect((await req(t, "POST", `/received-invoices/${id}/status/unblock`, token)).statusCode).toBe(204);
    expect(await detail(t, token, id)).toMatchObject({ request: { state: "REFUSEE_PAR_PLATEFORME" }, canUnblock: false });
    expect((await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" })).statusCode).toBe(202);
  });
  it("réveil perdu → « à vérifier » à la lecture suivante, jamais renvoyé seul", async () => {
    const { t, token, orgId, deps, id } = await setup();
    await req(t, "POST", `/received-invoices/${id}/status`, token, { kind: "VALIDEE" });
    later(t, 10 * 60_000);
    await syncOrg(deps, orgId);
    expect((await detail(t, token, id)).request).toMatchObject({ state: "INCERTAINE" });
    expect(t.fake.calls.sendStatus).toBe(0);
  });
  it("salarié : 403 ; facture d'une autre entreprise : 404", async () => {
    const a = await setup();
    const b = await setup();
    const fieldCode = (await req(a.t, "POST", "/team/field-users", a.token, { displayName: "Léa" })).json().code as string;
    const field = (await a.t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: fieldCode } })).json().token as string;
    for (const [m, u] of [
      ["GET", "/received-invoices"],
      ["GET", `/received-invoices/${a.id}`],
      ["GET", `/received-invoices/${a.id}/pdf`],
      ["POST", `/received-invoices/${a.id}/status`],
      ["POST", `/received-invoices/${a.id}/status/cancel`],
      ["POST", `/received-invoices/${a.id}/status/unblock`],
    ] as const) {
      expect((await req(a.t, m, u, field, m === "POST" ? { kind: "VALIDEE" } : undefined)).statusCode).toBe(403);
    }
    expect((await req(a.t, "GET", `/received-invoices/${b.id}`, a.token)).statusCode).toBe(404);
    expect((await req(a.t, "GET", `/received-invoices/${b.id}/pdf`, a.token)).statusCode).toBe(404);
    expect((await req(a.t, "POST", `/received-invoices/${b.id}/status`, a.token, { kind: "VALIDEE" })).statusCode).toBe(404);
    expect((await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from einvoice_status_requests where organization_id = ${b.orgId}`))[0]!.n).toBe(0);
  });
});
