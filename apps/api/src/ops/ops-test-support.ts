import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeSender } from "../providers/email.js";

/** Outils des tests d'exploitation (T4.3 1a) : clés age jetables, binaires PostgreSQL trouvés explicitement. */
export function ageKeys(): { identityFile: string; recipient: string } {
  const dir = mkdtempSync(join(tmpdir(), "timbak-age-"));
  const identityFile = join(dir, "cle.txt");
  execFileSync("age-keygen", ["-o", identityFile], { stdio: "ignore" });
  const recipient = execFileSync("age-keygen", ["-y", identityFile]).toString().trim();
  return { identityFile, recipient };
}

/** Dossier des binaires serveur de PostgreSQL 16 (initdb, pg_ctl) ; absent → erreur claire, le test ne se saute pas. */
export function pgBinDir(): string {
  const candidates: string[] = [];
  try {
    candidates.push(execFileSync("pg_config", ["--bindir"]).toString().trim());
  } catch {
    /* pg_config absent : on essaie le chemin Debian/Ubuntu */
  }
  candidates.push("/usr/lib/postgresql/16/bin");
  const dir = candidates.find((d) => existsSync(join(d, "initdb")) && existsSync(join(d, "pg_ctl")));
  if (!dir) throw new Error("initdb et pg_ctl (PostgreSQL 16) sont introuvables : installez le serveur PostgreSQL 16 pour lancer ces tests.");
  return dir;
}

export const ADMIN_URL = process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak";

/** Expéditeur simulé qui peut refuser. */
export function opsEmail(fail = false) {
  const s = createFakeSender();
  return fail ? { ...s, sendEmail: async () => ({ ok: false as const, outcome: "ERREUR" as const }) } : s;
}

export function writeTmp(name: string, text: string): string {
  const f = join(mkdtempSync(join(tmpdir(), "timbak-f-")), name);
  writeFileSync(f, text);
  return f;
}
