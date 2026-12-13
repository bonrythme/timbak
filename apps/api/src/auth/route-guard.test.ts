import type { Db } from "@timbak/db";
import { describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

describe("refus par défaut", () => {
  it("le serveur refuse une route sans règle d'accès", async () => {
    const { server } = testServer({} as Db);
    expect(() => server.get("/oubli", async () => "ok")).toThrow(/sans règle d'accès/);
    expect(() => server.get("/vide", { config: { access: "auth", roles: [] } }, async () => "ok")).toThrow(/sans règle d'accès/);
    await server.close();
  });

  it("toutes les routes du serveur déclarent leur règle d'accès", async () => {
    const { server } = testServer({} as Db);
    await expect(server.ready()).resolves.toBeDefined();
    await server.close();
  });
});
