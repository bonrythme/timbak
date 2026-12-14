import { createHash } from "node:crypto";
import { appDb, ownerDb } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { draftInvoice, KEY, outgoingServer, readyOrg, req, seenOf, type OutT } from "./outgoing-test-support.js";
import { runOutgoing } from "./send-job.js";

/*
 * T2.4 étape 3b (ADR-033) — tâche de dépôt : réclamée avant tout appel, fichier officiel gardé AVANT le dépôt, un seul
 * essai ; dépôt incertain jamais redéposé tout seul ; accès retiré → branchement à refaire.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function issued(t: OutT) {
  const a = await readyOrg(t, owner);
  const d = await draftInvoice(t, a.token, a.clientId);
  expect((await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d))).json()).toMatchObject({ status: "EMISE" });
  const outgoingId = t.queue.deposits.at(-1)!.outgoingId;
  const deps = { db: app.db, platform: t.platform, tokenKey: KEY, now: () => t.clock.now };
  return { ...a, invoiceId: d.id, outgoingId, deps };
}
const row = async (id: string) =>
  (await owner.db.execute<{ state: string; failure: string | null; platform_invoice_id: string | null }>(sql`select state, failure, platform_invoice_id from einvoice_outgoing where id = ${id}`))[0]!;
const files = (id: string) => owner.db.execute<{ sha256: string; content: Buffer }>(sql`select sha256, content from einvoice_outgoing_files where outgoing_id = ${id}`);

describe("tâche de dépôt", () => {
  it("chemin heureux : données officielles depuis la copie figée, fichier gardé avec son empreinte, déposée, journal", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    // Fiche client changée après l'émission : le dépôt garde le SIREN figé (Focus 3).
    const fiche = { name: "Garage Rivière", email: "contact@riviere.re", phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "97420", city: "Le Port", kind: "PROFESSIONNEL", siren: "552100554" };
    expect((await req(t, "PUT", `/clients/${s.clientId}`, s.token, fiche)).statusCode).toBe(200);
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("DEPOSEE");
    expect(t.platform.deposits).toHaveLength(1);
    const dep = t.platform.deposits[0]!;
    const en = JSON.parse(new TextDecoder().decode(dep.bytes).split("%donnees ")[1]!);
    expect(en.buyer.legal_registration_identifier.value).toBe("404833048");
    // Franchise (jeu d'essai) : un groupe de TVA « E » sur tout le HT, jamais une ventilation vide.
    expect(en.vat_break_down).toEqual([expect.objectContaining({ vat_category_code: "E", vat_category_taxable_amount: "90.00" })]);
    expect(dep.externalId).toBe(s.outgoingId);
    const text = new TextDecoder().decode(dep.bytes);
    expect(text).toContain('"number":"F-2026-0001"');
    expect(text).toContain('"type_code":380');
    const [f] = await files(s.outgoingId);
    expect(f!.sha256).toBe(createHash("sha256").update(dep.bytes).digest("hex"));
    expect(await row(s.outgoingId)).toMatchObject({ state: "DEPOSEE", platform_invoice_id: String(dep.id) });
    const audit = await owner.db.execute<{ sha256: string | null }>(sql`select sha256 from audit_logs where action = 'EINVOICE_SENT' and entity_id = ${s.invoiceId}`);
    expect(audit.map((a) => a.sha256)).toEqual([f!.sha256]);
    // Rejouée : rien.
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("SKIPPED");
    expect(t.platform.deposits).toHaveLength(1);
  });

  it("un avoir d'une facture déposée part aussi par la plateforme", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await runOutgoing(s.deps, s.orgId, s.outgoingId);
    const avoir = await req(t, "POST", `/invoices/${s.invoiceId}/credit-notes`, s.token, { mode: "TOUT", reason: "Erreur" });
    expect(avoir.statusCode).toBe(201);
    const next = t.queue.deposits.at(-1)!.outgoingId;
    expect(next).not.toBe(s.outgoingId);
    expect(await runOutgoing(s.deps, s.orgId, next)).toBe("DEPOSEE");
    expect(new TextDecoder().decode(t.platform.deposits.at(-1)!.bytes)).toContain('"type_code":381');
  });

  it("conversion refusée → pas envoyée, raison simple, rien déposé", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    t.platform.failNext("convert", "REFUSE");
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("PAS_ENVOYEE");
    expect(await row(s.outgoingId)).toMatchObject({ state: "PAS_ENVOYEE", failure: "La plateforme a refusé la facture." });
    expect(t.platform.deposits).toHaveLength(0);
  });

  it("dépôt incertain : fichier déjà gardé, reste « incertain », jamais redéposé tout seul", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    t.platform.failNext("send", "INCERTAIN", { applied: true });
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("INCERTAIN");
    expect(await files(s.outgoingId)).toHaveLength(1);
    expect(await row(s.outgoingId)).toMatchObject({ state: "INCERTAIN" });
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("SKIPPED");
    expect(t.platform.calls.send).toBe(1);
  });

  it("plantage après la réclamation : jamais rejouée", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await owner.db.execute(sql`update einvoice_outgoing set state = 'INCERTAIN', settled_at = now() where id = ${s.outgoingId}`);
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("SKIPPED");
    expect(t.platform.calls.convert).toBe(0);
  });

  it("accès retiré chez la plateforme → pas envoyée et branchement « à reconnecter »", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    t.platform.failNext("convert", "NON_AUTORISE");
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("PAS_ENVOYEE");
    const c = await owner.db.execute<{ state: string }>(sql`select state from einvoice_connections where organization_id = ${s.orgId}`);
    expect(c[0]!.state).toBe("A_RECONNECTER");
    expect((await row(s.outgoingId)).failure).toBe("Le branchement à la plateforme est à refaire.");
  });

  it("facture sans copie figée (émise avant l'envoi électronique) → pas envoyée", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await owner.db.execute(sql`alter table einvoice_invoice_data disable trigger einvoice_invoice_data_no_change`);
    try {
      await owner.db.execute(sql`delete from einvoice_invoice_data where invoice_id = ${s.invoiceId}`);
    } finally {
      await owner.db.execute(sql`alter table einvoice_invoice_data enable always trigger einvoice_invoice_data_no_change`);
    }
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("PAS_ENVOYEE");
    expect((await row(s.outgoingId)).failure).toBe("Cette facture ne peut pas partir par la plateforme : envoyez-la par email.");
  });

  it("facture entièrement annulée par avoir avant son dépôt → dépôt annulé sans aucun appel (décision du 14/12)", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    const avoir = await req(t, "POST", `/invoices/${s.invoiceId}/credit-notes`, s.token, { mode: "TOUT", reason: "Erreur" });
    expect(avoir.statusCode).toBe(201);
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("ANNULE");
    expect(await row(s.outgoingId)).toMatchObject({ state: "ANNULE" });
    expect(t.platform.calls.convert ?? 0).toBe(0);
  });

  it("[Envoyer] refusé sur une facture entièrement annulée par avoir", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    t.platform.failNext("convert", "REFUSE");
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("PAS_ENVOYEE");
    expect((await req(t, "POST", `/invoices/${s.invoiceId}/credit-notes`, s.token, { mode: "TOUT", reason: "Erreur" })).statusCode).toBe(201);
    const r = await req(t, "POST", `/invoices/${s.invoiceId}/einvoice/send`, s.token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: "FACTURE_ANNULEE" });
  });

  it("branchement « à reconnecter » : le dépôt attend, puis part tout seul à la reconnexion", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await owner.db.execute(sql`update einvoice_connections set state = 'A_RECONNECTER' where organization_id = ${s.orgId}`);
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("SKIPPED");
    expect(await row(s.outgoingId)).toMatchObject({ state: "EN_ATTENTE" });
    expect(t.platform.calls.convert ?? 0).toBe(0);
    await owner.db.execute(sql`update einvoice_connections set state = 'ACTIF' where organization_id = ${s.orgId}`);
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("DEPOSEE");
  });

  it("avoir d'une facture rejetée par la plateforme (même après dépôt) : jamais déposé (décision du 14/12)", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("DEPOSEE");
    await owner.db.execute(
      sql`insert into einvoice_outgoing_events (organization_id, invoice_id, platform_event_id, status_code, occurred_at) values (${s.orgId}, ${s.invoiceId}, 990001, 'fr:213', now())`,
    );
    const before = t.queue.deposits.length;
    expect((await req(t, "POST", `/invoices/${s.invoiceId}/credit-notes`, s.token, { mode: "TOUT", reason: "Erreur" })).statusCode).toBe(201);
    expect(t.queue.deposits.length).toBe(before);
  });
});

