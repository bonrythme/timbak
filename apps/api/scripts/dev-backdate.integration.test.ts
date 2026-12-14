import { appDb, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { backdateIssuedInvoice, devScriptsAllowed } from "./dev-backdate.js";

const owner = ownerDb();
const app = appDb();
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("script de développement des relances (T2.5)", () => {
  it("recule l'échéance d'une facture émise et laisse le gel des factures tel que les migrations le définissent", async () => {
    const o = await seedQuoteReadyOrg(owner, "recul");
    const inv = await seedIssuedInvoice(app, o, { issuedOn: "2026-12-14", dueOn: "2027-01-13" });
    await backdateIssuedInvoice(owner.db, o.orgId, inv.number, 4, "2027-02-10");
    const [row] = await owner.db.execute<{ due_on: string }>(sql`select due_on::text from invoices where id = ${inv.invoiceId}`);
    expect(row!.due_on).toBe("2027-02-06");
    const [t] = await owner.db.execute<{ tgenabled: string }>(sql`select tgenabled from pg_trigger where tgname = 'invoices_frozen'`);
    expect(t!.tgenabled).toBe("A");
  });
  it("refuse de tourner sans accord explicite, et jamais en production", () => {
    expect(devScriptsAllowed({})).toBe(false);
    expect(devScriptsAllowed({ TIMBAK_DEV_SCRIPTS: "1", NODE_ENV: "production" })).toBe(false);
    expect(devScriptsAllowed({ TIMBAK_DEV_SCRIPTS: "1", DATABASE_URL: "postgres://u:p@db.exemple.fr:5432/timbak" })).toBe(false);
    expect(devScriptsAllowed({ TIMBAK_DEV_SCRIPTS: "1", DATABASE_URL: "postgres://u:p@localhost:5432/timbak" })).toBe(true);
  });
});
