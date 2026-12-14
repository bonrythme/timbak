CREATE TYPE "public"."einvoice_report_kind" AS ENUM('TRANSACTIONS', 'PAIEMENTS');--> statement-breakpoint
CREATE TYPE "public"."einvoice_report_source" AS ENUM('FACTURE', 'RECETTE', 'PAIEMENT', 'ANNULATION_PAIEMENT', 'REMBOURSEMENT');--> statement-breakpoint
CREATE TYPE "public"."einvoice_report_state" AS ENUM('EN_ATTENTE', 'INCERTAIN', 'ENVOYE', 'REFUSE');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_REPORT_SENT';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EINVOICE_REPORT_RETRIED';--> statement-breakpoint
CREATE TABLE "einvoice_platform_reportings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"platform_id" bigint NOT NULL,
	"kind" "einvoice_report_kind" NOT NULL,
	"start_period" date NOT NULL,
	"end_period" date NOT NULL,
	"last_status" text NOT NULL,
	"status_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "einvoice_platform_reportings_status" CHECK ("einvoice_platform_reportings"."last_status" ~ '^[a-z]{2,4}:[a-z0-9_-]{1,60}$'),
	CONSTRAINT "einvoice_platform_reportings_period" CHECK ("einvoice_platform_reportings"."start_period" <= "einvoice_platform_reportings"."end_period")
);
--> statement-breakpoint
CREATE TABLE "einvoice_report_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"kind" "einvoice_report_kind" NOT NULL,
	"source" "einvoice_report_source" NOT NULL,
	"source_id" uuid NOT NULL,
	"day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "einvoice_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "einvoice_report_kind" NOT NULL,
	"state" "einvoice_report_state" NOT NULL,
	"payload" jsonb NOT NULL,
	"days" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"platform_ids" jsonb,
	"failure" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	CONSTRAINT "einvoice_reports_payload" CHECK (jsonb_typeof("einvoice_reports"."payload") = 'array' AND jsonb_array_length("einvoice_reports"."payload") BETWEEN 1 AND 1000 AND jsonb_typeof("einvoice_reports"."days") = 'array'),
	CONSTRAINT "einvoice_reports_ids" CHECK (("einvoice_reports"."state"::text = 'ENVOYE') = ("einvoice_reports"."platform_ids" IS NOT NULL) AND ("einvoice_reports"."platform_ids" IS NULL OR jsonb_typeof("einvoice_reports"."platform_ids") = 'array')),
	CONSTRAINT "einvoice_reports_failure" CHECK (("einvoice_reports"."failure" IS NULL OR "einvoice_reports"."state"::text = 'REFUSE') AND ("einvoice_reports"."failure" IS NULL OR (char_length("einvoice_reports"."failure") BETWEEN 1 AND 300 AND "einvoice_reports"."failure" !~ '[[:cntrl:]]'))),
	CONSTRAINT "einvoice_reports_attempts" CHECK ("einvoice_reports"."attempts" BETWEEN 0 AND 100)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity";--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_reports_org_id_uq" ON "einvoice_reports" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_reports_org_id_kind_uq" ON "einvoice_reports" USING btree ("organization_id","id","kind");--> statement-breakpoint
