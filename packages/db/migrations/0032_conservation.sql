ALTER TYPE "public"."audit_action" ADD VALUE 'CLIENT_ANONYMIZED';--> statement-breakpoint
CREATE TABLE "conservation_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_on" date NOT NULL,
	"purge_on" date NOT NULL,
	"items" jsonb NOT NULL,
	"email_status" text DEFAULT 'A_ENVOYER' NOT NULL,
	"email_attempts" smallint DEFAULT 0 NOT NULL,
	"emailed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conservation_notices_status" CHECK ("conservation_notices"."email_status" IN ('A_ENVOYER', 'ENVOYE', 'ECHEC', 'ABANDON')),
	CONSTRAINT "conservation_notices_emailed" CHECK (("conservation_notices"."email_status" = 'ENVOYE') = ("conservation_notices"."emailed_at" IS NOT NULL)),
	CONSTRAINT "conservation_notices_attempts" CHECK ("conservation_notices"."email_attempts" BETWEEN 0 AND 30),
	CONSTRAINT "conservation_notices_end" CHECK (NOT ("conservation_notices"."cancelled_at" IS NOT NULL AND "conservation_notices"."done_at" IS NOT NULL)),
	CONSTRAINT "conservation_notices_dates" CHECK ("conservation_notices"."purge_on" >= "conservation_notices"."created_on" + 30),
	CONSTRAINT "conservation_notices_items" CHECK (jsonb_typeof("conservation_notices"."items") = 'array' AND jsonb_array_length("conservation_notices"."items") BETWEEN 1 AND 500 AND octet_length("conservation_notices"."items"::text) <= 65536)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity";--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "anonymized_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conservation_notices" ADD CONSTRAINT "conservation_notices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conservation_notices_open_idx" ON "conservation_notices" USING btree ("organization_id","purge_on") WHERE "conservation_notices"."cancelled_at" IS NULL AND "conservation_notices"."done_at" IS NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT', 'BANK_IMPORT', 'BANK_MATCH', 'EINVOICE_CONNECTION', 'RECEIVED_INVOICE', 'EINVOICE_REPORT', 'EXTERNAL_DOCUMENT', 'FOLDER', 'FOLDER_PIECE', 'FOLDER_FILE', 'CLIENT'));--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_anonymized_archived" CHECK ("clients"."anonymized_at" IS NULL OR "clients"."archived_at" IS NOT NULL);--> statement-breakpoint
-- T4.3 1b (ADR-048). Avis de conservation : le dirigeant lit, les tâches de fond (SYSTEM) créent et mettent à jour ;
-- rien ne se supprime. Le salarié n'a aucune ligne.
GRANT SELECT, INSERT ON conservation_notices TO timbak_app;--> statement-breakpoint
GRANT UPDATE (email_status, email_attempts, emailed_at, purge_on, cancelled_at, done_at) ON conservation_notices TO timbak_app;--> statement-breakpoint
-- Un seul avis par entreprise et par jour, même si deux passages de nuit se croisent (revue Fable, petit 2).
CREATE UNIQUE INDEX conservation_notices_org_day_uq ON conservation_notices (organization_id, created_on);--> statement-breakpoint
ALTER TABLE conservation_notices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE conservation_notices FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TRIGGER conservation_notices_no_truncate BEFORE TRUNCATE ON conservation_notices FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE conservation_notices ENABLE ALWAYS TRIGGER conservation_notices_no_truncate;--> statement-breakpoint
CREATE TRIGGER conservation_notices_no_delete BEFORE DELETE ON conservation_notices FOR EACH ROW EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE conservation_notices ENABLE ALWAYS TRIGGER conservation_notices_no_delete;--> statement-breakpoint
CREATE POLICY org_read ON conservation_notices FOR SELECT TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
CREATE POLICY system_insert ON conservation_notices FOR INSERT TO timbak_app
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM');--> statement-breakpoint
CREATE POLICY system_update ON conservation_notices FOR UPDATE TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM')
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'SYSTEM');--> statement-breakpoint
-- Anonymisation d'un client (geste du dirigeant) : la date, le texte libre et le formulaire des demandes liées.
GRANT UPDATE (anonymized_at) ON clients TO timbak_app;--> statement-breakpoint
GRANT UPDATE (wanted, form) ON client_requests TO timbak_app;--> statement-breakpoint
-- Propositions tirées des vocaux : seule la décision change, sauf le résumé vidé (« — ») quand le client est anonymisé.
CREATE OR REPLACE FUNCTION mission_suggestion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF (NEW.id, NEW.organization_id, NEW.mission_id, NEW.report_id, NEW.intent, NEW.status_hint, NEW.incident, NEW.catalog_item_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.mission_id, OLD.report_id, OLD.intent, OLD.status_hint, OLD.incident, OLD.catalog_item_id, OLD.created_at) THEN
    RAISE EXCEPTION 'mission_suggestions : seule la décision change';
  END IF;
  IF NEW.summary IS DISTINCT FROM OLD.summary THEN
    IF NEW.summary <> '—' OR NEW.state IS DISTINCT FROM OLD.state OR NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NOT EXISTS (SELECT 1 FROM missions m JOIN clients c ON c.organization_id = m.organization_id AND c.id = m.client_id
                      WHERE m.organization_id = NEW.organization_id AND m.id = NEW.mission_id AND c.anonymized_at IS NOT NULL) THEN
      RAISE EXCEPTION 'mission_suggestions : le résumé ne s''efface qu''à l''anonymisation du client';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.state <> 'PROPOSEE' OR NEW.state NOT IN ('FAITE', 'ECARTEE')
     OR NEW.decided_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mission_suggestions : décision déjà prise ou invalide';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
