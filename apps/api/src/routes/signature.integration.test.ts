import { appDb, ownerDb } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

async function newAdmin(t: T) {
  const email = `signature-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", token)).json().organization.id as string;
  return { token, orgId };
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}

/** Structure PNG (en-tête, IHDR, IEND) : ce que vérifie le serveur. `fill` distingue deux images. */
function png(width = 400, height = 150, fill = 1, size = 200): Buffer {
  const b = Buffer.alloc(size, fill);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b.set([8, 6, 0, 0, 0], 24);
  b.set([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], size - 12);
  return b;
}
const body = (image: Buffer, source = "DRAWN") => ({ imagePngBase64: image.toString("base64"), source });

const identity = {
  siret: "99900000100019",
  legalName: "<b>A&B</b>",
  addressLine1: "12 RUE DES LILAS",
  addressLine2: null,
  postalCode: "97400",
  city: "SAINT-DENIS",
  legalFormCode: "1000",
  nafCode: null,
  nafNomenclature: null,
  source: "MANUAL",
};

describe("signature du dirigeant", () => {
  it("enregistrer, relire octet pour octet, avec des en-têtes sûrs", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    expect((await req(t, "GET", "/company/signature", token)).statusCode).toBe(404);
    const saved = await req(t, "PUT", "/company/signature", token, body(png()));
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ source: "DRAWN" });
    const got = await req(t, "GET", "/company/signature", token);
    expect(got.statusCode).toBe(200);
    expect(got.headers["content-type"]).toBe("image/png");
    expect(got.headers["x-content-type-options"]).toBe("nosniff");
    expect(got.headers["cache-control"]).toBe("private, no-store");
    expect(got.rawPayload.equals(png())).toBe(true);
  });

  it("remplacer : la nouvelle est servie, l'ancienne est gardée", async () => {
    const t = testServer(app.db);
    const { token, orgId } = await newAdmin(t);
    await req(t, "PUT", "/company/signature", token, body(png()));
    expect((await req(t, "PUT", "/company/signature", token, body(png(400, 150, 2), "PHOTO"))).json()).toMatchObject({ source: "PHOTO" });
    expect((await req(t, "GET", "/company/signature", token)).rawPayload.equals(png(400, 150, 2))).toBe(true);
    const rows = await owner.db.execute<{ active: number; total: number }>(
      sql`SELECT count(*) FILTER (WHERE replaced_at IS NULL)::int AS active, count(*)::int AS total FROM leader_signatures WHERE organization_id = ${orgId}`,
    );
    expect([...rows][0]).toEqual({ active: 1, total: 2 });
  });

  it("deux envois en même temps : une seule signature active, aucune erreur", async () => {
    const t = testServer(app.db);
    const { token, orgId } = await newAdmin(t);
    const [a, b] = await Promise.all([req(t, "PUT", "/company/signature", token, body(png(400, 150, 3))), req(t, "PUT", "/company/signature", token, body(png(400, 150, 4)))]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const rows = await owner.db.execute<{ active: number }>(sql`SELECT count(*)::int AS active FROM leader_signatures WHERE organization_id = ${orgId} AND replaced_at IS NULL`);
    expect([...rows][0]).toEqual({ active: 1 });
  });

  it("image refusée proprement (jamais d'erreur 500)", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0)]);
    const cases: object[] = [
      body(jpeg),
      body(png(10_000, 10_000)),
      { imagePngBase64: "@@pas du base64@@", source: "DRAWN" },
      { ...body(png()), extra: true },
      { ...body(png()), source: "SCAN" },
      body(png(400, 150, 1, 204_801)),
      body(png().subarray(0, 120)),
    ];
    for (const c of cases) expect((await req(t, "PUT", "/company/signature", token, c)).statusCode).toBe(400);
    expect((await req(t, "GET", "/company/signature", token)).statusCode).toBe(404);
  });

  it("un salarié n'accède à rien ; une autre entreprise ne voit pas la signature", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    await req(t, "PUT", "/company/signature", a.token, body(png()));
    const field = await newField(t, a.token);
    for (const [m, url, p] of [
      ["PUT", "/company/signature", body(png())],
      ["GET", "/company/signature"],
      ["GET", "/company/stamp"],
      ["POST", "/onboarding/signature/later", {}],
    ] as const)
      expect({ url, status: (await req(t, m, url, field, p)).statusCode }).toEqual({ url, status: 403 });
    expect((await req(t, "GET", "/company/signature", b.token)).statusCode).toBe(404);
  });

  it("tampon : exige l'identité ; tout texte échappé ; en-têtes stricts", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    expect((await req(t, "GET", "/company/stamp", token)).statusCode).toBe(409);
    await req(t, "PUT", "/company/identity", token, identity);
    const r = await req(t, "GET", "/company/stamp", token);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/svg+xml; charset=utf-8");
    expect(r.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.body).toContain("&lt;b&gt;A&amp;B&lt;/b&gt;");
    expect(r.body).not.toContain("<b>");
    expect(r.body).toContain("SIRET 999 000 001 00019");
  });

  it("parcours : la signature termine la 6e étape, sans jamais renvoyer l'image", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    await req(t, "PUT", "/company/signature", token, body(png()));
    const s = (await req(t, "GET", "/onboarding", token)).json();
    expect(s.signature).toMatchObject({ source: "DRAWN" });
    expect(Object.keys(s.signature).sort()).toEqual(["createdAt", "source"]);
    expect(JSON.stringify(s)).not.toContain(png().toString("base64").slice(0, 20));
  });
});
