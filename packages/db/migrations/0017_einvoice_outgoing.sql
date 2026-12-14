CREATE TYPE "public"."einvoice_outgoing_state" AS ENUM('EN_ATTENTE', 'ANNULE', 'INCERTAIN', 'DEPOSEE', 'PAS_ENVOYEE');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_SENT';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_SEND_FAILED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_PAYMENT_REPORTED';--> statement-breakpoint
CREATE TABLE "einvoice_outgoing" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"state" "einvoice_outgoing_state" NOT NULL,
	"execute_at" timestamp with time zone NOT NULL,
	"platform_invoice_id" bigint,
	"failure" text,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "einvoice_outgoing_settled" CHECK (("einvoice_outgoing"."state"::text = 'EN_ATTENTE') = ("einvoice_outgoing"."settled_at" IS NULL)),
	CONSTRAINT "einvoice_outgoing_platform" CHECK (("einvoice_outgoing"."state"::text = 'DEPOSEE') = ("einvoice_outgoing"."platform_invoice_id" IS NOT NULL)),
	CONSTRAINT "einvoice_outgoing_failure" CHECK (("einvoice_outgoing"."failure" IS NULL OR "einvoice_outgoing"."state"::text = 'PAS_ENVOYEE') AND ("einvoice_outgoing"."failure" IS NULL OR (char_length("einvoice_outgoing"."failure") BETWEEN 1 AND 300 AND "einvoice_outgoing"."failure" !~ '[[:cntrl:]]')))
);
--> statement-breakpoint
CREATE TABLE "einvoice_outgoing_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"platform_event_id" bigint NOT NULL,
	"status_code" text NOT NULL,
	"reason_code" text,
	"note" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "einvoice_outgoing_events_code" CHECK ("einvoice_outgoing_events"."status_code" ~ '^[a-z]{2,4}:[a-z0-9_-]{1,60}$'),
	CONSTRAINT "einvoice_outgoing_events_reason" CHECK ("einvoice_outgoing_events"."reason_code" IS NULL OR "einvoice_outgoing_events"."reason_code" ~ '^[A-Za-z0-9_]{1,40}$'),
	CONSTRAINT "einvoice_outgoing_events_note" CHECK ("einvoice_outgoing_events"."note" IS NULL OR (char_length("einvoice_outgoing_events"."note") BETWEEN 1 AND 500 AND "einvoice_outgoing_events"."note" !~ '[[:cntrl:]]'))
);
--> statement-breakpoint
CREATE TABLE "einvoice_outgoing_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"outgoing_id" uuid NOT NULL,
	"content" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "einvoice_outgoing_files_size" CHECK (octet_length("einvoice_outgoing_files"."content") BETWEEN 1 AND 10485760),
	CONSTRAINT "einvoice_outgoing_files_sha256" CHECK ("einvoice_outgoing_files"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "einvoice_payment_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"paid_on" date NOT NULL,
	"state" "einvoice_request_state" NOT NULL,
	"platform_event_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "einvoice_payment_reports_amount" CHECK ("einvoice_payment_reports"."amount_cents" BETWEEN 1 AND 10000000000),
	CONSTRAINT "einvoice_payment_reports_settled" CHECK (("einvoice_payment_reports"."state"::text = 'EN_ATTENTE') = ("einvoice_payment_reports"."settled_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "einvoice_connections" ADD COLUMN "out_invoice_cursor" bigint;--> statement-breakpoint
ALTER TABLE "einvoice_outgoing" ADD CONSTRAINT "einvoice_outgoing_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_outgoing" ADD CONSTRAINT "einvoice_outgoing_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_outgoing" ADD CONSTRAINT "einvoice_outgoing_user_same_org_fk" FOREIGN KEY ("organization_id","requested_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_outgoing_events" ADD CONSTRAINT "einvoice_outgoing_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_outgoing_events" ADD CONSTRAINT "einvoice_outgoing_events_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_outgoing_files" ADD CONSTRAINT "einvoice_outgoing_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_payment_reports" ADD CONSTRAINT "einvoice_payment_reports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_payment_reports" ADD CONSTRAINT "einvoice_payment_reports_payment_same_org_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "public"."invoice_payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_payment_reports" ADD CONSTRAINT "einvoice_payment_reports_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_outgoing_org_id_uq" ON "einvoice_outgoing" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "einvoice_outgoing_files" ADD CONSTRAINT "einvoice_outgoing_files_outgoing_same_org_fk" FOREIGN KEY ("organization_id","outgoing_id") REFERENCES "public"."einvoice_outgoing"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_outgoing_deposited_uq" ON "einvoice_outgoing" USING btree ("invoice_id") WHERE "einvoice_outgoing"."state" = 'DEPOSEE';--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_outgoing_open_uq" ON "einvoice_outgoing" USING btree ("invoice_id") WHERE "einvoice_outgoing"."state" IN ('EN_ATTENTE', 'INCERTAIN');--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_outgoing_platform_uq" ON "einvoice_outgoing" USING btree ("organization_id","platform_invoice_id");--> statement-breakpoint
CREATE INDEX "einvoice_outgoing_due_idx" ON "einvoice_outgoing" USING btree ("organization_id","state","execute_at");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_outgoing_events_platform_uq" ON "einvoice_outgoing_events" USING btree ("organization_id","platform_event_id");--> statement-breakpoint
CREATE INDEX "einvoice_outgoing_events_invoice_idx" ON "einvoice_outgoing_events" USING btree ("organization_id","invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_outgoing_files_outgoing_uq" ON "einvoice_outgoing_files" USING btree ("outgoing_id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_payment_reports_org_id_uq" ON "einvoice_payment_reports" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_payment_reports_payment_uq" ON "einvoice_payment_reports" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "einvoice_payment_reports_due_idx" ON "einvoice_payment_reports" USING btree ("organization_id","state");--> statement-breakpoint
ALTER TABLE "einvoice_connections" ADD CONSTRAINT "einvoice_connections_out_cursor" CHECK ("einvoice_connections"."out_invoice_cursor" IS NULL OR "einvoice_connections"."out_invoice_cursor" >= 1);--> statement-breakpoint
-- T2.4 étape 3b (ADR-033). Mêmes règles qu'en 3a : bonne entreprise ET (dirigeant OU tâche de fond).
GRANT SELECT, INSERT ON einvoice_outgoing, einvoice_outgoing_files, einvoice_outgoing_events, einvoice_payment_reports TO timbak_app;--> statement-breakpoint
GRANT UPDATE (state, platform_invoice_id, failure, settled_at) ON einvoice_outgoing TO timbak_app;--> statement-breakpoint
GRANT UPDATE (state, platform_event_id, settled_at) ON einvoice_payment_reports TO timbak_app;--> statement-breakpoint
GRANT UPDATE (out_invoice_cursor) ON einvoice_connections TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['einvoice_outgoing', 'einvoice_outgoing_files', 'einvoice_outgoing_events', 'einvoice_payment_reports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['einvoice_outgoing_files', 'einvoice_outgoing_events'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_change');
  END LOOP;
END
$$;--> statement-breakpoint
-- La garde de 3a reçoit la nouvelle colonne de curseur.
DROP TRIGGER einvoice_connections_guard ON einvoice_connections;--> statement-breakpoint
CREATE TRIGGER einvoice_connections_guard BEFORE UPDATE OR DELETE ON einvoice_connections FOR EACH ROW
  EXECUTE FUNCTION einvoice_only_columns('env', 'platform_company_id', 'token_ciphertext', 'state', 'invoice_cursor', 'event_cursor', 'out_invoice_cursor', 'last_sync_at', 'last_sync_requested_at', 'connected_by', 'connected_at', 'disconnected_at', 'updated_at');--> statement-breakpoint
ALTER TABLE einvoice_connections ENABLE ALWAYS TRIGGER einvoice_connections_guard;--> statement-breakpoint
-- Essai de dépôt : en attente → annulé | incertain | déposée | pas envoyée ; incertain → déposée | pas envoyée.
CREATE FUNCTION einvoice_outgoing_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
  END IF;
  IF (to_jsonb(OLD) - ARRAY['state', 'platform_invoice_id', 'failure', 'settled_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['state', 'platform_invoice_id', 'failure', 'settled_at']) THEN
    RAISE EXCEPTION 'Colonne figée : dépôt.';
  END IF;
  IF NOT ((OLD.state = 'EN_ATTENTE' AND NEW.state IN ('ANNULE', 'INCERTAIN', 'DEPOSEE', 'PAS_ENVOYEE'))
       OR (OLD.state = 'INCERTAIN' AND NEW.state IN ('DEPOSEE', 'PAS_ENVOYEE'))) THEN
    RAISE EXCEPTION 'Passage interdit : % vers %.', OLD.state, NEW.state;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER einvoice_outgoing_guard BEFORE UPDATE OR DELETE ON einvoice_outgoing FOR EACH ROW EXECUTE FUNCTION einvoice_outgoing_guard();--> statement-breakpoint
ALTER TABLE einvoice_outgoing ENABLE ALWAYS TRIGGER einvoice_outgoing_guard;--> statement-breakpoint
-- « Encaissée » : mêmes passages qu'une demande de statut (garde de 3a, mêmes colonnes).
CREATE TRIGGER einvoice_payment_reports_guard BEFORE UPDATE OR DELETE ON einvoice_payment_reports FOR EACH ROW EXECUTE FUNCTION einvoice_status_requests_guard();--> statement-breakpoint
ALTER TABLE einvoice_payment_reports ENABLE ALWAYS TRIGGER einvoice_payment_reports_guard;
