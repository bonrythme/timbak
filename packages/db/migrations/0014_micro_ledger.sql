CREATE TYPE "public"."declaration_period" AS ENUM('MENSUELLE', 'TRIMESTRIELLE');--> statement-breakpoint
CREATE TYPE "public"."receipt_kind" AS ENUM('RECETTE', 'REMBOURSEMENT');--> statement-breakpoint
CREATE TYPE "public"."threshold_activity" AS ENUM('VENTE', 'SERVICES');--> statement-breakpoint
CREATE TYPE "public"."threshold_kind" AS ENUM('TVA_FRANCHISE_BASE', 'TVA_FRANCHISE_MAJORE', 'MICRO_PLAFOND');--> statement-breakpoint
CREATE TABLE "receipt_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "receipt_kind" NOT NULL,
	"received_on" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"method" "payment_method" NOT NULL,
	"nature" "line_nature" NOT NULL,
	"client_label" text,
	"invoice_id" uuid,
	"reference" text,
	"cancels_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipt_entries_amount" CHECK ("receipt_entries"."amount_cents" BETWEEN 1 AND 10000000000),
	CONSTRAINT "receipt_entries_texts" CHECK (("receipt_entries"."client_label" IS NULL OR (char_length("receipt_entries"."client_label") BETWEEN 1 AND 120 AND "receipt_entries"."client_label" !~ '[[:cntrl:]]')) AND ("receipt_entries"."reference" IS NULL OR (char_length("receipt_entries"."reference") BETWEEN 1 AND 60 AND "receipt_entries"."reference" !~ '[[:cntrl:]]'))),
	CONSTRAINT "receipt_entries_invoice" CHECK (("receipt_entries"."kind" = 'REMBOURSEMENT') = ("receipt_entries"."invoice_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "tax_thresholds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "threshold_kind" NOT NULL,
	"territory" "territory" NOT NULL,
	"activity" "threshold_activity" NOT NULL,
	"effective_from" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"label" text NOT NULL,
	"source_url" text NOT NULL,
	"verified_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_thresholds_version_unique" UNIQUE("kind","territory","activity","effective_from"),
	CONSTRAINT "tax_thresholds_amount" CHECK ("tax_thresholds"."amount_cents" > 0),
	CONSTRAINT "tax_thresholds_source_https" CHECK ("tax_thresholds"."source_url" ~ '^https://[^/[:space:]]+\.[^/[:space:]]+'),
	CONSTRAINT "tax_thresholds_label_not_blank" CHECK (btrim("tax_thresholds"."label") <> '')
);
--> statement-breakpoint
CREATE TABLE "urssaf_declarations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"declared_on" date NOT NULL,
	"figures" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "urssaf_declarations_period_uq" UNIQUE("organization_id","period_start"),
	CONSTRAINT "urssaf_declarations_period" CHECK ("urssaf_declarations"."period_end" >= "urssaf_declarations"."period_start" AND "urssaf_declarations"."declared_on" >= "urssaf_declarations"."period_start"),
	CONSTRAINT "urssaf_declarations_figures" CHECK (jsonb_typeof("urssaf_declarations"."figures") = 'object')
);
--> statement-breakpoint
ALTER TABLE "organization_tax_settings" ADD COLUMN "declaration_period" "declaration_period";--> statement-breakpoint
ALTER TABLE "organization_tax_settings" ADD COLUMN "second_micro_activity" "tax_activity_type";--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_entries_org_id_uq" ON "receipt_entries" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "receipt_entries" ADD CONSTRAINT "receipt_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_entries" ADD CONSTRAINT "receipt_entries_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_entries" ADD CONSTRAINT "receipt_entries_cancels_same_org_fk" FOREIGN KEY ("organization_id","cancels_entry_id") REFERENCES "public"."receipt_entries"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_entries" ADD CONSTRAINT "receipt_entries_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urssaf_declarations" ADD CONSTRAINT "urssaf_declarations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urssaf_declarations" ADD CONSTRAINT "urssaf_declarations_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_entries_cancels_uq" ON "receipt_entries" USING btree ("cancels_entry_id");--> statement-breakpoint
CREATE INDEX "receipt_entries_org_date_idx" ON "receipt_entries" USING btree ("organization_id","received_on");--> statement-breakpoint
ALTER TABLE "organization_tax_settings" ADD CONSTRAINT "tax_settings_second_activity" CHECK ((NOT "organization_tax_settings"."is_micro" AND "organization_tax_settings"."declaration_period" IS NULL AND "organization_tax_settings"."second_micro_activity" IS NULL)
          OR ("organization_tax_settings"."is_micro" AND ("organization_tax_settings"."second_micro_activity" IS NULL
            OR ("organization_tax_settings"."micro_activity" = 'VENTE' AND "organization_tax_settings"."second_micro_activity" IN ('SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV'))
            OR ("organization_tax_settings"."second_micro_activity" = 'VENTE' AND "organization_tax_settings"."micro_activity" IN ('SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV')))));--> statement-breakpoint
