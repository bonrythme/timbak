CREATE TABLE "agenda_feeds" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"token_sha256" text NOT NULL,
	"show_titles" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "agenda_feeds_token" CHECK ("agenda_feeds"."token_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "agenda_feeds_key_version" CHECK ("agenda_feeds"."key_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "calendar_busy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"all_day" boolean DEFAULT false NOT NULL,
	CONSTRAINT "calendar_busy_range" CHECK ("calendar_busy"."starts_at" < "calendar_busy"."ends_at")
);
--> statement-breakpoint
CREATE TABLE "calendar_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"url_sealed" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refreshed_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"truncated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "calendar_sources_kind" CHECK ("calendar_sources"."kind" IN ('GOOGLE', 'OUTLOOK')),
	CONSTRAINT "calendar_sources_label" CHECK (char_length("calendar_sources"."label") BETWEEN 1 AND 40 AND "calendar_sources"."label" !~ '[[:cntrl:]]'),
	CONSTRAINT "calendar_sources_url" CHECK (octet_length("calendar_sources"."url_sealed") BETWEEN 29 AND 4096),
	CONSTRAINT "calendar_sources_error" CHECK ("calendar_sources"."last_error" IS NULL OR "calendar_sources"."last_error" IN ('INJOIGNABLE', 'TROP_GROS', 'PAS_UN_AGENDA', 'ADRESSE_REFUSEE', 'TROP_LENT', 'ILLISIBLE', 'CLE'))
);
--> statement-breakpoint
CREATE TABLE "planning_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"buffer_minutes" smallint DEFAULT 30 NOT NULL,
	"notice_days" smallint DEFAULT 1 NOT NULL,
	"parallel_jobs" smallint DEFAULT 1 NOT NULL,
	"default_duration_minutes" smallint DEFAULT 60 NOT NULL,
	"break_start" text,
	"break_end" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "planning_settings_buffer" CHECK ("planning_settings"."buffer_minutes" IN (0, 15, 30, 45, 60, 90, 120)),
	CONSTRAINT "planning_settings_notice" CHECK ("planning_settings"."notice_days" BETWEEN 0 AND 14),
	CONSTRAINT "planning_settings_parallel" CHECK ("planning_settings"."parallel_jobs" BETWEEN 1 AND 5),
	CONSTRAINT "planning_settings_duration" CHECK ("planning_settings"."default_duration_minutes" BETWEEN 15 AND 1440),
	CONSTRAINT "planning_settings_break" CHECK (("planning_settings"."break_start" IS NULL AND "planning_settings"."break_end" IS NULL) OR coalesce("planning_settings"."break_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "planning_settings"."break_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "planning_settings"."break_start" < "planning_settings"."break_end", false))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_sources_org_id_uq" ON "calendar_sources" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "missions" ADD COLUMN "starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "missions" ADD COLUMN "duration_minutes" integer;--> statement-breakpoint
ALTER TABLE "missions" ADD COLUMN "ends_on" date;--> statement-breakpoint
ALTER TABLE "agenda_feeds" ADD CONSTRAINT "agenda_feeds_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_busy" ADD CONSTRAINT "calendar_busy_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_busy" ADD CONSTRAINT "calendar_busy_source_same_org_fk" FOREIGN KEY ("organization_id","source_id") REFERENCES "public"."calendar_sources"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_sources" ADD CONSTRAINT "calendar_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_settings" ADD CONSTRAINT "planning_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agenda_feeds_token_uq" ON "agenda_feeds" USING btree ("token_sha256");--> statement-breakpoint
CREATE INDEX "calendar_busy_org_time_idx" ON "calendar_busy" USING btree ("organization_id","starts_at");--> statement-breakpoint
CREATE INDEX "calendar_busy_source_idx" ON "calendar_busy" USING btree ("source_id");--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_time" CHECK ("missions"."starts_at" IS NULL OR "missions"."scheduled_on" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_duration" CHECK ("missions"."duration_minutes" IS NULL OR ("missions"."starts_at" IS NOT NULL AND "missions"."duration_minutes" BETWEEN 15 AND 1440));--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_ends_on" CHECK ("missions"."ends_on" IS NULL OR ("missions"."scheduled_on" IS NOT NULL AND "missions"."starts_at" IS NULL AND "missions"."ends_on" >= "missions"."scheduled_on" AND "missions"."ends_on" <= "missions"."scheduled_on" + 60));--> statement-breakpoint
-- T4.1 étape 1 (ADR-044) : droits de l'API. Les occupations copiées de l'agenda sont remplacées en entier à chaque
-- lecture ; un agenda retiré est effacé avec sa copie. Règles et flux publié : jamais supprimés.
GRANT SELECT, INSERT ON planning_settings TO timbak_app;--> statement-breakpoint
GRANT UPDATE (buffer_minutes, notice_days, parallel_jobs, default_duration_minutes, break_start, break_end, updated_at) ON planning_settings TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON calendar_sources TO timbak_app;--> statement-breakpoint
GRANT UPDATE (label, refreshed_at, last_ok_at, last_error, truncated) ON calendar_sources TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON calendar_busy TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON agenda_feeds TO timbak_app;--> statement-breakpoint
GRANT UPDATE (key_version, token_sha256, show_titles, revoked_at) ON agenda_feeds TO timbak_app;--> statement-breakpoint
GRANT UPDATE (starts_at, duration_minutes, ends_on) ON missions TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['planning_settings', 'calendar_sources', 'calendar_busy', 'agenda_feeds'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    -- Dirigeant et tâches de fond de l'entreprise seulement : le salarié n'a aucune ligne (CLAUDE.md § 3 règle 2).
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['planning_settings', 'agenda_feeds'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_delete', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_delete');
  END LOOP;
END
$$;--> statement-breakpoint
-- 3 agendas au plus par entreprise, même sous ajouts simultanés (verrou par entreprise le temps de la transaction).
CREATE FUNCTION calendar_sources_cap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('calendar_sources:' || NEW.organization_id::text, 0));
  IF (SELECT count(*) FROM calendar_sources s WHERE s.organization_id = NEW.organization_id) >= 3 THEN
    RAISE EXCEPTION 'calendar_sources : 3 agendas au plus' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER calendar_sources_cap BEFORE INSERT ON calendar_sources FOR EACH ROW EXECUTE FUNCTION calendar_sources_cap();--> statement-breakpoint
