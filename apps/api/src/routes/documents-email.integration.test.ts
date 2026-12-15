import { createHash } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";
import { leaderSignatures, organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { processActionJob } from "../actions/process-job.js";
import { makePng } from "../pdf/png-fixture.test-helper.js";
import { testServer } from "../test-support.js";

/** Envoi d'un document signé (T3.3, ADR-041) : préparation par le dirigeant, puis moteur d'actions. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });
const PNG = makePng(40, 20);

async function newAdmin(t: T) {
  const email = `docmail-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul Hoarau", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS" }).where(eq(organizations.id, orgId));
  await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: sha(PNG) });
  return { token, orgId, userId };
}

async function pdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([595, 842]).drawText("Contrat", { x: 50, y: 780, size: 14 });
  return Buffer.from(await d.save({ useObjectStreams: false }));
}

/** Import (relié à un client si donné) puis pose d'un bloc : renvoie le document et sa version signée. */
async function signedDoc(t: T, token: string, clientId?: string) {
  const original = await pdf();
  const headers: Record<string, string> = { ...auth(token), "content-type": "application/pdf", "x-document-title": encodeURIComponent("Contrat fournisseur") };
  if (clientId) headers["x-client-id"] = clientId;
  const doc = (await t.server.inject({ method: "POST", url: "/documents", headers, payload: original })).json();
  const placements = [{ page: 1, x: 0.7, y: 0.85, size: "NORMAL", kind: "COMPLET" }];
  const s = (await req(t, "POST", `/documents/${doc.id}/sign`, token, { expectedSha256: sha(original), baseSeq: 0, expectedLatestSeq: 0, placements })).json();
  return { id: doc.id as string, seq: s.seq as number, sha256: s.sha256 as string, original };
}
const body = (d: { seq: number; sha256: string }, over: object = {}) => ({ seq: d.seq, expectedSha256: d.sha256, to: "payet@exemple.fr", subject: "Contrat", text: "Bonjour", saveEmailOnClient: false, ...over });

async function approveAndRun(t: T, token: string, prep: { actionId: string; payloadSha256: string }) {
  expect((await req(t, "POST", `/actions/${prep.actionId}/approve`, token, { payloadSha256: prep.payloadSha256 })).statusCode).toBe(200);
  t.clock.now = new Date(t.clock.now.getTime() + 5_000);
  const job = [...t.scheduler.jobs.values()].at(-1)!.job;
  return processActionJob({ db: app.db, email: t.email, now: () => t.clock.now }, job);
}

describe("envoi d'un document signé", () => {
  it("texte proposé : dernière version signée, adresse du client relié, modèle fixe, nom du fichier", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"));
    const { token } = await newAdmin(t);
    const clientId = (await req(t, "POST", "/clients", token, { name: "Mme Payet", email: "payet@exemple.fr", phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" })).json().id as string;
    const d = await signedDoc(t, token, clientId);
    const draft = await req(t, "GET", `/documents/${d.id}/email-draft`, token);
    expect(draft.statusCode).toBe(200);
    expect(draft.json()).toMatchObject({
      seq: 1,
      sha256: d.sha256,
      to: "payet@exemple.fr",
      toName: "Mme Payet",
      subject: "Contrat fournisseur — PLOMBERIE DU LAGON",
      text: "Bonjour,\n\nVeuillez trouver ci-joint le document « Contrat fournisseur », signé.\n\nCordialement,\nPaul Hoarau — PLOMBERIE DU LAGON",
      attachmentName: "Contrat fournisseur - signé.pdf",
    });
  });

  it("parcours : préparer, valider, 5 s, parti avec le PDF signé exact ; journal avec l'empreinte ; ENVOYE puis SIGNE après une nouvelle pose", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"));
    const { token, orgId } = await newAdmin(t);
    const d = await signedDoc(t, token);
    const prep = await req(t, "POST", `/documents/${d.id}/email`, token, body(d));
    expect(prep.statusCode).toBe(201);
    const actions = (await req(t, "GET", "/actions", token)).json();
    const pending = actions.toApprove.find((a: { id: string }) => a.id === prep.json().actionId);
    expect(pending).toMatchObject({ kind: "DOCUMENT_EMAIL", status: "PENDING_APPROVAL", payload: { documentId: d.id, seq: 1, sha256: d.sha256, fileName: "Contrat fournisseur - signé.pdf" } });

    expect(await approveAndRun(t, token, prep.json())).toBe("DONE");
    const sent = t.email.sentEmails.at(-1)!;
    const file = await req(t, "GET", `/documents/${d.id}/versions/1/file`, token);
    expect(sent.to).toBe("payet@exemple.fr");
    expect(sent.attachments![0]!.name).toBe("Contrat fournisseur - signé.pdf");
    expect(Buffer.from(sent.attachments![0]!.content).equals(file.rawPayload)).toBe(true);
    const logs = await owner.db.execute<{ action: string; sha256: string }>(sql`select action, sha256 from audit_logs where organization_id = ${orgId} and entity_id = ${d.id} order by at, action`);
    expect([...logs].map((l) => [l.action, l.sha256])).toEqual([["EXTERNAL_DOCUMENT_SIGNED", d.sha256], ["DOCUMENT_EMAILED", d.sha256]]);
    expect((await req(t, "GET", `/documents/${d.id}`, token)).json().state).toBe("ENVOYE");
    expect((await req(t, "GET", "/documents", token)).json()[0].state).toBe("ENVOYE");

    // Nouvelle pose : la dernière version n'est plus celle envoyée.
    const placements = [{ page: 1, x: 0.2, y: 0.2, size: "PETIT", kind: "PARAPHE" }];
    expect((await req(t, "POST", `/documents/${d.id}/sign`, token, { expectedSha256: d.sha256, baseSeq: 1, expectedLatestSeq: 1, placements })).statusCode).toBe(200);
    expect((await req(t, "GET", `/documents/${d.id}`, token)).json().state).toBe("SIGNE");
  });

  it("fichier effacé pendant le délai : rien ne part, échec ; préparation d'une version effacée → 409 FICHIER_PURGE", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"));
    const { token, orgId } = await newAdmin(t);
    const d = await signedDoc(t, token);
    const prep = (await req(t, "POST", `/documents/${d.id}/email`, token, body(d))).json();
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
      await tx.execute(sql`update external_document_files set content = null, purged_at = now() where version_id in (select id from external_document_versions where document_id = ${d.id})`);
    });
    const before = t.email.sentEmails.length;
    expect(await approveAndRun(t, token, prep)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
    const logs = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs where organization_id = ${orgId} and action = 'DOCUMENT_EMAILED'`);
    expect(logs[0]!.n).toBe(0);
    const again = await req(t, "POST", `/documents/${d.id}/email`, token, body(d));
    expect([again.statusCode, again.json()]).toEqual([409, { error: "FICHIER_PURGE" }]);
    expect((await req(t, "GET", `/documents/${d.id}/email-draft`, token)).json()).toEqual({ error: "FICHIER_PURGE" });
  });

  it("fichier différent de celui validé : rien ne part", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"));
    const { token } = await newAdmin(t);
    const d = await signedDoc(t, token);
    const prep = (await req(t, "POST", `/documents/${d.id}/email`, token, body(d))).json();
    // Simule une altération des octets en base (le déclencheur l'interdit : on le contourne en propriétaire).
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`alter table external_document_files disable trigger external_document_files_guard`);
      await tx.execute(sql`update external_document_files set content = ${Buffer.from(await pdf())} where version_id in (select id from external_document_versions where document_id = ${d.id} and seq = 1)`);
      await tx.execute(sql`alter table external_document_files enable always trigger external_document_files_guard`);
    });
    const before = t.email.sentEmails.length;
    expect(await approveAndRun(t, token, prep)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
  });

  it("refus : version vue périmée → 409 DOCUMENT_CHANGE ; original permis ; envoi déjà validé → 409 ENVOI_EN_COURS", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"));
    const { token } = await newAdmin(t);
    const d = await signedDoc(t, token);
    expect((await req(t, "POST", `/documents/${d.id}/email`, token, body(d, { expectedSha256: "b".repeat(64) }))).json()).toEqual({ error: "DOCUMENT_CHANGE" });
    expect((await req(t, "POST", `/documents/${d.id}/email`, token, body(d, { seq: 2 }))).json()).toEqual({ error: "DOCUMENT_CHANGE" });
    expect((await req(t, "POST", `/documents/${d.id}/email`, token, body(d, { seq: -1 }))).statusCode).toBe(400);
    // L'original seul, non signé, peut aussi partir (conception § 4.2) : nom et texte sans « signé ».
    const headers = { ...auth(token), "content-type": "application/pdf", "x-document-title": "Brouillon" };
    const original = await pdf();
    const unsigned = (await t.server.inject({ method: "POST", url: "/documents", headers, payload: original })).json();
    expect((await req(t, "GET", `/documents/${unsigned.id}/email-draft`, token)).json()).toMatchObject({ seq: 0, sha256: sha(original), attachmentName: "Brouillon.pdf" });
    const orig = await req(t, "POST", `/documents/${unsigned.id}/email`, token, body({ seq: 0, sha256: sha(original) }));
    expect(orig.statusCode).toBe(201);
    const pending = (await req(t, "GET", "/actions", token)).json().toApprove.find((a: { id: string }) => a.id === orig.json().actionId);
    expect(pending.payload).toMatchObject({ seq: 0, fileName: "Brouillon.pdf" });
    const first = (await req(t, "POST", `/documents/${d.id}/email`, token, body(d))).json();
    await req(t, "POST", `/actions/${first.actionId}/approve`, token, { payloadSha256: first.payloadSha256 });
    expect((await req(t, "POST", `/documents/${d.id}/email`, token, body(d))).json()).toEqual({ error: "ENVOI_EN_COURS" });
  });

  it("salarié → 403 ; autre entreprise → 404 ; adresse invalide → 400", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"));
    const { token } = await newAdmin(t);
    const other = await newAdmin(t);
    const d = await signedDoc(t, token);
    const fieldCode = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: fieldCode } })).json().token as string;
    expect((await req(t, "POST", `/documents/${d.id}/email`, field, body(d))).statusCode).toBe(403);
    expect((await req(t, "GET", `/documents/${d.id}/email-draft`, field)).statusCode).toBe(403);
    expect((await req(t, "POST", `/documents/${d.id}/email`, other.token, body(d))).statusCode).toBe(404);
    expect((await req(t, "GET", `/documents/${d.id}/email-draft`, other.token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/documents/${d.id}/email`, token, body(d, { to: "pas-une-adresse" }))).statusCode).toBe(400);
  });
});
