import { describe, expect, it } from "vitest";
import { runCli, type CliDeps } from "./cli.js";

/* T4.3 1a (ADR-047) — point d'entrée des tâches d'exploitation. */
function deps(code = 0) {
  const calls: { cmd: string; args: string[]; env: Record<string, string | undefined>; cwd: string }[] = [];
  const out: string[] = [];
  const d: CliDeps = {
    run: async (cmd, args, opts) => {
      calls.push({ cmd, args, env: opts.env, cwd: opts.cwd });
      return code;
    },
    log: (line) => out.push(line),
  };
  return { d, calls, out };
}
const ADMIN = "postgres://postgres:motdepasse-tres-secret@postgres:5432/timbak";

describe("timbak-ops migrate", () => {
  it("sans ADMIN_DATABASE_URL : sortie 1, message clair, aucune migration lancée", async () => {
    const { d, calls, out } = deps();
    expect(await runCli(["migrate"], {}, d)).toBe(1);
    expect(calls).toEqual([]);
    expect(out.join("\n")).toContain("ADMIN_DATABASE_URL est obligatoire");
  });
  it("lance drizzle-kit avec DATABASE_URL pour ce seul processus, sans jamais écrire l'adresse", async () => {
    const { d, calls, out } = deps();
    expect(await runCli(["migrate"], { ADMIN_DATABASE_URL: ADMIN, PATH: "/usr/bin" }, d)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(["migrate"]);
    expect(calls[0]!.cmd).toMatch(/drizzle-kit$/);
    expect(calls[0]!.cwd).toMatch(/packages\/db$/);
    expect(calls[0]!.env["DATABASE_URL"]).toBe(ADMIN);
    expect(calls[0]!.args.join(" ")).not.toContain("motdepasse");
    expect(out.join("\n")).not.toContain("motdepasse");
  });
  it("échec de la migration : sortie 1", async () => {
    const { d } = deps(2);
    expect(await runCli(["migrate"], { ADMIN_DATABASE_URL: ADMIN }, d)).toBe(1);
  });
  it("commande inconnue : sortie 1 et liste des commandes", async () => {
    const { d, out } = deps();
    expect(await runCli(["n-importe"], {}, d)).toBe(1);
    expect(out.join("\n")).toContain("migrate");
  });
});
