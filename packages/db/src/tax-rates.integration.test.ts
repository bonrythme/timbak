import { TAX_RATES_2026, type TaxRate } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext } from "./org-context.js";
import { taxRates } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;

beforeAll(async () => {
  A = await seedOrg(owner, "taux");
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

const keyOf = (r: Pick<TaxRate, "tax" | "territory" | "activityType" | "period" | "effectiveFrom">) =>
  [r.tax, r.territory, r.activityType, r.period, r.effectiveFrom].join("|");
const sortRates = (rows: TaxRate[]) => [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

/** Exécute `fn` puis annule tout : rien ne reste en base (la table n'accepte aucune suppression). */
async function rolledBack(fn: (tx: Parameters<Parameters<typeof owner.db.transaction>[0]>[0]) => Promise<unknown>): Promise<void> {
  const ROLLBACK = new Error("rollback");
  await expect(
    owner.db.transaction(async (tx) => {
      await fn(tx);
      throw ROLLBACK;
    }),
  ).rejects.toBe(ROLLBACK);
}

/** Drizzle enveloppe l'erreur PostgreSQL : on vérifie le message d'origine. */
async function rejectsWith(p: Promise<unknown>, re: RegExp): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "la requête aurait dû être refusée").not.toBeNull();
  const cause = (err as { cause?: { message?: string } }).cause;
  expect(cause?.message ?? String(err)).toMatch(re);
}

describe("table des taux (tax_rates)", () => {
  it("la base contient exactement les taux 2026 validés", async () => {
    const rows = await owner.db
      .select({
        tax: taxRates.tax,
        territory: taxRates.territory,
        activityType: taxRates.activityType,
        period: taxRates.period,
        effectiveFrom: taxRates.effectiveFrom,
        rateBp: taxRates.rateBp,
        label: taxRates.label,
        sourceUrl: taxRates.sourceUrl,
        verifiedOn: taxRates.verifiedOn,
      })
      .from(taxRates);
    expect(sortRates(rows as TaxRate[])).toEqual(sortRates([...TAX_RATES_2026]));
  });

  it("l'API lit toutes les lignes sans entreprise déclarée", async () => {
    const rows = await app.db.select().from(taxRates);
    expect(rows).toHaveLength(TAX_RATES_2026.length);
  });

  it("l'API lit toutes les lignes avec une entreprise déclarée", async () => {
    const rows = await withOrgContext(app.db, { orgId: A.orgId, role: "" as never }, (tx) => tx.select().from(taxRates));
    expect(rows).toHaveLength(TAX_RATES_2026.length);
  });

  it("l'API ne peut ni ajouter, ni modifier, ni supprimer un taux", async () => {
    await rejectsWith(app.db.execute(sql`insert into tax_rates (tax, territory, activity_type, period, effective_from, rate_bp, label, source_url, verified_on)
        values ('TVA', 'FR_METRO', 'NORMAL', 'ALL', '2030-01-01', 2100, 'x', 'https://x.fr', '2026-12-13')`), /permission denied/);
    await rejectsWith(app.db.execute(sql`update tax_rates set rate_bp = 0`), /permission denied/);
    await rejectsWith(app.db.execute(sql`delete from tax_rates`), /permission denied/);
  });

  it("même le propriétaire ne peut ni modifier ni supprimer un taux", async () => {
    await rejectsWith(owner.db.execute(sql`update tax_rates set rate_bp = 0 where rate_bp = 850`), /ne se modifient pas/);
    await rejectsWith(owner.db.execute(sql`delete from tax_rates where rate_bp = 850`), /ne se modifient pas/);
    await rejectsWith(owner.db.execute(sql`truncate tax_rates`), /ne se modifient pas/);
  });

  it("même un administrateur en mode réplication ne peut pas modifier un taux", async () => {
    await expect(
      rolledBack(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`update tax_rates set rate_bp = 0 where rate_bp = 850`);
      }),
    ).rejects.toThrow();
  });

  it("refuse une ligne incohérente qui casserait la lecture des taux", async () => {
    const insert = (territory: string, tax: string, code: string, period: string, label: string, source: string) =>
      sql`insert into tax_rates (tax, territory, activity_type, period, effective_from, rate_bp, label, source_url, verified_on)
        values (${tax}, ${territory}, ${code}, ${period}, '2030-01-01', 100, ${label}, ${source}, '2026-12-13')`;
    const bad = [
      insert("FR_METRO", "URSSAF_MICRO", "VENTE", "DOM_P1", "x", "https://x.fr"), // période outre-mer en métropole
      insert("REUNION", "TVA", "NORMAL", "DOM_P1", "x", "https://x.fr"), // période pour la TVA
      insert("REUNION", "URSSAF_MICRO", "VENTE", "ALL", "x", "https://x.fr"), // URSSAF outre-mer sans période
      insert("FR_METRO", "TVA", "NORMAL", "ALL", "  ", "https://x.fr"), // libellé vide
      insert("FR_METRO", "TVA", "NORMAL", "ALL", "x", "https://"), // source vide
    ];
    for (const q of bad) await expect(rolledBack((tx) => tx.execute(q))).rejects.toThrow();
  });

  it("une nouvelle ligne datée peut être ajoutée par une migration", async () => {
    await rolledBack(async (tx) => {
      await tx.execute(sql`insert into tax_rates (tax, territory, activity_type, period, effective_from, rate_bp, label, source_url, verified_on)
        values ('TVA', 'FR_METRO', 'NORMAL', 'ALL', '2030-01-01', 2100, 'TVA normale', 'https://www.impots.gouv.fr/', '2029-12-01')`);
    });
  });

  it("refuse un taux hors bornes, négatif, en double ou d'un code incompatible", async () => {
    const insert = (tax: string, code: string, bp: number, from = "2030-01-01") =>
      sql`insert into tax_rates (tax, territory, activity_type, period, effective_from, rate_bp, label, source_url, verified_on)
        values (${tax}, 'FR_METRO', ${code}, 'ALL', ${from}, ${bp}, 'x', 'https://x.fr', '2026-12-13')`;
    for (const bad of [insert("TVA", "NORMAL", 10_001), insert("TVA", "NORMAL", -1), insert("TVA", "NORMAL", 2000, "2026-01-01"), insert("TVA", "VENTE", 100)]) {
      await expect(rolledBack((tx) => tx.execute(bad))).rejects.toThrow();
    }
  });
});
