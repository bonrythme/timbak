import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { ownerDb } from "./test-helpers.js";

const owner = ownerDb();
afterAll(() => owner.close());

/**
 * Tables de référence communes à toutes les entreprises (ADR-020) : pas d'`organization_id`,
 * mais l'API n'y a QUE le droit de lecture. Toute autre table reste soumise à la règle complète.
 */
const REFERENCE_TABLES = ["tax_rates", "tax_thresholds"];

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
    for (const r of rows.filter((x) => !REFERENCE_TABLES.includes(x.table))) expect({ table: r.table, nullable: r.nullable }).toEqual({ table: r.table, nullable: "NO" });
  });

  it("le rôle de l'API n'est ni administrateur ni exempté de RLS", async () => {
    const rows = await owner.db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = 'timbak_app'`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("toute politique pour l'API filtre sur l'entreprise déclarée", async () => {
    const rows = await owner.db.execute<{ table: string; policy: string; qual: string | null; check: string | null }>(sql`
      select tablename as table, policyname as policy, qual, with_check as check
      from pg_policies where schemaname = 'public' and 'timbak_app' = any(roles)`);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    // Une politique de lecture ou d'effacement n'a pas de WITH CHECK, une politique d'ajout n'a pas de USING (T3.1) :
    // chaque expression présente filtre sur l'entreprise, et il y en a au moins une.
    for (const r of rows.filter((x) => !REFERENCE_TABLES.includes(x.table))) {
      const exprs = [r.qual, r.check].filter((e): e is string => e !== null);
      expect({ policy: `${r.table}.${r.policy}`, filtered: exprs.length > 0 && exprs.every((e) => e.includes("app.org_id")) }).toEqual({
        policy: `${r.table}.${r.policy}`,
        filtered: true,
      });
    }
    // Aucune politique ouverte à tous les rôles.
    const open = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_policies where schemaname = 'public' and 'public' = any(roles)`,
    );
    expect(open[0]?.n).toBe(0);
  });

  it("seules organizations et les tables de référence n'ont pas d'organization_id", async () => {
    const rows = await owner.db.execute<{ table: string }>(sql`
      select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and not exists (select 1 from information_schema.columns col
                        where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'organization_id')`);
    expect(rows.map((r) => r.table).sort()).toEqual(["organizations", ...REFERENCE_TABLES].sort());
  });

  it("sur les tables de référence, l'API a seulement le droit de lecture", async () => {
    for (const table of REFERENCE_TABLES) {
      const grants = await owner.db.execute<{ privilege: string }>(sql`
        select privilege_type as privilege from information_schema.role_table_grants
        where table_schema = 'public' and table_name = ${table} and grantee = 'timbak_app'`);
      expect({ table, privileges: grants.map((g) => g.privilege).sort() }).toEqual({ table, privileges: ["SELECT"] });
      // Droits effectifs, y compris ceux donnés à PUBLIC ou hérités.
      const [eff] = await owner.db.execute<{ ins: boolean; upd: boolean; del: boolean; trn: boolean }>(sql`
        select has_table_privilege('timbak_app', ${table}, 'INSERT') as ins, has_table_privilege('timbak_app', ${table}, 'UPDATE') as upd,
               has_table_privilege('timbak_app', ${table}, 'DELETE') as del, has_table_privilege('timbak_app', ${table}, 'TRUNCATE') as trn`);
      expect({ table, ...eff }).toEqual({ table, ins: false, upd: false, del: false, trn: false });
      const policies = await owner.db.execute<{ cmd: string }>(sql`
        select cmd from pg_policies where schemaname = 'public' and tablename = ${table} and 'timbak_app' = any(roles)`);
      expect(policies.length).toBeGreaterThan(0);
      expect({ table, cmds: [...new Set(policies.map((p) => p.cmd))] }).toEqual({ table, cmds: ["SELECT"] });
    }
  });

  it("les tables de référence refusent modification et suppression, même en mode réplication", async () => {
    for (const table of REFERENCE_TABLES) {
      // tgtype : bit 3 = DELETE, bit 4 = UPDATE, bit 5 = TRUNCATE ; tgenabled 'A' = toujours actif.
      const rows = await owner.db.execute<{ upd: boolean; del: boolean; trn: boolean }>(sql`
        select bool_or(tgtype & 16 > 0 and tgenabled = 'A') as upd, bool_or(tgtype & 8 > 0 and tgenabled = 'A') as del,
               bool_or(tgtype & 32 > 0 and tgenabled = 'A') as trn
        from pg_trigger where tgrelid = ${table}::regclass and not tgisinternal`);
      expect({ table, ...rows[0] }).toEqual({ table, upd: true, del: true, trn: true });
    }
  });

  it("le rôle de l'API n'hérite d'aucun autre rôle", async () => {
    const rows = await owner.db.execute<{ n: number }>(sql`
      select count(*)::int as n from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'timbak_app'`);
    expect(rows[0]?.n).toBe(0);
  });

  it("les fonctions de connexion appartiennent à timbak_auth et fixent leur search_path", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'auth_private'`);
    expect(rows.length).toBe(6);
    for (const r of rows) {
      expect({ fn: r.fn, owner: r.owner, definer: r.definer, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }).toEqual({
        fn: r.fn,
        owner: "timbak_auth",
        definer: true,
        searchPath: true,
      });
    }
  });

  it("les fonctions des factures électroniques appartiennent à timbak_einvoice, sans connexion ni exemption, et fixent leur search_path", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'einvoice_private' order by p.proname`);
    expect(rows.map((r) => r.fn)).toEqual(["activations_since", "orgs_to_sync", "resolve_activation", "siren_taken"]);
    for (const r of rows) {
      expect({ fn: r.fn, owner: r.owner, definer: r.definer, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }).toEqual({
        fn: r.fn,
        owner: "timbak_einvoice",
        definer: true,
        searchPath: true,
      });
    }
    const role = await owner.db.execute<{ login: boolean; bypass: boolean; superuser: boolean }>(sql`
      select rolcanlogin as login, rolbypassrls as bypass, rolsuper as superuser from pg_roles where rolname = 'timbak_einvoice'`);
    expect(role[0]).toEqual({ login: false, bypass: false, superuser: false });
    // Ce rôle ne fait que lire, et seulement trois tables.
    const grants = await owner.db.execute<{ t: string; p: string }>(sql`
      select table_name as t, privilege_type as p from information_schema.role_table_grants where grantee = 'timbak_einvoice' order by 1, 2`);
    expect(grants.map((g) => `${g.t}:${g.p}`)).toEqual(["einvoice_activation_links:SELECT", "einvoice_connections:SELECT", "sessions:SELECT"]);
  });

  it("la liste des entreprises à relancer appartient à timbak_jobs, fixe son search_path, et ce rôle ne fait que lire", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'reminders_private' order by p.proname`);
    expect(rows.map((r) => r.fn)).toEqual(["orgs_with_open_invoices"]);
    for (const r of rows) {
      expect({ owner: r.owner, definer: r.definer, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }).toEqual({ owner: "timbak_jobs", definer: true, searchPath: true });
    }
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'reminders_private.orgs_with_open_invoices()', 'EXECUTE') as ok`);
    expect(pub[0]?.ok).toBe(false);
    // Sur les factures, timbak_jobs ne fait que lire (politique en lecture seule).
    const grants = await owner.db.execute<{ p: string }>(sql`
      select privilege_type as p from information_schema.role_table_grants where grantee = 'timbak_jobs' and table_name = 'invoices'`);
    expect(grants.map((g) => g.p)).toEqual(["SELECT"]);
    const pol = await owner.db.execute<{ cmd: string }>(sql`select cmd from pg_policies where tablename = 'invoices' and 'timbak_jobs' = any(roles)`);
    expect(pol.map((x) => x.cmd)).toEqual(["SELECT"]);
  });

  it("la liste des entreprises du passage « terrain » appartient à timbak_jobs, fixe son search_path ; timbak_jobs ne fait que lire (T3.2, ADR-040)", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'fieldjobs_private' order by p.proname`);
    expect(rows.map((r) => r.fn)).toEqual(["orgs_with_vocal_work"]);
    for (const r of rows) {
      expect({ owner: r.owner, definer: r.definer, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }).toEqual({ owner: "timbak_jobs", definer: true, searchPath: true });
    }
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'fieldjobs_private.orgs_with_vocal_work(timestamptz)', 'EXECUTE') as ok`);
    expect(pub[0]?.ok).toBe(false);
    for (const t of ["field_reports", "field_report_transcripts"]) {
      const grants = await owner.db.execute<{ p: string }>(sql`
        select privilege_type as p from information_schema.role_table_grants where grantee = 'timbak_jobs' and table_name = ${t}`);
      expect(grants.map((g) => g.p)).toEqual(["SELECT"]);
      const pol = await owner.db.execute<{ cmd: string; name: string }>(sql`select cmd, policyname as name from pg_policies where tablename = ${t} and 'timbak_jobs' = any(roles)`);
      expect(pol.map((x) => `${x.name}:${x.cmd}`)).toEqual(["jobs_definer:SELECT"]);
    }
  });

  it("le nom, le métier et le territoire pour le salarié : fonction de timbak_field_profile, qui ne lit que ces colonnes (T3.1 ADR-038, T4.3 1c ADR-049)", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'field_private' order by p.proname`);
    expect(rows.map((r) => r.fn)).toEqual(["org_profile"]);
    for (const r of rows) {
      expect({ owner: r.owner, definer: r.definer, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }).toEqual({ owner: "timbak_field_profile", definer: true, searchPath: true });
    }
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'field_private.org_profile()', 'EXECUTE') as ok`);
    expect(pub[0]?.ok).toBe(false);
    const role = await owner.db.execute<{ login: boolean; bypass: boolean; superuser: boolean }>(sql`
      select rolcanlogin as login, rolbypassrls as bypass, rolsuper as superuser from pg_roles where rolname = 'timbak_field_profile'`);
    expect(role[0]).toEqual({ login: false, bypass: false, superuser: false });
    const tables = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.role_table_grants where grantee = 'timbak_field_profile'`);
    expect(tables[0]?.n).toBe(0);
    const cols = await owner.db.execute<{ c: string }>(sql`
      select table_name || '.' || column_name || ':' || privilege_type as c from information_schema.column_privileges where grantee = 'timbak_field_profile' order by 1`);
    expect(cols.map((c) => c.c)).toEqual([
      "organization_tax_settings.confirmed_at:SELECT",
      "organization_tax_settings.organization_id:SELECT",
      "organization_tax_settings.territory:SELECT",
      "organizations.name:SELECT",
      "organizations.trade_pack:SELECT",
    ]);
    const pol = await owner.db.execute<{ t: string; cmd: string; qual: string }>(sql`
      select tablename as t, cmd, qual from pg_policies where 'timbak_field_profile' = any(roles) order by tablename`);
    expect(pol.map((x) => `${x.t}:${x.cmd}`)).toEqual(["organization_tax_settings:SELECT", "organizations:SELECT"]);
    for (const x of pol) expect(x.qual).toContain("'FIELD'");
  });

  it("conservation : la liste des entreprises appartient à timbak_jobs, lit des dates et des identifiants seulement (T4.3 1b, ADR-048)", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'conservation_private' order by p.proname`);
    expect(rows.map((r) => r.fn)).toEqual(["orgs_with_conservation_work"]);
    for (const r of rows) {
      expect({ owner: r.owner, definer: r.definer, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }).toEqual({ owner: "timbak_jobs", definer: true, searchPath: true });
    }
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'conservation_private.orgs_with_conservation_work(timestamptz)', 'EXECUTE') as ok`);
    expect(pub[0]?.ok).toBe(false);
    const cols = await owner.db.execute<{ c: string }>(sql`
      select table_name || '.' || column_name as c from information_schema.column_privileges
      where grantee = 'timbak_jobs' and table_name in ('missions', 'external_documents', 'external_document_versions', 'external_document_files', 'conservation_notices') order by 1`);
    expect(cols.map((c) => c.c)).toEqual([
      "conservation_notices.cancelled_at",
      "conservation_notices.done_at",
      "conservation_notices.organization_id",
      "external_document_files.organization_id",
      "external_document_files.purged_at",
      "external_document_files.version_id",
      "external_document_versions.document_id",
      "external_document_versions.id",
      "external_document_versions.organization_id",
      "external_document_versions.signed_at",
      "external_documents.created_at",
      "external_documents.folder_file_id",
      "external_documents.id",
      "external_documents.organization_id",
      "missions.closed_at",
      "missions.id",
      "missions.organization_id",
      "missions.status",
    ]);
  });

  it("comptes jamais confirmés : fonction de timbak_auth, qui n'efface que codes, personnes et entreprises (ADR-048)", async () => {
    const del = await owner.db.execute<{ t: string }>(sql`
      select table_name as t from information_schema.role_table_grants where grantee = 'timbak_auth' and privilege_type = 'DELETE' order by 1`);
    expect(del.map((d) => d.t)).toEqual(["login_codes", "organizations", "users"]);
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'auth_private.purge_unconfirmed_accounts(timestamptz)', 'EXECUTE') as ok`);
    expect(pub[0]?.ok).toBe(false);
  });

  it("toute fonction SECURITY DEFINER de la base figure sur la liste déclarée (ADR-042)", async () => {
    const rows = await owner.db.execute<{ fn: string }>(sql`
      select n.nspname || '.' || p.proname as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prosecdef order by 1`);
    expect(rows.map((r) => r.fn)).toEqual([
      "actions_private.lost_wakeups",
      "actions_private.mark_uncertain",
      "auth_private.purge_unconfirmed_accounts",
      "auth_private.redeem_pairing_code",
      "auth_private.request_login_code",
      "auth_private.resolve_session",
      "auth_private.signup",
      "auth_private.verify_login_code",
      "calendar_private.orgs_with_sources",
      "calendar_private.resolve_feed",
      "conservation_private.orgs_with_conservation_work",
      "depot_private.depot_resolve",
      "einvoice_private.activations_since",
      "einvoice_private.orgs_to_sync",
      "einvoice_private.resolve_activation",
      "einvoice_private.siren_taken",
      "field_private.org_profile",
      "fieldjobs_private.orgs_with_vocal_work",
      "folderjobs_private.orgs_with_folder_work",
      "public.stock_movements_apply",
      "reminders_private.orgs_with_open_invoices",
      "request_private.inbound_resolve",
      "request_private.link_resolve",
      "request_private.orgs_with_request_reading",
      "request_private.orgs_with_request_work",
    ]);
  });

  it("la page de dépôt : une seule fonction de timbak_depot, en lecture seule, colonnes affichées seulement (T3.3, ADR-042)", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; volatile: string; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.provolatile as volatile, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'depot_private' order by p.proname`);
    expect(rows.map((r) => r.fn)).toEqual(["depot_resolve"]);
    expect({ owner: rows[0]!.owner, definer: rows[0]!.definer, volatile: rows[0]!.volatile, searchPath: rows[0]!.config?.some((c) => c.startsWith("search_path=")) }).toEqual({
      owner: "timbak_depot",
      definer: true,
      volatile: "s",
      searchPath: true,
    });
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'depot_private.depot_resolve(text)', 'EXECUTE') as ok`);
    expect(pub[0]?.ok).toBe(false);
    const role = await owner.db.execute<{ login: boolean; bypass: boolean; superuser: boolean }>(sql`
      select rolcanlogin as login, rolbypassrls as bypass, rolsuper as superuser from pg_roles where rolname = 'timbak_depot'`);
    expect(role[0]).toEqual({ login: false, bypass: false, superuser: false });
    const tables = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.role_table_grants where grantee = 'timbak_depot'`);
    expect(tables[0]?.n).toBe(0);
    const cols = await owner.db.execute<{ c: string }>(sql`
      select table_name || '.' || column_name || ':' || privilege_type as c from information_schema.column_privileges where grantee = 'timbak_depot' order by 1`);
    expect(cols.map((c) => c.c)).toEqual(
      [
        "folder_files.piece_id", "folder_files.purged_at", "folder_files.superseded_at",
        "folder_links.expires_at", "folder_links.folder_id", "folder_links.id", "folder_links.organization_id", "folder_links.revoked_at", "folder_links.token_sha256",
        "folder_pieces.accept", "folder_pieces.folder_id", "folder_pieces.id", "folder_pieces.instructions", "folder_pieces.label", "folder_pieces.position", "folder_pieces.redo_reason", "folder_pieces.status",
        "folders.archived_at", "folders.id", "folders.organization_id", "folders.title",
        "organizations.id", "organizations.legal_name", "organizations.name",
      ].map((c) => `${c}:SELECT`),
    );
    const pol = await owner.db.execute<{ cmd: string }>(sql`select distinct cmd from pg_policies where 'timbak_depot' = any(roles)`);
    expect(pol.map((x) => x.cmd)).toEqual(["SELECT"]);
  });

  it("la liste des entreprises du passage « dossiers » appartient à timbak_jobs ; timbak_jobs ne fait que lire (T3.3, ADR-042)", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'folderjobs_private' order by p.proname`);
    expect(rows.map((r) => r.fn)).toEqual(["orgs_with_folder_work"]);
    expect({ owner: rows[0]!.owner, definer: rows[0]!.definer, searchPath: rows[0]!.config?.some((c) => c.startsWith("search_path=")) }).toEqual({ owner: "timbak_jobs", definer: true, searchPath: true });
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'folderjobs_private.orgs_with_folder_work(timestamptz)', 'EXECUTE') as ok`);
    expect(pub[0]?.ok).toBe(false);
    for (const t of ["folders", "folder_pieces", "folder_files", "folder_links"]) {
      const grants = await owner.db.execute<{ p: string }>(sql`
        select privilege_type as p from information_schema.role_table_grants where grantee = 'timbak_jobs' and table_name = ${t}`);
      expect({ t, g: grants.map((g) => g.p) }).toEqual({ t, g: ["SELECT"] });
      const pol = await owner.db.execute<{ cmd: string; name: string }>(sql`select cmd, policyname as name from pg_policies where tablename = ${t} and 'timbak_jobs' = any(roles)`);
      expect({ t, p: pol.map((x) => `${x.name}:${x.cmd}`) }).toEqual({ t, p: ["jobs_definer:SELECT"] });
    }
  });

  it("planning (T4.1, ADR-044) : flux publié résolu par timbak_agenda (4 colonnes) ; agendas à relire listés par timbak_jobs (2 colonnes)", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; volatile: string; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.provolatile as volatile, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'calendar_private' order by p.proname`);
    expect(rows.map((r) => ({ fn: r.fn, owner: r.owner, definer: r.definer, volatile: r.volatile, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }))).toEqual([
      { fn: "orgs_with_sources", owner: "timbak_jobs", definer: true, volatile: "s", searchPath: true },
      { fn: "resolve_feed", owner: "timbak_agenda", definer: true, volatile: "s", searchPath: true },
    ]);
    for (const f of ["calendar_private.orgs_with_sources()", "calendar_private.resolve_feed(text)"]) {
      const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', ${f}, 'EXECUTE') as ok`);
      expect({ f, ok: pub[0]?.ok }).toEqual({ f, ok: false });
    }
    const role = await owner.db.execute<{ login: boolean; bypass: boolean; superuser: boolean }>(sql`
      select rolcanlogin as login, rolbypassrls as bypass, rolsuper as superuser from pg_roles where rolname = 'timbak_agenda'`);
    expect(role[0]).toEqual({ login: false, bypass: false, superuser: false });
    const tables = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.role_table_grants where grantee = 'timbak_agenda'`);
    expect(tables[0]?.n).toBe(0);
    const cols = await owner.db.execute<{ c: string }>(sql`
      select table_name || '.' || column_name || ':' || privilege_type as c from information_schema.column_privileges where grantee = 'timbak_agenda' order by 1`);
    expect(cols.map((c) => c.c)).toEqual(["agenda_feeds.organization_id:SELECT", "agenda_feeds.revoked_at:SELECT", "agenda_feeds.show_titles:SELECT", "agenda_feeds.token_sha256:SELECT"]);
    const pol = await owner.db.execute<{ cmd: string }>(sql`select distinct cmd from pg_policies where 'timbak_agenda' = any(roles)`);
    expect(pol.map((x) => x.cmd)).toEqual(["SELECT"]);
    // timbak_jobs ne lit jamais l'adresse chiffrée d'un agenda.
    const jobsTable = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.role_table_grants where grantee = 'timbak_jobs' and table_name = 'calendar_sources'`);
    expect(jobsTable[0]?.n).toBe(0);
    const jobsCols = await owner.db.execute<{ c: string }>(sql`
      select column_name || ':' || privilege_type as c from information_schema.column_privileges where grantee = 'timbak_jobs' and table_name = 'calendar_sources' order by 1`);
    expect(jobsCols.map((c) => c.c)).toEqual(["id:SELECT", "organization_id:SELECT"]);
    const jobsPol = await owner.db.execute<{ cmd: string; name: string }>(sql`select cmd, policyname as name from pg_policies where tablename = 'calendar_sources' and 'timbak_jobs' = any(roles)`);
    expect(jobsPol.map((x) => `${x.name}:${x.cmd}`)).toEqual(["jobs_definer:SELECT"]);
  });

  it("demandes (T4.1 étape 2, ADR-045) : entrées publiques résolues par timbak_requests (colonnes minimales) ; demandes à suivre listées par timbak_jobs", async () => {
    const rows = await owner.db.execute<{ fn: string; owner: string; definer: boolean; volatile: string; config: string[] | null }>(sql`
      select p.proname as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.provolatile as volatile, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'request_private' order by p.proname`);
    expect(rows.map((r) => ({ fn: r.fn, owner: r.owner, definer: r.definer, volatile: r.volatile, searchPath: r.config?.some((c) => c.startsWith("search_path=")) }))).toEqual([
      { fn: "inbound_resolve", owner: "timbak_requests", definer: true, volatile: "s", searchPath: true },
      { fn: "link_resolve", owner: "timbak_requests", definer: true, volatile: "s", searchPath: true },
      { fn: "orgs_with_request_reading", owner: "timbak_jobs", definer: true, volatile: "s", searchPath: true },
      { fn: "orgs_with_request_work", owner: "timbak_jobs", definer: true, volatile: "s", searchPath: true },
    ]);
    for (const f of ["request_private.inbound_resolve(text)", "request_private.link_resolve(text)", "request_private.orgs_with_request_reading(timestamptz)", "request_private.orgs_with_request_work()"]) {
      const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', ${f}, 'EXECUTE') as ok`);
      expect({ f, ok: pub[0]?.ok }).toEqual({ f, ok: false });
    }
    const role = await owner.db.execute<{ login: boolean; bypass: boolean; superuser: boolean }>(sql`
      select rolcanlogin as login, rolbypassrls as bypass, rolsuper as superuser from pg_roles where rolname = 'timbak_requests'`);
    expect(role[0]).toEqual({ login: false, bypass: false, superuser: false });
    const tables = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.role_table_grants where grantee = 'timbak_requests'`);
    expect(tables[0]?.n).toBe(0);
    const cols = await owner.db.execute<{ c: string }>(sql`
      select table_name || '.' || column_name || ':' || privilege_type as c from information_schema.column_privileges where grantee = 'timbak_requests' order by 1`);
    expect(cols.map((c) => c.c)).toEqual(
      [
        "inbound_addresses.organization_id", "inbound_addresses.revoked_at", "inbound_addresses.token_sha256",
        "organizations.id", "organizations.legal_name", "organizations.name",
        "request_links.organization_id", "request_links.revoked_at", "request_links.token_sha256",
      ].map((c) => `${c}:SELECT`),
    );
    const pol = await owner.db.execute<{ cmd: string }>(sql`select distinct cmd from pg_policies where 'timbak_requests' = any(roles)`);
    expect(pol.map((x) => x.cmd)).toEqual(["SELECT"]);
    // timbak_jobs ne lit que l'identifiant d'entreprise des demandes, emails reçus et compteurs (ajustement 4 de Nicolas),
    // plus l'état de lecture d'une demande et sa prochaine tentative (rattrapage filtré, T4.2, accord du 16/12).
    const jobsColsOf: Record<string, string[]> = {
      client_requests: ["next_retry_at:SELECT", "organization_id:SELECT", "reading_state:SELECT"],
      inbound_emails: ["organization_id:SELECT"],
      request_daily_counts: ["organization_id:SELECT"],
    };
    for (const t of ["client_requests", "inbound_emails", "request_daily_counts"]) {
      const jobsTable = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.role_table_grants where grantee = 'timbak_jobs' and table_name = ${t}`);
      expect({ t, n: jobsTable[0]?.n }).toEqual({ t, n: 0 });
      const jobsCols = await owner.db.execute<{ c: string }>(sql`
        select column_name || ':' || privilege_type as c from information_schema.column_privileges where grantee = 'timbak_jobs' and table_name = ${t} order by 1`);
      expect({ t, c: jobsCols.map((c) => c.c) }).toEqual({ t, c: jobsColsOf[t] });
      const jobsPol = await owner.db.execute<{ cmd: string; name: string }>(sql`select cmd, policyname as name from pg_policies where tablename = ${t} and 'timbak_jobs' = any(roles)`);
      expect({ t, p: jobsPol.map((x) => `${x.name}:${x.cmd}`) }).toEqual({ t, p: ["jobs_definer:SELECT"] });
    }
  });

  it("le rôle de l'API ne possède aucune table", async () => {
    const rows = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_tables where schemaname = 'public' and tableowner = 'timbak_app'`,
    );
    expect(rows[0]?.n).toBe(0);
  });
});
