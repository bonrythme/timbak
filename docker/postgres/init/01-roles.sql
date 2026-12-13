-- DÉVELOPPEMENT UNIQUEMENT : donne un mot de passe factice au rôle applicatif `timbak_app`.
-- En production, le rôle est créé sans mot de passe dans le dépôt (voir docs/ops-roles-postgres.md).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_app') THEN
    CREATE ROLE timbak_app LOGIN PASSWORD 'timbak_app' NOSUPERUSER NOBYPASSRLS;
  ELSE
    ALTER ROLE timbak_app LOGIN PASSWORD 'timbak_app' NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;
