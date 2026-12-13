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
