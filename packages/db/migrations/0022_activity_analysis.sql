CREATE TYPE "public"."activity_insight_outcome" AS ENUM('EN_COURS', 'OK', 'REJETE', 'ECHEC');--> statement-breakpoint
CREATE TABLE "activity_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"figures_sha256" text NOT NULL,
	"outcome" "activity_insight_outcome" NOT NULL,
	"attempt_id" uuid,
	"insights" jsonb,
	"model" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_insights_period" CHECK ("activity_insights"."period_end" >= "activity_insights"."period_start"),
	CONSTRAINT "activity_insights_sha" CHECK ("activity_insights"."figures_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "activity_insights_outcome" CHECK (("activity_insights"."outcome" = 'EN_COURS') = ("activity_insights"."attempt_id" IS NULL) AND ("activity_insights"."outcome" = 'OK') = ("activity_insights"."insights" IS NOT NULL)),
	CONSTRAINT "activity_insights_model" CHECK ("activity_insights"."model" IS NULL OR char_length("activity_insights"."model") BETWEEN 1 AND 80)
);
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "purchase_price_ht_cents" integer;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "cost_frozen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_insights" ADD CONSTRAINT "activity_insights_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_insights" ADD CONSTRAINT "activity_insights_user_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_insights_org_id_uq" ON "activity_insights" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "activity_insights_attempt_uq" ON "activity_insights" USING btree ("attempt_id");--> statement-breakpoint
CREATE INDEX "activity_insights_lookup_idx" ON "activity_insights" USING btree ("organization_id","period_start","figures_sha256");--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_cost" CHECK ("invoice_lines"."purchase_price_ht_cents" IS NULL OR ("invoice_lines"."cost_frozen" AND "invoice_lines"."purchase_price_ht_cents" BETWEEN 0 AND 100000000));--> statement-breakpoint
ALTER TABLE "activity_insights" ADD CONSTRAINT "activity_insights_attempt_same_org_fk" FOREIGN KEY ("organization_id","attempt_id") REFERENCES "public"."activity_insights"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Prix d'achat figé à l'émission, comme vat_bp / line_total_cents (gel des lignes émises : invoice_children_guard).
GRANT UPDATE (purchase_price_ht_cents, cost_frozen) ON invoice_lines TO timbak_app;--> statement-breakpoint
-- T2.6 (ADR-036) : constats de l'assistant, dirigeant seul (ni salarié, ni tâche de fond), ajout seulement.
GRANT SELECT, INSERT ON activity_insights TO timbak_app;--> statement-breakpoint
ALTER TABLE activity_insights ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE activity_insights FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY org_admin ON activity_insights FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN');--> statement-breakpoint
CREATE TRIGGER activity_insights_no_change BEFORE UPDATE OR DELETE ON activity_insights FOR EACH ROW EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE activity_insights ENABLE ALWAYS TRIGGER activity_insights_no_change;--> statement-breakpoint
CREATE TRIGGER activity_insights_no_truncate BEFORE TRUNCATE ON activity_insights FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE activity_insights ENABLE ALWAYS TRIGGER activity_insights_no_truncate;--> statement-breakpoint
-- Une fin se rattache à un essai (EN_COURS) de la même période et des mêmes chiffres.
CREATE FUNCTION activity_insights_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a record;
BEGIN
  IF NEW.attempt_id IS NOT NULL THEN
    SELECT outcome, period_start, period_end, figures_sha256 INTO a FROM public.activity_insights WHERE id = NEW.attempt_id;
    IF a.outcome IS DISTINCT FROM 'EN_COURS' OR a.period_start <> NEW.period_start OR a.period_end <> NEW.period_end OR a.figures_sha256 <> NEW.figures_sha256 THEN
      RAISE EXCEPTION 'Constat : essai incohérent.';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER activity_insights_guard BEFORE INSERT ON activity_insights FOR EACH ROW EXECUTE FUNCTION activity_insights_guard();--> statement-breakpoint
ALTER TABLE activity_insights ENABLE ALWAYS TRIGGER activity_insights_guard;
