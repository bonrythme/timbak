import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { createBrevoSender } from "../providers/brevo.js";
import { pgEnvFromUrl, pgSource, runBackup } from "./backup.js";
import { loadBackupConfig, loadControlConfig, type CommonOpsConfig } from "./ops-config.js";
import { runRestoreCheck } from "./restore-check.js";
import { watchBackups } from "./watch.js";
import { createS3 } from "./s3.js";

/**
 * Tâches d'exploitation (T4.3 1a, ADR-047), lancées par `timbak-ops <commande>` dans l'image `ops`.
 * Sortie 0 = réussi ; 1 = échec ou alerte (Coolify et cron le voient). Aucune adresse ni clé n'est écrite.
 */
export interface CliDeps {
  /** Tâches longues (sauvegarde, contrôle) : remplaçables dans les tests. */
  tasks?: Partial<Record<"backup" | "watch" | "restore-check", (env: Record<string, string | undefined>) => Promise<number>>>;
  run(cmd: string, args: string[], opts: { cwd: string; env: Record<string, string | undefined> }): Promise<number>;
  log(line: string): void;
}

const ROOT = join(import.meta.dirname, "../../../..");
const COMMANDS = ["migrate", "backup", "watch", "restore-check"] as const;

export async function runCli(argv: string[], env: Record<string, string | undefined>, deps: CliDeps): Promise<number> {
  const [command] = argv;
  switch (command) {
    case "migrate": {
      const admin = env["ADMIN_DATABASE_URL"]?.trim();
      // Jamais le repli « localhost » de drizzle.config.ts : sans adresse, on s'arrête.
      if (!admin) {
        deps.log("ADMIN_DATABASE_URL est obligatoire pour les migrations.");
        return 1;
      }
      const db = join(ROOT, "packages/db");
      const code = await deps.run(join(db, "node_modules/.bin/drizzle-kit"), ["migrate"], { cwd: db, env: { ...env, DATABASE_URL: admin } });
      deps.log(code === 0 ? "migrations : terminé" : "migrations : échec");
      return code === 0 ? 0 : 1;
    }
    case "backup":
    case "watch":
    case "restore-check": {
      const task = deps.tasks?.[command] ?? REAL_TASKS[command];
      try {
        return await task(env);
      } catch (e) {
        // Message court (variable manquante, alerte non partie…), jamais de valeur.
        deps.log(`${command} : ${e instanceof Error ? e.message : "échec"}`);
        return 1;
      }
    }
    default:
      deps.log(`Commande inconnue. Commandes : ${COMMANDS.join(", ")}.`);
      return 1;
  }
}

export const opsTools = (c: CommonOpsConfig) => ({
  s3: createS3(c.s3),
  email: createBrevoSender({ apiKey: c.brevoApiKey, from: c.emailFrom }),
});
const jsonLog = (event: string, fields: Record<string, unknown> = {}) => console.log(JSON.stringify({ ops: event, ...fields }));

const REAL_TASKS: Record<"backup" | "watch" | "restore-check", (env: Record<string, string | undefined>) => Promise<number>> = {
  async backup(env) {
    const c = loadBackupConfig(env);
    const source = pgSource(c.adminDatabaseUrl);
    try {
      const r = await runBackup({ source, pgEnv: pgEnvFromUrl(c.adminDatabaseUrl), recipients: c.recipients, ...opsTools(c), operatorEmail: c.operatorEmail, now: () => new Date(), tmpDir: tmpdir(), isProduction: true, log: jsonLog });
      return r === "OK" ? 0 : 1;
    } finally {
      await source.close();
    }
  },
  async watch(env) {
    const c = loadControlConfig(env);
    const r = await watchBackups({ ...opsTools(c), operatorEmail: c.operatorEmail, now: () => new Date() });
    return r === "OK" ? 0 : 1;
  },
  async "restore-check"(env) {
    const c = loadControlConfig(env);
    const r = await runRestoreCheck({ ...opsTools(c), identityFile: c.identityFile, operatorEmail: c.operatorEmail, tmpDir: c.restoreTmpDir, now: () => new Date(), log: jsonLog });
    return r === "OK" ? 0 : 1;
  },
};

/** Processus fils dont la sortie va sur la console du conteneur (pas dans un email). */
const run: CliDeps["run"] = (cmd, args, opts) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: "inherit" });
    child.on("error", () => resolve(127));
    child.on("exit", (code) => resolve(code ?? 1));
  });

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await runCli(process.argv.slice(2), process.env, { run, log: (line) => console.log(line) });
}
