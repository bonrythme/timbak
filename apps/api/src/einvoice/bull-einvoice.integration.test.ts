import { createHash } from "node:crypto";
import { saveConnection, withOrgContext } from "@timbak/db";
import { appDb, ownerDb, seedOrg } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeEInvoicePlatform, type PlatformTokens } from "../providers/einvoice.js";
import { createBullEinvoiceQueue, startEinvoiceWorker } from "./bull-einvoice.js";
import { sealTokens } from "./tokens.js";

/* T2.4 étape 3a (ADR-032) — file des factures électroniques sur Redis : une lecture en file par entreprise, exécutée par le worker. */
const app = appDb();
const owner = ownerDb();
const REDIS = process.env["REDIS_URL"] ?? "redis://localhost:6379";
const KEY = Buffer.alloc(32, 6);
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("file des factures électroniques", () => {
  it("deux [Actualiser] rapprochés → une seule tâche ; le worker lit et range les factures", async () => {
    const fake = createFakeEInvoicePlatform();
    const o = await seedOrg(owner, "BullEinv");
    const siren = String(600_000_000 + Math.floor(Math.random() * 300_000_000));
    const verifier = "w".repeat(43);
    const url = new URL(fake.authorizeUrl({ state: "s", codeChallenge: createHash("sha256").update(verifier).digest("base64url"), email: "a@b.fr", siren }), "http://x");
    const t = (await fake.exchangeCode(url.searchParams.get("code")!, verifier)) as PlatformTokens;
    await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) =>
      saveConnection(tx, { siren, env: "SANDBOX", platformCompanyId: 1, sealedToken: sealTokens(t, KEY, o.orgId), state: "ACTIF", now: new Date(Date.now() - 60_000) }),
    );
    fake.addIncoming({ number: "F-1", currency_code: "EUR", totals: { total_without_vat: "1.00", total_with_vat: "1.00" } });

    const q = createBullEinvoiceQueue(REDIS);
    await q.queue.pause();
    await q.enqueueSync(o.orgId);
    await q.enqueueSync(o.orgId);
    expect((await q.queue.getJobs(["waiting", "prioritized"])).filter((j) => j.id === `lire-${o.orgId}`)).toHaveLength(1);
    await q.queue.resume();

    const w = await startEinvoiceWorker({ db: app.db, platform: fake, tokenKey: KEY, redisUrl: REDIS });
    for (let i = 0; i < 100; i++) {
      const n = (await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from received_invoices where organization_id = ${o.orgId}`))[0]!.n;
      if (n === 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect((await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from received_invoices where organization_id = ${o.orgId}`))[0]!.n).toBe(1);
    expect(await q.queue.getJobSchedulersCount()).toBeGreaterThanOrEqual(1);
    await w.close();
    await q.close();
  });
});
