-- T4.3 1c (ADR-049) : le salarié reçoit le fuseau horaire de son entreprise. La fonction existante
-- `field_private.org_profile()` (ADR-038) lit en plus le territoire de la DERNIÈRE confirmation
-- (`organization_tax_settings` est un historique). Accord explicite de Nicolas (16/12) : le rôle
-- `timbak_field_profile` gagne seulement 3 colonnes de cette table (organization_id pour la politique,
-- territory, confirmed_at), lues uniquement pour l'entreprise déclarée par une session salarié.
GRANT SELECT (organization_id, territory, confirmed_at) ON public.organization_tax_settings TO timbak_field_profile;--> statement-breakpoint
CREATE POLICY field_profile_read ON public.organization_tax_settings FOR SELECT TO timbak_field_profile
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'FIELD');--> statement-breakpoint
DROP FUNCTION field_private.org_profile();--> statement-breakpoint
CREATE FUNCTION field_private.org_profile() RETURNS TABLE(name text, trade_pack public.trade_pack, territory public.territory)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- Comme pour `organizations`, la politique `field_profile_read` limite déjà la lecture à l'entreprise
  -- de la session salarié : pas de jointure (le rôle n'a pas le droit de lire `organizations.id`).
  SELECT o.name, o.trade_pack,
         (SELECT s.territory FROM public.organization_tax_settings s ORDER BY s.confirmed_at DESC LIMIT 1)
  FROM public.organizations o
$$;--> statement-breakpoint
ALTER FUNCTION field_private.org_profile() OWNER TO timbak_field_profile;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION field_private.org_profile() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION field_private.org_profile() TO timbak_app;
