ALTER TYPE "public"."audit_action" ADD VALUE 'BANK_IMPORTED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'BANK_IMPORT_WITHDRAWN';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'BANK_MATCHED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'BANK_UNMATCHED';--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity";--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT', 'BANK_IMPORT', 'BANK_MATCH'));--> statement-breakpoint

CREATE TYPE "public"."bank_format" AS ENUM('CSV', 'OFX', 'PDF');--> statement-breakpoint
CREATE TYPE "public"."bank_match_kind" AS ENUM('PAIEMENT_CREE', 'PAIEMENT_RELIE', 'RECETTE_SANS_FACTURE', 'URSSAF', 'TVA', 'IGNOREE');--> statement-breakpoint
CREATE TABLE "bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"last4" text,
	"csv_mapping" jsonb,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_accounts_name" CHECK (char_length(btrim("bank_accounts"."name")) BETWEEN 1 AND 60 AND "bank_accounts"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "bank_accounts_last4" CHECK ("bank_accounts"."last4" IS NULL OR "bank_accounts"."last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "bank_accounts_mapping" CHECK ("bank_accounts"."csv_mapping" IS NULL OR jsonb_typeof("bank_accounts"."csv_mapping") = 'object')
);
--> statement-breakpoint
CREATE TABLE "bank_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"format" "bank_format" NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"balance_cents" bigint,
	"balance_on" date,
	"line_count" integer NOT NULL,
	"cancels_import_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_imports_period" CHECK ("bank_imports"."period_end" >= "bank_imports"."period_start"),
	CONSTRAINT "bank_imports_balance" CHECK (("bank_imports"."balance_cents" IS NULL) = ("bank_imports"."balance_on" IS NULL) AND ("bank_imports"."balance_cents" IS NULL OR "bank_imports"."balance_cents" BETWEEN -10000000000 AND 10000000000)),
	CONSTRAINT "bank_imports_count" CHECK ("bank_imports"."line_count" >= 0 AND ("bank_imports"."cancels_import_id" IS NULL OR ("bank_imports"."line_count" = 0 AND "bank_imports"."balance_cents" IS NULL)))
);
--> statement-breakpoint
CREATE TABLE "bank_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"operation_on" date NOT NULL,
	"label" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"bank_ref" text,
	"fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_lines_amount" CHECK ("bank_lines"."amount_cents" <> 0 AND "bank_lines"."amount_cents" BETWEEN -10000000000 AND 10000000000),
	CONSTRAINT "bank_lines_texts" CHECK (char_length("bank_lines"."label") BETWEEN 1 AND 300 AND "bank_lines"."label" !~ '[[:cntrl:]]' AND ("bank_lines"."bank_ref" IS NULL OR (char_length("bank_lines"."bank_ref") BETWEEN 1 AND 120 AND "bank_lines"."bank_ref" !~ '[[:cntrl:]]')) AND char_length("bank_lines"."fingerprint") BETWEEN 1 AND 400)
);
--> statement-breakpoint
CREATE TABLE "bank_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"line_id" uuid,
	"kind" "bank_match_kind" NOT NULL,
	"payment_id" uuid,
	"receipt_entry_id" uuid,
	"declaration_id" uuid,
	"vat_paid_until" date,
	"cancels_match_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_matches_kind" CHECK (CASE "bank_matches"."kind"
        WHEN 'PAIEMENT_CREE' THEN "bank_matches"."line_id" IS NOT NULL AND "bank_matches"."payment_id" IS NOT NULL AND "bank_matches"."receipt_entry_id" IS NULL AND "bank_matches"."declaration_id" IS NULL AND "bank_matches"."vat_paid_until" IS NULL
        WHEN 'PAIEMENT_RELIE' THEN "bank_matches"."line_id" IS NOT NULL AND "bank_matches"."payment_id" IS NOT NULL AND "bank_matches"."receipt_entry_id" IS NULL AND "bank_matches"."declaration_id" IS NULL AND "bank_matches"."vat_paid_until" IS NULL
        WHEN 'RECETTE_SANS_FACTURE' THEN "bank_matches"."line_id" IS NOT NULL AND "bank_matches"."payment_id" IS NULL AND "bank_matches"."receipt_entry_id" IS NOT NULL AND "bank_matches"."declaration_id" IS NULL AND "bank_matches"."vat_paid_until" IS NULL
        WHEN 'URSSAF' THEN "bank_matches"."payment_id" IS NULL AND "bank_matches"."receipt_entry_id" IS NULL AND "bank_matches"."declaration_id" IS NOT NULL AND "bank_matches"."vat_paid_until" IS NULL
        WHEN 'TVA' THEN "bank_matches"."payment_id" IS NULL AND "bank_matches"."receipt_entry_id" IS NULL AND "bank_matches"."declaration_id" IS NULL AND "bank_matches"."vat_paid_until" IS NOT NULL
        WHEN 'IGNOREE' THEN "bank_matches"."line_id" IS NOT NULL AND "bank_matches"."payment_id" IS NULL AND "bank_matches"."receipt_entry_id" IS NULL AND "bank_matches"."declaration_id" IS NULL AND "bank_matches"."vat_paid_until" IS NULL
      END)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "urssaf_declarations_org_id_uq" ON "urssaf_declarations" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_accounts_org_id_uq" ON "bank_accounts" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_imports_org_id_uq" ON "bank_imports" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_imports_cancels_uq" ON "bank_imports" USING btree ("cancels_import_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_lines_org_id_uq" ON "bank_lines" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_matches_org_id_uq" ON "bank_matches" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_matches_cancels_uq" ON "bank_matches" USING btree ("cancels_match_id");
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_account_same_org_fk" FOREIGN KEY ("organization_id","account_id") REFERENCES "public"."bank_accounts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_cancels_same_org_fk" FOREIGN KEY ("organization_id","cancels_import_id") REFERENCES "public"."bank_imports"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_import_same_org_fk" FOREIGN KEY ("organization_id","import_id") REFERENCES "public"."bank_imports"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_account_same_org_fk" FOREIGN KEY ("organization_id","account_id") REFERENCES "public"."bank_accounts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_line_same_org_fk" FOREIGN KEY ("organization_id","line_id") REFERENCES "public"."bank_lines"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_payment_same_org_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "public"."invoice_payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_receipt_same_org_fk" FOREIGN KEY ("organization_id","receipt_entry_id") REFERENCES "public"."receipt_entries"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_declaration_same_org_fk" FOREIGN KEY ("organization_id","declaration_id") REFERENCES "public"."urssaf_declarations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_cancels_same_org_fk" FOREIGN KEY ("organization_id","cancels_match_id") REFERENCES "public"."bank_matches"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_imports_account_idx" ON "bank_imports" USING btree ("organization_id","account_id");--> statement-breakpoint
CREATE INDEX "bank_lines_account_date_idx" ON "bank_lines" USING btree ("organization_id","account_id","operation_on");--> statement-breakpoint
CREATE INDEX "bank_matches_line_idx" ON "bank_matches" USING btree ("line_id");--> statement-breakpoint
CREATE INDEX "bank_matches_payment_idx" ON "bank_matches" USING btree ("payment_id");--> statement-breakpoint
-- T2.4 étape 2 (ADR-031). Tables d'entreprise : bonne entreprise ET dirigeant seulement (aucune tâche de fond
-- n'écrit la banque) ; le salarié ne lit ni n'écrit rien. Ajout seulement, sauf le nom et les réglages d'un compte.
GRANT SELECT, INSERT ON bank_accounts, bank_imports, bank_lines, bank_matches TO timbak_app;--> statement-breakpoint
GRANT UPDATE (name, csv_mapping, updated_at) ON bank_accounts TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_accounts', 'bank_imports', 'bank_lines', 'bank_matches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY org_admin ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')$p$, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['bank_imports', 'bank_lines', 'bank_matches'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_change');
  END LOOP;
