import { appDb, ownerDb } from "@timbak/db/testing";
import { reportsOverviewSchema } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { KEY, outgoingServer, readyOrg, req } from "../einvoice/outgoing-test-support.js";
import { runReports } from "../einvoice/report-job.js";
import { createFakeEInvoicePlatform } from "../providers/einvoice.js";

/*
 * T2.4 étape 3c (ADR-034) — « Mes déclarations » : état, périodes avec les montants de Timbak, transmissions lues,
 * [Réessayer] d'un envoi refusé. Dirigeant seulement ; chaque entreprise ne voit que les siennes.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const DAY = "2027-09-10";
const NIGHT = new Date("2027-09-10T23:30:00Z");

async function setup() {
  const t = outgoingServer(app.db, createFakeEInvoicePlatform());
  const a = await readyOrg(t, owner);
  const client = (
    await req(t, "POST", "/clients", a.token, { name: "Jeanne Martin", email: null, phone: null, addressLine1: "1 rue Haute", addressLine2: null, postalCode: "75011", city: "Paris", kind: "PARTICULIER", siren: null })
  ).json();
  const logs: string[] = [];
  const deps = { db: app.db, platform: t.platform, tokenKey: KEY, now: () => t.clock.now, log: (e: string) => logs.push(e) };
  return { t, ...a, particulier: client.id as string, deps };
}
type S = Awaited<ReturnType<typeof setup>>;

/** Horloge avancée de plusieurs mois : la session du dirigeant a expiré, il se reconnecte. */
async function relog(s: S, at: Date) {
  s.t.clock.now = at;
  const [u] = await owner.db.execute<{ email: string }>(sql`select email from users where id = ${s.userId}`);
  const before = s.t.email.sent.length;
  await s.t.server.inject({ method: "POST", url: "/auth/login/request", payload: { email: u!.email }, remoteAddress: `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  const code = (await s.t.waitForEmails(before + 1)).at(-1)!.code;
  s.token = (await s.t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email: u!.email, code } })).json().token as string;
}

async function sell(s: S, day: string, cents: number, clientId = s.particulier) {
  await relog(s, new Date(`${day}T10:00:00Z`));
  const d = (
    await req(s.t, "POST", "/invoices", s.token, {
      clientId,
      site: null,
      operationDate: day,
      purchaseOrder: null,
      paymentDays: 30,
      note: null,
      lines: [{ catalogItemId: null, label: "Pose", unit: "FORFAIT", qtyMilli: 1_000, unitPriceCents: cents, vatCategory: "NORMAL", nature: "SERVICE" }],
    })
  ).json();
  expect((await req(s.t, "POST", `/invoices/${d.id}/issue`, s.token, { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents })).json()).toMatchObject({ status: "EMISE" });
  expect((await req(s.t, "POST", `/invoices/${d.id}/payments`, s.token, { paidOn: day, method: "VIREMENT", amountCents: cents })).statusCode).toBe(201);
  return d.id as string;
}
const night = (s: S, at = NIGHT) => {
  s.t.clock.now = at;
  return runReports(s.deps, s.orgId);
};
const overview = async (s: S) => {
  const r = await req(s.t, "GET", "/einvoice/reports", s.token);
  expect(r.statusCode).toBe(200);
  return reportsOverviewSchema.parse(r.json());
};

describe("« Mes déclarations »", () => {
  it("avant le départ, puis franchise : bimestres, montants de Timbak, fenêtre d'envoi, transmission lue", async () => {
    const s = await setup();
    expect(await overview(s)).toEqual({ state: "AVANT_DEPART", blockedBy: null, startsOn: "2027-09-01", periods: [], toReview: [], refusedReports: [] });

    await sell(s, DAY, 12_000);
    // Client à l'étranger : jamais déclaré, à regarder.
    const belge = (await req(s.t, "POST", "/clients", s.token, { name: "Jan Peeters", email: null, phone: null, addressLine1: "Rue Neuve 1", addressLine2: null, postalCode: "1000", city: "Bruxelles", kind: "PARTICULIER", siren: null, country: "BE" })).json();
    const foreignId = await sell(s, DAY, 3_000, belge.id);
    expect(await night(s)).toMatchObject({ sent: 2 });

    await relog(s, new Date("2027-12-14T10:00:00Z"));
    const o = await overview(s);
    expect(o.state).toBe("A_JOUR");
    expect(o.periods).toEqual([
      { start: "2027-11-01", end: "2027-12-31", salesCents: 0, paymentsCents: 0, status: "EN_COURS", sendWindow: { from: "2028-01-25", to: "2028-01-31" }, transmittedOn: null },
      { start: "2027-09-01", end: "2027-10-31", salesCents: 12_000, paymentsCents: 12_000, status: "EN_COURS", sendWindow: { from: "2027-11-25", to: "2027-11-30" }, transmittedOn: null },
    ]);
    expect(o.toReview).toEqual([{ invoiceId: foreignId, number: expect.any(String), reason: "ETRANGER" }]);

    s.t.platform.addEreporting(s.siren, { kind: "transaction", start: "2027-09-01", end: "2027-10-31", status: "ppf:ereporting-response-ok" });
    await night(s, new Date("2027-12-14T23:30:00Z"));
    await relog(s, new Date("2027-12-15T10:00:00Z"));
    expect((await overview(s)).periods[1]).toMatchObject({ status: "TRANSMISE", sendWindow: null, transmittedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });

  it("envoi refusé : état bloqué, [Réessayer] le remet en attente (journalisé) ; envoi parti → 409", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    s.t.platform.failNext("postB2cTransactions", "REFUSE");
    await night(s);
    await relog(s, new Date("2027-09-11T10:00:00Z"));
    const o = await overview(s);
    expect(o.state).toBe("BLOQUE");
    expect(o.blockedBy).toBe("REFUS_PLATEFORME");
    // Revue I7 : la réponse brute de la plateforme reste dans Timbak, jamais à l'écran.
    expect(o.refusedReports).toEqual([{ id: expect.any(String) }]);
    const id = o.refusedReports[0]!.id;
    const sent = (await owner.db.execute<{ id: string }>(sql`select id from einvoice_reports where organization_id = ${s.orgId} and state = 'ENVOYE'`))[0]!.id;
    expect((await req(s.t, "POST", `/einvoice/reports/${sent}/retry`, s.token)).json()).toEqual({ error: "PAS_REFUSE" });
    expect((await req(s.t, "POST", `/einvoice/reports/${id}/retry`, s.token)).statusCode).toBe(204);
    expect((await req(s.t, "POST", `/einvoice/reports/${id}/retry`, s.token)).statusCode).toBe(409);
    expect((await req(s.t, "POST", "/einvoice/reports/pas-un-id/retry", s.token)).statusCode).toBe(404);
    const audit = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs where organization_id = ${s.orgId} and action = 'EINVOICE_REPORT_RETRIED' and entity_id = ${id}`);
    expect(audit[0]!.n).toBe(1);
    expect((await overview(s)).state).toBe("A_JOUR");
    // Toujours pas parti 3 jours après le jour déclaré : bloqué.
    const st = await owner.db.execute<{ state: string }>(sql`select state::text from einvoice_reports where id = ${id}`);
    expect(st[0]!.state).toBe("EN_ATTENTE");
    await relog(s, new Date("2027-09-13T10:00:00Z"));
    expect((await overview(s)).state).toBe("BLOQUE");
  });

  it("rien n'est parti 3 jours après une vente (la nuit n'a pas tourné) : en retard, sans [Réessayer] (revue I3)", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    await relog(s, new Date("2027-09-11T10:00:00Z"));
    expect(await overview(s)).toMatchObject({ state: "A_JOUR", blockedBy: null });
    await relog(s, new Date("2027-09-13T10:00:00Z"));
    expect(await overview(s)).toMatchObject({ state: "BLOQUE", blockedBy: "EN_RETARD", refusedReports: [] });
    await night(s, new Date("2027-09-13T23:30:00Z"));
    await relog(s, new Date("2027-09-14T10:00:00Z"));
    expect(await overview(s)).toMatchObject({ state: "A_JOUR", blockedBy: null });
  });

  it("refus de l'administration : bloque tant que la période est récente, puis reste seulement sur la période (revue I6)", async () => {
    const s = await setup();
    s.t.platform.addEreporting(s.siren, { kind: "transaction", start: "2027-09-01", end: "2027-10-31", status: "ppf:ereporting-rejected" });
    await night(s, new Date("2027-11-30T23:30:00Z"));
    await relog(s, new Date("2027-12-01T10:00:00Z"));
    expect(await overview(s)).toMatchObject({ state: "BLOQUE", blockedBy: "REFUS_ADMINISTRATION" });
    await relog(s, new Date("2028-02-15T10:00:00Z"));
    const o = await overview(s);
    expect(o).toMatchObject({ state: "A_JOUR", blockedBy: null });
    expect(o.periods.find((p) => p.start === "2027-09-01")).toMatchObject({ status: "REFUSEE_ADMINISTRATION" });
  });

  it("salarié : 403 ; autre entreprise : ne voit rien, 404 sur [Réessayer]", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    s.t.platform.failNext("postB2cTransactions", "REFUSE");
    await night(s);
    const id = (await owner.db.execute<{ id: string }>(sql`select id from einvoice_reports where organization_id = ${s.orgId} and state = 'REFUSE'`))[0]!.id;

    const code = (await req(s.t, "POST", "/team/field-users", s.token, { displayName: "Léa" })).json().code as string;
    const field = (await s.t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
    expect((await req(s.t, "GET", "/einvoice/reports", field)).statusCode).toBe(403);
    expect((await req(s.t, "POST", `/einvoice/reports/${id}/retry`, field)).statusCode).toBe(403);

    const b = await readyOrg(s.t, owner);
    const ob = reportsOverviewSchema.parse((await req(s.t, "GET", "/einvoice/reports", b.token)).json());
    expect(ob.refusedReports).toEqual([]);
    expect(ob.periods.every((p) => p.salesCents === 0 && p.paymentsCents === 0)).toBe(true);
    expect((await req(s.t, "POST", `/einvoice/reports/${id}/retry`, b.token)).statusCode).toBe(404);
    const still = await owner.db.execute<{ state: string }>(sql`select state::text from einvoice_reports where id = ${id}`);
    expect(still[0]!.state).toBe("REFUSE");
  });
});