ALTER TABLE "organization_tax_settings" ADD COLUMN "vat_period" "declaration_period";--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "country" text DEFAULT 'FR' NOT NULL;--> statement-breakpoint
ALTER TABLE "receipt_entries" ADD COLUMN "vat_bp" integer;--> statement-breakpoint
ALTER TABLE "einvoice_connections" ADD COLUMN "pushed_vat_regime" text;--> statement-breakpoint
ALTER TABLE "einvoice_connections" ADD COLUMN "pushed_vat_on_debits" boolean;--> statement-breakpoint
ALTER TABLE "einvoice_connections" ADD COLUMN "reports_cursor" bigint;--> statement-breakpoint
ALTER TABLE "einvoice_platform_reportings" ADD CONSTRAINT "einvoice_platform_reportings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_report_items" ADD CONSTRAINT "einvoice_report_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_report_items" ADD CONSTRAINT "einvoice_report_items_report_same_org_fk" FOREIGN KEY ("organization_id","report_id","kind") REFERENCES "public"."einvoice_reports"("organization_id","id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_reports" ADD CONSTRAINT "einvoice_reports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_platform_reportings_platform_uq" ON "einvoice_platform_reportings" USING btree ("organization_id","platform_id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_report_items_source_uq" ON "einvoice_report_items" USING btree ("organization_id","kind","source","source_id");--> statement-breakpoint
CREATE INDEX "einvoice_report_items_report_idx" ON "einvoice_report_items" USING btree ("organization_id","report_id");--> statement-breakpoint
CREATE INDEX "einvoice_reports_state_idx" ON "einvoice_reports" USING btree ("organization_id","state");--> statement-breakpoint
ALTER TABLE "organization_tax_settings" ADD CONSTRAINT "tax_settings_vat_period" CHECK ("organization_tax_settings"."vat_period" IS NULL OR "organization_tax_settings"."charges_vat" = 'YES');--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT', 'BANK_IMPORT', 'BANK_MATCH', 'EINVOICE_CONNECTION', 'RECEIVED_INVOICE', 'EINVOICE_REPORT'));--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_country" CHECK ("clients"."country" ~ '^[A-Z]{2}$');--> statement-breakpoint
ALTER TABLE "receipt_entries" ADD CONSTRAINT "receipt_entries_vat" CHECK ("receipt_entries"."vat_bp" IS NULL OR "receipt_entries"."vat_bp" BETWEEN 0 AND 10000);
--> statement-breakpoint
-- T2.4 étape 3c (ADR-034). Mêmes règles qu'en 3a/3b : bonne entreprise ET (dirigeant OU tâche de fond).
GRANT SELECT, INSERT ON einvoice_reports, einvoice_report_items, einvoice_platform_reportings TO timbak_app;--> statement-breakpoint
GRANT UPDATE (state, attempts, platform_ids, failure, claimed_at, settled_at) ON einvoice_reports TO timbak_app;--> statement-breakpoint
GRANT UPDATE (last_status, status_at) ON einvoice_platform_reportings TO timbak_app;--> statement-breakpoint
GRANT UPDATE (pushed_vat_regime, pushed_vat_on_debits, reports_cursor) ON einvoice_connections TO timbak_app;--> statement-breakpoint
GRANT UPDATE (country) ON clients TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['einvoice_reports', 'einvoice_report_items', 'einvoice_platform_reportings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;--> statement-breakpoint
-- Une opération n'est rattachée qu'une fois, et ce rattachement ne bouge plus.
CREATE TRIGGER einvoice_report_items_no_change BEFORE UPDATE OR DELETE ON einvoice_report_items FOR EACH ROW EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE einvoice_report_items ENABLE ALWAYS TRIGGER einvoice_report_items_no_change;--> statement-breakpoint
-- Envoi : le contenu est figé ; en attente → incertain ; incertain → envoyé | refusé | en attente ; refusé → en attente ([Réessayer], même contenu).
CREATE FUNCTION einvoice_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
  END IF;
  IF (to_jsonb(OLD) - ARRAY['state', 'attempts', 'platform_ids', 'failure', 'claimed_at', 'settled_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['state', 'attempts', 'platform_ids', 'failure', 'claimed_at', 'settled_at']) THEN
    RAISE EXCEPTION 'Colonne figée : déclaration.';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT ((OLD.state = 'EN_ATTENTE' AND NEW.state = 'INCERTAIN')
       OR (OLD.state = 'INCERTAIN' AND NEW.state IN ('ENVOYE', 'REFUSE', 'EN_ATTENTE'))
       OR (OLD.state = 'REFUSE' AND NEW.state = 'EN_ATTENTE')) THEN
    RAISE EXCEPTION 'Passage interdit : % vers %.', OLD.state, NEW.state;
  END IF;
  IF OLD.state = 'ENVOYE' THEN
    RAISE EXCEPTION 'Déclaration envoyée : figée.';
  END IF;
  IF NEW.attempts < OLD.attempts THEN
    RAISE EXCEPTION 'Nombre d''essais en baisse.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER einvoice_reports_guard BEFORE UPDATE OR DELETE ON einvoice_reports FOR EACH ROW EXECUTE FUNCTION einvoice_reports_guard();--> statement-breakpoint
ALTER TABLE einvoice_reports ENABLE ALWAYS TRIGGER einvoice_reports_guard;--> statement-breakpoint
-- Suivi lu sur la plateforme : seul le dernier statut avance.
CREATE FUNCTION einvoice_platform_reportings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
  END IF;
  IF (to_jsonb(OLD) - ARRAY['last_status', 'status_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['last_status', 'status_at']) THEN
    RAISE EXCEPTION 'Colonne figée : suivi de déclaration.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER einvoice_platform_reportings_guard BEFORE UPDATE OR DELETE ON einvoice_platform_reportings FOR EACH ROW EXECUTE FUNCTION einvoice_platform_reportings_guard();--> statement-breakpoint
ALTER TABLE einvoice_platform_reportings ENABLE ALWAYS TRIGGER einvoice_platform_reportings_guard;--> statement-breakpoint
-- La garde des branchements reçoit les 3 nouvelles colonnes.
DROP TRIGGER einvoice_connections_guard ON einvoice_connections;--> statement-breakpoint
CREATE TRIGGER einvoice_connections_guard BEFORE UPDATE OR DELETE ON einvoice_connections FOR EACH ROW
  EXECUTE FUNCTION einvoice_only_columns('env', 'platform_company_id', 'token_ciphertext', 'state', 'invoice_cursor', 'event_cursor', 'out_invoice_cursor', 'last_sync_at', 'last_sync_requested_at', 'connected_by', 'connected_at', 'disconnected_at', 'updated_at', 'pushed_vat_regime', 'pushed_vat_on_debits', 'reports_cursor');--> statement-breakpoint
ALTER TABLE einvoice_connections ENABLE ALWAYS TRIGGER einvoice_connections_guard;--> statement-breakpoint
-- Recettes : une annulation reprend aussi le taux de TVA de l'écriture annulée.
CREATE OR REPLACE FUNCTION receipt_entries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  e record;
  v record;
BEGIN
  IF NEW.cancels_entry_id IS NOT NULL THEN
    SELECT kind, amount_cents, invoice_id, cancels_entry_id, vat_bp INTO e FROM public.receipt_entries WHERE id = NEW.cancels_entry_id;
    IF e.kind IS DISTINCT FROM NEW.kind OR e.amount_cents IS DISTINCT FROM NEW.amount_cents OR e.invoice_id IS DISTINCT FROM NEW.invoice_id OR e.cancels_entry_id IS NOT NULL OR e.vat_bp IS DISTINCT FROM NEW.vat_bp THEN
      RAISE EXCEPTION 'Annulation d''écriture incohérente.';
    END IF;
  END IF;
  IF NEW.invoice_id IS NOT NULL THEN
    SELECT status::text AS status, kind::text AS kind INTO v FROM public.invoices WHERE id = NEW.invoice_id FOR SHARE;
    IF v.status IS DISTINCT FROM 'EMISE' OR v.kind NOT IN ('FACTURE', 'ACOMPTE') OR v.kind IS NULL THEN
      RAISE EXCEPTION 'Un remboursement vise une facture émise.';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