END
$$;--> statement-breakpoint
-- Compte : jamais supprimé ; seuls le nom et les réglages de lecture changent.
CREATE FUNCTION bank_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%) : un compte ne se supprime pas.', TG_TABLE_NAME;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.last4 IS DISTINCT FROM OLD.last4
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Seuls le nom et les réglages de lecture d''un compte se modifient.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER bank_accounts_guard BEFORE UPDATE OR DELETE ON bank_accounts FOR EACH ROW EXECUTE FUNCTION bank_accounts_guard();--> statement-breakpoint
ALTER TABLE bank_accounts ENABLE ALWAYS TRIGGER bank_accounts_guard;--> statement-breakpoint
-- Retrait d'un import : même compte, même format et période, d'un import qui n'est pas lui-même un retrait.
CREATE FUNCTION bank_imports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i record;
BEGIN
  IF NEW.cancels_import_id IS NOT NULL THEN
    SELECT account_id, format, period_start, period_end, cancels_import_id INTO i FROM public.bank_imports WHERE id = NEW.cancels_import_id;
    IF i.account_id IS DISTINCT FROM NEW.account_id OR i.format IS DISTINCT FROM NEW.format OR i.period_start IS DISTINCT FROM NEW.period_start
       OR i.period_end IS DISTINCT FROM NEW.period_end OR i.cancels_import_id IS NOT NULL THEN
      RAISE EXCEPTION 'Retrait d''import incohérent.';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER bank_imports_guard BEFORE INSERT ON bank_imports FOR EACH ROW EXECUTE FUNCTION bank_imports_guard();--> statement-breakpoint
