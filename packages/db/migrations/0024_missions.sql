CREATE TYPE "public"."field_report_kind" AS ENUM('PHOTO', 'VOCAL');--> statement-breakpoint
CREATE TYPE "public"."mission_status" AS ENUM('A_FAIRE', 'COMMENCEE', 'TERMINEE', 'ANNULEE');--> statement-breakpoint
CREATE TABLE "field_report_contents" (
	"report_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"content" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "field_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"mission_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"kind" "field_report_kind" NOT NULL,
	"mime" text NOT NULL,
	"byte_size" integer NOT NULL,
	"duration_ms" integer,
	"sha256" "bytea" NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purged_at" timestamp with time zone,
	CONSTRAINT "field_reports_sha256" CHECK (octet_length("field_reports"."sha256") = 32),
	CONSTRAINT "field_reports_media" CHECK (coalesce(("field_reports"."kind" = 'PHOTO' AND "field_reports"."mime" = 'image/jpeg' AND "field_reports"."duration_ms" IS NULL AND "field_reports"."byte_size" BETWEEN 1 AND 1572864)
       OR ("field_reports"."kind" = 'VOCAL' AND "field_reports"."mime" IN ('audio/webm', 'audio/mp4', 'audio/ogg') AND "field_reports"."duration_ms" BETWEEN 1 AND 120000 AND "field_reports"."byte_size" BETWEEN 1 AND 3145728), false))
);
--> statement-breakpoint
CREATE TABLE "mission_assignees" (
	"organization_id" uuid NOT NULL,
	"mission_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"assigned_by" uuid NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mission_assignees_pk" PRIMARY KEY("mission_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "missions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"client_id" uuid,
	"quote_id" uuid,
	"place" text,
	"contact_name" text,
	"contact_phone" text,
	"scheduled_on" date,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"instructions" text,
	"status" "mission_status" DEFAULT 'A_FAIRE' NOT NULL,
	"started_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "missions_title" CHECK (char_length("missions"."title") BETWEEN 1 AND 120 AND "missions"."title" !~ '[[:cntrl:]]'),
	CONSTRAINT "missions_place" CHECK ("missions"."place" IS NULL OR (char_length("missions"."place") BETWEEN 1 AND 300 AND "missions"."place" !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]')),
	CONSTRAINT "missions_contact" CHECK (("missions"."contact_name" IS NULL OR (char_length("missions"."contact_name") BETWEEN 1 AND 80 AND "missions"."contact_name" !~ '[[:cntrl:]]')) AND ("missions"."contact_phone" IS NULL OR (char_length("missions"."contact_phone") BETWEEN 1 AND 20 AND "missions"."contact_phone" !~ '[[:cntrl:]]'))),
	CONSTRAINT "missions_instructions" CHECK ("missions"."instructions" IS NULL OR (char_length("missions"."instructions") BETWEEN 1 AND 1000 AND "missions"."instructions" !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]')),
	CONSTRAINT "missions_closed" CHECK (("missions"."closed_at" IS NOT NULL) = ("missions"."status" IN ('TERMINEE', 'ANNULEE'))),
	CONSTRAINT "missions_started" CHECK ("missions"."status" NOT IN ('COMMENCEE', 'TERMINEE') OR "missions"."started_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "field_reports_org_id_uq" ON "field_reports" USING btree ("organization_id","id");--> statement-breakpoint
CREATE INDEX "field_reports_mission_idx" ON "field_reports" USING btree ("organization_id","mission_id","captured_at");--> statement-breakpoint
CREATE INDEX "mission_assignees_user_idx" ON "mission_assignees" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "missions_org_id_uq" ON "missions" USING btree ("organization_id","id");--> statement-breakpoint
CREATE INDEX "missions_org_status_idx" ON "missions" USING btree ("organization_id","status");--> statement-breakpoint
ALTER TABLE "field_report_contents" ADD CONSTRAINT "field_report_contents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_report_contents" ADD CONSTRAINT "field_report_contents_report_same_org_fk" FOREIGN KEY ("organization_id","report_id") REFERENCES "public"."field_reports"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_reports" ADD CONSTRAINT "field_reports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_reports" ADD CONSTRAINT "field_reports_mission_same_org_fk" FOREIGN KEY ("organization_id","mission_id") REFERENCES "public"."missions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_reports" ADD CONSTRAINT "field_reports_author_same_org_fk" FOREIGN KEY ("organization_id","author_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_assignees" ADD CONSTRAINT "mission_assignees_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_assignees" ADD CONSTRAINT "mission_assignees_mission_same_org_fk" FOREIGN KEY ("organization_id","mission_id") REFERENCES "public"."missions"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_assignees" ADD CONSTRAINT "mission_assignees_user_same_org_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_assignees" ADD CONSTRAINT "mission_assignees_by_same_org_fk" FOREIGN KEY ("organization_id","assigned_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_client_same_org_fk" FOREIGN KEY ("organization_id","client_id") REFERENCES "public"."clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- T3.1 (ADR-038) : étapes d'une mission, 0 à 12 textes de 1 à 120 caractères, sans caractère de contrôle.
CREATE FUNCTION mission_steps_ok(s jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(s) = 'array' AND jsonb_array_length(s) <= 12
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s) e
                     WHERE jsonb_typeof(e) <> 'string' OR char_length(e #>> '{}') NOT BETWEEN 1 AND 120 OR (e #>> '{}') ~ '[[:cntrl:]]')
$$;--> statement-breakpoint
ALTER TABLE missions ADD CONSTRAINT missions_steps CHECK (mission_steps_ok(steps));--> statement-breakpoint
-- Droits de l'API. Missions : pas de suppression ; assignations : retirer = supprimer la ligne ;
-- remontées : ajout seulement, `purged_at` posé par la purge ; octets : ajout, lecture, effacement par la purge.
GRANT SELECT, INSERT ON missions TO timbak_app;--> statement-breakpoint
GRANT UPDATE (title, client_id, quote_id, place, contact_name, contact_phone, scheduled_on, steps, instructions, status, started_at, closed_at, updated_at) ON missions TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON mission_assignees TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON field_reports TO timbak_app;--> statement-breakpoint
GRANT UPDATE (purged_at) ON field_reports TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON field_report_contents TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['missions', 'mission_assignees', 'field_reports', 'field_report_contents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['missions', 'mission_assignees'] LOOP
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['field_reports', 'field_report_contents'] LOOP
    EXECUTE format($p$CREATE POLICY org_admin_or_system_read ON %I FOR SELECT TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
    EXECUTE format($p$CREATE POLICY org_admin_or_system_add ON %I FOR INSERT TO timbak_app
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
END
$$;--> statement-breakpoint
-- Salarié : lit les missions où il est assigné, et ses propres assignations ; rien d'autre.
CREATE POLICY field_assigned_read ON missions FOR SELECT TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
         AND status IN ('A_FAIRE', 'COMMENCEE')
         AND EXISTS (SELECT 1 FROM mission_assignees a WHERE a.mission_id = missions.id
                     AND a.user_id = nullif(current_setting('app.user_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY field_self_read ON mission_assignees FOR SELECT TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
         AND user_id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
-- Salarié : envoie en son nom sur une mission où il est assigné, relit ses envois, ne relit aucun octet.
CREATE POLICY field_own_read ON field_reports FOR SELECT TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
         AND author_id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY field_own_add ON field_reports FOR INSERT TO timbak_app
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
              AND author_id = nullif(current_setting('app.user_id', true), '')::uuid
              AND EXISTS (SELECT 1 FROM mission_assignees a WHERE a.mission_id = field_reports.mission_id AND a.user_id = field_reports.author_id));--> statement-breakpoint
CREATE POLICY field_own_add ON field_report_contents FOR INSERT TO timbak_app
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
              AND EXISTS (SELECT 1 FROM field_reports r WHERE r.id = field_report_contents.report_id
                          AND r.author_id = nullif(current_setting('app.user_id', true), '')::uuid));--> statement-breakpoint
-- Octets : taille plafonnée (3 Mo, plafond du vocal), égale à celle déclarée ; jamais d'octets pour un envoi purgé
-- (ADR-013 : l'effacement ne se défait pas, quel que soit le rôle).
ALTER TABLE field_report_contents ADD CONSTRAINT field_report_contents_max_size CHECK (octet_length(content) <= 3145728);--> statement-breakpoint
CREATE FUNCTION field_report_content_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  SELECT f.purged_at, f.byte_size INTO r FROM field_reports f WHERE f.id = NEW.report_id AND f.organization_id = NEW.organization_id;
  IF NOT FOUND OR r.purged_at IS NOT NULL OR octet_length(NEW.content) <> r.byte_size THEN
    RAISE EXCEPTION 'field_report_contents : envoi introuvable, purgé ou taille différente';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER field_report_contents_guard BEFORE INSERT OR UPDATE ON field_report_contents FOR EACH ROW EXECUTE FUNCTION field_report_content_guard();--> statement-breakpoint
ALTER TABLE field_report_contents ENABLE ALWAYS TRIGGER field_report_contents_guard;--> statement-breakpoint
-- Purge (ADR-013) : tâche de fond seulement.
CREATE POLICY system_purge ON field_reports FOR UPDATE TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM')
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM');--> statement-breakpoint
CREATE POLICY system_purge ON field_report_contents FOR DELETE TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM');--> statement-breakpoint
-- On n'assigne qu'un salarié actif de la même entreprise (la clé composée garde déjà l'entreprise).
CREATE FUNCTION mission_assignee_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.organization_id = NEW.organization_id AND u.role = 'FIELD' AND u.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'mission_assignees : seul un salarié actif de l''entreprise peut être assigné';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER mission_assignees_check BEFORE INSERT OR UPDATE ON mission_assignees FOR EACH ROW EXECUTE FUNCTION mission_assignee_check();--> statement-breakpoint
ALTER TABLE mission_assignees ENABLE ALWAYS TRIGGER mission_assignees_check;--> statement-breakpoint
-- Remontée : mission ouverte pour tous ; assignation exigée du salarié seulement (ajustement 4 de Nicolas).
-- Ajout seulement : rien ne se modifie sauf `purged_at`, posé une seule fois ; rien ne se supprime.
CREATE FUNCTION field_report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st mission_status;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT m.status INTO st FROM missions m WHERE m.id = NEW.mission_id AND m.organization_id = NEW.organization_id;
    IF st IS NULL OR st NOT IN ('A_FAIRE', 'COMMENCEE') THEN
      RAISE EXCEPTION 'field_reports : mission fermée ou introuvable';
    END IF;
    IF coalesce(current_setting('app.role', true), '') = 'FIELD'
       AND NOT EXISTS (SELECT 1 FROM mission_assignees a WHERE a.mission_id = NEW.mission_id AND a.user_id = NEW.author_id) THEN
      RAISE EXCEPTION 'field_reports : salarié non assigné';
    END IF;
    IF NEW.purged_at IS NOT NULL THEN
      RAISE EXCEPTION 'field_reports : purged_at vide à la création';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.purged_at IS NOT NULL OR NEW.purged_at IS NULL
       OR (to_jsonb(NEW) - 'purged_at') IS DISTINCT FROM (to_jsonb(OLD) - 'purged_at') THEN
      RAISE EXCEPTION 'field_reports : seule la purge pose purged_at, une seule fois';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'field_reports : une remontée ne se supprime pas';
END
$$;--> statement-breakpoint
CREATE TRIGGER field_reports_guard BEFORE INSERT OR UPDATE OR DELETE ON field_reports FOR EACH ROW EXECUTE FUNCTION field_report_guard();--> statement-breakpoint
ALTER TABLE field_reports ENABLE ALWAYS TRIGGER field_reports_guard;--> statement-breakpoint
-- Durcissement des 7 anciennes tables (choix de Nicolas du 15/12, § 5.1 bis) : leur politique `org_isolation`
-- ne regardait pas le rôle. Dirigeant et tâches de fond gardent exactement leurs droits ; le salarié lit sa
-- fiche et ses sessions, peut seulement révoquer les siennes, et rien d'autre. Sans rôle déclaré : rien.
DROP POLICY org_isolation ON organizations;--> statement-breakpoint
CREATE POLICY org_admin_or_system ON organizations FOR ALL TO timbak_app
  USING (id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'sessions', 'login_codes', 'pairing_codes', 'organization_tax_settings', 'company_memory'] LOOP
    EXECUTE format('DROP POLICY org_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
END
$$;--> statement-breakpoint
CREATE POLICY field_self_read ON users FOR SELECT TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
         AND id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY field_self_read ON sessions FOR SELECT TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
         AND user_id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY field_self_revoke ON sessions FOR UPDATE TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
         AND user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD'
              AND user_id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE FUNCTION sessions_field_revoke_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') = 'FIELD'
     AND (OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
          OR (to_jsonb(NEW) - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at')) THEN
    RAISE EXCEPTION 'sessions : le salarié peut seulement se déconnecter';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER sessions_field_revoke_only BEFORE UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION sessions_field_revoke_only();--> statement-breakpoint
ALTER TABLE sessions ENABLE ALWAYS TRIGGER sessions_field_revoke_only;--> statement-breakpoint
-- Nom et métier de l'entreprise pour le salarié : fonction propriété d'un rôle sans connexion, non exempté de RLS,
-- qui n'a le droit de lire que ces 2 colonnes, et seulement la ligne de l'entreprise déclarée par une session salarié.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_field_profile') THEN
    CREATE ROLE timbak_field_profile NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
ALTER ROLE timbak_field_profile NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_field_profile;--> statement-breakpoint
GRANT SELECT (name, trade_pack) ON public.organizations TO timbak_field_profile;--> statement-breakpoint
CREATE POLICY field_profile_read ON public.organizations FOR SELECT TO timbak_field_profile
  USING (id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD');--> statement-breakpoint
CREATE SCHEMA field_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA field_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA field_private TO timbak_app;--> statement-breakpoint
CREATE FUNCTION field_private.org_profile() RETURNS TABLE(name text, trade_pack public.trade_pack)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.name, o.trade_pack FROM public.organizations o
$$;--> statement-breakpoint
ALTER FUNCTION field_private.org_profile() OWNER TO timbak_field_profile;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION field_private.org_profile() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION field_private.org_profile() TO timbak_app;
