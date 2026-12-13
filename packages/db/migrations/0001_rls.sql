-- T0.2 : cloisonnement entre entreprises (CLAUDE.md §3 règle 1, ADR-009, ADR-019).
-- L'API se connecte avec le rôle `timbak_app` : ni administrateur, ni exempté de RLS, ni propriétaire des tables.
-- Une ligne n'est visible et modifiable que si son entreprise est celle déclarée pour la transaction
-- (`set_config('app.org_id', ..., true)` posé par `withOrgContext`). Sans déclaration : rien n'est visible.
-- Les migrations s'exécutent avec un utilisateur administrateur PostgreSQL (docs/ops-roles-postgres.md).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_app') THEN
    CREATE ROLE timbak_app NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
ALTER ROLE timbak_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON organizations, users, sessions, login_codes, pairing_codes TO timbak_app;
--> statement-breakpoint
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON organizations FOR ALL TO timbak_app
  USING (id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON users FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON sessions FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE login_codes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE login_codes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON login_codes FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE pairing_codes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pairing_codes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON pairing_codes FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
