import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { ownerDb } from "./test-helpers.js";

const owner = ownerDb();
afterAll(() => owner.close());

/** Garde-fou pour toute table présente et future (CLAUDE.md §3 règle 1). */
describe("garde-fou RLS", () => {
  it("toute table métier a la RLS activée, forcée, et au moins une politique", async () => {
    const rows = await owner.db.execute<{ table: string; rls: boolean; forced: boolean; policies: number }>(sql`
      select c.relname as table, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
             (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const r of rows) {
      expect({ table: r.table, rls: r.rls, forced: r.forced, hasPolicy: r.policies > 0 }).toEqual({
        table: r.table,
        rls: true,
        forced: true,
        hasPolicy: true,
      });
    }
  });

  it("toute table hors organizations porte un organization_id obligatoire", async () => {
    const rows = await owner.db.execute<{ table: string; nullable: string | null }>(sql`
      select c.relname as table,
             (select is_nullable from information_schema.columns col
              where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'organization_id') as nullable
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'organizations'`);
    for (const r of rows) expect({ table: r.table, nullable: r.nullable }).toEqual({ table: r.table, nullable: "NO" });
  });

  it("le rôle de l'API n'est ni administrateur ni exempté de RLS", async () => {
    const rows = await owner.db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = 'timbak_app'`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("le rôle de l'API ne possède aucune table", async () => {
    const rows = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_tables where schemaname = 'public' and tableowner = 'timbak_app'`,
    );
    expect(rows[0]?.n).toBe(0);
  });
});
