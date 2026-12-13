-- T0.2 : seul passage autorisé à travers les cloisons, avant que l'entreprise soit connue (ADR-019).
-- Les fonctions appartiennent à `timbak_auth` (ne peut pas se connecter, non exempté de RLS) : ce rôle a
-- ses propres politiques RLS, explicites ci-dessous. L'API (`timbak_app`) peut seulement les exécuter.
-- Elles ne reçoivent jamais un code ou un jeton en clair, seulement des empreintes.
-- Chaque jointure vérifie aussi que l'utilisateur appartient à la même entreprise que la ligne lue.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_auth') THEN
    CREATE ROLE timbak_auth NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
ALTER ROLE timbak_auth NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_auth;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.organizations TO timbak_auth;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.users TO timbak_auth;
--> statement-breakpoint
GRANT SELECT, UPDATE ON public.sessions TO timbak_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.login_codes TO timbak_auth;
--> statement-breakpoint
GRANT SELECT, UPDATE ON public.pairing_codes TO timbak_auth;
--> statement-breakpoint
CREATE POLICY auth_definer ON public.organizations FOR ALL TO timbak_auth USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY auth_definer ON public.users FOR ALL TO timbak_auth USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY auth_definer ON public.sessions FOR ALL TO timbak_auth USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY auth_definer ON public.login_codes FOR ALL TO timbak_auth USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY auth_definer ON public.pairing_codes FOR ALL TO timbak_auth USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE SCHEMA auth_private;
--> statement-breakpoint
REVOKE ALL ON SCHEMA auth_private FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA auth_private TO timbak_app;
--> statement-breakpoint

-- Crée l'entreprise et son dirigeant si l'email est libre. Ne révèle rien d'autre.
CREATE FUNCTION auth_private.signup(p_org_name text, p_display_name text, p_email text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_org uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.users WHERE email = p_email) THEN
    RETURN false;
  END IF;
  BEGIN
    INSERT INTO public.organizations (name) VALUES (p_org_name) RETURNING id INTO v_org;
    INSERT INTO public.users (organization_id, email, display_name, role) VALUES (v_org, p_email, p_display_name, 'ADMIN');
  EXCEPTION WHEN unique_violation THEN
    RETURN false; -- inscription simultanée avec le même email : le bloc est annulé
  END;
  RETURN true;
END
$$;
--> statement-breakpoint

-- Enregistre un nouveau code pour un dirigeant actif (3 au plus par quart d'heure). Annule les précédents.
CREATE FUNCTION auth_private.request_login_code(p_email text, p_code_hash bytea, p_expires_at timestamptz, p_now timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  SELECT * INTO v_user FROM public.users
   WHERE email = p_email AND role = 'ADMIN' AND status = 'ACTIVE';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Sérialise les demandes simultanées pour un même dirigeant (le plafond de 3 reste exact).
  PERFORM pg_advisory_xact_lock(hashtextextended('login_code:' || v_user.id::text, 0));
  -- 3 codes par quart d'heure et 10 par 24 h (au plus 50 essais par jour sur 1 million de codes possibles).
  IF (SELECT count(*) FROM public.login_codes
       WHERE user_id = v_user.id AND created_at > p_now - interval '15 minutes') >= 3
     OR (SELECT count(*) FROM public.login_codes
       WHERE user_id = v_user.id AND created_at > p_now - interval '24 hours') >= 10 THEN
    RETURN false;
  END IF;
  UPDATE public.login_codes SET consumed_at = p_now WHERE user_id = v_user.id AND consumed_at IS NULL;
  INSERT INTO public.login_codes (organization_id, user_id, code_hash, expires_at, created_at)
  VALUES (v_user.organization_id, v_user.id, p_code_hash, p_expires_at, p_now);
  RETURN true;
END
$$;
--> statement-breakpoint

-- Vérifie le dernier code valide : 5 essais au plus, usage unique.
CREATE FUNCTION auth_private.verify_login_code(p_email text, p_code_hash bytea, p_now timestamptz)
RETURNS TABLE (user_id uuid, org_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_code public.login_codes%ROWTYPE;
BEGIN
  SELECT c.* INTO v_code
    FROM public.login_codes c JOIN public.users u ON u.id = c.user_id AND u.organization_id = c.organization_id
   WHERE u.email = p_email AND u.role = 'ADMIN' AND u.status = 'ACTIVE'
     AND c.consumed_at IS NULL AND c.expires_at > p_now
   ORDER BY c.created_at DESC
   LIMIT 1
   FOR UPDATE OF c;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE public.login_codes SET attempts = attempts + 1 WHERE id = v_code.id;
  IF v_code.attempts + 1 > 5 OR v_code.code_hash <> p_code_hash THEN
    RETURN;
  END IF;
  UPDATE public.login_codes SET consumed_at = p_now WHERE id = v_code.id;
  user_id := v_code.user_id;
  org_id := v_code.organization_id;
  RETURN NEXT;
END
$$;
--> statement-breakpoint

-- Utilise un code d'accès salarié : non expiré, jamais utilisé, salarié actif.
CREATE FUNCTION auth_private.redeem_pairing_code(p_code_hash bytea, p_now timestamptz)
RETURNS TABLE (user_id uuid, org_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.pairing_codes p
     SET consumed_at = p_now
    FROM public.users u
   WHERE p.code_hash = p_code_hash
     AND p.consumed_at IS NULL
     AND p.expires_at > p_now
     AND u.id = p.user_id AND u.organization_id = p.organization_id AND u.status = 'ACTIVE'
  RETURNING p.user_id, p.organization_id;
$$;
--> statement-breakpoint

-- Retrouve une session ouverte ; la prolonge si sa dernière utilisation date de plus de 24 h.
CREATE FUNCTION auth_private.resolve_session(p_token_hash bytea, p_now timestamptz, p_extend_to timestamptz)
RETURNS TABLE (session_id uuid, user_id uuid, org_id uuid, role public.user_role, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT s.id, u.id, s.organization_id, u.role, u.display_name
    FROM public.sessions s JOIN public.users u ON u.id = s.user_id AND u.organization_id = s.organization_id
   WHERE s.token_hash = p_token_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > p_now
     AND u.status = 'ACTIVE';
  IF FOUND THEN
    UPDATE public.sessions
       SET last_used_at = p_now, expires_at = p_extend_to
     WHERE token_hash = p_token_hash AND last_used_at < p_now - interval '24 hours';
  END IF;
END
$$;
--> statement-breakpoint
ALTER FUNCTION auth_private.signup(text, text, text) OWNER TO timbak_auth;
--> statement-breakpoint
ALTER FUNCTION auth_private.request_login_code(text, bytea, timestamptz, timestamptz) OWNER TO timbak_auth;
--> statement-breakpoint
ALTER FUNCTION auth_private.verify_login_code(text, bytea, timestamptz) OWNER TO timbak_auth;
--> statement-breakpoint
ALTER FUNCTION auth_private.redeem_pairing_code(bytea, timestamptz) OWNER TO timbak_auth;
--> statement-breakpoint
ALTER FUNCTION auth_private.resolve_session(bytea, timestamptz, timestamptz) OWNER TO timbak_auth;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA auth_private FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth_private TO timbak_app;