GRANT UPDATE (summary) ON mission_suggestions TO timbak_app;--> statement-breakpoint
-- Anonymisation (ADR-048, revue Fable C1) : le dirigeant peut seulement remplacer le texte d'un vocal mis par écrit
-- par la phrase d'effacement, et seulement quand le client de la mission est anonymisé.
CREATE POLICY admin_erase ON field_report_transcripts FOR UPDATE TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN');--> statement-breakpoint
CREATE FUNCTION field_transcript_erase_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'ADMIN' THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'text') IS DISTINCT FROM (to_jsonb(OLD) - 'text') OR NEW.text IS DISTINCT FROM 'Texte effacé (client anonymisé).'
     OR NOT EXISTS (SELECT 1 FROM field_reports r JOIN missions m ON m.organization_id = r.organization_id AND m.id = r.mission_id
                      JOIN clients c ON c.organization_id = m.organization_id AND c.id = m.client_id
                    WHERE r.organization_id = NEW.organization_id AND r.id = NEW.report_id AND c.anonymized_at IS NOT NULL) THEN
    RAISE EXCEPTION 'field_report_transcripts : le texte ne s''efface qu''à l''anonymisation du client';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER field_report_transcripts_erase_guard BEFORE UPDATE ON field_report_transcripts FOR EACH ROW EXECUTE FUNCTION field_transcript_erase_guard();--> statement-breakpoint
