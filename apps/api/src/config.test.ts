import { describe, expect, it } from "vitest";
import { DEV_AUTH_SECRET, loadConfig } from "./config.js";

const base = { APP_DATABASE_URL: "postgres://x", AUTH_SECRET: "a".repeat(32), EMAIL_FROM: "no-reply@timbak.fr" };

describe("configuration", () => {
  it("lit les valeurs et découpe les origines autorisées", () => {
    const c = loadConfig({ ...base, APP_ORIGINS: "http://localhost:5173, tauri://localhost" });
    expect(c.appOrigins).toEqual(["http://localhost:5173", "tauri://localhost"]);
    expect(c.brevoApiKey).toBeNull();
    expect(c.isProduction).toBe(false);
  });
  it("refuse un secret trop court", () => {
    expect(() => loadConfig({ ...base, AUTH_SECRET: "court" })).toThrow();
  });
  it("en production : refuse l'absence de clé Brevo et le secret de développement", () => {
    expect(() => loadConfig({ ...base, NODE_ENV: "production" })).toThrow();
    expect(() => loadConfig({ ...base, NODE_ENV: "production", BREVO_API_KEY: "k", AUTH_SECRET: DEV_AUTH_SECRET })).toThrow();
    expect(loadConfig({ ...base, NODE_ENV: "production", BREVO_API_KEY: "k" }).isProduction).toBe(true);
  });
  it("le message d'erreur ne contient pas le secret", () => {
    try {
      loadConfig({ ...base, AUTH_SECRET: "secret-court" });
    } catch (e) {
      expect(String(e)).not.toContain("secret-court");
    }
  });
});
