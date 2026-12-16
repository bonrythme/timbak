# syntax=docker/dockerfile:1
# Images de production (T4.3 1a, ADR-047). Deux cibles :
#   app : API et worker (même image, deux commandes), Node 22, utilisateur non root.
#   ops : migrations, sauvegarde, restauration testée et contrôle (PostgreSQL 16 + Node 22 + age).
# Les paquets de l'espace de travail exportent du TypeScript : tout tourne sous tsx (épinglé dans apps/api).

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
WORKDIR /src
COPY . .
# Seulement l'API et ce dont elle dépend (pas les écrans, ni Playwright, ni Tauri).
RUN pnpm install --frozen-lockfile --filter "@timbak/api..." --filter "@timbak/db..."

FROM base AS build-app
# pnpm 10 : --legacy, car l'espace de travail n'active pas injectWorkspacePackages (choix de ne pas changer l'installation).
RUN pnpm deploy --legacy --filter @timbak/api --prod /srv/api

FROM node:22-bookworm-slim AS app
ENV NODE_ENV=production
WORKDIR /srv/api
COPY --from=build-app --chown=node:node /srv/api /srv/api
USER node
EXPOSE 3000
# Jamais pnpm en processus 1 : il transmet mal l'arrêt, et l'arrêt propre du worker protège un envoi en cours.
CMD ["./node_modules/.bin/tsx", "src/index.ts"]

FROM postgres:16-bookworm AS ops
RUN apt-get update \
  && apt-get install -y --no-install-recommends age ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY --from=base --chown=postgres:postgres /src /srv/timbak
RUN printf '#!/bin/sh\nexec /srv/timbak/apps/api/node_modules/.bin/tsx /srv/timbak/apps/api/src/ops/cli.ts "$@"\n' > /usr/local/bin/timbak-ops \
  && chmod 755 /usr/local/bin/timbak-ops \
  && mkdir -p /var/tmp/timbak-restore && chown postgres:postgres /var/tmp/timbak-restore
WORKDIR /srv/timbak
USER postgres
CMD ["sleep", "infinity"]
