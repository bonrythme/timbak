import { createPendingAction, payloadSha256, pendingActions, withOrgContext } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { actionListSchema, pendingActionDtoSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string | null, payload?: object) =>
  t.server.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload ? { payload } : {}) });

async function newAdmin(t: T) {
  const email = `actions-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Menuiserie", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", token)).json().organization.id as string;
  return { token, orgId };
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}

const email = { to: "garage-hoarau@exemple.invalid", toName: "Garage Hoarau", subject: "Votre devis du 12 décembre", text: "Bonjour,\nVoici votre devis." };
async function seedAction(orgId: string): Promise<string> {
  const { id } = await withOrgContext(app.db, { orgId, role: "SYSTEM" }, (tx) => createPendingAction(tx, { orgId, kind: "EMAIL", payload: email, source: "test" }));
  return id;
}
const sha = payloadSha256("EMAIL", email);
async function statusOf(id: string) {
  const [row] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, id));
  return row!;
}

describe("routes des actions à valider", () => {
  it("sans session → 401 ; salarié → 403 sur toutes les routes", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const field = await newField(t, a.token);
    const id = await seedAction(a.orgId);
    const routes: ["GET" | "POST" | "PUT", string, object?][] = [
      ["GET", "/actions"],
      ["GET", `/actions/${id}`],
      ["POST", `/actions/${id}/approve`, { payloadSha256: sha }],
      ["POST", `/actions/${id}/cancel`],
      ["POST", `/actions/${id}/reject`],
      ["PUT", `/actions/${id}`, { subject: "x", text: "y" }],
      ["POST", `/actions/${id}/prepare-again`],
    ];
    for (const [method, url, payload] of routes) {
      expect([url, (await req(t, method, url, null, payload)).statusCode]).toEqual([url, 401]);
      expect([url, (await req(t, method, url, field, payload)).statusCode]).toEqual([url, 403]);
    }
    expect((await statusOf(id)).status).toBe("PENDING_APPROVAL");
  });

  it("le dirigeant d'une autre entreprise reçoit 404 partout", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const id = await seedAction(a.orgId);
    expect((await req(t, "GET", `/actions/${id}`, b.token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/actions/${id}/approve`, b.token, { payloadSha256: sha })).statusCode).toBe(404);
    expect((await req(t, "POST", `/actions/${id}/cancel`, b.token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/actions/${id}/reject`, b.token)).statusCode).toBe(404);
    expect((await req(t, "PUT", `/actions/${id}`, b.token, { subject: "x", text: "y" })).statusCode).toBe(404);
    expect((await req(t, "GET", "/actions/pas-un-uuid", b.token)).statusCode).toBe(404);
    expect((await req(t, "GET", "/actions", b.token)).json().toApprove).toEqual([]);
    expect((await statusOf(id)).status).toBe("PENDING_APPROVAL");
  });

  it("liste et détail : exactement le schéma attendu, l'entreprise seulement", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const id = await seedAction(a.orgId);
    const list = await req(t, "GET", "/actions", a.token);
    expect(list.statusCode).toBe(200);
    const parsed = actionListSchema.parse(list.json());
    expect(parsed.toApprove.map((x) => x.id)).toEqual([id]);
    const one = pendingActionDtoSchema.parse((await req(t, "GET", `/actions/${id}`, a.token)).json());
    expect(one).toMatchObject({ id, payload: email, payloadSha256: sha, status: "PENDING_APPROVAL", executeAt: null, outcome: null });
  });

  it("valider → 200, envoi prévu dans 5 000 ms, réveil avec seulement { orgId, actionId, approvalId }", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00.000Z"));
    const a = await newAdmin(t);
    const id = await seedAction(a.orgId);
    const res = await req(t, "POST", `/actions/${id}/approve`, a.token, { payloadSha256: sha });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ executeAt: "2026-12-13T10:00:05.000Z" });
    const row = await statusOf(id);
    expect(row.status).toBe("APPROVED");
    expect([...t.scheduler.jobs.values()]).toEqual([{ job: { orgId: a.orgId, actionId: id, approvalId: row.approvalId }, delayMs: 5000 }]);
    expect((await req(t, "POST", `/actions/${id}/approve`, a.token, { payloadSha256: sha })).json()).toEqual({ error: "DEJA_TRAITEE" });
  });

  it("relance d'impayé : [Ajuster] permis sur l'objet et le texte, le reste est figé", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const reminder = {
      invoiceId: crypto.randomUUID(),
      invoiceNumber: "F-2027-0012",
      step: 1,
      pdfSha256: "c".repeat(64),
      balanceCents: 48000,
      dueOn: "2027-01-15",
      to: "garage@exemple.invalid",
      subject: "Relance — Facture F-2027-0012 — Menuiserie",
      text: "Bonjour,\nPetit rappel.",
    };
    const { id } = await withOrgContext(app.db, { orgId: a.orgId, role: "SYSTEM" }, (tx) => createPendingAction(tx, { orgId: a.orgId, kind: "INVOICE_REMINDER", payload: reminder, source: "relance" }));
    const res = await req(t, "PUT", `/actions/${id}`, a.token, { subject: "Rappel", text: "Bonjour Paul," });
    expect(res.statusCode).toBe(200);
    const dto = pendingActionDtoSchema.parse(res.json());
    expect(dto).toMatchObject({ kind: "INVOICE_REMINDER", payload: { ...reminder, subject: "Rappel", text: "Bonjour Paul," } });
    // Aucun champ en plus (montant, destinataire) n'est accepté par la route.
    expect((await req(t, "PUT", `/actions/${id}`, a.token, { subject: "x", text: "y", to: "autre@exemple.invalid" })).statusCode).toBe(400);
  });

  it("valider l'ancien texte après un ajustement → 409 CONTENU_MODIFIE", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const id = await seedAction(a.orgId);
    const adjusted = await req(t, "PUT", `/actions/${id}`, a.token, { subject: "Nouvel objet", text: "Nouveau texte" });
    expect(adjusted.statusCode).toBe(200);
    expect(pendingActionDtoSchema.parse(adjusted.json()).payload).toEqual({ ...email, subject: "Nouvel objet", text: "Nouveau texte" });
    const stale = await req(t, "POST", `/actions/${id}/approve`, a.token, { payloadSha256: sha });
    expect([stale.statusCode, stale.json()]).toEqual([409, { error: "CONTENU_MODIFIE" }]);
    expect(t.scheduler.jobs.size).toBe(0);
    expect((await req(t, "PUT", `/actions/${id}`, a.token, { subject: "a\nb", text: "y" })).statusCode).toBe(400);
  });

  it("file indisponible au moment du clic → 503, l'action reste à valider", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const id = await seedAction(a.orgId);
    t.scheduler.failNext();
    const res = await req(t, "POST", `/actions/${id}/approve`, a.token, { payloadSha256: sha });
    expect([res.statusCode, res.json()]).toEqual([503, { error: "ENVOI_INDISPONIBLE" }]);
    const row = await statusOf(id);
    expect([row.status, row.approvalId]).toEqual(["PENDING_APPROVAL", null]);
  });

  it("annuler → 200, réveil retiré, retour à « à valider » ; après départ → 409 TROP_TARD", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const id = await seedAction(a.orgId);
    await req(t, "POST", `/actions/${id}/approve`, a.token, { payloadSha256: sha });
    const cancel = await req(t, "POST", `/actions/${id}/cancel`, a.token);
    expect([cancel.statusCode, cancel.json()]).toEqual([200, { status: "PENDING_APPROVAL" }]);
    expect(t.scheduler.jobs.size).toBe(0);
    await req(t, "POST", `/actions/${id}/approve`, a.token, { payloadSha256: sha });
    await owner.db.update(pendingActions).set({ status: "EXECUTING" }).where(eq(pendingActions.id, id));
    const late = await req(t, "POST", `/actions/${id}/cancel`, a.token);
    expect([late.statusCode, late.json()]).toEqual([409, { error: "TROP_TARD" }]);
  });

  it("ignorer → REJECTED ; préparer à nouveau une action échouée → nouvelle action identique", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const id = await seedAction(a.orgId);
    expect((await req(t, "POST", `/actions/${id}/reject`, a.token)).json()).toEqual({ status: "REJECTED" });
    expect((await req(t, "POST", `/actions/${id}/prepare-again`, a.token)).statusCode).toBe(409);
    const failed = await seedAction(a.orgId);
    await req(t, "POST", `/actions/${failed}/approve`, a.token, { payloadSha256: sha });
    await owner.db.update(pendingActions).set({ status: "EXECUTING" }).where(eq(pendingActions.id, failed));
    await owner.db.update(pendingActions).set({ status: "FAILED", outcome: "INCERTAIN" }).where(eq(pendingActions.id, failed));
    const again = await req(t, "POST", `/actions/${failed}/prepare-again`, a.token);
    expect(again.statusCode).toBe(200);
    const copy = await statusOf(again.json().id as string);
    expect([copy.status, copy.payload, copy.source]).toEqual(["PENDING_APPROVAL", email, "relance"]);
    expect((await req(t, "GET", "/actions", a.token)).json().failed.map((x: { id: string }) => x.id)).toEqual([failed]);
  });

  it("les journaux ne contiennent ni l'adresse ni l'objet de l'email", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const id = await seedAction(a.orgId);
    await req(t, "GET", "/actions", a.token);
    await req(t, "POST", `/actions/${id}/approve`, a.token, { payloadSha256: sha });
    const logs = t.logs.join("\n");
    expect(logs).not.toContain(email.to);
    expect(logs).not.toContain(email.subject);
  });
});
