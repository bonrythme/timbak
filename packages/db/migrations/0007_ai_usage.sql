CREATE TYPE "public"."ai_provider" AS ENUM('MISTRAL', 'GLADIA');--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" "ai_provider" NOT NULL,
	"model" text NOT NULL,
	"task" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"audio_seconds" integer DEFAULT 0 NOT NULL,
	"price_version" text NOT NULL,
	CONSTRAINT "ai_usage_counts" CHECK ("ai_usage"."input_tokens" >= 0 AND "ai_usage"."output_tokens" >= 0 AND "ai_usage"."audio_seconds" >= 0),
	CONSTRAINT "ai_usage_text_lengths" CHECK (char_length("ai_usage"."model") BETWEEN 1 AND 80 AND char_length("ai_usage"."task") BETWEEN 1 AND 40 AND char_length("ai_usage"."price_version") BETWEEN 1 AND 20)
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_org_created_idx" ON "ai_usage" USING btree ("organization_id","created_at");--> statement-breakpoint
-- T1.3 : consommation de l'assistant (ADR-011, ADR-023). L'API lit et ajoute ; jamais de modification ni de suppression.
GRANT SELECT, INSERT ON ai_usage TO timbak_app;--> statement-breakpoint
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ai_usage FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Lecture : bonne entreprise ET (dirigeant OU tâche de fond). Écriture : bonne entreprise ET tâche de fond seulement
-- (les appels à l'assistant passent par le serveur). Un salarié ne lit ni n'écrit rien.
CREATE POLICY org_admin_read_system_write ON ai_usage FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM');--> statement-breakpoint
CREATE FUNCTION ai_usage_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La consommation de l''assistant est en ajout seulement.';
END
$$;--> statement-breakpoint
CREATE TRIGGER ai_usage_no_change BEFORE UPDATE OR DELETE ON ai_usage
  FOR EACH ROW EXECUTE FUNCTION ai_usage_append_only();--> statement-breakpoint
CREATE TRIGGER ai_usage_no_truncate BEFORE TRUNCATE ON ai_usage
  FOR EACH STATEMENT EXECUTE FUNCTION ai_usage_append_only();--> statement-breakpoint
ALTER TABLE ai_usage ENABLE ALWAYS TRIGGER ai_usage_no_change;--> statement-breakpoint
ALTER TABLE ai_usage ENABLE ALWAYS TRIGGER ai_usage_no_truncate;
