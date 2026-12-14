CREATE TYPE "public"."deposit_mode" AS ENUM('DEVIS', 'POURCENTAGE', 'MONTANT');--> statement-breakpoint
ALTER TYPE "public"."invoice_kind" ADD VALUE 'ACOMPTE';--> statement-breakpoint
CREATE TABLE "invoice_deposit_deductions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"deposit_invoice_id" uuid NOT NULL,
	"deposit_number" text NOT NULL,
	"deposit_issued_on" date NOT NULL,
	"vat_bp" integer NOT NULL,
	"base_cents" bigint NOT NULL,
	"vat_cents" bigint NOT NULL,
	CONSTRAINT "invoice_deposit_deductions_values" CHECK ("invoice_deposit_deductions"."vat_bp" BETWEEN 0 AND 10000 AND "invoice_deposit_deductions"."base_cents" >= 0 AND "invoice_deposit_deductions"."vat_cents" >= 0 AND "invoice_deposit_deductions"."base_cents" + "invoice_deposit_deductions"."vat_cents" > 0),
	CONSTRAINT "invoice_deposit_deductions_number" CHECK ("invoice_deposit_deductions"."deposit_number" ~ '^F-[0-9]{4}-[0-9]{4,}$')
);
--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_kind_links";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_issued_fields";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "deposit_mode" "deposit_mode";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "deposit_value" bigint;--> statement-breakpoint
ALTER TABLE "invoice_deposit_deductions" ADD CONSTRAINT "invoice_deposit_deductions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_deposit_deductions" ADD CONSTRAINT "invoice_deposit_deductions_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_deposit_deductions" ADD CONSTRAINT "invoice_deposit_deductions_deposit_same_org_fk" FOREIGN KEY ("organization_id","deposit_invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_deposit_deductions_org_id_uq" ON "invoice_deposit_deductions" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_deposit_deductions_line_uq" ON "invoice_deposit_deductions" USING btree ("invoice_id","deposit_invoice_id","vat_bp");--> statement-breakpoint
CREATE INDEX "invoice_deposit_deductions_org_deposit_idx" ON "invoice_deposit_deductions" USING btree ("organization_id","deposit_invoice_id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_deposit" CHECK (("invoices"."kind"::text = 'ACOMPTE') = ("invoices"."deposit_mode" IS NOT NULL)
          AND CASE "invoices"."deposit_mode"::text
                WHEN 'DEVIS' THEN "invoices"."deposit_value" IS NULL
                WHEN 'POURCENTAGE' THEN "invoices"."deposit_value" BETWEEN 1 AND 10000
                WHEN 'MONTANT' THEN "invoices"."deposit_value" BETWEEN 1 AND 10000000000
                ELSE "invoices"."deposit_value" IS NULL
              END);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_kind_links" CHECK (("invoices"."kind"::text = 'AVOIR') = ("invoices"."credited_invoice_id" IS NOT NULL) AND ("invoices"."kind"::text <> 'AVOIR' OR ("invoices"."quote_id" IS NULL AND "invoices"."corrects_invoice_id" IS NULL))
          AND ("invoices"."kind"::text <> 'ACOMPTE' OR "invoices"."quote_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issued_fields" CHECK (CASE WHEN "invoices"."status" = 'BROUILLON' THEN
            "invoices"."series" IS NULL AND "invoices"."year" IS NULL AND "invoices"."seq" IS NULL AND "invoices"."number" IS NULL AND "invoices"."issued_on" IS NULL AND "invoices"."due_on" IS NULL
            AND "invoices"."total_ttc_cents" IS NULL AND "invoices"."company_snapshot" IS NULL AND "invoices"."issued_by" IS NULL AND "invoices"."issued_at" IS NULL
          ELSE
            "invoices"."series" IS NOT NULL AND "invoices"."series"::text = CASE "invoices"."kind"::text WHEN 'AVOIR' THEN 'A' ELSE 'F' END
            AND "invoices"."year" BETWEEN 2000 AND 2999 AND "invoices"."seq" >= 1
            AND "invoices"."number" = "invoices"."series"::text || '-' || "invoices"."year"::text || '-' || lpad("invoices"."seq"::text, greatest(4, char_length("invoices"."seq"::text)), '0')
            AND "invoices"."issued_on" IS NOT NULL AND extract(year FROM "invoices"."issued_on") = "invoices"."year" AND "invoices"."due_on" >= "invoices"."issued_on"
            AND "invoices"."operation_date" IS NOT NULL AND "invoices"."operation_date" <= "invoices"."issued_on" AND "invoices"."operation_nature" IS NOT NULL
            AND "invoices"."client_id" IS NOT NULL AND "invoices"."charges_vat" IS NOT NULL
            AND "invoices"."total_ht_cents" >= 0 AND "invoices"."total_vat_cents" >= 0 AND "invoices"."total_ttc_cents" = "invoices"."total_ht_cents" + "invoices"."total_vat_cents"
            AND "invoices"."total_ttc_cents" <= 10000000000 AND "invoices"."company_snapshot" IS NOT NULL AND "invoices"."client_snapshot" IS NOT NULL AND "invoices"."mentions_snapshot" IS NOT NULL
            AND "invoices"."issued_by" IS NOT NULL AND "invoices"."issued_at" IS NOT NULL
          END);--> statement-breakpoint
-- T2.3 étape 2 (ADR-029) : droits, RLS et verrous de la table des déductions. Comparaisons en texte : la valeur
-- `ACOMPTE` vient d'être ajoutée dans cette migration et ne peut pas encore servir comme constante d'énumération.
GRANT SELECT, INSERT ON invoice_deposit_deductions TO timbak_app;--> statement-breakpoint
GRANT UPDATE (deposit_mode, deposit_value) ON invoices TO timbak_app;--> statement-breakpoint
ALTER TABLE invoice_deposit_deductions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE invoice_deposit_deductions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY org_admin_or_system ON invoice_deposit_deductions FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
CREATE TRIGGER invoice_deposit_deductions_no_change BEFORE UPDATE OR DELETE ON invoice_deposit_deductions FOR EACH ROW EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE invoice_deposit_deductions ENABLE ALWAYS TRIGGER invoice_deposit_deductions_no_change;--> statement-breakpoint
CREATE TRIGGER invoice_deposit_deductions_no_truncate BEFORE TRUNCATE ON invoice_deposit_deductions FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE invoice_deposit_deductions ENABLE ALWAYS TRIGGER invoice_deposit_deductions_no_truncate;--> statement-breakpoint
-- Une déduction s'écrit sur une facture (pas un avoir ni un acompte) encore brouillon, et vise une facture d'acompte
-- émise du même devis, dont elle recopie le numéro et la date.
CREATE FUNCTION invoice_deposit_deductions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
  d record;
BEGIN
  SELECT status::text AS status, kind::text AS kind, quote_id INTO b FROM public.invoices WHERE id = NEW.invoice_id FOR SHARE;
  IF b.status IS DISTINCT FROM 'BROUILLON' OR b.kind IS DISTINCT FROM 'FACTURE' THEN
    RAISE EXCEPTION 'Déduction d''acompte : seulement sur une facture de solde en brouillon.';
  END IF;
  SELECT status::text AS status, kind::text AS kind, quote_id, number, issued_on INTO d FROM public.invoices WHERE id = NEW.deposit_invoice_id FOR SHARE;
  IF d.status IS DISTINCT FROM 'EMISE' OR d.kind IS DISTINCT FROM 'ACOMPTE' OR d.quote_id IS DISTINCT FROM b.quote_id
     OR d.number IS DISTINCT FROM NEW.deposit_number OR d.issued_on IS DISTINCT FROM NEW.deposit_issued_on THEN
    RAISE EXCEPTION 'Déduction d''acompte : une facture d''acompte émise du même devis.';
  END IF;
  -- Un acompte déjà annulé par un avoir émis ne se déduit plus.
  IF EXISTS (SELECT 1 FROM public.invoices a WHERE a.credited_invoice_id = NEW.deposit_invoice_id AND a.kind::text = 'AVOIR' AND a.status = 'EMISE') THEN
    RAISE EXCEPTION 'Déduction d''acompte : cet acompte est annulé par un avoir.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER invoice_deposit_deductions_guard BEFORE INSERT ON invoice_deposit_deductions FOR EACH ROW EXECUTE FUNCTION invoice_deposit_deductions_guard();--> statement-breakpoint
ALTER TABLE invoice_deposit_deductions ENABLE ALWAYS TRIGGER invoice_deposit_deductions_guard;--> statement-breakpoint
-- Paiements : aussi sur une facture d'acompte émise (jamais sur un avoir).
CREATE OR REPLACE FUNCTION invoice_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status invoice_status;
  v_kind text;
  p record;
BEGIN
  SELECT status, kind::text INTO v_status, v_kind FROM public.invoices WHERE id = NEW.invoice_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'EMISE' OR v_kind NOT IN ('FACTURE', 'ACOMPTE') OR v_kind IS NULL THEN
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
$$;
