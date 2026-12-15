import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/* Fil de lecture (relecture Fable) : lancé comme le worker (tsx), lecture normale puis arrêt forcé au-delà du temps. */
describe("lecture d'agenda dans un fil à part", () => {
  it("lit un agenda normal ; au-delà du temps permis, le fil est arrêté et la lecture rend TROP_LENT", () => {
    const script = fileURLToPath(new URL("../../scripts/check-parse-isolated.ts", import.meta.url));
    const r = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: fileURLToPath(new URL("../..", import.meta.url)), encoding: "utf8", timeout: 30_000 });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!) as { ok: number; slow: unknown; slowMs: number };
    expect(out.ok).toBeGreaterThan(100);
    expect(out.slow).toEqual({ ok: false, error: "TROP_LENT" });
    expect(out.slowMs).toBeLessThan(2_000);
  }, 40_000);
});
