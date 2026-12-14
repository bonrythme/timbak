CREATE TYPE "public"."client_kind" AS ENUM('PARTICULIER', 'PROFESSIONNEL');--> statement-breakpoint
CREATE TYPE "public"."invoice_kind" AS ENUM('FACTURE', 'AVOIR');--> statement-breakpoint
CREATE TYPE "public"."invoice_series" AS ENUM('F', 'A');--> statement-breakpoint
CREATE TYPE "public"."invoice_status" AS ENUM('BROUILLON', 'EMISE');--> statement-breakpoint
CREATE TYPE "public"."line_nature" AS ENUM('BIEN', 'SERVICE');--> statement-breakpoint
CREATE TYPE "public"."operation_nature" AS ENUM('BIENS', 'SERVICES', 'BIENS_ET_SERVICES');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('VIREMENT', 'CHEQUE', 'ESPECES', 'CARTE', 'AUTRE');--> statement-breakpoint
ALTER TYPE "public"."pending_action_kind" ADD VALUE 'INVOICE_EMAIL';--> statement-breakpoint
ALTER TYPE "public"."stock_movement_kind" ADD VALUE 'RETOUR_CLIENT';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'INVOICE_ISSUED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'CREDIT_NOTE_ISSUED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'INVOICE_EMAILED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'INVOICE_PAYMENT_RECORDED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'INVOICE_PAYMENT_CANCELLED';--> statement-breakpoint
CREATE TABLE "invoice_counters" (
	"organization_id" uuid NOT NULL,
	"series" "invoice_series" NOT NULL,
	"year" integer NOT NULL,
	"last_seq" integer NOT NULL,
	"start_set_at" timestamp with time zone,
	CONSTRAINT "invoice_counters_pk" PRIMARY KEY("organization_id","series","year"),
	CONSTRAINT "invoice_counters_values" CHECK ("invoice_counters"."year" BETWEEN 2000 AND 2999 AND "invoice_counters"."last_seq" BETWEEN 0 AND 999999)
);
--> statement-breakpoint
CREATE TABLE "invoice_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"pdf" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_documents_size" CHECK (octet_length("invoice_documents"."pdf") BETWEEN 100 AND 2097152),
	CONSTRAINT "invoice_documents_sha256" CHECK ("invoice_documents"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"catalog_item_id" uuid,
	"credited_line_id" uuid,
	"label" text NOT NULL,
	"unit" "stock_unit" NOT NULL,
	"qty_milli" bigint NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"vat_category" "tax_activity_type" NOT NULL,
	"nature" "line_nature" NOT NULL,
	"back_to_stock" boolean DEFAULT false NOT NULL,
	"vat_bp" integer,
	"line_total_cents" bigint,
	CONSTRAINT "invoice_lines_position" CHECK ("invoice_lines"."position" BETWEEN 0 AND 199),
	CONSTRAINT "invoice_lines_label" CHECK (char_length("invoice_lines"."label") BETWEEN 1 AND 200 AND "invoice_lines"."label" !~ '[[:cntrl:]]'),
	CONSTRAINT "invoice_lines_qty" CHECK ("invoice_lines"."qty_milli" BETWEEN 1 AND 1000000000 AND ("invoice_lines"."unit" NOT IN ('PIECE', 'FORFAIT') OR "invoice_lines"."qty_milli" % 1000 = 0)),
	CONSTRAINT "invoice_lines_price" CHECK ("invoice_lines"."unit_price_cents" BETWEEN 0 AND 100000000),
	CONSTRAINT "invoice_lines_vat" CHECK ("invoice_lines"."vat_category" IN ('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05') AND ("invoice_lines"."vat_bp" IS NULL OR "invoice_lines"."vat_bp" BETWEEN 0 AND 10000)),
	CONSTRAINT "invoice_lines_frozen" CHECK (("invoice_lines"."vat_bp" IS NULL) = ("invoice_lines"."line_total_cents" IS NULL) AND ("invoice_lines"."line_total_cents" IS NULL OR "invoice_lines"."line_total_cents" >= 0)),
	CONSTRAINT "invoice_lines_stock" CHECK (NOT "invoice_lines"."back_to_stock" OR ("invoice_lines"."credited_line_id" IS NOT NULL AND "invoice_lines"."catalog_item_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "invoice_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"method" "payment_method" NOT NULL,
	"amount_cents" bigint NOT NULL,
	"cancels_payment_id" uuid,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_payments_amount" CHECK ("invoice_payments"."amount_cents" BETWEEN 1 AND 10000000000),
	CONSTRAINT "invoice_payments_note" CHECK ("invoice_payments"."note" IS NULL OR (char_length("invoice_payments"."note") BETWEEN 1 AND 200 AND "invoice_payments"."note" !~ '[[:cntrl:]]'))
);
--> statement-breakpoint
CREATE TABLE "invoice_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"payment_days" integer NOT NULL,
	"late_penalty_text" text NOT NULL,
	"discount_text" text NOT NULL,
	"vat_number" text,
	"vat_number_confirmed_at" timestamp with time zone,
	"share_capital_cents" bigint,
	"registration" text,
	"vat_on_debits" boolean NOT NULL,
	"approved_center" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_settings_days" CHECK ("invoice_settings"."payment_days" BETWEEN 0 AND 60),
	CONSTRAINT "invoice_settings_texts" CHECK (char_length("invoice_settings"."late_penalty_text") BETWEEN 1 AND 300 AND "invoice_settings"."late_penalty_text" !~ '[[:cntrl:]]' AND char_length("invoice_settings"."discount_text") BETWEEN 1 AND 200 AND "invoice_settings"."discount_text" !~ '[[:cntrl:]]'),
	CONSTRAINT "invoice_settings_vat_number" CHECK (("invoice_settings"."vat_number" IS NULL OR "invoice_settings"."vat_number" ~ '^FR[0-9A-Z]{2}[0-9]{9}$') AND ("invoice_settings"."vat_number_confirmed_at" IS NULL OR "invoice_settings"."vat_number" IS NOT NULL)),
	CONSTRAINT "invoice_settings_capital" CHECK ("invoice_settings"."share_capital_cents" IS NULL OR "invoice_settings"."share_capital_cents" BETWEEN 1 AND 100000000000),
	CONSTRAINT "invoice_settings_registration" CHECK ("invoice_settings"."registration" IS NULL OR (char_length("invoice_settings"."registration") BETWEEN 1 AND 120 AND "invoice_settings"."registration" !~ '[[:cntrl:]]'))
);
--> statement-breakpoint
CREATE TABLE "invoice_vat_totals" (
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"vat_bp" integer NOT NULL,
	"base_cents" bigint NOT NULL,
	"vat_cents" bigint NOT NULL,
	CONSTRAINT "invoice_vat_totals_pk" PRIMARY KEY("invoice_id","vat_bp"),
	CONSTRAINT "invoice_vat_totals_values" CHECK ("invoice_vat_totals"."vat_bp" BETWEEN 0 AND 10000 AND "invoice_vat_totals"."base_cents" >= 0 AND "invoice_vat_totals"."vat_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "invoice_kind" NOT NULL,
	"status" "invoice_status" DEFAULT 'BROUILLON' NOT NULL,
	"client_id" uuid,
	"quote_id" uuid,
	"credited_invoice_id" uuid,
	"corrects_invoice_id" uuid,
	"site" text,
	"operation_date" date,
	"purchase_order" text,
	"payment_days" integer NOT NULL,
	"note" text,
	"series" "invoice_series",
	"year" integer,
	"seq" integer,
	"number" text,
	"issued_on" date,
	"due_on" date,
	"operation_nature" "operation_nature",
	"charges_vat" boolean,
	"total_ht_cents" bigint,
	"total_vat_cents" bigint,
	"total_ttc_cents" bigint,
	"company_snapshot" jsonb,
	"client_snapshot" jsonb,
	"mentions_snapshot" jsonb,
	"issued_by" uuid,
	"issued_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_days" CHECK ("invoices"."payment_days" BETWEEN 0 AND 60),
	CONSTRAINT "invoices_site" CHECK ("invoices"."site" IS NULL OR (char_length("invoices"."site") BETWEEN 1 AND 300 AND "invoices"."site" !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]')),
	CONSTRAINT "invoices_note" CHECK ("invoices"."note" IS NULL OR (char_length("invoices"."note") BETWEEN 1 AND 1000 AND "invoices"."note" !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]')),
	CONSTRAINT "invoices_purchase_order" CHECK ("invoices"."purchase_order" IS NULL OR (char_length("invoices"."purchase_order") BETWEEN 1 AND 60 AND "invoices"."purchase_order" !~ '[[:cntrl:]]')),
	CONSTRAINT "invoices_kind_links" CHECK (("invoices"."kind" = 'AVOIR') = ("invoices"."credited_invoice_id" IS NOT NULL) AND ("invoices"."kind" = 'FACTURE' OR ("invoices"."quote_id" IS NULL AND "invoices"."corrects_invoice_id" IS NULL))),
	CONSTRAINT "invoices_issued_fields" CHECK (CASE WHEN "invoices"."status" = 'BROUILLON' THEN
            "invoices"."series" IS NULL AND "invoices"."year" IS NULL AND "invoices"."seq" IS NULL AND "invoices"."number" IS NULL AND "invoices"."issued_on" IS NULL AND "invoices"."due_on" IS NULL
            AND "invoices"."total_ttc_cents" IS NULL AND "invoices"."company_snapshot" IS NULL AND "invoices"."issued_by" IS NULL AND "invoices"."issued_at" IS NULL
          ELSE
            "invoices"."series" IS NOT NULL AND "invoices"."series"::text = CASE "invoices"."kind" WHEN 'FACTURE' THEN 'F' ELSE 'A' END
            AND "invoices"."year" BETWEEN 2000 AND 2999 AND "invoices"."seq" >= 1
            AND "invoices"."number" = "invoices"."series"::text || '-' || "invoices"."year"::text || '-' || lpad("invoices"."seq"::text, greatest(4, char_length("invoices"."seq"::text)), '0')
            AND "invoices"."issued_on" IS NOT NULL AND extract(year FROM "invoices"."issued_on") = "invoices"."year" AND "invoices"."due_on" >= "invoices"."issued_on"
            AND "invoices"."operation_date" IS NOT NULL AND "invoices"."operation_date" <= "invoices"."issued_on" AND "invoices"."operation_nature" IS NOT NULL
            AND "invoices"."client_id" IS NOT NULL AND "invoices"."charges_vat" IS NOT NULL
            AND "invoices"."total_ht_cents" >= 0 AND "invoices"."total_vat_cents" >= 0 AND "invoices"."total_ttc_cents" = "invoices"."total_ht_cents" + "invoices"."total_vat_cents"
            AND "invoices"."total_ttc_cents" <= 10000000000 AND "invoices"."company_snapshot" IS NOT NULL AND "invoices"."client_snapshot" IS NOT NULL AND "invoices"."mentions_snapshot" IS NOT NULL
            AND "invoices"."issued_by" IS NOT NULL AND "invoices"."issued_at" IS NOT NULL
          END)
);
--> statement-breakpoint
-- Index d'unicité (entreprise, id) avant les clés étrangères composées qui s'y appuient.
CREATE UNIQUE INDEX "invoice_lines_org_id_uq" ON "invoice_lines" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_payments_org_id_uq" ON "invoice_payments" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_org_id_uq" ON "invoices" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_signs";--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity";--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "kind" "client_kind";--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "siren" text;--> statement-breakpoint
ALTER TABLE "invoice_counters" ADD CONSTRAINT "invoice_counters_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_documents" ADD CONSTRAINT "invoice_documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_documents" ADD CONSTRAINT "invoice_documents_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_item_same_org_fk" FOREIGN KEY ("organization_id","catalog_item_id") REFERENCES "public"."catalog_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_cancels_same_org_fk" FOREIGN KEY ("organization_id","cancels_payment_id") REFERENCES "public"."invoice_payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_settings" ADD CONSTRAINT "invoice_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_vat_totals" ADD CONSTRAINT "invoice_vat_totals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_vat_totals" ADD CONSTRAINT "invoice_vat_totals_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_client_same_org_fk" FOREIGN KEY ("organization_id","client_id") REFERENCES "public"."clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issuer_same_org_fk" FOREIGN KEY ("organization_id","issued_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_documents_invoice_uq" ON "invoice_documents" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_lines_invoice_position_uq" ON "invoice_lines" USING btree ("invoice_id","position");--> statement-breakpoint
CREATE INDEX "invoice_lines_org_item_idx" ON "invoice_lines" USING btree ("organization_id","catalog_item_id");--> statement-breakpoint
CREATE INDEX "invoice_lines_org_credited_idx" ON "invoice_lines" USING btree ("organization_id","credited_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_payments_cancels_uq" ON "invoice_payments" USING btree ("cancels_payment_id");--> statement-breakpoint
CREATE INDEX "invoice_payments_org_invoice_idx" ON "invoice_payments" USING btree ("organization_id","invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_org_number_uq" ON "invoices" USING btree ("organization_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_org_series_year_seq_uq" ON "invoices" USING btree ("organization_id","series","year","seq");--> statement-breakpoint
CREATE INDEX "invoices_org_updated_idx" ON "invoices" USING btree ("organization_id","updated_at");--> statement-breakpoint
CREATE INDEX "invoices_org_quote_idx" ON "invoices" USING btree ("organization_id","quote_id");--> statement-breakpoint
CREATE INDEX "invoices_org_credited_idx" ON "invoices" USING btree ("organization_id","credited_invoice_id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_signs" CHECK (CASE "stock_movements"."kind"::text
        WHEN 'RECEPTION' THEN "stock_movements"."physical_delta_milli" > 0 AND "stock_movements"."reserved_delta_milli" = 0
        WHEN 'RECOMPTE' THEN "stock_movements"."reserved_delta_milli" = 0
        WHEN 'RESERVATION' THEN "stock_movements"."physical_delta_milli" = 0 AND "stock_movements"."reserved_delta_milli" > 0
        WHEN 'LIBERATION' THEN "stock_movements"."physical_delta_milli" = 0 AND "stock_movements"."reserved_delta_milli" < 0
        WHEN 'SORTIE_RESERVEE' THEN "stock_movements"."physical_delta_milli" < 0 AND "stock_movements"."reserved_delta_milli" = "stock_movements"."physical_delta_milli"
        WHEN 'SORTIE_DIRECTE' THEN "stock_movements"."physical_delta_milli" < 0 AND "stock_movements"."reserved_delta_milli" = 0
        WHEN 'RETOUR_CLIENT' THEN "stock_movements"."physical_delta_milli" > 0 AND "stock_movements"."reserved_delta_milli" = 0
      END);--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_issued_has_hash" CHECK ("audit_logs"."action"::text NOT IN ('INVOICE_ISSUED', 'CREDIT_NOTE_ISSUED') OR ("audit_logs"."sha256" IS NOT NULL AND "audit_logs"."user_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT'));--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_siren" CHECK ("clients"."siren" IS NULL OR "clients"."siren" ~ '^[0-9]{9}$');--> statement-breakpoint
-- T2.3 (ADR-028) : partie écrite à la main. Droits minimaux, RLS forcée, facture émise figée, numéro venu du compteur.
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_credited_same_org_fk" FOREIGN KEY ("organization_id","credited_invoice_id") REFERENCES "public"."invoices"("organization_id","id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_corrects_same_org_fk" FOREIGN KEY ("organization_id","corrects_invoice_id") REFERENCES "public"."invoices"("organization_id","id");--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_credited_same_org_fk" FOREIGN KEY ("organization_id","credited_line_id") REFERENCES "public"."invoice_lines"("organization_id","id");--> statement-breakpoint
GRANT UPDATE (kind, siren) ON clients TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON invoice_settings TO timbak_app;--> statement-breakpoint
GRANT UPDATE (payment_days, late_penalty_text, discount_text, vat_number, vat_number_confirmed_at, share_capital_cents, registration, vat_on_debits, approved_center, updated_at) ON invoice_settings TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON invoices TO timbak_app;--> statement-breakpoint
GRANT UPDATE (status, client_id, quote_id, site, operation_date, purchase_order, payment_days, note, series, year, seq, number, issued_on, due_on,
  operation_nature, charges_vat, total_ht_cents, total_vat_cents, total_ttc_cents, company_snapshot, client_snapshot, mentions_snapshot,
  issued_by, issued_at, updated_at) ON invoices TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON invoice_lines TO timbak_app;--> statement-breakpoint
GRANT UPDATE (vat_bp, line_total_cents) ON invoice_lines TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON invoice_vat_totals TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON invoice_counters TO timbak_app;--> statement-breakpoint
GRANT UPDATE (last_seq) ON invoice_counters TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON invoice_documents TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON invoice_payments TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoice_settings', 'invoices', 'invoice_lines', 'invoice_vat_totals', 'invoice_counters', 'invoice_documents', 'invoice_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- Même politique que les devis (ADR-026) : bonne entreprise ET (dirigeant OU tâche de fond). Le salarié ne lit ni n'écrit rien.
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
END
$$;--> statement-breakpoint
-- Ajout seulement : PDF émis, totaux figés, paiements. Même pour le propriétaire, même en réplication.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoice_documents', 'invoice_vat_totals', 'invoice_payments'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_change');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['invoice_settings', 'invoices', 'invoice_lines', 'invoice_vat_totals', 'invoice_counters', 'invoice_documents', 'invoice_payments'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;--> statement-breakpoint
-- Compteurs : jamais supprimés, montent de 1 à chaque émission. Numéro de départ : une seule fois, par le dirigeant,
-- avant toute facture de cette série et de cette année.
CREATE FUNCTION invoice_counters_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Compteur de factures : jamais supprimé.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.start_set_at IS NULL THEN
      IF NEW.last_seq <> 1 THEN
        RAISE EXCEPTION 'Compteur de factures : une suite commence à 1 (ou au numéro de départ réglé par le dirigeant).';
      END IF;
    ELSE
      IF current_setting('app.role', true) IS DISTINCT FROM 'ADMIN' THEN
        RAISE EXCEPTION 'Compteur de factures : seul le dirigeant règle le numéro de départ.';
      END IF;
      IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.organization_id = NEW.organization_id AND i.series = NEW.series AND i.year = NEW.year) THEN
        RAISE EXCEPTION 'Compteur de factures : la numérotation de cette année a déjà commencé.';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.organization_id <> OLD.organization_id OR NEW.series <> OLD.series OR NEW.year <> OLD.year
     OR NEW.start_set_at IS DISTINCT FROM OLD.start_set_at OR NEW.last_seq <> OLD.last_seq + 1 THEN
    RAISE EXCEPTION 'Compteur de factures : il ne fait que monter de 1.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER invoice_counters_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_counters FOR EACH ROW EXECUTE FUNCTION invoice_counters_guard();--> statement-breakpoint
ALTER TABLE invoice_counters ENABLE ALWAYS TRIGGER invoice_counters_guard;--> statement-breakpoint
-- Facture figée dès l'émission : aucune transition après `EMISE`, aucune suppression. Une facture naît brouillon ;
-- l'émission est faite par le dirigeant connecté, en son nom, avec le rang que le compteur vient de donner.
CREATE FUNCTION invoices_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_last integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'BROUILLON' THEN
      RAISE EXCEPTION 'Une facture naît brouillon.';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'BROUILLON' THEN
      RAISE EXCEPTION 'Une facture émise ne se supprime jamais : la corriger par un avoir.';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'EMISE' THEN
    RAISE EXCEPTION 'Une facture émise ne se modifie pas : la corriger par un avoir.';
  END IF;
  IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id OR NEW.kind <> OLD.kind OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at OR NEW.credited_invoice_id IS DISTINCT FROM OLD.credited_invoice_id
     OR NEW.corrects_invoice_id IS DISTINCT FROM OLD.corrects_invoice_id THEN
    RAISE EXCEPTION 'Facture : identité non modifiable.';
  END IF;
  IF NEW.status = 'EMISE' THEN
    IF current_setting('app.role', true) IS DISTINCT FROM 'ADMIN'
       OR NEW.issued_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid THEN
      RAISE EXCEPTION 'Facture : seul le dirigeant connecté émet, en son nom.';
    END IF;
    SELECT c.last_seq INTO v_last FROM public.invoice_counters c
      WHERE c.organization_id = NEW.organization_id AND c.series = NEW.series AND c.year = NEW.year;
    IF v_last IS DISTINCT FROM NEW.seq THEN
      RAISE EXCEPTION 'Facture : le numéro doit venir du compteur.';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER invoices_frozen BEFORE INSERT OR UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_freeze();--> statement-breakpoint
ALTER TABLE invoices ENABLE ALWAYS TRIGGER invoices_frozen;--> statement-breakpoint
-- Lignes, totaux et PDF : écrits seulement tant que la facture est un brouillon (la facture est verrouillée en partage).
CREATE FUNCTION invoice_children_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_invoice uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  v_status invoice_status;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.invoice_id <> OLD.invoice_id OR NEW.organization_id <> OLD.organization_id) THEN
    RAISE EXCEPTION 'Ligne de facture : rattachement non modifiable.';
  END IF;
  SELECT status INTO v_status FROM public.invoices WHERE id = v_invoice FOR SHARE;
  IF v_status IS NOT NULL AND v_status <> 'BROUILLON' THEN
    RAISE EXCEPTION 'Une facture émise ne se modifie pas.';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint
CREATE TRIGGER invoice_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION invoice_children_guard();--> statement-breakpoint
ALTER TABLE invoice_lines ENABLE ALWAYS TRIGGER invoice_lines_guard;--> statement-breakpoint
CREATE TRIGGER invoice_vat_totals_guard BEFORE INSERT ON invoice_vat_totals FOR EACH ROW EXECUTE FUNCTION invoice_children_guard();--> statement-breakpoint
ALTER TABLE invoice_vat_totals ENABLE ALWAYS TRIGGER invoice_vat_totals_guard;--> statement-breakpoint
CREATE TRIGGER invoice_documents_guard BEFORE INSERT ON invoice_documents FOR EACH ROW EXECUTE FUNCTION invoice_children_guard();--> statement-breakpoint
ALTER TABLE invoice_documents ENABLE ALWAYS TRIGGER invoice_documents_guard;--> statement-breakpoint
-- Paiements : seulement sur une facture émise (pas un avoir) ; une annulation vise un paiement de la même facture,
-- du même montant, qui n'est pas lui-même une annulation (l'unicité interdit d'annuler deux fois).
CREATE FUNCTION invoice_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status invoice_status;
  v_kind invoice_kind;
  p record;
BEGIN
  SELECT status, kind INTO v_status, v_kind FROM public.invoices WHERE id = NEW.invoice_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'EMISE' OR v_kind IS DISTINCT FROM 'FACTURE' THEN
    RAISE EXCEPTION 'Un paiement se note sur une facture émise.';
  END IF;
  IF NEW.cancels_payment_id IS NOT NULL THEN
    SELECT invoice_id, amount_cents, cancels_payment_id INTO p FROM public.invoice_payments WHERE id = NEW.cancels_payment_id;
    IF p.invoice_id IS DISTINCT FROM NEW.invoice_id OR p.amount_cents IS DISTINCT FROM NEW.amount_cents OR p.cancels_payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'Annulation de paiement incohérente.';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER invoice_payments_guard BEFORE INSERT ON invoice_payments FOR EACH ROW EXECUTE FUNCTION invoice_payments_guard();--> statement-breakpoint
ALTER TABLE invoice_payments ENABLE ALWAYS TRIGGER invoice_payments_guard;
