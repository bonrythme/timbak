import { createHash } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";
import { leaderSignatures, organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { makePng } from "../pdf/png-fixture.test-helper.js";
import { buildServer } from "../server.js";
import { createMemoryScheduler } from "../actions/scheduler.js";
import { createFakeSender } from "../providers/email.js";
import { createFakeDirectory } from "../providers/sirene-fake.js";
import { TEST_SECRET, testServer } from "../test-support.js";

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const req = (t: T, method: "GET" | "POST", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });

const PNG = makePng(40, 20);

async function newAdmin(t: T, o: { signature?: boolean; identity?: boolean } = {}) {
  const email = `docs-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  if (o.identity !== false) {
    await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", siret: "99900000100019" }).where(eq(organizations.id, orgId));
  }
  if (o.signature !== false) {
    await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: sha(PNG) });
  }
  return { token, orgId, userId };
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}

async function pdf(pages = 2, build?: (d: PDFDocument) => void | Promise<void>): Promise<Buffer> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([595, 842]).drawText(`Page ${i + 1}`, { x: 50, y: 780, size: 14 });
  if (build) await build(d);
  return Buffer.from(await d.save({ useObjectStreams: false }));
}

function upload(t: T, token: string, body: Buffer, title = "Contrat fournisseur", extra: Record<string, string> = {}) {
  return t.server.inject({
    method: "POST",
    url: "/documents",
    headers: { ...auth(token), "content-type": "application/pdf", "x-document-title": encodeURIComponent(title), ...extra },
    payload: body,
  });
}

const block = { page: 1, x: 0.7, y: 0.85, size: "NORMAL", kind: "COMPLET" } as const;

describe("documents à signer", () => {
  it("parcours : import, pose, fichier signé lisible et différent, original intact, journal, liste, rangement", async () => {
    const t = testServer(app.db);
    const { token, orgId } = await newAdmin(t);
    const original = await pdf(2);
    const created = await upload(t, token, original, "Contrat Électricité");
    expect(created.statusCode).toBe(201);
    const doc = created.json();
    expect(doc).toMatchObject({ title: "Contrat Électricité", state: "IMPORTE", pageCount: 2, hasPriorSignature: false });
    expect(doc.versions).toHaveLength(1);
    expect(doc.versions[0]).toMatchObject({ seq: 0, sha256: sha(original), purged: false });

    const signed = await req(t, "POST", `/documents/${doc.id}/sign`, token, { expectedSha256: sha(original), baseSeq: 0, expectedLatestSeq: 0, placements: [block, { page: 2, x: 0.9, y: 0.94, size: "PETIT", kind: "PARAPHE" }] });
    expect(signed.statusCode).toBe(200);
    const { seq, sha256 } = signed.json();
    expect(seq).toBe(1);

    const file = await req(t, "GET", `/documents/${doc.id}/versions/1/file`, token);
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect(sha(file.rawPayload)).toBe(sha256);
    expect(file.rawPayload.equals(original)).toBe(false);
    expect((await PDFDocument.load(file.rawPayload)).getPageCount()).toBe(2);
    const first = await req(t, "GET", `/documents/${doc.id}/versions/0/file`, token);
    expect(sha(first.rawPayload)).toBe(sha(original));

    const again = (await req(t, "GET", `/documents/${doc.id}`, token)).json();
    expect(again.state).toBe("SIGNE");
    expect(again.versions.map((v: { seq: number; placementCount: number }) => [v.seq, v.placementCount])).toEqual([[0, 0], [1, 2]]);

    const audit = await owner.db.execute<{ action: string; sha256: string; base_sha256: string }>(
      sql`select action, sha256, base_sha256 from audit_logs where organization_id = ${orgId} and entity_type = 'EXTERNAL_DOCUMENT'`,
    );
    expect(audit.map((r) => [r.action, r.sha256, r.base_sha256])).toEqual([["EXTERNAL_DOCUMENT_SIGNED", sha256, sha(original)]]);

    const list = await req(t, "GET", "/documents?q=electricite", token);
    expect(list.statusCode).toBe(200);
    const listed = await req(t, "GET", "/documents?q=Contrat", token);
    expect(listed.json().map((d: { id: string }) => d.id)).toEqual([doc.id]);
    expect((await req(t, "POST", `/documents/${doc.id}/archive`, token)).statusCode).toBe(204);
    expect((await req(t, "GET", "/documents", token)).json()).toEqual([]);
    expect((await req(t, "GET", "/documents?archived=1", token)).json().map((d: { id: string }) => d.id)).toEqual([doc.id]);
  });

  it("deux onglets / double clic : la seconde pose sur la même vue → 409 DOCUMENT_CHANGE", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const original = await pdf(1);
    const doc = (await upload(t, token, original)).json();
    const body = { expectedSha256: sha(original), baseSeq: 0, expectedLatestSeq: 0, placements: [block] };
    expect((await req(t, "POST", `/documents/${doc.id}/sign`, token, body)).statusCode).toBe(200);
    const second = await req(t, "POST", `/documents/${doc.id}/sign`, token, body);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "DOCUMENT_CHANGE" });
  });

  it("refus à l'import : protégé, pas un PDF, 11 Mo, titre vide, client inconnu", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const locked = await pdf(1, (d) => d.encrypt({ userPassword: "", ownerPassword: "proprio", permissions: { modifying: false } }));
    expect((await upload(t, token, locked)).json()).toEqual({ error: "PDF_PROTEGE" });
    const notPdf = await upload(t, token, Buffer.from("bonjour, ceci n'est pas un PDF"));
    expect([notPdf.statusCode, notPdf.json()]).toEqual([400, { error: "PAS_UN_PDF" }]);
    const big = await upload(t, token, Buffer.concat([await pdf(1), Buffer.alloc(11 * 1024 * 1024)]));
    expect([big.statusCode, big.json()]).toEqual([413, { error: "TROP_GROS" }]);
    expect((await upload(t, token, await pdf(1), "   ")).statusCode).toBe(400);
    expect((await upload(t, token, await pdf(1), "x".repeat(121))).statusCode).toBe(400);
    const noTitle = await t.server.inject({ method: "POST", url: "/documents", headers: { ...auth(token), "content-type": "application/pdf" }, payload: await pdf(1) });
    expect(noTitle.statusCode).toBe(400);
    const badClient = await upload(t, token, await pdf(1), "Contrat", { "x-client-id": crypto.randomUUID() });
    expect([badClient.statusCode, badClient.json()]).toEqual([404, { error: "CLIENT_INTROUVABLE" }]);
    expect((await req(t, "GET", "/documents", token)).json()).toEqual([]);
  });

  it("pose refusée : sans signature → 412, identité manquante → 412, page hors document → 400, corps invalide → 400", async () => {
    const t = testServer(app.db);
    const noSig = await newAdmin(t, { signature: false });
    const original = await pdf(1);
    const d1 = (await upload(t, noSig.token, original)).json();
    const base = { expectedSha256: sha(original), baseSeq: 0, expectedLatestSeq: 0 };
    const r1 = await req(t, "POST", `/documents/${d1.id}/sign`, noSig.token, { ...base, placements: [block] });
    expect([r1.statusCode, r1.json()]).toEqual([412, { error: "SIGNATURE_MANQUANTE" }]);

    const noId = await newAdmin(t, { identity: false });
    const d2 = (await upload(t, noId.token, original)).json();
    const r2 = await req(t, "POST", `/documents/${d2.id}/sign`, noId.token, { ...base, placements: [block] });
    expect([r2.statusCode, r2.json()]).toEqual([412, { error: "IDENTITE_MANQUANTE" }]);
    // Un paraphe seul n'a pas besoin du tampon.
    const r3 = await req(t, "POST", `/documents/${d2.id}/sign`, noId.token, { ...base, placements: [{ ...block, kind: "PARAPHE" }] });
    expect(r3.statusCode).toBe(200);

    const ok = await newAdmin(t);
    const d3 = (await upload(t, ok.token, original)).json();
    const r4 = await req(t, "POST", `/documents/${d3.id}/sign`, ok.token, { ...base, placements: [{ ...block, page: 2 }] });
    expect([r4.statusCode, r4.json()]).toEqual([400, { error: "PAGE_INCONNUE" }]);
    expect((await req(t, "POST", `/documents/${d3.id}/sign`, ok.token, { ...base, placements: [] })).statusCode).toBe(400);
    expect((await req(t, "POST", `/documents/${d3.id}/sign`, ok.token, { ...base, placements: [block, block] })).statusCode).toBe(400);
    expect((await req(t, "GET", `/documents/${d3.id}`, ok.token)).json().versions).toHaveLength(1);
  });

  it("fichier : nom assaini, nosniff, sandbox ; version inconnue → 404", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const doc = (await upload(t, token, await pdf(1), 'a"b\r\nX-Evil: 1/..\\;é.pdf')).json();
    const file = await req(t, "GET", `/documents/${doc.id}/versions/0/file`, token);
    expect(file.statusCode).toBe(200);
    const cd = String(file.headers["content-disposition"]);
    expect(cd).not.toMatch(/[\r\n]/);
    expect(file.headers["x-evil"]).toBeUndefined();
    expect(cd.startsWith("attachment;")).toBe(true);
    const ascii = /filename="([^"]*)"/.exec(cd)![1]!;
    expect(ascii).not.toMatch(/["\\/;\r\n]/);
    expect(ascii.endsWith(".pdf")).toBe(true);
    expect(cd).toMatch(/filename\*=UTF-8''[A-Za-z0-9%._-]+$/);
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(file.headers["content-security-policy"]).toBe("sandbox");
    expect(file.headers["cache-control"]).toBe("private, no-store");
    expect((await req(t, "GET", `/documents/${doc.id}/versions/7/file`, token)).statusCode).toBe(404);
    expect((await req(t, "GET", `/documents/${doc.id}/versions/abc/file`, token)).statusCode).toBe(404);
  });

  it("fichier purgé → 410 FICHIER_PURGE", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const doc = (await upload(t, token, await pdf(1))).json();
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
      await tx.execute(sql`update external_document_files set content = null, purged_at = now() where version_id in (select id from external_document_versions where document_id = ${doc.id})`);
    });
    const file = await req(t, "GET", `/documents/${doc.id}/versions/0/file`, token);
    expect([file.statusCode, file.json()]).toEqual([410, { error: "FICHIER_PURGE" }]);
  });

  it("salarié → 403 partout ; autre entreprise → 404 ; anonyme → 401", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const field = await newField(t, a.token);
    const original = await pdf(1);
    const doc = (await upload(t, a.token, original)).json();
    const signBody = { expectedSha256: sha(original), baseSeq: 0, expectedLatestSeq: 0, placements: [block] };
    const routes: [("GET" | "POST"), string, object?][] = [
      ["GET", "/documents"],
      ["GET", `/documents/${doc.id}`],
      ["GET", `/documents/${doc.id}/versions/0/file`],
      ["POST", `/documents/${doc.id}/sign`, signBody],
      ["POST", `/documents/${doc.id}/archive`],
    ];
    expect((await upload(t, field, original)).statusCode).toBe(403);
    for (const [m, u, p] of routes) expect((await req(t, m, u, field, p)).statusCode).toBe(403);
    for (const [m, u, p] of routes.slice(1)) expect((await req(t, m, u, b.token, p)).statusCode).toBe(404);
    expect((await req(t, "GET", "/documents", b.token)).json()).toEqual([]);
    expect((await t.server.inject({ method: "GET", url: "/documents" })).statusCode).toBe(401);
    expect((await req(t, "GET", `/documents/${doc.id}`, a.token)).json().versions).toHaveLength(1);
  });

  it("requête préalable CORS : les en-têtes du titre et du client sont permis", async () => {
    const server = buildServer({
      scheduler: createMemoryScheduler(),
      db: app.db,
      config: { authSecret: TEST_SECRET, appOrigins: ["http://localhost:1420"] },
      email: createFakeSender(),
      directory: createFakeDirectory(),
      documentReader: null,
      llm: null,
      transcriber: null,
      logger: false,
    });
    const r = await server.inject({
      method: "OPTIONS",
      url: "/documents",
      headers: { origin: "http://localhost:1420", "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type,x-document-title,x-client-id" },
    });
    expect(r.statusCode).toBe(204);
    const allowed = String(r.headers["access-control-allow-headers"]).toLowerCase();
    expect(allowed).toContain("x-document-title");
    expect(allowed).toContain("x-client-id");
    await server.close();
  });

  it("signature remplacée entre deux poses : la pose suivante prend la nouvelle, la version garde son empreinte", async () => {
    const t = testServer(app.db);
    const { token, orgId, userId } = await newAdmin(t);
    const original = await pdf(1);
    const doc = (await upload(t, token, original)).json();
    const first = await req(t, "POST", `/documents/${doc.id}/sign`, token, { expectedSha256: sha(original), baseSeq: 0, expectedLatestSeq: 0, placements: [block] });
    expect(first.statusCode).toBe(200);
    const NEW = makePng(64, 32);
    await owner.db.transaction(async (tx) => {
      await tx.update(leaderSignatures).set({ replacedAt: new Date() }).where(eq(leaderSignatures.organizationId, orgId));
      await tx.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: NEW, source: "DRAWN", sha256: sha(NEW) });
    });
    const second = await req(t, "POST", `/documents/${doc.id}/sign`, token, { expectedSha256: first.json().sha256, baseSeq: 1, expectedLatestSeq: 1, placements: [{ ...block, y: 0.2 }] });
    expect(second.statusCode).toBe(200);
    const rows = await owner.db.execute<{ seq: number; signature_sha256: string | null }>(sql`SELECT seq, signature_sha256 FROM external_document_versions WHERE document_id = ${doc.id} ORDER BY seq`);
    expect([...rows].map((r) => [r.seq, r.signature_sha256])).toEqual([
      [0, null],
      [1, sha(PNG)],
      [2, sha(NEW)],
    ]);
  });
});
