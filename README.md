# Timbak V2

Super assistant de direction IA pour micro-entreprises, indépendants, artisans et TPE.
Règles de travail : [CLAUDE.md](CLAUDE.md). Vision : [docs/fiche-produit.md](docs/fiche-produit.md).
Décisions : [.claude/memory/DECISIONS.md](.claude/memory/DECISIONS.md). Avancement : [.claude/memory/PROGRESS.md](.claude/memory/PROGRESS.md).

## Démarrer

Prérequis : Node 22, pnpm 10, Docker.

```bash
pnpm install
cp .env.example .env             # valeurs factices de développement (ne jamais commiter .env)
docker compose up -d --wait      # PostgreSQL 16 + Redis 7 en local
pnpm db:dev-roles                # rôle applicatif timbak_app (utile si le volume date d'avant T0.2)
pnpm db:migrate                  # tables, cloisonnement (RLS) et fonctions de connexion
pnpm typecheck                   # TypeScript strict
pnpm test                        # tests rapides (sans Docker)
pnpm test:integration            # tests qui parlent à PostgreSQL
pnpm test:e2e                    # écrans vérifiés avec Playwright
pnpm dev                         # API (3000) + worker des actions validées, Desktop (1420), Mobile (5174)
```

En développement, sans clé Brevo, le code de connexion à 6 chiffres s'affiche dans le terminal de l'API.
Annuaire des entreprises (API Sirene, ADR-021) : `SIRENE_MODE=fake` utilise des entreprises fictives (SIRET commençant par 999, voir `apps/api/src/providers/sirene-fake.ts`) ; `SIRENE_MODE=live` exige `SIRENE_API_KEY` (clé gratuite du portail portail-api.insee.fr) ; sans clé, la saisie manuelle est proposée directement.
Actions à valider (T1.2, ADR-022) : l'API et le worker ont besoin de Redis (`REDIS_URL`) ; `pnpm --filter @timbak/api worker` lance le worker seul. Sans Docker : `redis-server --daemonize yes`.
Pour repartir d'une base vide : `pnpm --filter @timbak/db db:reset-dev` puis `pnpm db:dev-roles && pnpm db:migrate`.
Mise en production des rôles PostgreSQL : [docs/ops-roles-postgres.md](docs/ops-roles-postgres.md).

## Organisation

| Dossier | Rôle |
|---|---|
| `apps/api` | Serveur Fastify |
| `apps/desktop` | Application ordinateur (Tauri v2, aucune logique en Rust) |
| `apps/mobile` | Application mobile « Mode Terrain » (Capacitor) |
| `packages/ui` | Écrans React partagés entre ordinateur et mobile (ADR-018) |
| `packages/shared` | Schémas Zod, types métier, calculs purs, feuille de styles |
| `packages/db` | Schéma Drizzle, migrations, politiques RLS |

Si la version de Chromium installée par Playwright n'est pas disponible, indiquer le navigateur à utiliser avec `PLAYWRIGHT_CHROMIUM_PATH=/chemin/vers/chrome`.
