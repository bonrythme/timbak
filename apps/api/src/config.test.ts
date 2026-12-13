import { describe, expect, it } from "vitest";
import { DEV_AUTH_SECRET, loadConfig } from "./config.js";

const base = { APP_DATABASE_URL: "postgres://x", REDIS_URL: "redis://localhost:6379", AUTH_SECRET: "a".repeat(32), EMAIL_FROM: "no-reply@timbak.fr", EMAIL_MODE: "console" };
const prod = { APP_DATABASE_URL: "postgres://x", REDIS_URL: "redis://localhost:6379", AUTH_SECRET: "a".repeat(32), EMAIL_FROM: "no-reply@timbak.fr", NODE_ENV: "production" };

describe("configuration", () => {
  it("REDIS_URL est obligatoire (file des actions validées)", () => {
    const { REDIS_URL: _r, ...noRedis } = base;
    expect(() => loadConfig(noRedis)).toThrow();
    expect(loadConfig(base).redisUrl).toBe("redis://localhost:6379");
  });
  it("lit les valeurs et découpe les origines autorisées", () => {
    const c = loadConfig({ ...base, APP_ORIGINS: "http://localhost:5173, tauri://localhost" });
    expect(c.appOrigins).toEqual(["http://localhost:5173", "tauri://localhost"]);
    expect(c.brevoApiKey).toBeNull();
    expect(c.isProduction).toBe(false);
  });
  it("refuse un secret trop court", () => {
    expect(() => loadConfig({ ...base, AUTH_SECRET: "court" })).toThrow();
  });
  it("en production : refuse l'absence de clé Brevo, le mode console et le secret de développement", () => {
    expect(() => loadConfig(prod)).toThrow();
    expect(() => loadConfig({ ...prod, EMAIL_MODE: "console" })).toThrow();
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", AUTH_SECRET: DEV_AUTH_SECRET })).toThrow();
    expect(loadConfig({ ...prod, BREVO_API_KEY: "k" }).isProduction).toBe(true);
  });
  it("NODE_ENV oublié : sans mode console explicite, la clé Brevo et un vrai secret restent obligatoires", () => {
    const { NODE_ENV: _n, ...noEnv } = prod;
    expect(() => loadConfig(noEnv)).toThrow();
    expect(() => loadConfig({ ...noEnv, BREVO_API_KEY: "k", AUTH_SECRET: DEV_AUTH_SECRET })).toThrow();
    expect(loadConfig({ ...base, AUTH_SECRET: DEV_AUTH_SECRET }).consoleEmail).toBe(true);
  });
  it("TRUST_PROXY est un nombre de proxys, jamais « toute la chaîne »", () => {
    expect(loadConfig({ ...base, TRUST_PROXY: "1" }).trustProxy).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: "true" }).trustProxy).toBe(false);
  });
  it("le message d'erreur ne contient pas le secret", () => {
    try {
      loadConfig({ ...base, AUTH_SECRET: "secret-court" });
    } catch (e) {
      expect(String(e)).not.toContain("secret-court");
    }
  });
  it("annuaire : simulé en développement seulement, coupé sans clé, réel avec clé", () => {
    expect(loadConfig({ ...base, SIRENE_MODE: "fake" }).sirene).toEqual({ mode: "fake" });
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", SIRENE_MODE: "fake" })).toThrow();
    expect(loadConfig(base).sirene).toEqual({ mode: "off" });
    expect(loadConfig({ ...base, SIRENE_API_KEY: " k " }).sirene).toEqual({ mode: "live", apiKey: "k" });
  });
});
