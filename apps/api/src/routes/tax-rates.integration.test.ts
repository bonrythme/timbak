import { appDb } from "@timbak/db/testing";
import { taxRatesResponseSchema } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

const app = appDb();
afterAll(() => app.close());

type T = ReturnType<typeof testServer>;
const get = (t: T, url: string, token?: string) =>
  t.server.inject({ method: "GET", url, ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}) });

async function newAdmin(t: T) {
  const email = `taux-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Atelier Taux", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  return (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
}

async function newField(t: T, admin: string) {
  const res = await t.server.inject({ method: "POST", url: "/team/field-users", headers: { authorization: `Bearer ${admin}` }, payload: { displayName: "Léa" } });
  const code = res.json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}

describe("GET /tax-rates", () => {
  it("le dirigeant reçoit les taux réunionnais en vigueur", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const res = await get(t, "/tax-rates?territory=REUNION&date=2026-12-13", admin);
    expect(res.statusCode).toBe(200);
    const body = taxRatesResponseSchema.parse(res.json());
    expect(body).toEqual(res.json());
    expect(body.territory).toBe("REUNION");
    const find = (tax: string, a: string, p = "ALL") => body.rates.find((r) => r.tax === tax && r.activityType === a && r.period === p)?.rateBp;
    expect(find("TVA", "NORMAL")).toBe(850);
    expect(find("URSSAF_MICRO", "VENTE", "DOM_P1")).toBe(210);
    expect(find("TVA", "DOM_1_75")).toBe(175);
    expect(find("URSSAF_MICRO", "VENTE")).toBeUndefined();
    expect(body.rates).toHaveLength(23);
  });

  it("chaque taux indique sa source et sa date de vérification", async () => {
    const t = testServer(app.db);
    const body = taxRatesResponseSchema.parse((await get(t, "/tax-rates?territory=FR_METRO&date=2026-12-13", await newAdmin(t))).json());
    expect(body.rates.length).toBeGreaterThan(0);
    for (const r of body.rates) {
      expect(r.verifiedOn).toBe("2026-12-13");
      expect(r.sourceUrl).toMatch(/^https:\/\//);
    }
  });

  it("une année impossible pour la base donne un refus, pas une erreur", async () => {
    const t = testServer(app.db);
    expect((await get(t, "/tax-rates?territory=REUNION&date=0000-01-01", await newAdmin(t))).statusCode).toBe(400);
  });

  it("le 1er janvier 2027, le taux de 1,75 % a disparu", async () => {
    const t = testServer(app.db);
    const body = (await get(t, "/tax-rates?territory=REUNION&date=2027-01-01", await newAdmin(t))).json();
    expect(body.rates.some((r: { activityType: string }) => r.activityType === "DOM_1_75")).toBe(false);
    expect(body.rates).toHaveLength(22);
  });

  it("territoire sans taux ou date trop ancienne : liste vide", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    expect((await get(t, "/tax-rates?territory=GUYANE&date=2026-12-13", admin)).json().rates).toEqual([]);
    expect((await get(t, "/tax-rates?territory=FR_METRO&date=2025-06-01", admin)).json().rates).toEqual([]);
  });

  it("paramètres invalides : refus", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    for (const url of ["/tax-rates?territory=REUNION&date=2026-02-30", "/tax-rates?territory=PARIS&date=2026-12-13", "/tax-rates?territory=REUNION", "/tax-rates"]) {
      expect({ url, status: (await get(t, url, admin)).statusCode }).toEqual({ url, status: 400 });
    }
  });

  it("refusé au salarié et sans connexion", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const field = await newField(t, admin);
    expect((await get(t, "/tax-rates?territory=REUNION&date=2026-12-13", field)).statusCode).toBe(403);
    expect((await get(t, "/tax-rates?territory=REUNION&date=2026-12-13")).statusCode).toBe(401);
  });
});
