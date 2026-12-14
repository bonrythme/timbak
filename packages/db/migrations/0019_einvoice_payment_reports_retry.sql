-- T2.4 étape 3b, revue finale (ADR-033) : un « Encaissée » réclamé dont l'appel n'est pas parti (plateforme saturée
-- ou accès refusé avant tout effet) revient « en attente » pour le passage suivant, au lieu d'être perdu.
-- Garde propre aux rapports d'encaissement : mêmes colonnes figées, un seul passage de plus (INCERTAINE → EN_ATTENTE).
CREATE FUNCTION einvoice_payment_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
  END IF;
  IF (to_jsonb(OLD) - ARRAY['state', 'platform_event_id', 'settled_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['state', 'platform_event_id', 'settled_at']) THEN
    RAISE EXCEPTION 'Colonne figée : signalement d''encaissement.';
  END IF;
  IF NOT ((OLD.state = 'EN_ATTENTE' AND NEW.state IN ('ANNULEE', 'ENVOYEE', 'REFUSEE_PAR_PLATEFORME', 'INCERTAINE'))
       OR (OLD.state = 'INCERTAINE' AND NEW.state IN ('ENVOYEE', 'REFUSEE_PAR_PLATEFORME'))
       OR (OLD.state = 'INCERTAINE' AND NEW.state = 'EN_ATTENTE' AND NEW.platform_event_id IS NULL)) THEN
    RAISE EXCEPTION 'Passage de statut interdit : % vers %.', OLD.state, NEW.state;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER einvoice_payment_reports_guard ON einvoice_payment_reports;--> statement-breakpoint
CREATE TRIGGER einvoice_payment_reports_guard BEFORE UPDATE OR DELETE ON einvoice_payment_reports FOR EACH ROW EXECUTE FUNCTION einvoice_payment_reports_guard();--> statement-breakpoint
ALTER TABLE einvoice_payment_reports ENABLE ALWAYS TRIGGER einvoice_payment_reports_guard;
