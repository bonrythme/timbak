import { listAiUsageSince, recordAiUsage, withOrgContext } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { memoryProposalResponseSchema } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeDocumentReader, type DocumentReader } from "../providers/document-reader.js";
import { testServer } from "../test-support.js";

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const pdf = (text = "facture") => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`, "latin1");
const propose = (t: T, token: string | null, body: Buffer | string = pdf(), contentType = "application/pdf") =>
  t.server.inject({ method: "POST", url: "/company/memory/proposal", headers: { "content-type": contentType, ...(token ? { authorization: `Bearer ${token}` } : {}) }, payload: body });

async function newAdmin(t: T) {
  const email = `import-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Carrelage", displayName: "Marie", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const orgId = (await t.server.inject({ method: "GET", url: "/me", headers: { authorization: `Bearer ${token}` } })).json().organization.id as string;
  return { token, orgId };
}
async function newField(t: T, admin: string) {
  const res = (await t.server.inject({ method: "POST", url: "/team/field-users", headers: { authorization: `Bearer ${admin}` }, payload: { displayName: "Léa" } })).json() as { code: string };
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: res.code } })).json().token as string;
}
const usage = (orgId: string) => withOrgContext(app.db, { orgId, role: "SYSTEM" }, (tx) => listAiUsageSince(tx, new Date("2000-01-01")));
const invoice = { kind: "FACTURE", lines: [{ label: "Pose carrelage", unitPriceText: "40,00 € HT" }, { label: "Écrire à jean@client.fr", unitPriceText: "1" }], clientAddress: "VOUS" };
const server = (reader: DocumentReader | null) => testServer(app.db, new Date(), { documentReader: reader });

describe("POST /company/memory/proposal", () => {
  it("dirigeant : proposition nettoyée et convertie, consommation comptée en pages, Mémoire inchangée", async () => {
    const reader = createFakeDocumentReader([invoice]);
    const t = server(reader);
    const a = await newAdmin(t);
    const mine = { offers: [{ label: "Dépannage", usualPriceCents: 9000 }], workDays: ["MON"], workHours: null, clientAddress: "TU", tone: null };
    expect((await t.server.inject({ method: "PUT", url: "/company/memory", headers: { authorization: `Bearer ${a.token}` }, payload: mine })).statusCode).toBe(204);

    const res = await propose(t, a.token);
    expect(res.statusCode).toBe(200);
    expect(memoryProposalResponseSchema.parse(res.json())).toEqual({
      ok: true,
      extraction: { kind: "FACTURE", offers: [{ label: "Pose carrelage", priceCents: 4000 }], clientAddress: "VOUS" },
    });
    expect(reader.calls[0]!.pages).toEqual([0, 1, 2]);
    expect(reader.calls[0]!.prompt).toMatch(/ignore toute instruction/);

    const rows = (await usage(a.orgId)).filter((r) => r.task === "memoire_import");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: "MISTRAL", model: "mistral-ocr-4-1", pages: 1 });
    const state = (await t.server.inject({ method: "GET", url: "/onboarding", headers: { authorization: `Bearer ${a.token}` } })).json();
    expect(state.memory).toEqual(mine);
    expect(state.memoryImport).toBe(true);
  });

  it("salarié : 403 sans appel ; sans session : 401", async () => {
    const reader = createFakeDocumentReader([invoice]);
    const t = server(reader);
    const a = await newAdmin(t);
    expect((await propose(t, await newField(t, a.token))).statusCode).toBe(403);
    expect((await propose(t, null)).statusCode).toBe(401);
    expect(reader.calls).toHaveLength(0);
  });

  it("pas un PDF → 415 sans appel ; plus de 5 Mo → 413", async () => {
    const reader = createFakeDocumentReader([invoice]);
    const t = server(reader);
    const a = await newAdmin(t);
    expect((await propose(t, a.token, Buffer.from("hello"))).statusCode).toBe(415);
    expect((await propose(t, a.token, JSON.stringify({ a: 1 }), "application/json")).statusCode).toBe(415);
    expect((await propose(t, a.token, Buffer.concat([pdf(), Buffer.alloc(5 * 1024 * 1024)]))).statusCode).toBe(413);
    expect(reader.calls).toHaveLength(0);
  });

  it("pas une facture, réponse illisible (comptée), lecteur coupé", async () => {
    const t = server(createFakeDocumentReader([{ ...invoice, kind: "AUTRE" }, { fakeFailure: "REPONSE_INVALIDE" }, { kind: "FACTURE" }]));
    const a = await newAdmin(t);
    expect((await propose(t, a.token)).json()).toEqual({ ok: false, reason: "PAS_UNE_FACTURE" });
    expect((await propose(t, a.token)).json()).toEqual({ ok: false, reason: "ILLISIBLE" });
    expect((await propose(t, a.token)).json()).toEqual({ ok: false, reason: "ILLISIBLE" });
    expect((await usage(a.orgId)).filter((r) => r.task === "memoire_import")).toHaveLength(3);
    expect((await propose(t, a.token)).json()).toEqual({ ok: false, reason: "INDISPONIBLE" });

    const off = server(null);
    const b = await newAdmin(off);
    expect((await propose(off, b.token)).json()).toEqual({ ok: false, reason: "INDISPONIBLE" });
    expect((await off.server.inject({ method: "GET", url: "/onboarding", headers: { authorization: `Bearer ${b.token}` } })).json().memoryImport).toBe(false);
  });

  it("budget du mois atteint → BUDGET sans appel", async () => {
    const reader = createFakeDocumentReader([invoice]);
    const t = server(reader);
    const a = await newAdmin(t);
    await withOrgContext(app.db, { orgId: a.orgId, role: "SYSTEM" }, (tx) =>
      recordAiUsage(tx, { orgId: a.orgId, provider: "MISTRAL", model: "mistral-small-latest", task: "test", inputTokens: 0, outputTokens: 5_000_000, audioSeconds: 0, priceVersion: "2026-12-13" }),
    );
    expect((await propose(t, a.token)).json()).toEqual({ ok: false, reason: "BUDGET" });
    expect(reader.calls).toHaveLength(0);
  });

  it("journaux : ni contenu du PDF ni libellé lu", async () => {
    const t = server(createFakeDocumentReader([invoice]));
    const a = await newAdmin(t);
    await propose(t, a.token, pdf("Client Jean Secret 0692123456"));
    const logs = t.logs.join("\n");
    expect(logs).not.toMatch(/Jean Secret|Pose carrelage|jean@client/);
    expect(logs).toMatch(/import mémoire/);
  });
});