ALTER TABLE field_report_transcripts ENABLE ALWAYS TRIGGER field_report_transcripts_erase_guard;--> statement-breakpoint
-- Client anonymisé : fiche figée (revue Fable I2) ; seul un nouvel archivage reste possible, jamais un retour.
CREATE FUNCTION clients_anonymized_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.anonymized_at IS NOT NULL AND ((to_jsonb(NEW) - 'updated_at' - 'archived_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'archived_at') OR NEW.archived_at IS NULL) THEN
    RAISE EXCEPTION 'clients : un client anonymisé ne se modifie plus';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER clients_anonymized_frozen BEFORE UPDATE ON clients FOR EACH ROW EXECUTE FUNCTION clients_anonymized_frozen();--> statement-breakpoint
ALTER TABLE clients ENABLE ALWAYS TRIGGER clients_anonymized_frozen;--> statement-breakpoint
-- Liste des entreprises qui ont quelque chose d'ancien à annoncer ou à effacer (modèle ADR-040). timbak_jobs lit
-- seulement des dates, des états et des identifiants — jamais un titre, un texte ni des octets.
GRANT SELECT (id, organization_id, status, closed_at) ON public.missions TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.missions FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
GRANT SELECT (id, organization_id, folder_file_id, created_at) ON public.external_documents TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.external_documents FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
GRANT SELECT (id, organization_id, document_id, signed_at) ON public.external_document_versions TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.external_document_versions FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
GRANT SELECT (version_id, organization_id, purged_at) ON public.external_document_files TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.external_document_files FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
GRANT SELECT (organization_id, cancelled_at, done_at) ON public.conservation_notices TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.conservation_notices FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE SCHEMA conservation_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA conservation_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA conservation_private TO timbak_app, timbak_jobs;--> statement-breakpoint
-- Marge large (3 ans − 40 jours, sans fuseau) : la règle exacte, au jour local, est appliquée ensuite par entreprise.
CREATE FUNCTION conservation_private.orgs_with_conservation_work(p_now timestamptz)
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_photo timestamptz := p_now - interval '3 years' + interval '40 days';
  v_doc timestamptz := p_now - interval '5 years' + interval '40 days';
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé aux tâches de fond de conservation.';
  END IF;
  RETURN QUERY
    SELECT m.organization_id FROM public.missions m
     WHERE m.status IN ('TERMINEE', 'ANNULEE') AND m.closed_at < v_photo
       AND (EXISTS (SELECT 1 FROM public.field_reports r WHERE r.organization_id = m.organization_id AND r.mission_id = m.id AND r.purged_at IS NULL)
         OR EXISTS (SELECT 1 FROM public.folders f JOIN public.folder_pieces p ON p.organization_id = f.organization_id AND p.folder_id = f.id
                      JOIN public.folder_files ff ON ff.organization_id = p.organization_id AND ff.piece_id = p.id
                     WHERE f.organization_id = m.organization_id AND f.mission_id = m.id AND ff.purged_at IS NULL))
    UNION
    SELECT f.organization_id FROM public.folders f
     WHERE f.archived_at < v_photo
       AND EXISTS (SELECT 1 FROM public.folder_pieces p JOIN public.folder_files ff ON ff.organization_id = p.organization_id AND ff.piece_id = p.id
                    WHERE p.organization_id = f.organization_id AND p.folder_id = f.id AND ff.purged_at IS NULL)
    UNION
    SELECT d.organization_id FROM public.external_documents d
     WHERE d.folder_file_id IS NULL
       AND coalesce((SELECT max(v.signed_at) FROM public.external_document_versions v WHERE v.organization_id = d.organization_id AND v.document_id = d.id), d.created_at) < v_doc
       AND EXISTS (SELECT 1 FROM public.external_document_versions v JOIN public.external_document_files x ON x.organization_id = v.organization_id AND x.version_id = v.id
                    WHERE v.organization_id = d.organization_id AND v.document_id = d.id AND x.purged_at IS NULL)
    UNION
    SELECT n.organization_id FROM public.conservation_notices n WHERE n.cancelled_at IS NULL AND n.done_at IS NULL;
END
$$;--> statement-breakpoint
ALTER FUNCTION conservation_private.orgs_with_conservation_work(timestamptz) OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON FUNCTION conservation_private.orgs_with_conservation_work(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION conservation_private.orgs_with_conservation_work(timestamptz) TO timbak_app;--> statement-breakpoint
-- Comptes jamais confirmés (ADR-019, ADR-048) : dirigeant inscrit depuis plus de 7 jours, aucune session jamais
-- ouverte, aucun code demandé depuis 24 h. Codes, puis personne, puis entreprise ; une ligne ailleurs (clé
-- étrangère) garde le compte. Seule fonction qui efface d'une entreprise à l'autre : horloge bornée.
GRANT DELETE ON public.login_codes, public.users, public.organizations TO timbak_auth;--> statement-breakpoint
CREATE FUNCTION auth_private.purge_unconfirmed_accounts(p_now timestamptz)
RETURNS TABLE(deleted integer, kept integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_org uuid;
  v_deleted integer := 0;
  v_kept integer := 0;
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé aux tâches de fond.';
  END IF;
  IF p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'Horloge dans le futur refusée.';
  END IF;
  FOR v_org IN
    SELECT o.id FROM public.organizations o
     WHERE o.created_at < p_now - interval '7 days'
       AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.organization_id = o.id AND (u.role <> 'ADMIN' OR u.created_at >= p_now - interval '7 days'))
       AND EXISTS (SELECT 1 FROM public.users u WHERE u.organization_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.organization_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM public.pairing_codes c WHERE c.organization_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM public.login_codes c WHERE c.organization_id = o.id AND c.created_at >= p_now - interval '24 hours')
     ORDER BY o.id
  LOOP
    BEGIN
      DELETE FROM public.login_codes WHERE organization_id = v_org;
      DELETE FROM public.users WHERE organization_id = v_org;
      DELETE FROM public.organizations WHERE id = v_org;
      v_deleted := v_deleted + 1;
    EXCEPTION WHEN foreign_key_violation THEN
      v_kept := v_kept + 1;
    END;
  END LOOP;
  RETURN QUERY SELECT v_deleted, v_kept;
END
$$;--> statement-breakpoint
ALTER FUNCTION auth_private.purge_unconfirmed_accounts(timestamptz) OWNER TO timbak_auth;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_private.purge_unconfirmed_accounts(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_private.purge_unconfirmed_accounts(timestamptz) TO timbak_app;
--> statement-breakpoint
-- Ce qu'a écrit le client ne change jamais : seulement effacé (texte vide, formulaire retiré) à l'anonymisation.
CREATE FUNCTION client_requests_erase_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.wanted IS DISTINCT FROM OLD.wanted AND NEW.wanted <> '') OR (NEW.form IS DISTINCT FROM OLD.form AND NEW.form IS NOT NULL) THEN
    RAISE EXCEPTION 'client_requests : le texte du client ne s''efface qu''en entier';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER client_requests_erase_only BEFORE UPDATE OF wanted, form ON client_requests FOR EACH ROW EXECUTE FUNCTION client_requests_erase_only();--> statement-breakpoint
ALTER TABLE client_requests ENABLE ALWAYS TRIGGER client_requests_erase_only;