ALTER TABLE bank_imports ENABLE ALWAYS TRIGGER bank_imports_guard;--> statement-breakpoint
-- Une opération appartient à un import (pas un retrait) du même compte.
CREATE FUNCTION bank_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i record;
BEGIN
  SELECT account_id, cancels_import_id INTO i FROM public.bank_imports WHERE id = NEW.import_id;
  IF i.account_id IS DISTINCT FROM NEW.account_id OR i.cancels_import_id IS NOT NULL THEN
    RAISE EXCEPTION 'Opération hors de son relevé.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER bank_lines_guard BEFORE INSERT ON bank_lines FOR EACH ROW EXECUTE FUNCTION bank_lines_guard();--> statement-breakpoint
ALTER TABLE bank_lines ENABLE ALWAYS TRIGGER bank_lines_guard;--> statement-breakpoint
-- Pointages. Une annulation reprend exactement le pointage annulé (pas une annulation). Sinon : au plus un pointage
-- vivant par opération, par paiement et par déclaration, sous verrou pour que deux clics simultanés ne passent pas.
CREATE FUNCTION bank_matches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m record;
BEGIN
  IF NEW.cancels_match_id IS NOT NULL THEN
    SELECT * INTO m FROM public.bank_matches WHERE id = NEW.cancels_match_id;
    IF m.kind IS DISTINCT FROM NEW.kind OR m.line_id IS DISTINCT FROM NEW.line_id OR m.payment_id IS DISTINCT FROM NEW.payment_id
       OR m.receipt_entry_id IS DISTINCT FROM NEW.receipt_entry_id OR m.declaration_id IS DISTINCT FROM NEW.declaration_id
       OR m.vat_paid_until IS DISTINCT FROM NEW.vat_paid_until OR m.cancels_match_id IS NOT NULL THEN
      RAISE EXCEPTION 'Annulation de pointage incohérente.';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.line_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('bank_line:' || NEW.line_id::text, 0));
    IF EXISTS (SELECT 1 FROM public.bank_matches x WHERE x.line_id = NEW.line_id AND x.cancels_match_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM public.bank_matches c WHERE c.cancels_match_id = x.id)) THEN
      RAISE EXCEPTION 'Opération déjà pointée.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bank_lines l JOIN public.bank_imports i ON i.id = l.import_id
               WHERE l.id = NEW.line_id AND EXISTS (SELECT 1 FROM public.bank_imports w WHERE w.cancels_import_id = i.id)) THEN
      RAISE EXCEPTION 'Opération d''un relevé retiré.';
    END IF;
  END IF;
  IF NEW.payment_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('bank_payment:' || NEW.payment_id::text, 0));
    IF EXISTS (SELECT 1 FROM public.bank_matches x WHERE x.payment_id = NEW.payment_id AND x.cancels_match_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM public.bank_matches c WHERE c.cancels_match_id = x.id)) THEN
      RAISE EXCEPTION 'Paiement déjà pointé.';
    END IF;
  END IF;
  IF NEW.declaration_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('bank_declaration:' || NEW.declaration_id::text, 0));
    IF EXISTS (SELECT 1 FROM public.bank_matches x WHERE x.declaration_id = NEW.declaration_id AND x.cancels_match_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM public.bank_matches c WHERE c.cancels_match_id = x.id)) THEN
      RAISE EXCEPTION 'Période URSSAF déjà notée payée.';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER bank_matches_guard BEFORE INSERT ON bank_matches FOR EACH ROW EXECUTE FUNCTION bank_matches_guard();--> statement-breakpoint
ALTER TABLE bank_matches ENABLE ALWAYS TRIGGER bank_matches_guard;
