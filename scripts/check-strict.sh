#!/usr/bin/env bash
# Vérifie que le mode strict de TypeScript est bien actif : un code non strict doit être refusé.
set -euo pipefail
racine="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/tsconfig.json" <<JSON
{ "extends": "$racine/tsconfig.base.json", "include": ["*.ts"] }
JSON
printf 'export function f(x) { return x; }\nconst t: number[] = [];\nexport const n: number = t[0];\n' > "$tmp/non-strict.ts"
if "$racine/node_modules/.bin/tsc" --noEmit -p "$tmp/tsconfig.json" >/dev/null 2>&1; then
  echo "ERREUR : le code non strict a été accepté." >&2
  exit 1
fi
echo "strict actif"
