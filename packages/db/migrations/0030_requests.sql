ALTER TYPE "public"."pending_action_kind" ADD VALUE 'REQUEST_REPLY';--> statement-breakpoint
CREATE TABLE "client_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"source" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"contact_name" text,
	"contact_email" text,
	"contact_phone" text,
	"contact_address" text,
	"contact_confirmed" boolean DEFAULT false NOT NULL,
	"wanted" text DEFAULT '' NOT NULL,
	"form" jsonb,
	"wished_kind" text DEFAULT 'ASAP' NOT NULL,
	"wished_date" date,
	"wished_from" date NOT NULL,
	"wished_to" date NOT NULL,
	"status" text DEFAULT 'NOUVELLE' NOT NULL,
	"reading_state" text NOT NULL,
	"read_claimed_at" timestamp with time zone,
	"next_retry_at" timestamp with time zone,
	"read_attempts" smallint DEFAULT 0 NOT NULL,
	"reading" jsonb,
	"light" text,
	"light_detail" jsonb,
	"quote_id" uuid,
	"client_id" uuid,
	"attachments_count" smallint DEFAULT 0 NOT NULL,
	"spam_score" real,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_requests_source" CHECK ("client_requests"."source" IN ('LIEN', 'EMAIL', 'COLLE')),
	CONSTRAINT "client_requests_status" CHECK ("client_requests"."status" IN ('NOUVELLE', 'A_TRAITER', 'TRAITEE', 'IGNOREE')),
	CONSTRAINT "client_requests_reading_state" CHECK ("client_requests"."reading_state" IN ('A_LIRE', 'EN_COURS', 'LUE', 'A_LIRE_VOUS_MEME', 'INDESIRABLE')),
	CONSTRAINT "client_requests_light" CHECK ("client_requests"."light" IS NULL OR "client_requests"."light" IN ('VERT', 'ORANGE', 'ROUGE')),
	CONSTRAINT "client_requests_wished" CHECK ("client_requests"."wished_kind" IN ('ASAP', 'SEMAINE', 'MOIS', 'DATE') AND ("client_requests"."wished_kind" = 'DATE') = ("client_requests"."wished_date" IS NOT NULL) AND "client_requests"."wished_from" <= "client_requests"."wished_to"),
	CONSTRAINT "client_requests_contact" CHECK (coalesce(char_length("client_requests"."contact_name"), 0) <= 120 AND coalesce(char_length("client_requests"."contact_email"), 0) <= 254 AND coalesce(char_length("client_requests"."contact_phone"), 0) <= 30 AND coalesce(char_length("client_requests"."contact_address"), 0) <= 300),
	CONSTRAINT "client_requests_wanted" CHECK (char_length("client_requests"."wanted") <= 20000),
	CONSTRAINT "client_requests_sizes" CHECK (("client_requests"."form" IS NULL OR octet_length("client_requests"."form"::text) <= 16384) AND ("client_requests"."reading" IS NULL OR octet_length("client_requests"."reading"::text) <= 32768) AND ("client_requests"."light_detail" IS NULL OR octet_length("client_requests"."light_detail"::text) <= 32768)),
	CONSTRAINT "client_requests_counts" CHECK ("client_requests"."read_attempts" BETWEEN 0 AND 10 AND "client_requests"."attachments_count" BETWEEN 0 AND 1000),
	CONSTRAINT "client_requests_claim" CHECK (("client_requests"."reading_state" = 'EN_COURS') = ("client_requests"."read_claimed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "inbound_addresses" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"token_sha256" text NOT NULL,
	"sealed" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "inbound_addresses_token" CHECK ("inbound_addresses"."token_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "inbound_addresses_sealed" CHECK (octet_length("inbound_addresses"."sealed") BETWEEN 29 AND 512)
);
--> statement-breakpoint
CREATE TABLE "inbound_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"raw" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" uuid,
	CONSTRAINT "inbound_emails_message" CHECK (char_length("inbound_emails"."message_id") BETWEEN 1 AND 998),
	CONSTRAINT "inbound_emails_raw" CHECK ("inbound_emails"."raw" IS NULL OR octet_length("inbound_emails"."raw"::text) <= 262144)
);
--> statement-breakpoint
CREATE TABLE "inbound_senders" (
	"organization_id" uuid NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_senders_pk" PRIMARY KEY("organization_id","email"),
	CONSTRAINT "inbound_senders_email" CHECK (char_length("inbound_senders"."email") BETWEEN 3 AND 254 AND "inbound_senders"."email" = lower(btrim("inbound_senders"."email")) AND "inbound_senders"."email" LIKE '%_@_%')
);
--> statement-breakpoint
CREATE TABLE "request_daily_counts" (
	"organization_id" uuid NOT NULL,
	"day" date NOT NULL,
	"link_count" smallint DEFAULT 0 NOT NULL,
	"email_count" smallint DEFAULT 0 NOT NULL,
	"reading_count" smallint DEFAULT 0 NOT NULL,
	CONSTRAINT "request_daily_counts_pk" PRIMARY KEY("organization_id","day"),
	CONSTRAINT "request_daily_counts_range" CHECK ("request_daily_counts"."link_count" BETWEEN 0 AND 1000 AND "request_daily_counts"."email_count" BETWEEN 0 AND 1000 AND "request_daily_counts"."reading_count" BETWEEN 0 AND 1000)
);
--> statement-breakpoint
CREATE TABLE "request_links" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"token_sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "request_links_token" CHECK ("request_links"."token_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "request_links_key_version" CHECK ("request_links"."key_version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "on_request_link" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "restock_days" integer;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "duration_minutes" integer;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE SET NULL ("quote_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_client_same_org_fk" FOREIGN KEY ("organization_id","client_id") REFERENCES "public"."clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_addresses" ADD CONSTRAINT "inbound_addresses_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_senders" ADD CONSTRAINT "inbound_senders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_daily_counts" ADD CONSTRAINT "request_daily_counts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_links" ADD CONSTRAINT "request_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_requests_org_id_uq" ON "client_requests" USING btree ("organization_id","id");--> statement-breakpoint
CREATE INDEX "client_requests_org_received_idx" ON "client_requests" USING btree ("organization_id","received_at");--> statement-breakpoint
CREATE INDEX "client_requests_reading_idx" ON "client_requests" USING btree ("reading_state") WHERE "client_requests"."reading_state" IN ('A_LIRE', 'EN_COURS');--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_addresses_token_uq" ON "inbound_addresses" USING btree ("token_sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_emails_message_uq" ON "inbound_emails" USING btree ("organization_id","message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "request_links_token_uq" ON "request_links" USING btree ("token_sha256");--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_restock" CHECK ("catalog_items"."restock_days" IS NULL OR "catalog_items"."restock_days" BETWEEN 0 AND 120);--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_duration" CHECK ("catalog_items"."duration_minutes" IS NULL OR "catalog_items"."duration_minutes" BETWEEN 15 AND 1440);--> statement-breakpoint
-- T4.1 étape 2 (ADR-045) : une demande garde le lien vers son email reçu ; un email effacé ne bloque rien, une demande
-- effacée (indésirable, sans suite) laisse l'email sans demande (ajustement 5 de Nicolas).
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_request_same_org_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "public"."client_requests"("organization_id","id") ON DELETE SET NULL ("request_id");--> statement-breakpoint
CREATE INDEX "inbound_emails_pending_idx" ON "inbound_emails" USING btree ("organization_id","received_at") WHERE "request_id" IS NULL;--> statement-breakpoint
-- Droits de l'API. Effacements (demandes sans suite, emails reçus, compteurs) : sous SYSTEM seulement (déclencheur).
GRANT UPDATE (on_request_link, restock_days, duration_minutes) ON catalog_items TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON request_links TO timbak_app;--> statement-breakpoint
GRANT UPDATE (key_version, token_sha256, revoked_at) ON request_links TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON client_requests TO timbak_app;--> statement-breakpoint
GRANT UPDATE (contact_name, contact_email, contact_phone, contact_address, contact_confirmed, status, reading_state, read_claimed_at, next_retry_at, read_attempts, reading, wished_kind, wished_date, wished_from, wished_to, light, light_detail, quote_id, client_id, updated_at) ON client_requests TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON request_daily_counts TO timbak_app;--> statement-breakpoint
GRANT UPDATE (link_count, email_count, reading_count) ON request_daily_counts TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON inbound_addresses TO timbak_app;--> statement-breakpoint
GRANT UPDATE (token_sha256, sealed, created_at, revoked_at) ON inbound_addresses TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON inbound_senders TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON inbound_emails TO timbak_app;--> statement-breakpoint
GRANT UPDATE (raw, request_id) ON inbound_emails TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['request_links', 'client_requests', 'request_daily_counts', 'inbound_addresses', 'inbound_senders', 'inbound_emails'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    -- Dirigeant et tâches de fond de l'entreprise seulement : le salarié n'a aucune ligne (CLAUDE.md § 3 règle 2).
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['request_links', 'inbound_addresses'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_delete', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_delete');
  END LOOP;
END
$$;--> statement-breakpoint
-- Effacer une demande, un email reçu ou un compteur : réservé aux tâches de fond (durées de conservation d'ADR-045).
CREATE FUNCTION requests_system_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION '% : effacement réservé aux tâches de fond', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END
$$;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_requests', 'inbound_emails', 'request_daily_counts'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION requests_system_delete()', t || '_system_delete', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_system_delete');
  END LOOP;
END
$$;--> statement-breakpoint
-- 3 adresses autorisées au plus par entreprise, même sous ajouts simultanés.
CREATE FUNCTION inbound_senders_cap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('inbound_senders:' || NEW.organization_id::text, 0));
  IF (SELECT count(*) FROM inbound_senders s WHERE s.organization_id = NEW.organization_id) >= 3 THEN
    RAISE EXCEPTION 'inbound_senders : 3 adresses au plus' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER inbound_senders_cap BEFORE INSERT ON inbound_senders FOR EACH ROW EXECUTE FUNCTION inbound_senders_cap();--> statement-breakpoint
ALTER TABLE inbound_senders ENABLE ALWAYS TRIGGER inbound_senders_cap;--> statement-breakpoint
-- Résolution des entrées publiques (accord de Nicolas du 16/12) : un rôle sans connexion ni exemption de RLS, qui
-- ne lit que les colonnes nécessaires ; une recherche par empreinte (index unique), sans parcourir les tables.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_requests') THEN
    CREATE ROLE timbak_requests NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
ALTER ROLE timbak_requests NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_requests;--> statement-breakpoint
GRANT SELECT (id, name, legal_name) ON public.organizations TO timbak_requests;--> statement-breakpoint
GRANT SELECT (organization_id, token_sha256, revoked_at) ON public.request_links TO timbak_requests;--> statement-breakpoint
GRANT SELECT (organization_id, token_sha256, revoked_at) ON public.inbound_addresses TO timbak_requests;--> statement-breakpoint
CREATE POLICY requests_resolve ON public.organizations FOR SELECT TO timbak_requests USING (true);--> statement-breakpoint
CREATE POLICY requests_resolve ON public.request_links FOR SELECT TO timbak_requests USING (true);--> statement-breakpoint
CREATE POLICY requests_resolve ON public.inbound_addresses FOR SELECT TO timbak_requests USING (true);--> statement-breakpoint
CREATE SCHEMA request_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA request_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA request_private TO timbak_app;--> statement-breakpoint
CREATE FUNCTION request_private.link_resolve(p_token_sha256 text)
RETURNS TABLE(organization_id uuid, company_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.organization_id, coalesce(nullif(o.legal_name, ''), o.name)
  FROM public.request_links l JOIN public.organizations o ON o.id = l.organization_id
  WHERE l.token_sha256 = p_token_sha256 AND l.revoked_at IS NULL
$$;--> statement-breakpoint
ALTER FUNCTION request_private.link_resolve(text) OWNER TO timbak_requests;--> statement-breakpoint
REVOKE ALL ON FUNCTION request_private.link_resolve(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION request_private.link_resolve(text) TO timbak_app;--> statement-breakpoint
CREATE FUNCTION request_private.inbound_resolve(p_token_sha256 text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.organization_id FROM public.inbound_addresses a WHERE a.token_sha256 = p_token_sha256 AND a.revoked_at IS NULL
$$;--> statement-breakpoint
ALTER FUNCTION request_private.inbound_resolve(text) OWNER TO timbak_requests;--> statement-breakpoint
REVOKE ALL ON FUNCTION request_private.inbound_resolve(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION request_private.inbound_resolve(text) TO timbak_app;--> statement-breakpoint
-- Entreprises ayant des demandes, des emails reçus ou des compteurs (rattrapage des lectures et effacements ;
-- ajustement 4 de Nicolas) : identifiants seulement, refus hors SYSTEM.
GRANT SELECT (organization_id) ON public.client_requests, public.inbound_emails, public.request_daily_counts TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.client_requests FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE POLICY jobs_definer ON public.inbound_emails FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE POLICY jobs_definer ON public.request_daily_counts FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE FUNCTION request_private.orgs_with_request_work()
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé aux tâches de fond des demandes.';
  END IF;
  RETURN QUERY
    SELECT r.organization_id FROM public.client_requests r
    UNION SELECT e.organization_id FROM public.inbound_emails e
    UNION SELECT c.organization_id FROM public.request_daily_counts c;
END
$$;--> statement-breakpoint
ALTER FUNCTION request_private.orgs_with_request_work() OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON FUNCTION request_private.orgs_with_request_work() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION request_private.orgs_with_request_work() TO timbak_app;
