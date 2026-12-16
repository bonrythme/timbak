# Proxy de Coolify (Traefik) : réglage attendu (T4.3 1a, ADR-047)

Le flux d'agenda publié a son jeton **dans l'adresse** (`/agenda/<jeton>.ics`). Un journal d'accès du proxy
l'écrirait en clair (champs `RequestPath` **et** `RequestLine`). Règle : **aucun journal d'accès** sur le proxy.

Ce réglage vit dans Coolify, pas dans le dépôt : **Serveurs → (le VPS) → Proxy → Configuration**.

1. Dans la liste `command:` du proxy, supprimer toute ligne qui commence par `--accesslog`
   (par exemple `--accesslog=true`, `--accesslog.filepath=…`, `--accesslog.format=…`).
2. Garder le niveau de journal du proxy à `ERROR` ou `WARN`, jamais `DEBUG` (`--log.level=ERROR`).
3. Redémarrer le proxy depuis Coolify.
4. Vérification réelle, obligatoire (docs/ops-deploiement.md, « Vérifications réelles ») :
   appeler une fois le flux d'agenda, puis chercher le jeton dans `docker logs coolify-proxy`
   **et** dans les fichiers de `/data/coolify/proxy/` : zéro résultat attendu.

Le test `apps/api/src/ops/deploy-files.test.ts` vérifie seulement ce document (aucune ligne `--accesslog` proposée) ;
seule la vérification réelle prouve le serveur.
