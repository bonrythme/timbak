CREATE TABLE "field_report_transcripts" (
	"report_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" text DEFAULT 'A_FAIRE' NOT NULL,
	"text" text,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"next_retry_at" timestamp with time zone,
	"transcribed_at" timestamp with time zone,
	"manual_retry_at" timestamp with time zone,
	"audio_seconds" integer,
	"failure" text,
	"route_status" text,
	"route_attempts" smallint DEFAULT 0 NOT NULL,
	"route_claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_report_transcripts_status" CHECK ("field_report_transcripts"."status" IN ('A_FAIRE', 'EN_COURS', 'FAITE', 'ECHEC')),
	CONSTRAINT "field_report_transcripts_text" CHECK (("field_report_transcripts"."text" IS NOT NULL) = ("field_report_transcripts"."status" = 'FAITE') AND ("field_report_transcripts"."text" IS NULL OR char_length("field_report_transcripts"."text") <= 20000)),
	CONSTRAINT "field_report_transcripts_attempts" CHECK ("field_report_transcripts"."attempts" BETWEEN 0 AND 3 AND "field_report_transcripts"."route_attempts" BETWEEN 0 AND 3),
	CONSTRAINT "field_report_transcripts_failure" CHECK (("field_report_transcripts"."failure" IS NULL OR "field_report_transcripts"."failure" IN ('TROP_LONG', 'REFUS', 'INDISPONIBLE', 'DELAI')) AND ("field_report_transcripts"."failure" IS NULL OR "field_report_transcripts"."status" = 'ECHEC')),
	CONSTRAINT "field_report_transcripts_route" CHECK (("field_report_transcripts"."route_status" IS NULL OR "field_report_transcripts"."route_status" IN ('A_FAIRE', 'EN_COURS', 'FAITE', 'ECHEC')) AND (("field_report_transcripts"."route_status" IS NULL) = ("field_report_transcripts"."status" <> 'FAITE'))),
	CONSTRAINT "field_report_transcripts_done" CHECK (("field_report_transcripts"."transcribed_at" IS NOT NULL) = ("field_report_transcripts"."status" = 'FAITE'))
);
--> statement-breakpoint
CREATE TABLE "mission_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"mission_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"intent" text NOT NULL,
	"summary" text NOT NULL,
	"status_hint" text,
	"incident" boolean DEFAULT false NOT NULL,
	"catalog_item_id" uuid,
	"state" text DEFAULT 'PROPOSEE' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mission_suggestions_intent" CHECK ("mission_suggestions"."intent" IN ('STATUT', 'PREUVE', 'RESSOURCE', 'OPPORTUNITE')),
	CONSTRAINT "mission_suggestions_summary" CHECK (char_length("mission_suggestions"."summary") BETWEEN 1 AND 200 AND "mission_suggestions"."summary" !~ '[[:cntrl:]]'),
	CONSTRAINT "mission_suggestions_hint" CHECK ("mission_suggestions"."status_hint" IS NULL OR ("mission_suggestions"."status_hint" IN ('COMMENCEE', 'TERMINEE') AND "mission_suggestions"."intent" = 'STATUT')),
	CONSTRAINT "mission_suggestions_incident" CHECK (NOT "mission_suggestions"."incident" OR "mission_suggestions"."intent" = 'RESSOURCE'),
	CONSTRAINT "mission_suggestions_item" CHECK ("mission_suggestions"."catalog_item_id" IS NULL OR "mission_suggestions"."intent" = 'RESSOURCE'),
	CONSTRAINT "mission_suggestions_state" CHECK ("mission_suggestions"."state" IN ('PROPOSEE', 'FAITE', 'ECARTEE')),
	CONSTRAINT "mission_suggestions_decided" CHECK (("mission_suggestions"."state" = 'PROPOSEE') = ("mission_suggestions"."decided_at" IS NULL) AND ("mission_suggestions"."decided_at" IS NULL) = ("mission_suggestions"."decided_by" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "field_report_transcripts_org_id_uq" ON "field_report_transcripts" USING btree ("organization_id","report_id");--> statement-breakpoint
ALTER TABLE "field_report_transcripts" ADD CONSTRAINT "field_report_transcripts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_report_transcripts" ADD CONSTRAINT "field_report_transcripts_report_same_org_fk" FOREIGN KEY ("organization_id","report_id") REFERENCES "public"."field_reports"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_suggestions" ADD CONSTRAINT "mission_suggestions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_suggestions" ADD CONSTRAINT "mission_suggestions_mission_same_org_fk" FOREIGN KEY ("organization_id","mission_id") REFERENCES "public"."missions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_suggestions" ADD CONSTRAINT "mission_suggestions_transcript_same_org_fk" FOREIGN KEY ("organization_id","report_id") REFERENCES "public"."field_report_transcripts"("organization_id","report_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_suggestions" ADD CONSTRAINT "mission_suggestions_item_same_org_fk" FOREIGN KEY ("organization_id","catalog_item_id") REFERENCES "public"."catalog_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_suggestions" ADD CONSTRAINT "mission_suggestions_by_same_org_fk" FOREIGN KEY ("organization_id","decided_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "field_report_transcripts_work_idx" ON "field_report_transcripts" USING btree ("organization_id","status","route_status");--> statement-breakpoint
CREATE UNIQUE INDEX "mission_suggestions_report_uq" ON "mission_suggestions" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "mission_suggestions_mission_idx" ON "mission_suggestions" USING btree ("organization_id","mission_id","state");--> statement-breakpoint-- T3.2 étape 2 (ADR-040). Dirigeant : lit, et décide d'une proposition. Tâches de fond : écrivent. Salarié : rien
-- (aucune politique pour FIELD, exigence de Nicolas). Ni suppression ni troncature.
GRANT SELECT, INSERT ON field_report_transcripts TO timbak_app;--> statement-breakpoint
GRANT UPDATE (status, text, attempts, claimed_at, next_retry_at, transcribed_at, manual_retry_at, audio_seconds, failure, route_status, route_attempts, route_claimed_at) ON field_report_transcripts TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON mission_suggestions TO timbak_app;--> statement-breakpoint
GRANT UPDATE (state, decided_by, decided_at) ON mission_suggestions TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['field_report_transcripts', 'mission_suggestions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    EXECUTE format($p$CREATE POLICY org_admin_or_system_read ON %I FOR SELECT TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
    EXECUTE format($p$CREATE POLICY system_write ON %I FOR INSERT TO timbak_app
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM')$p$, t);
  END LOOP;
END
$$;--> statement-breakpoint
CREATE POLICY system_update ON field_report_transcripts FOR UPDATE TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM')
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM');--> statement-breakpoint
CREATE POLICY admin_decide ON mission_suggestions FOR UPDATE TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN');--> statement-breakpoint
-- Une transcription seulement pour un vocal ; une proposition seulement sur la mission de son vocal, une fois ;
-- le dirigeant ne change que la décision, une seule fois, en son nom.
CREATE FUNCTION field_transcript_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'field_report_transcripts : une ligne ne se supprime pas';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM field_reports r WHERE r.id = NEW.report_id AND r.organization_id = NEW.organization_id AND r.kind = 'VOCAL') THEN
    RAISE EXCEPTION 'field_report_transcripts : vocal introuvable';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER field_report_transcripts_guard BEFORE INSERT OR DELETE ON field_report_transcripts FOR EACH ROW EXECUTE FUNCTION field_transcript_guard();--> statement-breakpoint
ALTER TABLE field_report_transcripts ENABLE ALWAYS TRIGGER field_report_transcripts_guard;--> statement-breakpoint
CREATE FUNCTION mission_suggestion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'mission_suggestions : une proposition ne se supprime pas';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PROPOSEE' OR NOT EXISTS (SELECT 1 FROM field_reports r WHERE r.id = NEW.report_id AND r.organization_id = NEW.organization_id AND r.mission_id = NEW.mission_id) THEN
      RAISE EXCEPTION 'mission_suggestions : proposition hors de la mission de son vocal';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.mission_id, NEW.report_id, NEW.intent, NEW.summary, NEW.status_hint, NEW.incident, NEW.catalog_item_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.mission_id, OLD.report_id, OLD.intent, OLD.summary, OLD.status_hint, OLD.incident, OLD.catalog_item_id, OLD.created_at) THEN
    RAISE EXCEPTION 'mission_suggestions : seule la décision change';
  END IF;
  IF OLD.state <> 'PROPOSEE' OR NEW.state NOT IN ('FAITE', 'ECARTEE')
     OR NEW.decided_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mission_suggestions : décision déjà prise ou invalide';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER mission_suggestions_guard BEFORE INSERT OR UPDATE OR DELETE ON mission_suggestions FOR EACH ROW EXECUTE FUNCTION mission_suggestion_guard();--> statement-breakpoint
ALTER TABLE mission_suggestions ENABLE ALWAYS TRIGGER mission_suggestions_guard;--> statement-breakpoint
-- Liste des entreprises à parcourir par le passage « terrain » (accord de Nicolas du 15/12, même modèle que
-- `reminders_private`) : identifiants seulement. Trois cas : vocal de moins de 7 jours pas encore mis par écrit ;
-- vocal de moins de 7 jours mis par écrit mais pas encore rangé ; vocal mis par écrit depuis plus de 90 jours et pas
-- encore effacé. Le passage trie ensuite, entreprise par entreprise, sous RLS. Réservée à la tâche de fond (`SYSTEM`).
GRANT SELECT ON public.field_reports TO timbak_jobs;--> statement-breakpoint
GRANT SELECT ON public.field_report_transcripts TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.field_reports FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE POLICY jobs_definer ON public.field_report_transcripts FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE SCHEMA fieldjobs_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA fieldjobs_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA fieldjobs_private TO timbak_app;--> statement-breakpoint
CREATE FUNCTION fieldjobs_private.orgs_with_vocal_work(p_now timestamptz)
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé à la tâche de fond du terrain.';
  END IF;
  RETURN QUERY
    SELECT DISTINCT r.organization_id FROM public.field_reports r
    LEFT JOIN public.field_report_transcripts t ON t.report_id = r.id
    WHERE r.kind = 'VOCAL' AND r.purged_at IS NULL
      AND (
        (coalesce(t.manual_retry_at, r.received_at) > p_now - interval '7 days'
          AND (t.report_id IS NULL OR t.status IN ('A_FAIRE', 'EN_COURS') OR (t.status = 'FAITE' AND t.route_status IN ('A_FAIRE', 'EN_COURS'))))
        OR (t.status = 'FAITE' AND btrim(t.text) <> '' AND t.transcribed_at <= p_now - interval '90 days')
      )
    ORDER BY r.organization_id;
END
$$;--> statement-breakpoint
ALTER FUNCTION fieldjobs_private.orgs_with_vocal_work(timestamptz) OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA fieldjobs_private FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA fieldjobs_private TO timbak_app;
