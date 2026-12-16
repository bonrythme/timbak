import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pgEnvFromUrl } from "./backup.js";
import { ADMIN_URL } from "./ops-test-support.js";

/*
 * T4.3 1a (ADR-047, relecture Fable I5) — deploy/roles.sql rejouable : en cas de sinistre, on restaure d'abord dans une
 * base à côté (`timbak_restaure`) sur le MÊME serveur, où les rôles existent déjà.
 */
const ROLES = join(import.meta.dirname, "../../../../deploy/roles.sql");

describe("deploy/roles.sql", () => {
  it("se rejoue sans erreur sur un serveur où les rôles existent déjà (deux fois de suite)", () => {
    const env = { ...process.env, ...pgEnvFromUrl(ADMIN_URL) };
    for (let i = 0; i < 2; i++) execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", ROLES], { env, stdio: "pipe" });
    const out = execFileSync("psql", ["-X", "-At", "-c", "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'timbak\\_%' AND NOT rolsuper AND NOT rolbypassrls"], { env }).toString().trim();
    expect(Number(out)).toBeGreaterThanOrEqual(9);
  });
});
