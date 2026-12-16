import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * T4.3 1a (ADR-047) — fichiers de déploiement lus comme du texte (aucun analyseur YAML ajouté).
 * Ce que ces tests ne prouvent pas (variables réellement injectées par Coolify, journaux du proxy) est vérifié
 * à la main sur le serveur : docs/ops-deploiement.md, « Vérifications réelles ».
 */
const ROOT = join(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** Découpe un fichier compose en blocs par service (indentation de 2 espaces sous `services:`). */
function services(yml: string): Map<string, string> {
  const out = new Map<string, string>();
  const body = yml.split(/^services:\s*$/m)[1]?.split(/^\S/m)[0] ?? "";
  let name: string | null = null;
  for (const line of body.split("\n")) {
    const m = /^ {2}([a-z][a-z0-9_-]*):\s*$/.exec(line);
    if (m) {
      name = m[1]!;
      out.set(name, "");
    } else if (name) out.set(name, `${out.get(name)!}${line}\n`);
  }
  return out;
}
/** Noms des variables passées à un service (`NOM: …` sous `environment:`, ou ancre partagée). */
const envNames = (block: string, anchors: Map<string, string>) => {
  const names = new Set([...block.matchAll(/^ {6}([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]!));
  for (const m of block.matchAll(/<<: \*([a-z-]+)/g)) for (const n of anchors.get(m[1]!)?.matchAll(/^ {2}([A-Z][A-Z0-9_]*):/gm) ?? []) names.add(n[1]!);
  return names;
};
/** Variables passées avec une valeur non vide (`NOM: ""` = vidée exprès, voir compose.prod.yml). */
const givenNames = (block: string, anchors: Map<string, string>) => {
  const texts = [block, ...[...block.matchAll(/<<: \*([a-z-]+)/g)].map((m) => anchors.get(m[1]!) ?? "")];
  const emptied = new Set(texts.flatMap((t) => [...t.matchAll(/^ +([A-Z][A-Z0-9_]*): ""\s*$/gm)].map((m) => m[1]!)));
  return new Set([...envNames(block, anchors)].filter((n) => !emptied.has(n)));
};
/** Ancres `x-…: &nom` définies en tête du fichier. */
function anchorsOf(yml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of yml.matchAll(/^x-[a-z-]+: &([a-z-]+)\n((?: {2}.*\n)+)/gm)) out.set(m[1]!, m[2]!);
  return out;
}

const prod = read("deploy/compose.prod.yml");
const ctrl = read("deploy/compose.controle.yml");
const sp = services(prod);
const anchors = anchorsOf(prod);
const dockerfile = read("Dockerfile");

describe("deploy/compose.prod.yml", () => {
  it("contient les 6 services attendus", () => {
    expect([...sp.keys()].sort()).toEqual(["api", "migrate", "ops", "postgres", "redis", "worker"]);
  });
  it("aucun port publié (le proxy de Coolify passe par le réseau interne)", () => {
    expect(prod).not.toMatch(/^\s+ports:/m);
    expect(ctrl).not.toMatch(/^\s+ports:/m);
  });
  it("Redis persistant et sans éviction", () => {
    const redis = sp.get("redis")!;
    for (const flag of ['"--appendonly", "yes"', '"--appendfsync", "everysec"', '"--maxmemory-policy", "noeviction"']) expect(redis).toContain(flag);
  });
  it("l'API et le worker n'ont ni l'administrateur de la base ni les clés de sauvegarde", () => {
    for (const s of ["api", "worker"]) {
      const names = givenNames(sp.get(s)!, anchors);
      expect(names.has("APP_DATABASE_URL"), s).toBe(true);
      expect([...names].filter((n) => n === "ADMIN_DATABASE_URL" || n === "BACKUP_RECIPIENTS" || n.startsWith("S3_")), s).toEqual([]);
    }
  });
  it("api et worker vident les accès d'exploitation (Coolify donne toutes les variables à tous les services)", () => {
    for (const svc of ["api", "worker"]) {
      const all = envNames(sp.get(svc)!, anchors);
      const given = givenNames(sp.get(svc)!, anchors);
      for (const name of ["ADMIN_DATABASE_URL", "POSTGRES_ADMIN_PASSWORD", "S3_ACCESS_KEY", "S3_SECRET_KEY", "BACKUP_RECIPIENTS"]) {
        expect(all.has(name) && !given.has(name), `${svc} ${name}`).toBe(true);
      }
    }
  });
  it("seuls migrate et ops ont l'administrateur de la base", () => {
    const withAdmin = [...sp.keys()].filter((s) => givenNames(sp.get(s)!, anchors).has("ADMIN_DATABASE_URL"));
    expect(withAdmin.sort()).toEqual(["migrate", "ops"]);
  });
  it("service ops avec init (arrêt propre) en production", () => {
    expect(sp.get("ops")).toMatch(/^\s+init: true\s*$/m);
  });
  it("migrations une seule fois, avant l'API et le worker", () => {
    const m = sp.get("migrate")!;
    expect(m).toContain('restart: "no"');
    expect(m).toContain("exclude_from_hc: true");
    for (const s of ["api", "worker"]) expect(sp.get(s)!, s).toMatch(/migrate:\n\s+condition: service_completed_successfully/);
  });
  it("arrêt propre et contrôle de santé de l'API seulement", () => {
    for (const s of ["api", "worker"]) {
      expect(sp.get(s)!, s).toContain("init: true");
      expect(sp.get(s)!, s).toContain("stop_grace_period: 30s");
    }
    expect(sp.get("api")!).toMatch(/healthcheck:[\s\S]*fetch\('http:\/\/127\.0\.0\.1:3000\/health'\)/);
    expect(sp.get("worker")!).not.toContain("healthcheck:");
    expect(dockerfile).not.toMatch(/^HEALTHCHECK/m);
  });
  it("aucun secret écrit en clair : toute valeur de variable est ${NOM} ou une valeur publique connue", () => {
    const literal = new Set(["NODE_ENV: production", "TRUST_PROXY: \"1\"", "PORT: \"3000\"", "TZ: Europe/Paris", "POSTGRES_USER: postgres", "POSTGRES_DB: timbak"]);
    for (const file of [prod, ctrl]) {
      for (const m of file.matchAll(/^ +([A-Z][A-Z0-9_]*): (.+)$/gm)) {
        const ok = /^\$\{[A-Z][A-Z0-9_]*\}$/.test(m[2]!) || m[2] === '""' || literal.has(`${m[1]}: ${m[2]}`);
        expect(ok, m[0].trim()).toBe(true);
      }
    }
  });
});

describe("deploy/compose.controle.yml (seconde machine)", () => {
  it("un seul service ops, sans administrateur de base ni clés publiques de chiffrement", () => {
    expect([...services(ctrl).keys()]).toEqual(["ops"]);
    expect(ctrl).not.toContain("ADMIN_DATABASE_URL");
    expect(ctrl).not.toContain("BACKUP_RECIPIENTS");
  });
  it("la clé de test est montée en lecture seule", () => {
    expect(ctrl).toMatch(/:\/run\/timbak\/cle-test\.txt:ro/);
  });
  it("le dossier de restauration est un volume qui appartient à postgres dans l'image (sinon initdb ne peut pas écrire)", () => {
    expect(ctrl).toMatch(/restore-tmp:\/var\/tmp\/timbak-restore/);
    expect(dockerfile).toMatch(/mkdir -p \/var\/tmp\/timbak-restore[^\n]*\n?[^\n]*chown postgres:postgres \/var\/tmp\/timbak-restore/);
  });
});

describe("Dockerfile et .dockerignore", () => {
  it("utilisateurs non root, aucun .env copié, jamais pnpm en processus 1", () => {
    const stage = (name: string) => dockerfile.split(/^FROM /m).find((s) => new RegExp(` AS ${name}\\s*$`, "m").test(s.split("\n")[0]!)) ?? "";
    expect(stage("app")).toMatch(/^USER node\s*$/m);
    expect(stage("ops")).toMatch(/^USER postgres\s*$/m);
    expect(dockerfile).not.toMatch(/COPY[^\n]*\.env/);
    expect(stage("app")).toMatch(/^CMD \["\.\/node_modules\/\.bin\/tsx", "src\/index\.ts"\]/m);
    expect(dockerfile).toContain("pnpm deploy --legacy");
  });
  it(".dockerignore écarte secrets, historique et fichiers locaux", () => {
    const lines = new Set(read(".dockerignore").split("\n").map((l) => l.trim()));
    for (const p of [".env", ".env.*", "**/.env", "**/.env.*", ".git", ".claude", "**/dump.rdb", "**/node_modules"]) expect(lines.has(p), p).toBe(true);
  });
});

describe("deploy/traefik-proxy.md", () => {
  it("aucun journal d'accès (RequestLine garde aussi le chemin, donc le jeton)", () => {
    expect(read("deploy/traefik-proxy.md")).not.toMatch(/^\s*-\s*['"]?--accesslog/m);
  });
});

describe("deploy/roles.sql", () => {
  const roles = read("deploy/roles.sql");
  const migrationDir = join(ROOT, "packages/db/migrations");
  const created = new Set<string>();
  for (const f of readdirSync(migrationDir).filter((n) => n.endsWith(".sql"))) {
    for (const m of readFileSync(join(migrationDir, f), "utf8").matchAll(/CREATE ROLE ([a-z_]+)/g)) created.add(m[1]!);
  }
  it("recrée chaque rôle créé par les migrations, sans connexion ni privilège", () => {
    expect(created.size).toBeGreaterThanOrEqual(9);
    for (const r of created) {
      expect(roles, r).toMatch(new RegExp(`CREATE ROLE ${r} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;`));
    }
  });
  it("ne crée aucun autre rôle et ne donne aucun mot de passe", () => {
    const inFile = [...roles.matchAll(/CREATE ROLE ([a-z_]+)/g)].map((m) => m[1]!);
    expect(new Set(inFile)).toEqual(created);
    const sql = roles.replace(/^--.*$/gm, "");
    expect(sql).not.toMatch(/PASSWORD/);
    expect(sql.replace(/NOLOGIN/g, "")).not.toMatch(/\bLOGIN\b/);
  });
});
