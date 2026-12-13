# Rôles PostgreSQL en production (T0.2, ADR-019)

L'isolation entre entreprises repose sur quatre rôles. Aucun mot de passe n'est écrit dans le dépôt.

| Rôle | Peut se connecter | Rôle |
|---|---|---|
| propriétaire (ex. `timbak`) | oui | Crée les tables, lance `pnpm db:migrate`. Jamais utilisé par l'API. |
| `timbak_app` | oui | Utilisé par l'API (`APP_DATABASE_URL`). Ni administrateur, ni exempté de RLS, ne possède aucune table. |
| `timbak_auth` | non | Propriétaire des 5 fonctions `auth_private.*` (connexion avant que l'entreprise soit connue). Créé par la migration. |
| `timbak_jobs` | non | Propriétaire des 2 fonctions `actions_private.*` du filet de sécurité des actions à valider (T1.2, ADR-022) : ne lit que les actions en attente d'envoi et ne peut que marquer un envoi « non confirmé ». Créé par la migration. |

## Mise en place (une fois, sur le serveur PostgreSQL de Coolify)

1. Lancer les migrations avec un utilisateur **administrateur PostgreSQL** (superuser, par exemple `postgres` sur Coolify) : `DATABASE_URL=… pnpm db:migrate`. C'est nécessaire : les migrations créent les rôles `timbak_app` et `timbak_auth`, fixent leurs attributs et transfèrent la propriété des fonctions. La migration crée `timbak_app` sans connexion.
2. Donner un mot de passe fort à `timbak_app`, en dehors du dépôt :
   ```sql
   ALTER ROLE timbak_app LOGIN PASSWORD '<mot de passe généré, stocké dans les secrets Coolify>';
   ```
3. Dans Coolify, variables de l'API : `APP_DATABASE_URL` (avec `timbak_app`), `AUTH_SECRET` (64 caractères aléatoires), `BREVO_API_KEY`, `EMAIL_FROM`, `REDIS_URL`, `APP_ORIGINS`, `TRUST_PROXY=1` (un seul proxy devant l'API), `NODE_ENV=production`. Ne jamais définir `EMAIL_MODE=console` en production (l'API refuse de démarrer).
4. Vérifier : `pnpm test:integration` sur une base de recette doit passer (garde-fou RLS compris).

## Table des taux fiscaux (T0.3, ADR-020)

`tax_rates` est commune à toutes les entreprises et en lecture seule pour `timbak_app`. Personne ne peut modifier ni supprimer une ligne (déclencheur). Pour un changement de loi : ajouter les nouvelles lignes datées dans `packages/shared/src/tax-rates/` **et** dans une nouvelle migration, puis `pnpm db:migrate`. **Avant chaque 1er janvier**, revérifier tous les taux sur les sources officielles et ajouter les lignes de l'année (le test d'égalité base/code devra alors couvrir toutes les années semées).

## Redis et worker (T1.2, ADR-022)

Le worker (`pnpm --filter @timbak/api worker`) tourne à côté de l'API, avec les mêmes variables. Redis : persistance AOF activée et `maxmemory-policy noeviction`. Un Redis vidé ne perd aucun envoi : le filet de sécurité replanifie les actions validées en moins de 2 minutes.

## Sauvegardes (ADR-012)

`pg_dump` doit tourner avec l'utilisateur administrateur : la RLS est forcée sur toutes les tables, un autre utilisateur obtiendrait des sauvegardes vides ou une erreur.

## À ne jamais faire

- Donner `BYPASSRLS` ou `SUPERUSER` à `timbak_app`, `timbak_auth` ou `timbak_jobs`.
- Faire tourner l'API avec l'utilisateur propriétaire.
- Changer `AUTH_SECRET` sans prévenir : les codes en cours deviennent invalides (les sessions, elles, restent valides).
