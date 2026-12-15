import { organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { processActionJob } from "../actions/process-job.js";
import { runFolderReminderPass } from "../folders/reminder-pass.js";
import { testServer } from "../test-support.js";

/* T3.3 étape 2 (ADR-042) — envoi du lien de dépôt par email (niveau 2) : repère en base, URL seulement à l'envoi. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const DEPOT = { publicUrl: "https://depot.exemple.fr", secret: Buffer.alloc(32, 7), keyVersion: 1 };
type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

async function setup(t: T) {
  const email = `lien-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", siret: "99900000100019" }).where(eq(organizations.id, orgId));
  const clientId = (await req(t, "POST", "/clients", token, { name: "Mme Payet", email: "payet@exemple.fr", phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null })).json().id as string;
  const item = (label: string) => ({ label, instructions: "Lisible", accept: "LES_DEUX", checks: ["LISIBLE"] });
  const list = (await req(t, "POST", "/piece-lists", token, { name: "Aide rénovation", items: [item("Facture"), item("Photo avant")], catalogItemIds: [] })).json();
  const created = await req(t, "POST", "/folders", token, { clientId, listIds: [list.id] });
  if (created.statusCode !== 201) throw new Error(`dossier non créé : ${created.statusCode} ${created.body} ${JSON.stringify(list)}`);
  const folder = created.json();
  return { token, orgId, folder };
}

async function prepare(t: T, token: string, folderId: string, over: object = {}) {
  const d = await req(t, "GET", `/folders/${folderId}/email-draft`, token);
  const draft = d.statusCode === 200 ? d.json() : { to: "payet@exemple.fr", subject: "Pièces", text: "Ici : [lien du dossier]" };
  return req(t, "POST", `/folders/${folderId}/email`, token, { to: draft.to, subject: draft.subject, text: draft.text, saveEmailOnClient: false, ...over });
}

async function approveAndRun(t: T, token: string, prep: { actionId: string; payloadSha256: string }, depot = DEPOT) {
  expect((await req(t, "POST", `/actions/${prep.actionId}/approve`, token, { payloadSha256: prep.payloadSha256 })).statusCode).toBe(200);
  t.clock.now = new Date(t.clock.now.getTime() + 5_000);
  const job = [...t.scheduler.jobs.values()].at(-1)!.job;
  return processActionJob({ db: app.db, email: t.email, now: () => t.clock.now, depot }, job);
}

describe("envoi du lien de dépôt", () => {
  it("texte proposé : adresse du client, modèle fixe, pièces listées, repère du lien", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, folder } = await setup(t);
    const draft = await req(t, "GET", `/folders/${folder.id}/email-draft`, token);
    expect(draft.statusCode).toBe(200);
    expect(draft.json()).toMatchObject({ to: "payet@exemple.fr", toName: "Mme Payet", subject: "Pièces à déposer — Aide rénovation" });
    expect(draft.json().text).toContain("- Facture\n- Photo avant");
    expect(draft.json().text).toContain("[lien du dossier]");
  });

  it("parcours : payload sans URL en base, l'email parti contient l'URL, journal, premier partage noté", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, orgId, folder } = await setup(t);
    const prep = await prepare(t, token, folder.id);
    expect(prep.statusCode).toBe(201);
    const [row] = await owner.db.execute<{ j: string }>(sql`select payload::text as j from pending_actions where id = ${prep.json().actionId}`);
    expect(row!.j).toContain("[lien du dossier]");
    expect(row!.j).not.toContain("depot#");
    // L'écran du dirigeant voit l'adresse réelle, calculée à la lecture.
    const listed = (await req(t, "GET", "/actions", token)).json().toApprove.find((a: { id: string }) => a.id === prep.json().actionId);
    expect(listed).toMatchObject({ kind: "DEPOT_EMAIL", payload: { folderId: folder.id, variant: "LIEN" } });
    expect(listed.linkUrl).toMatch(/^https:\/\/depot\.exemple\.fr\/depot#[A-Za-z0-9_-]{43}$/);

    expect(await approveAndRun(t, token, prep.json())).toBe("DONE");
    const sent = t.email.sentEmails.at(-1)!;
    expect(sent.to).toBe("payet@exemple.fr");
    expect(sent.text).toContain(`Pour les déposer : ${listed.linkUrl}`);
    expect(sent.text).not.toContain("[lien du dossier]");
    const logs = await owner.db.execute<{ action: string }>(sql`select action from audit_logs where organization_id = ${orgId} and entity_id = ${folder.id} order by at`);
    expect([...logs].map((l) => l.action)).toContain("DEPOT_LINK_EMAILED");
    const [f] = await owner.db.execute<{ shared: boolean }>(sql`select first_link_shared_at is not null as shared from folders where id = ${folder.id}`);
    expect(f!.shared).toBe(true);
  });

  it("lien révoqué entre l'approbation et l'envoi : rien ne part ; la liste reste lisible, sans bouton [Valider]", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, folder } = await setup(t);
    const prep = (await prepare(t, token, folder.id)).json();
    expect((await req(t, "POST", `/actions/${prep.actionId}/approve`, token, { payloadSha256: prep.payloadSha256 })).statusCode).toBe(200);
    expect((await req(t, "POST", `/folders/${folder.id}/link/revoke`, token)).statusCode).toBe(200);
    t.clock.now = new Date(t.clock.now.getTime() + 5_000);
    const before = t.email.sentEmails.length;
    const job = [...t.scheduler.jobs.values()].at(-1)!.job;
    expect(await processActionJob({ db: app.db, email: t.email, now: () => t.clock.now, depot: DEPOT }, job)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
    const [f] = await owner.db.execute<{ shared: boolean }>(sql`select first_link_shared_at is not null as shared from folders where id = ${folder.id}`);
    expect(f!.shared).toBe(false);
  });

  it("GET /actions ne plante jamais : lien révoqué, expiré ou secret changé → linkUrl null", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, folder } = await setup(t);
    const prep = (await prepare(t, token, folder.id)).json();
    const urlOf = async (tt: T) => {
      const r = await req(tt, "GET", "/actions", token);
      expect(r.statusCode).toBe(200);
      return r.json().toApprove.find((a: { id: string }) => a.id === prep.actionId).linkUrl;
    };
    expect(await urlOf(t)).toMatch(/depot#/);
    expect(await urlOf(testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: { ...DEPOT, secret: Buffer.alloc(32, 9) } }))).toBeNull();
    expect(await urlOf(testServer(app.db, new Date("2026-12-15T10:00:00Z")))).toBeNull();
    expect(await urlOf(testServer(app.db, new Date("2027-02-01T10:00:00Z"), { depot: DEPOT }))).toBeNull();
    await req(t, "POST", `/folders/${folder.id}/link/revoke`, token);
    expect(await urlOf(t)).toBeNull();
    // Approuvée malgré tout (autre client) : l'envoi échoue, rien ne part.
    const before = t.email.sentEmails.length;
    expect(await approveAndRun(t, token, prep)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
  });

  it("double préparation : une seule action en attente ; la liste a changé avant l'envoi : rien ne part", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, orgId, folder } = await setup(t);
    await prepare(t, token, folder.id);
    const second = (await prepare(t, token, folder.id)).json();
    const pending = await owner.db.execute<{ id: string }>(sql`select id from pending_actions where organization_id = ${orgId} and kind = 'DEPOT_EMAIL' and status = 'PENDING_APPROVAL'`);
    expect([...pending].map((p) => p.id)).toEqual([second.actionId]);
    // Une pièce retirée après la préparation : la liste envoyée ne serait plus juste.
    expect((await req(t, "POST", `/folders/${folder.id}/pieces/${folder.pieces[1].id}/remove`, token)).statusCode).toBe(200);
    const before = t.email.sentEmails.length;
    expect(await approveAndRun(t, token, second)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
  });

  it("[Ajuster] permis mais le repère doit rester une fois : sinon 400 LIEN_MANQUANT ; préparation sans repère aussi", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, folder } = await setup(t);
    const bad = await prepare(t, token, folder.id, { text: "Bonjour, déposez vos pièces." });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: "LIEN_MANQUANT" }]);
    const prep = (await prepare(t, token, folder.id)).json();
    const without = await req(t, "PUT", `/actions/${prep.actionId}`, token, { subject: "Pièces", text: "Bonjour sans lien" });
    expect([without.statusCode, without.json()]).toEqual([400, { error: "LIEN_MANQUANT" }]);
    const twice = await req(t, "PUT", `/actions/${prep.actionId}`, token, { subject: "Pièces", text: "[lien du dossier] [lien du dossier]" });
    expect(twice.statusCode).toBe(400);
    const ok = await req(t, "PUT", `/actions/${prep.actionId}`, token, { subject: "Pièces", text: "Bonjour, ici : [lien du dossier]" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().linkUrl).toMatch(/depot#/);
  });

  it("rien à demander : 409 RIEN_A_DEMANDER ; sans réglage du lien : 409 LIEN_INDISPONIBLE", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, folder } = await setup(t);
    for (const p of folder.pieces) await req(t, "POST", `/folders/${folder.id}/pieces/${p.id}/remove`, token);
    expect((await req(t, "GET", `/folders/${folder.id}/email-draft`, token)).json()).toEqual({ error: "RIEN_A_DEMANDER" });
    const r = await prepare(t, token, folder.id);
    expect([r.statusCode, r.json()]).toEqual([409, { error: "RIEN_A_DEMANDER" }]);
    // Refus : aucun lien créé pour rien.
    const links = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from folder_links where folder_id = ${folder.id}`);
    expect(links[0]!.n).toBe(0);
    const off = testServer(app.db, new Date("2026-12-15T10:00:00Z"));
    const s = await setup(off);
    const r2 = await prepare(off, s.token, s.folder.id);
    expect([r2.statusCode, r2.json()]).toEqual([409, { error: "LIEN_INDISPONIBLE" }]);
  });

  it("relances (tâche 10) : rien à 07:59, une relance à 08:00 heure locale ; lien seulement copié suffit ; validée après le dépôt de toutes les pièces → rien ne part", async () => {
    const t = testServer(app.db, new Date("2026-12-15T10:00:00Z"), { depot: DEPOT });
    const { token, orgId, folder } = await setup(t);
    // Lien seulement copié (pour un SMS) : c'est le premier partage, les relances partent de là.
    expect((await req(t, "POST", `/folders/${folder.id}/link`, token, {})).statusCode).toBeLessThan(300);
    expect((await req(t, "GET", `/folders/${folder.id}/link`, token)).statusCode).toBe(200);
    const [shared] = await owner.db.execute<{ s: boolean }>(sql`select first_link_shared_at is not null as s from folders where id = ${folder.id}`);
    expect(shared!.s).toBe(true);
    await owner.db.execute(sql`update folders set first_link_shared_at = '2026-12-12T10:00:00Z' where id = ${folder.id}`);
    const pass = (at: string) => runFolderReminderPass({ db: app.db, now: () => new Date(at), orgs: async () => [orgId] });
    expect(await pass("2026-12-15T06:59:00Z")).toEqual({ orgs: 0, prepared: 0 }); // 07:59 à Paris
    expect(await pass("2026-12-15T07:00:00Z")).toEqual({ orgs: 1, prepared: 1 }); // 08:00 à Paris
    expect(await pass("2026-12-15T08:00:00Z")).toEqual({ orgs: 1, prepared: 0 });
    const [a] = await owner.db.execute<{ id: string; sha: string; step: number; variant: string }>(sql`
      select id, payload_sha256 as sha, (payload->>'step')::int as step, payload->>'variant' as variant
      from pending_actions where kind = 'DEPOT_EMAIL' and payload->>'folderId' = ${folder.id}`);
    expect(a).toMatchObject({ step: 1, variant: "RELANCE" });
    const listed = (await req(t, "GET", "/actions", token)).json().toApprove.find((x: { id: string }) => x.id === a!.id);
    expect(listed.payload.subject).toMatch(/^Rappel — pièces à déposer/);
    // Le client dépose tout avant que le dirigeant valide : la relance ne part pas.
    await owner.db.execute(sql`update folder_pieces set status = 'RECUE' where folder_id = ${folder.id}`);
    const before = t.email.sentEmails.length;
    t.clock.now = new Date("2026-12-15T09:00:00Z");
    expect(await approveAndRun(t, token, { actionId: a!.id, payloadSha256: a!.sha })).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
    const [row] = await owner.db.execute<{ outcome: string }>(sql`select outcome from pending_actions where id = ${a!.id}`);
    expect(row!.outcome).toBe("ERREUR");
  });
});
