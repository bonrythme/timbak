import { clientRequests, insertClientRequest, withOrgContext, type NewClientRequest } from "@timbak/db";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "@timbak/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { runRequestPurge } from "./purge-job.js";

/* T4.1 PR 2b (ADR-045) — effacements planifiés des demandes, chaque nuit, entreprise par entreprise sous SYSTEM. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const NOW = new Date("2027-12-20T02:15:00Z");
const newRequest = (o: SeededOrg, receivedAt: Date) =>
  withOrgContext(app.db, { orgId: o.orgId, role: "SYSTEM" }, (tx) =>
    insertClientRequest(tx, {
      source: "COLLE",
      receivedAt,
      contact: { name: null, email: null, phone: null, address: null },
      wanted: "Une fuite",
      form: null,
      wishedKind: "ASAP",
      wishedDate: null,
      wishedFrom: "2026-12-16",
      wishedTo: "2026-12-30",
      readingState: "A_LIRE_VOUS_MEME",
    } satisfies NewClientRequest),
  );
const exists = async (id: string) => (await owner.db.select({ id: clientRequests.id }).from(clientRequests).where(eq(clientRequests.id, id))).length === 1;

describe("runRequestPurge", () => {
  it("efface dans chaque entreprise ce qui a passé l'âge, garde le reste ; une entreprise en panne n'arrête pas les autres", async () => {
    const a = await seedOrg(owner, "PurgeA");
    const b = await seedOrg(owner, "PurgeB");
    const oldA = await newRequest(a, new Date("2026-12-19T02:00:00Z"));
    const keepA = await newRequest(a, new Date("2026-12-21T02:00:00Z"));
    const oldB = await newRequest(b, new Date("2026-11-01T02:00:00Z"));
    const events: string[] = [];
    const out = await runRequestPurge({
      db: app.db,
      now: () => NOW,
      log: (e) => events.push(e),
      orgs: async () => ["00000000-0000-4000-8000-000000000000", a.orgId, b.orgId],
    });
    expect(out.requests).toBe(2);
    expect(await exists(oldA.id)).toBe(false);
    expect(await exists(oldB.id)).toBe(false);
    expect(await exists(keepA.id)).toBe(true);
    expect(events).not.toContain("demandes_purge_erreur");
  });

  it("panne d'une entreprise : journalisée sans contenu, les suivantes passent", async () => {
    const a = await seedOrg(owner, "PurgeC");
    const old = await newRequest(a, new Date("2026-01-01T02:00:00Z"));
    const events: { e: string; f?: Record<string, string | number> }[] = [];
    let calls = 0;
    const db = new Proxy(app.db, {
      get(target, prop, recv) {
        if (prop === "transaction" && calls++ === 0) return () => Promise.reject(new Error("panne"));
        return Reflect.get(target, prop, recv);
      },
    });
    const out = await runRequestPurge({ db, now: () => NOW, log: (e, f) => events.push({ e, ...(f ? { f } : {}) }), orgs: async () => [a.orgId, a.orgId] });
    expect(events.map((x) => x.e)).toContain("demandes_purge_erreur");
    expect(out.requests).toBe(1);
    expect(await exists(old.id)).toBe(false);
  });
});