ALTER TABLE calendar_sources ENABLE ALWAYS TRIGGER calendar_sources_cap;--> statement-breakpoint
-- Une source ne change ni d'entreprise, ni de genre, ni d'adresse (retirer puis rajouter).
CREATE FUNCTION calendar_sources_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.kind, NEW.url_sealed, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.kind, OLD.url_sealed, OLD.created_at) THEN
    RAISE EXCEPTION 'calendar_sources : adresse et genre ne changent pas';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER calendar_sources_guard BEFORE UPDATE ON calendar_sources FOR EACH ROW EXECUTE FUNCTION calendar_sources_guard();--> statement-breakpoint
ALTER TABLE calendar_sources ENABLE ALWAYS TRIGGER calendar_sources_guard;--> statement-breakpoint
-- Flux publié (ajustement 1 de Nicolas) : une seule fonction, en lecture seule, propriété d'un rôle sans connexion
-- ni exemption de RLS, qui ne lit que 4 colonnes d'agenda_feeds. Elle trouve l'entreprise d'un jeton par son
-- empreinte (index unique), sans parcourir la table ; les missions sont ensuite lues par l'API sous SYSTEM.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_agenda') THEN
    CREATE ROLE timbak_agenda NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
ALTER ROLE timbak_agenda NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_agenda;--> statement-breakpoint
GRANT SELECT (organization_id, token_sha256, show_titles, revoked_at) ON public.agenda_feeds TO timbak_agenda;--> statement-breakpoint
CREATE POLICY agenda_resolve ON public.agenda_feeds FOR SELECT TO timbak_agenda USING (true);--> statement-breakpoint
CREATE SCHEMA calendar_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA calendar_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA calendar_private TO timbak_app;--> statement-breakpoint
CREATE FUNCTION calendar_private.resolve_feed(p_token_sha256 text)
RETURNS TABLE(organization_id uuid, show_titles boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.organization_id, f.show_titles FROM public.agenda_feeds f
  WHERE f.token_sha256 = p_token_sha256 AND f.revoked_at IS NULL
$$;--> statement-breakpoint
ALTER FUNCTION calendar_private.resolve_feed(text) OWNER TO timbak_agenda;--> statement-breakpoint
REVOKE ALL ON FUNCTION calendar_private.resolve_feed(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION calendar_private.resolve_feed(text) TO timbak_app;--> statement-breakpoint
-- Entreprises ayant au moins un agenda à relire (tâche de fond, accord de Nicolas du 15/12, même modèle que
-- `folderjobs_private`) : identifiants seulement ; timbak_jobs ne lit que 2 colonnes, jamais l'adresse chiffrée.
GRANT SELECT (id, organization_id) ON public.calendar_sources TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.calendar_sources FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE FUNCTION calendar_private.orgs_with_sources()
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé à la tâche de fond des agendas.';
  END IF;
  RETURN QUERY SELECT DISTINCT s.organization_id FROM public.calendar_sources s;
END
$$;--> statement-breakpoint
ALTER FUNCTION calendar_private.orgs_with_sources() OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON FUNCTION calendar_private.orgs_with_sources() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION calendar_private.orgs_with_sources() TO timbak_app;
