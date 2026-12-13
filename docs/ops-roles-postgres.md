# Rôles PostgreSQL en production (T0.2, ADR-019)

L'isolation entre entreprises repose sur trois rôles. Aucun mot de passe n'est écrit dans le dépôt.

| Rôle | Peut se connecter | Rôle |
|---|---|---|
| propriétaire (ex. `timbak`) | oui | Crée les tables, lance `pnpm db:migrate`. Jamais utilisé par l'API. |
| `timbak_app` | oui | Utilisé par l'API (`APP_DATABASE_URL`). Ni administrateur, ni exempté de RLS, ne possède aucune table. |
| `timbak_auth` | non | Propriétaire des 5 fonctions `auth_private.*` (connexion avant que l'entreprise soit connue). Créé par la migration. |

## Mise en place (une fois, sur le serveur PostgreSQL de Coolify)

1. Lancer les migrations avec l'utilisateur propriétaire : `DATABASE_URL=… pnpm db:migrate`. La migration crée `timbak_app` (sans connexion) et `timbak_auth`.
2. Donner un mot de passe fort à `timbak_app`, en dehors du dépôt :
   ```sql
   ALTER ROLE timbak_app LOGIN PASSWORD '<mot de passe généré, stocké dans les secrets Coolify>';
   ```
3. Dans Coolify, variables de l'API : `APP_DATABASE_URL` (avec `timbak_app`), `AUTH_SECRET` (64 caractères aléatoires), `BREVO_API_KEY`, `EMAIL_FROM`, `APP_ORIGINS`, `TRUST_PROXY=true`, `NODE_ENV=production`.
4. Vérifier : `pnpm test:integration` sur une base de recette doit passer (garde-fou RLS compris).

## À ne jamais faire

- Donner `BYPASSRLS` ou `SUPERUSER` à `timbak_app` ou `timbak_auth`.
- Faire tourner l'API avec l'utilisateur propriétaire.
- Changer `AUTH_SECRET` sans prévenir : les codes en cours deviennent invalides (les sessions, elles, restent valides).
