CREATE TYPE "public"."pending_action_event" AS ENUM('CREATED', 'ADJUSTED', 'APPROVED', 'CANCELLED', 'EXECUTING', 'DONE', 'FAILED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."pending_action_kind" AS ENUM('EMAIL');--> statement-breakpoint
CREATE TYPE "public"."pending_action_outcome" AS ENUM('REFUSE', 'ERREUR', 'INCERTAIN');--> statement-breakpoint
CREATE TYPE "public"."pending_action_status" AS ENUM('PENDING_APPROVAL', 'APPROVED', 'EXECUTING', 'DONE', 'FAILED', 'REJECTED');--> statement-breakpoint
CREATE TABLE "pending_action_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"action_id" uuid NOT NULL,
	"event" "pending_action_event" NOT NULL,
	"user_id" uuid,
	"payload_sha256" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_action_events_sha256" CHECK ("pending_action_events"."payload_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "pending_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "pending_action_kind" NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_sha256" text NOT NULL,
	"status" "pending_action_status" DEFAULT 'PENDING_APPROVAL' NOT NULL,
	"approval_id" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"execute_at" timestamp with time zone,
	"outcome" "pending_action_outcome",
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_actions_sha256" CHECK ("pending_actions"."payload_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "pending_actions_source" CHECK (char_length("pending_actions"."source") BETWEEN 1 AND 40),
	CONSTRAINT "pending_actions_approval_fields" CHECK (CASE WHEN "pending_actions"."status" IN ('PENDING_APPROVAL', 'REJECTED')
            THEN "pending_actions"."approval_id" IS NULL AND "pending_actions"."approved_by" IS NULL AND "pending_actions"."approved_at" IS NULL AND "pending_actions"."execute_at" IS NULL
            ELSE "pending_actions"."approval_id" IS NOT NULL AND "pending_actions"."approved_by" IS NOT NULL AND "pending_actions"."approved_at" IS NOT NULL AND "pending_actions"."execute_at" IS NOT NULL END),
	CONSTRAINT "pending_actions_outcome" CHECK (("pending_actions"."status" = 'FAILED') = ("pending_actions"."outcome" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "pending_actions_org_id_uq" ON "pending_actions" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "pending_action_events" ADD CONSTRAINT "pending_action_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_action_events" ADD CONSTRAINT "pending_action_events_action_same_org_fk" FOREIGN KEY ("organization_id","action_id") REFERENCES "public"."pending_actions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_action_events" ADD CONSTRAINT "pending_action_events_user_same_org_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_approver_same_org_fk" FOREIGN KEY ("organization_id","approved_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pending_action_events_action_idx" ON "pending_action_events" USING btree ("organization_id","action_id","at");--> statement-breakpoint
CREATE INDEX "pending_actions_org_status_idx" ON "pending_actions" USING btree ("organization_id","status","created_at");--> statement-breakpoint
-- T1.2 : actions à valider (CLAUDE.md §6 niveau 2, ADR-010, ADR-022).
-- L'API lit, ajoute, et ne modifie que le statut et (au statut PENDING_APPROVAL) le contenu ; jamais de suppression.
GRANT SELECT, INSERT ON pending_actions, pending_action_events TO timbak_app;--> statement-breakpoint
GRANT UPDATE (payload, payload_sha256, status, approval_id, approved_by, approved_at, execute_at, outcome, updated_at) ON pending_actions TO timbak_app;--> statement-breakpoint
ALTER TABLE pending_actions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE pending_actions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE pending_action_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE pending_action_events FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Double condition : bonne entreprise ET (dirigeant OU worker). Un salarié ne lit ni n'écrit rien.
CREATE POLICY org_admin_or_system ON pending_actions FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
CREATE POLICY org_admin_or_system ON pending_action_events FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
-- Même pour le propriétaire : seules les transitions prévues ; contenu figé hors PENDING_APPROVAL ; aucune suppression.
CREATE FUNCTION pending_actions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Une action naît toujours « à valider » : seule une validation du dirigeant la fait avancer.
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING_APPROVAL' THEN
      RAISE EXCEPTION 'Une action naît « à valider ».';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Une action à valider ne se supprime pas.';
  END IF;
  IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id OR NEW.kind <> OLD.kind
     OR NEW.source <> OLD.source OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'L''identité d''une action à valider ne change pas.';
  END IF;
  IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.payload_sha256 <> OLD.payload_sha256 THEN
    IF OLD.status <> 'PENDING_APPROVAL' OR NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'Le contenu d''une action ne change qu''avant sa validation.';
    END IF;
    IF NEW.payload IS DISTINCT FROM OLD.payload AND NEW.payload_sha256 = OLD.payload_sha256 THEN
      RAISE EXCEPTION 'Le contenu d''une action change avec son empreinte.';
    END IF;
  END IF;
  -- Valider et annuler une validation : le dirigeant seul, en son propre nom (ADR-022).
  IF NEW.status <> OLD.status AND (NEW.status = 'APPROVED'
       OR (OLD.status = 'APPROVED' AND NEW.status = 'PENDING_APPROVAL')) THEN
    IF coalesce(current_setting('app.role', true), '') <> 'ADMIN' THEN
      RAISE EXCEPTION 'Seul le dirigeant valide ou annule une action.';
    END IF;
    IF NEW.status = 'APPROVED'
       AND NEW.approved_by::text IS DISTINCT FROM nullif(current_setting('app.user_id', true), '') THEN
      RAISE EXCEPTION 'Le dirigeant valide en son propre nom.';
    END IF;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('APPROVED', 'REJECTED'))
    OR (OLD.status = 'APPROVED' AND NEW.status IN ('PENDING_APPROVAL', 'EXECUTING'))
    OR (OLD.status = 'EXECUTING' AND NEW.status IN ('DONE', 'FAILED'))) THEN
    RAISE EXCEPTION 'Transition interdite : % vers %.', OLD.status, NEW.status;
  END IF;
  -- Une validation ne se réécrit pas en place : elle s'annule (retour à PENDING_APPROVAL) puis se refait.
  IF NEW.status = OLD.status AND OLD.status <> 'PENDING_APPROVAL' AND (
       NEW.approval_id IS DISTINCT FROM OLD.approval_id OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at
    OR NEW.outcome IS DISTINCT FROM OLD.outcome) THEN
    RAISE EXCEPTION 'Une action validée ne se modifie pas.';
  END IF;
  IF NEW.status IN ('EXECUTING', 'DONE', 'FAILED') AND NEW.approval_id IS DISTINCT FROM OLD.approval_id THEN
    RAISE EXCEPTION 'La validation d''une action en cours ne change pas.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER pending_actions_guarded BEFORE INSERT OR UPDATE OR DELETE ON pending_actions
  FOR EACH ROW EXECUTE FUNCTION pending_actions_guard();--> statement-breakpoint
CREATE TRIGGER pending_actions_no_truncate BEFORE TRUNCATE ON pending_actions
  FOR EACH STATEMENT EXECUTE FUNCTION pending_actions_guard();--> statement-breakpoint
ALTER TABLE pending_actions ENABLE ALWAYS TRIGGER pending_actions_guarded;--> statement-breakpoint
ALTER TABLE pending_actions ENABLE ALWAYS TRIGGER pending_actions_no_truncate;--> statement-breakpoint
CREATE FUNCTION pending_action_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'L''historique des actions est en ajout seulement.';
END
$$;--> statement-breakpoint
CREATE TRIGGER pending_action_events_no_change BEFORE UPDATE OR DELETE ON pending_action_events
  FOR EACH ROW EXECUTE FUNCTION pending_action_events_append_only();--> statement-breakpoint
CREATE TRIGGER pending_action_events_no_truncate BEFORE TRUNCATE ON pending_action_events
  FOR EACH STATEMENT EXECUTE FUNCTION pending_action_events_append_only();--> statement-breakpoint
ALTER TABLE pending_action_events ENABLE ALWAYS TRIGGER pending_action_events_no_change;--> statement-breakpoint
ALTER TABLE pending_action_events ENABLE ALWAYS TRIGGER pending_action_events_no_truncate;
--> statement-breakpoint
-- Filet de sécurité du worker (ADR-022) : seul passage qui voit toutes les entreprises. Les fonctions
-- appartiennent à `timbak_jobs` (ne peut pas se connecter, non exempté de RLS, politiques explicites) et ne
-- touchent qu'au statut : réveils perdus (lecture) et envois non confirmés (EXECUTING → FAILED/INCERTAIN).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_jobs') THEN
    CREATE ROLE timbak_jobs NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
ALTER ROLE timbak_jobs NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_jobs;--> statement-breakpoint
GRANT SELECT ON public.pending_actions TO timbak_jobs;--> statement-breakpoint
GRANT UPDATE (status, outcome, updated_at) ON public.pending_actions TO timbak_jobs;--> statement-breakpoint
GRANT INSERT ON public.pending_action_events TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.pending_actions FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE POLICY jobs_definer_update ON public.pending_actions FOR UPDATE TO timbak_jobs
  USING (status = 'EXECUTING') WITH CHECK (status = 'FAILED' AND outcome = 'INCERTAIN');--> statement-breakpoint
CREATE POLICY jobs_definer ON public.pending_action_events FOR INSERT TO timbak_jobs
  WITH CHECK (event = 'FAILED' AND user_id IS NULL);--> statement-breakpoint
CREATE SCHEMA actions_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA actions_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA actions_private TO timbak_app;--> statement-breakpoint
-- Actions validées dont l'heure d'envoi est dépassée depuis `p_before` : leur réveil a été perdu.
CREATE FUNCTION actions_private.lost_wakeups(p_before timestamptz)
RETURNS TABLE (org_id uuid, action_id uuid, approval_id uuid, execute_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT a.organization_id, a.id, a.approval_id, a.execute_at
  FROM public.pending_actions a
  WHERE a.status = 'APPROVED' AND a.execute_at < p_before
  ORDER BY a.execute_at
  LIMIT 500;
$$;--> statement-breakpoint
-- Actions « en cours » sans nouvelle depuis `p_before` : envoi non confirmé, jamais renvoyé automatiquement.
CREATE FUNCTION actions_private.mark_uncertain(p_before timestamptz, p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH stuck AS (
    UPDATE public.pending_actions a SET status = 'FAILED', outcome = 'INCERTAIN', updated_at = p_now
    WHERE a.status = 'EXECUTING' AND a.updated_at < p_before
    RETURNING a.organization_id, a.id, a.payload_sha256
  ), logged AS (
    INSERT INTO public.pending_action_events (organization_id, action_id, event, user_id, payload_sha256, at)
    SELECT s.organization_id, s.id, 'FAILED', NULL, s.payload_sha256, now() FROM stuck s
    RETURNING 1
  )
  SELECT count(*)::int INTO v_count FROM logged;
  RETURN v_count;
END
$$;--> statement-breakpoint
ALTER FUNCTION actions_private.lost_wakeups(timestamptz) OWNER TO timbak_jobs;--> statement-breakpoint
ALTER FUNCTION actions_private.mark_uncertain(timestamptz, timestamptz) OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA actions_private FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA actions_private TO timbak_app;
