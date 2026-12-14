import { createHash } from "node:crypto";
import { leaderSignatures, organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { processActionJob } from "../actions/process-job.js";
import { testServer } from "../test-support.js";

/** Envoi d'un devis signé (T2.2 étape 2, ADR-027) : routes du dirigeant, puis moteur d'actions. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082", "hex");

async function newAdmin(t: T) {
  const email = `envoi-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul Hoarau", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", legalFormCode: "5499" }).where(eq(organizations.id, orgId));
  await owner.db.insert(organizationTaxSettings).values({ organizationId: orgId, territory: "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", confirmedRates: [], confirmedBy: userId });
  await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: createHash("sha256").update(PNG).digest("hex") });
  return { token, orgId, userId };
}
async function signedQuote(t: T, token: string, clientEmail: string | null) {
  const clientId = (await req(t, "POST", "/clients", token, { name: "Mme Payet", email: clientEmail, phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" })).json().id as string;
  const draft = await req(t, "POST", "/quotes", token, {
    clientId,
    site: null,
    note: null,
    validityDays: 30,
    depositBp: null,
    lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_500, vatCategory: "NORMAL" }],
  });
  const id = draft.json().id as string;
  const seen = (await req(t, "GET", `/quotes/${id}`, token)).json();
  const signed = await req(t, "POST", `/quotes/${id}/sign`, token, { updatedAt: seen.updatedAt, totalTtcCents: seen.totalTtcCents });
  expect(signed.statusCode).toBe(200);
  return { id, clientId, number: signed.json().number as string };
}
const body = (over: object = {}) => ({ to: "payet@exemple.fr", subject: "Devis", text: "Bonjour", saveEmailOnClient: false, ...over });

describe("envoi d'un devis signé", () => {
  it("texte proposé : adresse de la fiche, modèle fixe, montant, nom de la pièce jointe", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const q = await signedQuote(t, token, "payet@exemple.fr");
    const d = await req(t, "GET", `/quotes/${q.id}/email-draft`, token);
    expect(d.statusCode).toBe(200);
    expect(d.json()).toEqual({
      quoteNumber: q.number,
      to: "payet@exemple.fr",
      toName: "Mme Payet",
      subject: `Devis ${q.number} — PLOMBERIE DU LAGON`,
      text: `Bonjour,\n\nVeuillez trouver ci-joint notre devis n° ${q.number} d'un montant de 162,00 € TTC, valable jusqu'au 12/01/2027.\n\nCordialement,\nPaul Hoarau — PLOMBERIE DU LAGON`,
      totalTtcCents: 16_200,
      attachmentName: `Devis-${q.number}.pdf`,
    });
  });

  it("parcours complet : préparer, valider, 5 s, envoyé avec le PDF signé ; « Envoyé le » sur le devis ; journal", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token, orgId } = await newAdmin(t);
    const q = await signedQuote(t, token, null);
    const prep = await req(t, "POST", `/quotes/${q.id}/email`, token, body({ saveEmailOnClient: true }));
    expect(prep.statusCode).toBe(201);
    const { actionId, payloadSha256 } = prep.json();
    // L'adresse tapée est enregistrée sur la fiche du client.
    expect((await req(t, "GET", `/clients?archived=0`, token)).json().clients.find((c: { id: string }) => c.id === q.clientId).email).toBe("payet@exemple.fr");
    const ok = await req(t, "POST", `/actions/${actionId}/approve`, token, { payloadSha256 });
    expect(ok.statusCode).toBe(200);
    t.clock.now = new Date("2026-12-13T10:00:05Z");
    const job = [...t.scheduler.jobs.values()].at(-1)!.job;
    expect(await processActionJob({ db: app.db, email: t.email, now: () => t.clock.now }, job)).toBe("DONE");
    const sent = t.email.sentEmails.at(-1)!;
    const pdf = await req(t, "GET", `/quotes/${q.id}/pdf`, token);
    expect(sent.to).toBe("payet@exemple.fr");
    expect(sent.attachments![0]!.name).toBe(`Devis-${q.number}.pdf`);
    expect(Buffer.from(sent.attachments![0]!.content).equals(pdf.rawPayload)).toBe(true);
    const detail = (await req(t, "GET", `/quotes/${q.id}`, token)).json();
    expect(detail.lastEmail).toMatchObject({ to: "payet@exemple.fr" });
    const logs = await owner.db.execute<{ action: string }>(sql`select action from audit_logs where organization_id = ${orgId} and entity_id = ${q.id} order by at`);
    expect([...logs].map((l) => l.action)).toEqual(["QUOTE_SIGNED", "QUOTE_EMAILED"]);
    // Un envoi de devis échoué ou terminé ne se « relance » pas par copie.
    expect((await req(t, "POST", `/actions/${actionId}/prepare-again`, token)).statusCode).toBe(409);
  });

  it("un seul envoi validé par devis ; un ancien envoi jamais validé est écarté ; après [Annuler] puis « Ignorer », un nouvel envoi est possible", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const q = await signedQuote(t, token, "payet@exemple.fr");
    // Envoi préparé puis abandonné (réseau coupé avant la validation) : il ne bloque pas le suivant, il est écarté.
    const orphan = (await req(t, "POST", `/quotes/${q.id}/email`, token, body())).json();
    const first = (await req(t, "POST", `/quotes/${q.id}/email`, token, body())).json();
    expect(first.actionId).not.toBe(orphan.actionId);
    expect((await req(t, "POST", `/actions/${orphan.actionId}/approve`, token, { payloadSha256: orphan.payloadSha256 })).statusCode).toBe(409);
    await req(t, "POST", `/actions/${first.actionId}/approve`, token, { payloadSha256: first.payloadSha256 });
    expect((await req(t, "POST", `/quotes/${q.id}/email`, token, body())).json()).toEqual({ error: "ENVOI_EN_COURS" });
    expect((await req(t, "POST", `/actions/${first.actionId}/cancel`, token)).statusCode).toBe(200);
    expect((await req(t, "POST", `/actions/${first.actionId}/reject`, token)).statusCode).toBe(200);
    expect((await req(t, "POST", `/quotes/${q.id}/email`, token, body())).statusCode).toBe(201);
  });

  it("brouillon → 409 PAS_ENVOYABLE ; salarié → 403 ; autre entreprise → 404 ; adresse invalide → 400", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const other = await newAdmin(t);
    const q = await signedQuote(t, token, "payet@exemple.fr");
    const draft = (await req(t, "POST", "/quotes", token, { clientId: null, site: null, note: null, validityDays: 30, depositBp: null, lines: [] })).json().id as string;
    expect((await req(t, "POST", `/quotes/${draft}/email`, token, body())).json()).toEqual({ error: "PAS_ENVOYABLE" });
    expect((await req(t, "GET", `/quotes/${draft}/email-draft`, token)).statusCode).toBe(409);
    expect((await req(t, "POST", `/quotes/${q.id}/email`, other.token, body())).statusCode).toBe(404);
    expect((await req(t, "GET", `/quotes/${q.id}/email-draft`, other.token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/quotes/${q.id}/email`, token, body({ to: "pas-une-adresse" }))).statusCode).toBe(400);
    // Le nom du destinataire vient de la fiche client, jamais de la demande.
    expect((await req(t, "POST", `/quotes/${q.id}/email`, token, body({ toName: "Autre nom" }))).statusCode).toBe(400);
    const fieldCode = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: fieldCode } })).json().token as string;
    expect((await req(t, "POST", `/quotes/${q.id}/email`, field, body())).statusCode).toBe(403);
    expect((await req(t, "GET", `/quotes/${q.id}/email-draft`, field)).statusCode).toBe(403);
  });

  it("nom de client de 120 caractères : l'envoi se prépare, nom coupé à 100 dans l'envoi", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const q = await signedQuote(t, token, "payet@exemple.fr");
    const longName = "É".repeat(120);
    expect((await req(t, "PUT", `/clients/${q.clientId}`, token, { name: longName, email: "payet@exemple.fr", phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" })).statusCode).toBe(200);
    const prep = await req(t, "POST", `/quotes/${q.id}/email`, token, body());
    expect(prep.statusCode).toBe(201);
    const action = (await req(t, "GET", `/actions/${prep.json().actionId}`, token)).json();
    expect(action.payload.toName).toBe("É".repeat(100));
    expect((await req(t, "POST", `/actions/${prep.json().actionId}/approve`, token, { payloadSha256: prep.json().payloadSha256 })).statusCode).toBe(200);
  });

  for (const [what, path] of [
    ["refusé", "refuse"],
    ["remplacé (Corriger)", "correct"],
  ] as const) {
    it(`devis ${what} pendant le délai de 5 s → rien ne part, FAILED`, async () => {
      const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
      const { token } = await newAdmin(t);
      const q = await signedQuote(t, token, "payet@exemple.fr");
      const prep = (await req(t, "POST", `/quotes/${q.id}/email`, token, body())).json();
      expect((await req(t, "POST", `/actions/${prep.actionId}/approve`, token, { payloadSha256: prep.payloadSha256 })).statusCode).toBe(200);
      expect((await req(t, "POST", `/quotes/${q.id}/${path}`, token)).statusCode).toBeLessThan(300);
      t.clock.now = new Date("2026-12-13T10:00:05Z");
      const before = t.email.sentEmails.length;
      const job = [...t.scheduler.jobs.values()].at(-1)!.job;
      expect(await processActionJob({ db: app.db, email: t.email, now: () => t.clock.now }, job)).toBe("FAILED");
      expect(t.email.sentEmails.length).toBe(before);
    });
  }
});
