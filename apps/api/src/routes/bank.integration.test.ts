import { PDFDocument } from "@cantoo/pdf-lib";
import { organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { availableSchema, bankAccountsSchema, importPreviewSchema, toMatchListSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeDocumentReader, type DocumentReader } from "../providers/document-reader.js";
import { testServer } from "../test-support.js";

/* T2.4 étape 2 (ADR-031) — routes « Ma banque » : dirigeant seulement, fichier jamais gardé, PDF contrôlé au centime. */

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

async function newAdmin(t: T) {
  const email = `banque-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  await owner.db.update(organizations).set({ legalName: "BOUTIQUE DU LAGON", siret: "73282932000074" }).where(eq(organizations.id, orgId));
  await owner.db.insert(organizationTaxSettings).values({
    organizationId: orgId,
    territory: "FR_METRO",
    isMicro: true,
    microActivity: "VENTE",
    cfpCategory: "COMMERCANT",
    vlOption: false,
    activityStart: "2020-01-01",
    chargesVat: "NO",
    declarationPeriod: "MENSUELLE",
    confirmedRates: [],
    confirmedBy: me.user.id,
  });
  return token;
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const b64 = (s: string | Uint8Array) => Buffer.from(typeof s === "string" ? Buffer.from(s, "utf8") : s).toString("base64");
async function pdfOf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  return doc.save();
}
const CSV = "Date;Libellé;Montant;Solde\n05/12/2026;VIR CLIENT DE PASSAGE;40,00;1 040,00\n04/12/2026;CB BOULANGERIE;-3,50;1 000,00\n04/12/2026;CB BOULANGERIE;-3,50;1 003,50\n";
const ANNOTATION = {
  isBankStatement: true,
  openingBalanceText: "100,00",
  closingBalanceText: "150,00",
  periodStartText: "01/11/2026",
  periodEndText: "30/11/2026",
  accountEndText: "",
  lines: [
    { dateText: "03/11", label: "VIR CLIENT", amountText: "60,00", direction: "ENTREE" },
    { dateText: "20/11", label: "CB GARAGE", amountText: "10,00", direction: "SORTIE" },
  ],
};
const server = (reader: DocumentReader | null = null) => testServer(app.db, new Date("2026-12-14T10:00:00Z"), { documentReader: reader });

describe("Ma banque : routes", () => {
  it("parcours CSV : compte, aperçu (doublons du jour gardés), import, à pointer, recette en 1 clic, dépointer, disponible", async () => {
    const t = server();
    const token = await newAdmin(t);
    const created = await req(t, "POST", "/bank/accounts", token, { name: "Compte pro", last4: null });
    expect(created.statusCode).toBe(201);
    const accountId = created.json().id as string;
    const accounts = bankAccountsSchema.parse((await req(t, "GET", "/bank/accounts", token)).json());
    expect(accounts).toMatchObject({ accounts: [{ id: accountId, name: "Compte pro", balance: null }], pdfReading: false });

    const pv = await req(t, "POST", "/bank/imports/preview", token, { accountId, fileBase64: b64(CSV) });
    expect(pv.statusCode).toBe(200);
    const preview = importPreviewSchema.parse(pv.json());
    expect(preview).toMatchObject({ format: "CSV", newCount: 3, balance: { cents: 104_000, on: "2026-12-05" }, period: { start: "2026-12-04", end: "2026-12-05" } });
    expect(preview.csv!.mapping).not.toBeNull();

    const commit = { accountId, format: "CSV", lines: preview.lines, period: null, balance: preview.balance, pdf: null, mapping: preview.csv!.mapping };
    const done = await req(t, "POST", "/bank/imports", token, commit);
    expect(done.statusCode).toBe(201);
    expect(done.json()).toMatchObject({ added: 3, skipped: 0 });
    expect((await req(t, "POST", "/bank/imports", token, { ...commit, balance: null })).json()).toEqual({ error: "RIEN_A_IMPORTER" });
    // Les réglages de colonnes sont retenus pour ce compte.
    expect(bankAccountsSchema.parse((await req(t, "GET", "/bank/accounts", token)).json()).accounts[0]!.csvMapping).toEqual(preview.csv!.mapping);

    const view = toMatchListSchema.parse((await req(t, "GET", "/bank/to-match", token)).json());
    expect(view.lines.map((l) => l.label)).toEqual(["VIR CLIENT DE PASSAGE"]);
    expect(view.lines[0]!.proposal).toEqual({ kind: "RECETTE_SANS_FACTURE" });
    const m = await req(t, "POST", `/bank/lines/${view.lines[0]!.id}/match`, token, { kind: "RECETTE_SANS_FACTURE", nature: "BIEN" });
    expect(m.statusCode).toBe(201);
    expect((await req(t, "POST", `/bank/lines/${view.lines[0]!.id}/match`, token, { kind: "IGNOREE" })).json()).toEqual({ error: "DEJA_POINTEE" });
    expect((await req(t, "GET", "/micro/receipts?year=2026", token)).json().total.amountCents).toBe(4_000);
    expect((await req(t, "POST", `/bank/matches/${m.json().matchId}/cancel`, token)).statusCode).toBe(204);
    expect((await req(t, "GET", "/micro/receipts?year=2026", token)).json().total.amountCents).toBe(0);

    const a = availableSchema.parse((await req(t, "GET", "/bank/available", token)).json());
    expect(a).toMatchObject({ available: { bankCents: 104_000, asOf: "2026-12-05", vatCents: null }, vat: null, toMatchCount: 1 });

    const imports = (await req(t, "GET", "/bank/imports", token)).json() as { id: string }[];
    expect((await req(t, "POST", `/bank/imports/${imports[0]!.id}/withdraw`, token)).statusCode).toBe(204);
    expect(toMatchListSchema.parse((await req(t, "GET", "/bank/to-match", token)).json()).lines).toEqual([]);
  });

  it("PDF : aperçu lu par le lecteur simulé et contrôlé ; un import qui ne tombe pas juste est refusé (RELEVE_PAS_JUSTE)", async () => {
    const reader = createFakeDocumentReader([ANNOTATION]);
    const t = server(reader);
    const token = await newAdmin(t);
    const accountId = (await req(t, "POST", "/bank/accounts", token, { name: "Compte pro", last4: null })).json().id as string;
    expect(bankAccountsSchema.parse((await req(t, "GET", "/bank/accounts", token)).json()).pdfReading).toBe(true);
    const preview = importPreviewSchema.parse((await req(t, "POST", "/bank/imports/preview", token, { accountId, fileBase64: b64(await pdfOf(2)) })).json());
    expect(reader.calls[0]!.pages).toEqual([0, 1]);
    expect(preview).toMatchObject({ format: "PDF", pdf: { openingCents: 10_000, closingCents: 15_000, gapCents: 0 }, newCount: 2, balance: { cents: 15_000, on: "2026-11-30" } });

    const base = { accountId, format: "PDF", period: preview.period, balance: null, pdf: { openingCents: 10_000, closingCents: 15_000 }, mapping: null };
    const wrong = preview.lines.map((l, i) => (i === 1 ? { ...l, amountCents: -999 } : l));
    expect((await req(t, "POST", "/bank/imports", token, { ...base, lines: wrong })).json()).toEqual({ error: "RELEVE_PAS_JUSTE" });
    expect((await req(t, "POST", "/bank/imports", token, { ...base, lines: [preview.lines[0]] })).json()).toEqual({ error: "RELEVE_PAS_JUSTE" });
    expect((await req(t, "POST", "/bank/imports", token, { ...base, lines: [{ ...preview.lines[0]!, operationOn: "2026-12-01" }, preview.lines[1]] })).json()).toEqual({ error: "HORS_PERIODE" });
    const ok = await req(t, "POST", "/bank/imports", token, { ...base, lines: preview.lines });
    expect(ok.statusCode).toBe(201);
    expect(availableSchema.parse((await req(t, "GET", "/bank/available", token)).json()).available).toMatchObject({ bankCents: 15_000, asOf: "2026-11-30", stale: true });
  });

  it("fichier de plus de 5 Mo : 413 ; PDF sans lecteur : 503 ; PDF de 11 pages : 413, sans appel", async () => {
    const reader = createFakeDocumentReader([ANNOTATION]);
    const t = server(reader);
    const token = await newAdmin(t);
    const accountId = (await req(t, "POST", "/bank/accounts", token, { name: "Compte pro", last4: null })).json().id as string;
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41);
    const r = await req(t, "POST", "/bank/imports/preview", token, { accountId, fileBase64: big.toString("base64") });
    expect(r.statusCode).toBe(413);
    expect((await req(t, "POST", "/bank/imports/preview", token, { accountId, fileBase64: b64(await pdfOf(11)) })).statusCode).toBe(413);
    expect(reader.calls).toHaveLength(0);
    const t2 = server(null);
    const token2 = await newAdmin(t2);
    const acc2 = (await req(t2, "POST", "/bank/accounts", token2, { name: "Compte pro", last4: null })).json().id as string;
    const r2 = await req(t2, "POST", "/bank/imports/preview", token2, { accountId: acc2, fileBase64: b64(await pdfOf(1)) });
    expect([r2.statusCode, r2.json()]).toEqual([503, { error: "INDISPONIBLE" }]);
  });

  it("gros fichier : plus de 5000 opérations refusé dès l'aperçu ; 5000 opérations à long libellé s'importent", async () => {
    const t = server();
    const token = await newAdmin(t);
    const accountId = (await req(t, "POST", "/bank/accounts", token, { name: "Compte pro", last4: null })).json().id as string;
    const row = (i: number) => `${String(1 + (i % 28)).padStart(2, "0")}/11/2026;CB ${"MAGASIN DE BRICOLAGE ".repeat(12)}${i};-${1 + (i % 90)},00`;
    const big = ["Date;Libellé;Montant", ...Array.from({ length: 5001 }, (_, i) => row(i))].join("\n");
    const refused = await req(t, "POST", "/bank/imports/preview", token, { accountId, fileBase64: b64(big) });
    expect(refused.statusCode).toBe(413);
    expect(refused.json()).toEqual({ error: "TROP_DE_LIGNES" });

    const ok = ["Date;Libellé;Montant", ...Array.from({ length: 5000 }, (_, i) => row(i))].join("\n");
    const preview = importPreviewSchema.parse((await req(t, "POST", "/bank/imports/preview", token, { accountId, fileBase64: b64(ok) })).json());
    expect(preview.lines).toHaveLength(5000);
    const done = await req(t, "POST", "/bank/imports", token, { accountId, format: "CSV", lines: preview.lines, period: null, balance: { cents: 1_000, on: "2026-11-28" }, pdf: null, mapping: preview.csv!.mapping });
    expect(done.statusCode).toBe(201);
  }, 60_000);

  it("salarié : 403 partout ; autre entreprise : 404", async () => {
    const t = server();
    const token = await newAdmin(t);
    const other = await newAdmin(t);
    const field = await newField(t, token);
    const accountId = (await req(t, "POST", "/bank/accounts", token, { name: "Compte pro", last4: "1234" })).json().id as string;
    await req(t, "POST", "/bank/imports", token, { accountId, format: "CSV", lines: [{ operationOn: "2026-12-01", label: "VIR", amountCents: 500, bankRef: null }], period: null, balance: null, pdf: null, mapping: null });
    const lineId = toMatchListSchema.parse((await req(t, "GET", "/bank/to-match", token)).json()).lines[0]!.id;
    const importId = ((await req(t, "GET", "/bank/imports", token)).json() as { id: string }[])[0]!.id;
    const id = crypto.randomUUID();
    const calls: [method: "GET" | "POST" | "PUT", url: string, body?: object][] = [
      ["GET", "/bank/accounts"],
      ["POST", "/bank/accounts", { name: "X", last4: null }],
      ["PUT", `/bank/accounts/${accountId}`, { name: "Y" }],
      ["POST", "/bank/imports/preview", { accountId, fileBase64: b64(CSV) }],
      ["POST", "/bank/imports", { accountId, format: "CSV", lines: [], period: null, balance: { cents: 1, on: "2026-12-01" }, pdf: null, mapping: null }],
      ["GET", "/bank/imports"],
      ["POST", `/bank/imports/${importId}/withdraw`],
      ["GET", "/bank/to-match"],
      ["POST", `/bank/lines/${lineId}/match`, { kind: "IGNOREE" }],
      ["POST", `/bank/matches/${id}/cancel`],
      ["POST", "/bank/urssaf-paid", { declarationId: id }],
      ["POST", "/bank/vat-paid", { paidUntil: "2026-11-30" }],
      ["GET", "/bank/available"],
    ];
    for (const [method, url, body] of calls) {
      const r = await req(t, method, url, field, body);
      expect({ url, status: r.statusCode }).toEqual({ url, status: 403 });
    }
    for (const [method, url, body] of [
      ["PUT", `/bank/accounts/${accountId}`, { name: "Y" }],
      ["POST", "/bank/imports/preview", { accountId, fileBase64: b64(CSV) }],
      ["POST", "/bank/imports", { accountId, format: "CSV", lines: [], period: null, balance: { cents: 1, on: "2026-12-01" }, pdf: null, mapping: null }],
      ["POST", `/bank/imports/${importId}/withdraw`],
      ["POST", `/bank/lines/${lineId}/match`, { kind: "IGNOREE" }],
      ["POST", "/bank/urssaf-paid", { declarationId: id }],
    ] as const) {
      const r = await req(t, method, url, other, body);
      expect({ url, status: r.statusCode }).toEqual({ url, status: 404 });
    }
    expect(bankAccountsSchema.parse((await req(t, "GET", "/bank/accounts", other)).json()).accounts).toEqual([]);
    expect((await req(t, "POST", "/bank/accounts", token, { name: "", last4: null })).statusCode).toBe(400);
  });
});
