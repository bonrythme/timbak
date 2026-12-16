import { spawn } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Tâches d'exploitation (T4.3 1a, ADR-047), lancées par `timbak-ops <commande>` dans l'image `ops`.
 * Sortie 0 = réussi ; 1 = échec ou alerte (Coolify et cron le voient). Aucune adresse ni clé n'est écrite.
 */
export interface CliDeps {
  run(cmd: string, args: string[], opts: { cwd: string; env: Record<string, string | undefined> }): Promise<number>;
  log(line: string): void;
}

const ROOT = join(import.meta.dirname, "../../../..");
const COMMANDS = ["migrate"] as const;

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
    default:
      deps.log(`Commande inconnue. Commandes : ${COMMANDS.join(", ")}.`);
      return 1;
  }
}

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
