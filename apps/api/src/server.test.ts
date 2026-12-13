import { afterAll, describe, expect, it } from "vitest";
import { buildServer } from "./server.js";

const server = buildServer();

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
});
