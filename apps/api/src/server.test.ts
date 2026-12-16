import type { Db } from "@timbak/db";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "./test-support.js";

// Aucune requête ne touche la base dans ces tests.
const { server } = testServer({} as Db);

afterAll(async () => {
  await server.close();
});

describe("API Timbak", () => {
  it("répond OK sur /health", async () => {
    const res = await server.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("répond 404 sur une route inconnue", async () => {
    const res = await server.inject({ method: "GET", url: "/inconnu" });
    expect(res.statusCode).toBe(404);
  });

  it("refuse une route protégée sans jeton, sans toucher la base", async () => {
    const res = await server.inject({ method: "GET", url: "/me" });
    expect(res.statusCode).toBe(401);
    const bad = await server.inject({ method: "GET", url: "/me", headers: { authorization: "Bearer trop-court" } });
    expect(bad.statusCode).toBe(401);
  });
});

describe("origines des applications (T4.3 1c, ADR-049)", () => {
  // Valeur de production d'APP_ORIGINS (docs/ops-deploiement.md) : Tauri Windows et macOS, Capacitor iOS et Android.
  const APPS = ["tauri://localhost", "http://tauri.localhost", "capacitor://localhost", "https://localhost"];
  const t = testServer({} as Db, new Date(), { appOrigins: APPS });
  afterAll(async () => {
    await t.server.close();
  });
  const preflight = (origin: string, method = "GET") =>
    t.server.inject({ method: "OPTIONS", url: "/me", headers: { origin, "access-control-request-method": method, "access-control-request-headers": "authorization" } });

  it.each(APPS)("%s est acceptée", async (origin) => {
    const res = await preflight(origin);
    expect(res.headers["access-control-allow-origin"]).toBe(origin);
    expect(String(res.headers["access-control-allow-headers"])).toContain("authorization");
  });

  it("les méthodes utilisées par les écrans sont permises (DELETE : retirer une dépense dans Mes frais)", async () => {
    for (const method of ["GET", "POST", "PUT", "DELETE"]) {
      const res = await preflight("tauri://localhost", method);
      expect(String(res.headers["access-control-allow-methods"])).toContain(method);
    }
  });

  it("une autre origine est refusée (aucune autorisation renvoyée)", async () => {
    for (const origin of ["https://evil.example", "http://localhost", "tauri://evil", "capacitor://localhost.evil"]) {
      expect((await preflight(origin)).headers["access-control-allow-origin"]).toBeUndefined();
    }
  });
});

describe("erreurs internes", () => {
  it("ne renvoient ni requête ni paramètre au client, ni dans les journaux", async () => {
    const failing = {
      execute: async () => {
        throw new Error("Failed query: select auth_private.signup($1) params: parametre-secret@exemple.fr", {
          cause: { code: "22021" },
        });
      },
    } as unknown as Db;
    const t = testServer(failing);
    const res = await t.server.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { organizationName: "Org", displayName: "P", email: "parametre-secret@exemple.fr" },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "ERREUR" });
    const logs = t.logs.join("\n");
    expect(logs).toContain("22021");
    expect(logs).not.toContain("parametre-secret");
    expect(logs).not.toContain("Failed query");
    await t.server.close();
  });

  it("un JSON mal formé reçoit une réponse sobre", async () => {
    const res = await server.inject({ method: "POST", url: "/auth/login/request", payload: "{pas du json", headers: { "content-type": "application/json" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "DONNEES_INVALIDES" });
  });
});
