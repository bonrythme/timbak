import { listOrgsToRemind, organizationTaxSettings } from "@timbak/db";
import { appDb, markInvoiceEmailed, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg, type SeededOrg } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runReminderPass } from "./reminder-job.js";

/*
 * T2.5 (ADR-035) — passage horaire : chaque entreprise à SON heure locale (≥ 08:00), « aujourd'hui » au fuseau du
 * territoire ; une entreprise en erreur n'arrête pas les autres.
 */
const app = appDb();
const owner = ownerDb();
let M: SeededOrg;
let R: SeededOrg;
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function overdue(o: SeededOrg, dueOn = "2027-01-15") {
  const i = await seedIssuedInvoice(app, o, { issuedOn: "2027-01-01", dueOn });
  await markInvoiceEmailed(app, o, i.invoiceId, i.number);
  return i;
}
/** Nouvelle confirmation (en ajout seulement), territoire La Réunion. */
async function toReunion(o: SeededOrg) {
  const [s] = await owner.db.select().from(organizationTaxSettings).where(eq(organizationTaxSettings.organizationId, o.orgId));
  const { id: _id, confirmedAt: _at, ...rest } = s!;
  await owner.db.insert(organizationTaxSettings).values({ ...rest, territory: "REUNION", confirmedAt: new Date(Date.now() + 1000) });
}
const count = async (o: SeededOrg) => Number((await owner.db.execute<{ n: string }>(sql`select count(*)::text as n from invoice_reminders where organization_id = ${o.orgId}`))[0]!.n);

beforeAll(async () => {
  M = await seedQuoteReadyOrg(owner, "PassMetro");
  R = await seedQuoteReadyOrg(owner, "PassReunion");
  await toReunion(R);
  await overdue(M);
  await overdue(R);
});

describe("passage horaire des relances", () => {
  const pass = (iso: string, orgs: string[]) => runReminderPass({ db: app.db, now: () => new Date(iso), orgs: async () => orgs });

  it("chaque entreprise à son heure : 07:30 à Paris rien, 10:30 à La Réunion préparée ; puis 08:05 à Paris", async () => {
    expect(await pass("2027-01-18T06:30:00Z", [M.orgId, R.orgId])).toEqual({ orgs: 1, prepared: 1 });
    expect([await count(M), await count(R)]).toEqual([0, 1]);
    expect(await pass("2027-01-18T07:05:00Z", [M.orgId, R.orgId])).toEqual({ orgs: 2, prepared: 1 });
    expect([await count(M), await count(R)]).toEqual([1, 1]);
  });

  it("« aujourd'hui » au fuseau du territoire : J+3 dès 08:00 heure de La Réunion, pas avant", async () => {
    const o = await seedQuoteReadyOrg(owner, "PassMinuit");
    await toReunion(o);
    await overdue(o, "2027-01-17");
    // 17/01 + 3 = 20/01. À 07:59 du 20/01 locales (03:59Z) : trop tôt ; à 08:00 (04:00Z) : préparée.
    expect(await pass("2027-01-20T03:59:00Z", [o.orgId])).toEqual({ orgs: 0, prepared: 0 });
    expect(await pass("2027-01-20T04:00:00Z", [o.orgId])).toEqual({ orgs: 1, prepared: 1 });
    expect(await count(o)).toBe(1);
  });

  it("une entreprise en erreur n'arrête pas les autres", async () => {
    const o = await seedQuoteReadyOrg(owner, "PassErr");
    await overdue(o);
    const events: string[] = [];
    const r = await runReminderPass({ db: app.db, now: () => new Date("2027-01-18T09:00:00Z"), orgs: async () => ["pas-un-identifiant", o.orgId], log: (e) => events.push(e) });
    expect(r).toEqual({ orgs: 1, prepared: 1 });
    expect(events).toContain("relances_en_erreur");
  });

  it("la liste des entreprises vient de la fonction réservée à la tâche de fond", async () => {
    const o = await seedQuoteReadyOrg(owner, "PassList");
    const today = new Date();
    const due = new Date(today.getTime() - 10 * 86_400_000).toISOString().slice(0, 10);
    const issued = new Date(today.getTime() - 40 * 86_400_000).toISOString().slice(0, 10);
    await seedIssuedInvoice(app, o, { issuedOn: issued, dueOn: due });
    expect(await listOrgsToRemind(app.db)).toContain(o.orgId);
  });
});