-- T2.4 étape 1 (ADR-030). Tables d'entreprise : même politique que les factures (bonne entreprise ET dirigeant ou
-- tâche de fond) ; le salarié ne lit ni n'écrit rien. Ajout seulement, même pour le propriétaire.
GRANT SELECT, INSERT ON receipt_entries TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON urssaf_declarations TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['receipt_entries', 'urssaf_declarations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_change');
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;--> statement-breakpoint
-- Une annulation reprend exactement l'écriture annulée (qui n'est pas elle-même une annulation) ; un remboursement
-- vise une facture ou un acompte émis.
CREATE FUNCTION receipt_entries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  e record;
  v record;
BEGIN
  IF NEW.cancels_entry_id IS NOT NULL THEN
    SELECT kind, amount_cents, invoice_id, cancels_entry_id INTO e FROM public.receipt_entries WHERE id = NEW.cancels_entry_id;
    IF e.kind IS DISTINCT FROM NEW.kind OR e.amount_cents IS DISTINCT FROM NEW.amount_cents OR e.invoice_id IS DISTINCT FROM NEW.invoice_id OR e.cancels_entry_id IS NOT NULL THEN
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
$$;--> statement-breakpoint
CREATE TRIGGER receipt_entries_guard BEFORE INSERT ON receipt_entries FOR EACH ROW EXECUTE FUNCTION receipt_entries_guard();--> statement-breakpoint
ALTER TABLE receipt_entries ENABLE ALWAYS TRIGGER receipt_entries_guard;--> statement-breakpoint
-- Seuils : référence commune, lecture seule pour l'API, ajout seulement (comme tax_rates, ADR-020).
GRANT SELECT ON tax_thresholds TO timbak_app;--> statement-breakpoint
ALTER TABLE tax_thresholds ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE tax_thresholds FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY reference_read ON tax_thresholds FOR SELECT TO timbak_app USING (true);--> statement-breakpoint
CREATE TRIGGER tax_thresholds_no_update_delete BEFORE UPDATE OR DELETE ON tax_thresholds FOR EACH ROW EXECUTE FUNCTION tax_rates_append_only();--> statement-breakpoint
CREATE TRIGGER tax_thresholds_no_truncate BEFORE TRUNCATE ON tax_thresholds FOR EACH STATEMENT EXECUTE FUNCTION tax_rates_append_only();--> statement-breakpoint
ALTER TABLE tax_thresholds ENABLE ALWAYS TRIGGER tax_thresholds_no_update_delete;--> statement-breakpoint
ALTER TABLE tax_thresholds ENABLE ALWAYS TRIGGER tax_thresholds_no_truncate;--> statement-breakpoint
-- Seuils confirmés par Nicolas le 14/12/2026 : identiques à THRESHOLDS (packages/shared/src/micro/thresholds-data.ts),
-- ce que vérifie micro-schema.integration.test.ts. Guyane et Mayotte : hors TVA, plafond micro seulement.
INSERT INTO tax_thresholds (kind, territory, activity, effective_from, amount_cents, label, source_url, verified_on) VALUES
  ('TVA_FRANCHISE_BASE', 'FR_METRO', 'VENTE', '2025-01-01', 8500000, 'Franchise de TVA, ventes : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'FR_METRO', 'VENTE', '2025-01-01', 9350000, 'Franchise de TVA, ventes : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_BASE', 'FR_METRO', 'SERVICES', '2025-01-01', 3750000, 'Franchise de TVA, services : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'FR_METRO', 'SERVICES', '2025-01-01', 4125000, 'Franchise de TVA, services : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_BASE', 'REUNION', 'VENTE', '2025-01-01', 8500000, 'Franchise de TVA, ventes : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'REUNION', 'VENTE', '2025-01-01', 9350000, 'Franchise de TVA, ventes : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_BASE', 'REUNION', 'SERVICES', '2025-01-01', 3750000, 'Franchise de TVA, services : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'REUNION', 'SERVICES', '2025-01-01', 4125000, 'Franchise de TVA, services : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_BASE', 'GUADELOUPE', 'VENTE', '2025-01-01', 8500000, 'Franchise de TVA, ventes : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'GUADELOUPE', 'VENTE', '2025-01-01', 9350000, 'Franchise de TVA, ventes : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_BASE', 'GUADELOUPE', 'SERVICES', '2025-01-01', 3750000, 'Franchise de TVA, services : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'GUADELOUPE', 'SERVICES', '2025-01-01', 4125000, 'Franchise de TVA, services : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_BASE', 'MARTINIQUE', 'VENTE', '2025-01-01', 8500000, 'Franchise de TVA, ventes : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'MARTINIQUE', 'VENTE', '2025-01-01', 9350000, 'Franchise de TVA, ventes : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_BASE', 'MARTINIQUE', 'SERVICES', '2025-01-01', 3750000, 'Franchise de TVA, services : seuil de base', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('TVA_FRANCHISE_MAJORE', 'MARTINIQUE', 'SERVICES', '2025-01-01', 4125000, 'Franchise de TVA, services : seuil majoré', 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01', '2026-12-14'),
  ('MICRO_PLAFOND', 'FR_METRO', 'VENTE', '2026-01-01', 20310000, 'Plafond micro-entreprise, ventes (et global)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'FR_METRO', 'SERVICES', '2026-01-01', 8360000, 'Plafond micro-entreprise, services', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'REUNION', 'VENTE', '2026-01-01', 20310000, 'Plafond micro-entreprise, ventes (et global)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'REUNION', 'SERVICES', '2026-01-01', 8360000, 'Plafond micro-entreprise, services', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'GUADELOUPE', 'VENTE', '2026-01-01', 20310000, 'Plafond micro-entreprise, ventes (et global)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'GUADELOUPE', 'SERVICES', '2026-01-01', 8360000, 'Plafond micro-entreprise, services', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'MARTINIQUE', 'VENTE', '2026-01-01', 20310000, 'Plafond micro-entreprise, ventes (et global)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'MARTINIQUE', 'SERVICES', '2026-01-01', 8360000, 'Plafond micro-entreprise, services', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'GUYANE', 'VENTE', '2026-01-01', 20310000, 'Plafond micro-entreprise, ventes (et global)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'GUYANE', 'SERVICES', '2026-01-01', 8360000, 'Plafond micro-entreprise, services', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'MAYOTTE', 'VENTE', '2026-01-01', 20310000, 'Plafond micro-entreprise, ventes (et global)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14'),
  ('MICRO_PLAFOND', 'MAYOTTE', 'SERVICES', '2026-01-01', 8360000, 'Plafond micro-entreprise, services', 'https://entreprendre.service-public.gouv.fr/vosdroits/F32353', '2026-12-14');
