CREATE TYPE "public"."einvoice_connection_state" AS ENUM('EN_VERIFICATION', 'NON_INSCRIT', 'ACTIF', 'A_RECONNECTER', 'DEBRANCHE');--> statement-breakpoint
CREATE TYPE "public"."einvoice_env" AS ENUM('SANDBOX', 'PRODUCTION');--> statement-breakpoint
CREATE TYPE "public"."einvoice_request_state" AS ENUM('EN_ATTENTE', 'ANNULEE', 'ENVOYEE', 'REFUSEE_PAR_PLATEFORME', 'INCERTAINE');--> statement-breakpoint
CREATE TYPE "public"."einvoice_status_kind" AS ENUM('VALIDEE', 'PAYEE', 'REFUSEE');--> statement-breakpoint
CREATE TYPE "public"."received_file_kind" AS ENUM('ORIGINAL', 'LISIBLE');--> statement-breakpoint
CREATE TYPE "public"."received_invoice_state" AS ENUM('A_REGARDER', 'VALIDEE', 'PAYEE', 'REFUSEE', 'ANCIENNE');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_ACTIVATION_STARTED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_ACTIVATION_REFUSED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_CONNECTED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_DISCONNECTED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'RECEIVED_INVOICE_APPROVED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'RECEIVED_INVOICE_REFUSED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'RECEIVED_INVOICE_PAID';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_STATUS_UNBLOCKED';--> statement-breakpoint
CREATE TABLE "einvoice_activation_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"siren" text NOT NULL,
	"state_hash" text NOT NULL,
	"verifier_ciphertext" "bytea" NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "einvoice_activation_links_siren" CHECK ("einvoice_activation_links"."siren" ~ '^[0-9]{9}$'),
	CONSTRAINT "einvoice_activation_links_hash" CHECK ("einvoice_activation_links"."state_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "einvoice_activation_links_expiry" CHECK ("einvoice_activation_links"."expires_at" > "einvoice_activation_links"."created_at" AND "einvoice_activation_links"."expires_at" <= "einvoice_activation_links"."created_at" + interval '10 minutes'),
	CONSTRAINT "einvoice_activation_links_verifier" CHECK (octet_length("einvoice_activation_links"."verifier_ciphertext") BETWEEN 29 AND 1024)
);
--> statement-breakpoint
CREATE TABLE "einvoice_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"siren" text NOT NULL,
	"env" "einvoice_env" NOT NULL,
	"platform_company_id" bigint,
	"token_ciphertext" "bytea",
	"state" "einvoice_connection_state" NOT NULL,
	"invoice_cursor" bigint,
	"event_cursor" bigint,
	"activated_at" timestamp with time zone NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_sync_requested_at" timestamp with time zone,
	"connected_by" uuid NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"disconnected_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "einvoice_connections_siren" CHECK ("einvoice_connections"."siren" ~ '^[0-9]{9}$'),
	CONSTRAINT "einvoice_connections_cursors" CHECK (("einvoice_connections"."invoice_cursor" IS NULL OR "einvoice_connections"."invoice_cursor" >= 1) AND ("einvoice_connections"."event_cursor" IS NULL OR "einvoice_connections"."event_cursor" >= 1)),
	CONSTRAINT "einvoice_connections_token" CHECK (("einvoice_connections"."state" = 'DEBRANCHE') = ("einvoice_connections"."token_ciphertext" IS NULL) AND ("einvoice_connections"."state" = 'DEBRANCHE') = ("einvoice_connections"."disconnected_at" IS NOT NULL)),
	CONSTRAINT "einvoice_connections_token_size" CHECK ("einvoice_connections"."token_ciphertext" IS NULL OR octet_length("einvoice_connections"."token_ciphertext") BETWEEN 29 AND 16384)
);
--> statement-breakpoint
CREATE TABLE "einvoice_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"platform_event_id" bigint NOT NULL,
	"status_code" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "einvoice_events_code" CHECK ("einvoice_events"."status_code" ~ '^[a-z]{2,4}:[a-z0-9_]{1,40}$')
);
--> statement-breakpoint
CREATE TABLE "einvoice_status_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"kind" "einvoice_status_kind" NOT NULL,
	"reason_code" text,
	"note" text,
	"paid_on" date,
	"state" "einvoice_request_state" NOT NULL,
	"platform_event_id" bigint,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"execute_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "einvoice_status_requests_kind" CHECK (CASE "einvoice_status_requests"."kind"::text
            WHEN 'REFUSEE' THEN "einvoice_status_requests"."reason_code" IS NOT NULL AND "einvoice_status_requests"."reason_code" ~ '^[A-Z_]{3,40}$' AND "einvoice_status_requests"."paid_on" IS NULL
            WHEN 'PAYEE' THEN "einvoice_status_requests"."paid_on" IS NOT NULL AND "einvoice_status_requests"."reason_code" IS NULL
            ELSE "einvoice_status_requests"."reason_code" IS NULL AND "einvoice_status_requests"."paid_on" IS NULL
          END),
	CONSTRAINT "einvoice_status_requests_note" CHECK (("einvoice_status_requests"."note" IS NULL OR (char_length("einvoice_status_requests"."note") BETWEEN 1 AND 200 AND "einvoice_status_requests"."note" !~ '[[:cntrl:]]')) AND ("einvoice_status_requests"."note" IS NULL OR "einvoice_status_requests"."kind"::text = 'REFUSEE')),
	CONSTRAINT "einvoice_status_requests_settled" CHECK (("einvoice_status_requests"."state"::text = 'EN_ATTENTE') = ("einvoice_status_requests"."settled_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "received_invoice_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"kind" "received_file_kind" NOT NULL,
	"content" "bytea",
	"media_type" text NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "received_invoice_files_content" CHECK (("received_invoice_files"."kind" = 'ORIGINAL' AND "received_invoice_files"."content" IS NOT NULL) OR "received_invoice_files"."kind" = 'LISIBLE'),
	CONSTRAINT "received_invoice_files_size" CHECK ("received_invoice_files"."content" IS NULL OR octet_length("received_invoice_files"."content") BETWEEN 1 AND 10485760),
	CONSTRAINT "received_invoice_files_type" CHECK ("received_invoice_files"."media_type" IN ('application/pdf', 'application/xml')),
	CONSTRAINT "received_invoice_files_sha256" CHECK ("received_invoice_files"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "received_invoice_vat" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"rate_bp" integer NOT NULL,
	"base_cents" bigint NOT NULL,
	"vat_cents" bigint NOT NULL,
	CONSTRAINT "received_invoice_vat_values" CHECK ("received_invoice_vat"."rate_bp" BETWEEN 0 AND 10000 AND abs("received_invoice_vat"."base_cents") <= 100000000000 AND abs("received_invoice_vat"."vat_cents") <= 100000000000)
);
--> statement-breakpoint
CREATE TABLE "received_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"platform_invoice_id" bigint NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"is_credit_note" boolean NOT NULL,
	"seller_name" text,
	"seller_siren" text,
	"number" text,
	"issue_date" date,
	"due_date" date,
	"currency" text,
	"total_ht_cents" bigint,
	"total_vat_cents" bigint,
	"total_ttc_cents" bigint,
	"amounts_to_check" boolean NOT NULL,
	"state" "received_invoice_state" NOT NULL,
	"state_changed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "received_invoices_texts" CHECK (("received_invoices"."seller_name" IS NULL OR (char_length("received_invoices"."seller_name") BETWEEN 1 AND 200 AND "received_invoices"."seller_name" !~ '[[:cntrl:]]')) AND ("received_invoices"."number" IS NULL OR (char_length("received_invoices"."number") BETWEEN 1 AND 100 AND "received_invoices"."number" !~ '[[:cntrl:]]'))),
	CONSTRAINT "received_invoices_siren" CHECK ("received_invoices"."seller_siren" IS NULL OR "received_invoices"."seller_siren" ~ '^[0-9]{9}$'),
	CONSTRAINT "received_invoices_currency" CHECK ("received_invoices"."currency" IS NULL OR "received_invoices"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "received_invoices_amounts" CHECK (("received_invoices"."total_ht_cents" IS NULL OR abs("received_invoices"."total_ht_cents") <= 100000000000) AND ("received_invoices"."total_vat_cents" IS NULL OR abs("received_invoices"."total_vat_cents") <= 100000000000) AND ("received_invoices"."total_ttc_cents" IS NULL OR abs("received_invoices"."total_ttc_cents") <= 100000000000))
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity";--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_activation_links_state_uq" ON "einvoice_activation_links" USING btree ("state_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_connections_org_uq" ON "einvoice_connections" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_connections_org_id_uq" ON "einvoice_connections" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_connections_siren_uq" ON "einvoice_connections" USING btree ("siren");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_events_platform_uq" ON "einvoice_events" USING btree ("organization_id","platform_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_status_requests_org_id_uq" ON "einvoice_status_requests" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_status_requests_open_uq" ON "einvoice_status_requests" USING btree ("invoice_id") WHERE "einvoice_status_requests"."state" IN ('EN_ATTENTE', 'INCERTAINE');--> statement-breakpoint
CREATE UNIQUE INDEX "received_invoice_files_kind_uq" ON "received_invoice_files" USING btree ("invoice_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "received_invoices_org_id_uq" ON "received_invoices" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "received_invoices_platform_uq" ON "received_invoices" USING btree ("organization_id","platform_invoice_id");--> statement-breakpoint
ALTER TABLE "einvoice_activation_links" ADD CONSTRAINT "einvoice_activation_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_activation_links" ADD CONSTRAINT "einvoice_activation_links_user_same_org_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_connections" ADD CONSTRAINT "einvoice_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_connections" ADD CONSTRAINT "einvoice_connections_user_same_org_fk" FOREIGN KEY ("organization_id","connected_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_events" ADD CONSTRAINT "einvoice_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_events" ADD CONSTRAINT "einvoice_events_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."received_invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_status_requests" ADD CONSTRAINT "einvoice_status_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_status_requests" ADD CONSTRAINT "einvoice_status_requests_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."received_invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_status_requests" ADD CONSTRAINT "einvoice_status_requests_user_same_org_fk" FOREIGN KEY ("organization_id","requested_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "received_invoice_files" ADD CONSTRAINT "received_invoice_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "received_invoice_files" ADD CONSTRAINT "received_invoice_files_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."received_invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "received_invoice_vat" ADD CONSTRAINT "received_invoice_vat_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "received_invoice_vat" ADD CONSTRAINT "received_invoice_vat_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."received_invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "received_invoices" ADD CONSTRAINT "received_invoices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "einvoice_activation_links_siren_idx" ON "einvoice_activation_links" USING btree ("siren","expires_at");--> statement-breakpoint
CREATE INDEX "einvoice_activation_links_org_day_idx" ON "einvoice_activation_links" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "einvoice_events_invoice_idx" ON "einvoice_events" USING btree ("organization_id","invoice_id");--> statement-breakpoint
CREATE INDEX "einvoice_status_requests_due_idx" ON "einvoice_status_requests" USING btree ("state","execute_at");--> statement-breakpoint
CREATE INDEX "received_invoice_vat_invoice_idx" ON "received_invoice_vat" USING btree ("organization_id","invoice_id");--> statement-breakpoint
CREATE INDEX "received_invoices_org_state_idx" ON "received_invoices" USING btree ("organization_id","state","received_at");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT', 'BANK_IMPORT', 'BANK_MATCH', 'EINVOICE_CONNECTION', 'RECEIVED_INVOICE'));--> statement-breakpoint
-- T2.4 étape 3a (ADR-032). Tables d'entreprise : bonne entreprise ET (dirigeant OU tâche de fond). Le salarié ne lit
-- ni n'écrit rien. Fichiers, TVA et statuts lus : ajout seulement ; ailleurs, seules quelques colonnes bougent.
GRANT SELECT, INSERT ON einvoice_connections, einvoice_activation_links, received_invoices, received_invoice_files, received_invoice_vat, einvoice_events, einvoice_status_requests TO timbak_app;--> statement-breakpoint
GRANT UPDATE (env, platform_company_id, token_ciphertext, state, invoice_cursor, event_cursor, last_sync_at, last_sync_requested_at, connected_by, connected_at, disconnected_at, updated_at) ON einvoice_connections TO timbak_app;--> statement-breakpoint
GRANT UPDATE (used_at) ON einvoice_activation_links TO timbak_app;--> statement-breakpoint
GRANT UPDATE (state, state_changed_at) ON received_invoices TO timbak_app;--> statement-breakpoint
GRANT UPDATE (state, platform_event_id, settled_at) ON einvoice_status_requests TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['einvoice_connections', 'einvoice_activation_links', 'received_invoices', 'received_invoice_files', 'received_invoice_vat', 'einvoice_events', 'einvoice_status_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['received_invoice_files', 'received_invoice_vat', 'einvoice_events'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_change');
  END LOOP;
END
$$;--> statement-breakpoint
-- Garde commune : jamais de suppression ; seules les colonnes listées dans TG_ARGV peuvent changer.
CREATE FUNCTION einvoice_only_columns() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o jsonb; n jsonb; k text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
  END IF;
  o := to_jsonb(OLD); n := to_jsonb(NEW);
  FOR k IN SELECT jsonb_object_keys(o) LOOP
    IF NOT (k = ANY (TG_ARGV)) AND o -> k IS DISTINCT FROM n -> k THEN
      RAISE EXCEPTION 'Colonne figée : %.%', TG_TABLE_NAME, k;
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER einvoice_connections_guard BEFORE UPDATE OR DELETE ON einvoice_connections FOR EACH ROW
  EXECUTE FUNCTION einvoice_only_columns('env', 'platform_company_id', 'token_ciphertext', 'state', 'invoice_cursor', 'event_cursor', 'last_sync_at', 'last_sync_requested_at', 'connected_by', 'connected_at', 'disconnected_at', 'updated_at');--> statement-breakpoint
ALTER TABLE einvoice_connections ENABLE ALWAYS TRIGGER einvoice_connections_guard;--> statement-breakpoint
CREATE TRIGGER received_invoices_guard BEFORE UPDATE OR DELETE ON received_invoices FOR EACH ROW
  EXECUTE FUNCTION einvoice_only_columns('state', 'state_changed_at');--> statement-breakpoint
ALTER TABLE received_invoices ENABLE ALWAYS TRIGGER received_invoices_guard;--> statement-breakpoint
-- Lien d'activation : seulement marqué utilisé, une fois.
CREATE FUNCTION einvoice_activation_links_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
  END IF;
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL OR (to_jsonb(OLD) - 'used_at') IS DISTINCT FROM (to_jsonb(NEW) - 'used_at') THEN
    RAISE EXCEPTION 'Un lien d''activation ne sert qu''une fois.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER einvoice_activation_links_guard BEFORE UPDATE OR DELETE ON einvoice_activation_links FOR EACH ROW EXECUTE FUNCTION einvoice_activation_links_guard();--> statement-breakpoint
ALTER TABLE einvoice_activation_links ENABLE ALWAYS TRIGGER einvoice_activation_links_guard;--> statement-breakpoint
-- Demande de statut : en attente → annulée | envoyée | refusée | incertaine ; incertaine → envoyée | refusée.
CREATE FUNCTION einvoice_status_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
  END IF;
  IF (to_jsonb(OLD) - ARRAY['state', 'platform_event_id', 'settled_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['state', 'platform_event_id', 'settled_at']) THEN
    RAISE EXCEPTION 'Colonne figée : demande de statut.';
  END IF;
  IF NOT ((OLD.state = 'EN_ATTENTE' AND NEW.state IN ('ANNULEE', 'ENVOYEE', 'REFUSEE_PAR_PLATEFORME', 'INCERTAINE'))
       OR (OLD.state = 'INCERTAINE' AND NEW.state IN ('ENVOYEE', 'REFUSEE_PAR_PLATEFORME'))) THEN
    RAISE EXCEPTION 'Passage de statut interdit : % vers %.', OLD.state, NEW.state;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER einvoice_status_requests_guard BEFORE UPDATE OR DELETE ON einvoice_status_requests FOR EACH ROW EXECUTE FUNCTION einvoice_status_requests_guard();--> statement-breakpoint
ALTER TABLE einvoice_status_requests ENABLE ALWAYS TRIGGER einvoice_status_requests_guard;--> statement-breakpoint
-- Lectures hors entreprise (choix 12 validé par Nicolas le 14/12, entorse assumée à la non-énumération d'ADR-021).
-- Fonctions possédées par `timbak_einvoice` (ne peut pas se connecter, non exempté de RLS, politiques en lecture
-- seule explicites) ; elles ne rendent que oui/non, un compte, des identifiants d'entreprise ou le lien résolu.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_einvoice') THEN
    CREATE ROLE timbak_einvoice NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
ALTER ROLE timbak_einvoice NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_einvoice;--> statement-breakpoint
GRANT SELECT ON public.einvoice_connections, public.einvoice_activation_links, public.sessions TO timbak_einvoice;--> statement-breakpoint
CREATE POLICY einvoice_definer ON public.einvoice_connections FOR SELECT TO timbak_einvoice USING (true);--> statement-breakpoint
CREATE POLICY einvoice_definer ON public.einvoice_activation_links FOR SELECT TO timbak_einvoice USING (true);--> statement-breakpoint
CREATE POLICY einvoice_definer ON public.sessions FOR SELECT TO timbak_einvoice USING (true);--> statement-breakpoint
CREATE SCHEMA einvoice_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA einvoice_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA einvoice_private TO timbak_app;--> statement-breakpoint
-- Vrai si une AUTRE entreprise a déjà ce SIREN (branché, en attente ou débranché) ou un lien d'activation vivant.
CREATE FUNCTION einvoice_private.siren_taken(p_siren text, p_org uuid, p_now timestamptz)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.einvoice_connections c WHERE c.siren = p_siren AND c.organization_id <> p_org)
      OR EXISTS (SELECT 1 FROM public.einvoice_activation_links l
                 WHERE l.siren = p_siren AND l.organization_id <> p_org AND l.used_at IS NULL AND l.expires_at > p_now);
$$;--> statement-breakpoint
-- Retour d'inscription : lien non utilisé, non expiré, dont la session d'origine est encore active.
CREATE FUNCTION einvoice_private.resolve_activation(p_state_hash text, p_now timestamptz)
RETURNS TABLE (organization_id uuid, user_id uuid, link_id uuid, siren text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.organization_id, l.user_id, l.id, l.siren
  FROM public.einvoice_activation_links l
  JOIN public.sessions s ON s.id = l.session_id AND s.user_id = l.user_id AND s.organization_id = l.organization_id
  WHERE l.state_hash = p_state_hash AND l.used_at IS NULL AND l.expires_at > p_now
    AND s.revoked_at IS NULL AND s.expires_at > p_now;
$$;--> statement-breakpoint
-- Plafond global : liens fabriqués dans tout Timbak depuis `p_from`.
CREATE FUNCTION einvoice_private.activations_since(p_from timestamptz)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT count(*)::int FROM public.einvoice_activation_links l WHERE l.created_at >= p_from;
$$;--> statement-breakpoint
-- Entreprises à lire toutes les 15 minutes.
CREATE FUNCTION einvoice_private.orgs_to_sync()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.organization_id FROM public.einvoice_connections c WHERE c.state IN ('EN_VERIFICATION', 'NON_INSCRIT', 'ACTIF') ORDER BY c.organization_id;
$$;--> statement-breakpoint
ALTER FUNCTION einvoice_private.siren_taken(text, uuid, timestamptz) OWNER TO timbak_einvoice;--> statement-breakpoint
ALTER FUNCTION einvoice_private.resolve_activation(text, timestamptz) OWNER TO timbak_einvoice;--> statement-breakpoint
ALTER FUNCTION einvoice_private.activations_since(timestamptz) OWNER TO timbak_einvoice;--> statement-breakpoint
ALTER FUNCTION einvoice_private.orgs_to_sync() OWNER TO timbak_einvoice;--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA einvoice_private FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA einvoice_private TO timbak_app;
