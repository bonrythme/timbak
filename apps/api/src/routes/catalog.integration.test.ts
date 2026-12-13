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
  const email = `catalogue-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  return (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const radiateur = { kind: "ARTICLE", label: "Radiateur 1500 W", reference: "R-15", unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: 12_000 };

describe("catalogue : routes du dirigeant", () => {
  it("parcours : créer, réception 10, recompte 8, historique, liste", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const created = await req(t, "POST", "/catalog", admin, radiateur);
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json()).toMatchObject({ label: "Radiateur 1500 W", archived: false, hasMovements: false, stock: { physicalMilli: 0, reservedMilli: 0, sellableMilli: 0, state: "EPUISE" } });

    const r1 = await req(t, "POST", `/catalog/${id}/reception`, admin, { quantity: "10", note: "Livraison Cedeo" });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().stock).toMatchObject({ physicalMilli: 10_000, sellableMilli: 10_000, state: "DISPONIBLE" });
    const r2 = await req(t, "POST", `/catalog/${id}/recount`, admin, { counted: "8" });
    expect(r2.json().stock).toMatchObject({ physicalMilli: 8_000, state: "DISPONIBLE" });
    expect(r2.json().hasMovements).toBe(true);

    const hist = await req(t, "GET", `/catalog/${id}/movements`, admin);
    expect(hist.json().movements.map((m: { kind: string; physicalDeltaMilli: number }) => [m.kind, m.physicalDeltaMilli])).toEqual([["RECOMPTE", -2_000], ["RECEPTION", 10_000]]);
    expect(hist.json().movements[1]).toMatchObject({ note: "Livraison Cedeo", userName: "Paul" });

    await req(t, "POST", "/catalog", admin, { ...radiateur, kind: "PRESTATION", label: "Pose", unit: "HEURE", reference: null, purchasePriceCents: null });
    const list = await req(t, "GET", "/catalog", admin);
    expect(list.json().items.map((i: { label: string }) => i.label)).toEqual(["Pose", "Radiateur 1500 W"]);
    expect(list.json().items[0].stock).toBeNull();
    await t.server.close();
  });

  it("à commander : une réservation au-delà du stock est signalée avec le manque exact", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const id = (await req(t, "POST", "/catalog", admin, radiateur)).json().id as string;
    await req(t, "POST", `/catalog/${id}/reception`, admin, { quantity: "2" });
    const orgId = (await req(t, "GET", "/me", admin)).json().organization.id as string;
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
      await tx.execute(sql`insert into stock_movements (organization_id, item_id, kind, physical_delta_milli, reserved_delta_milli) values (${orgId}, ${id}, 'RESERVATION', 0, 5000)`);
    });
    const item = (await req(t, "GET", "/catalog", admin)).json().items[0];
    expect(item.stock).toEqual({ physicalMilli: 2_000, reservedMilli: 5_000, sellableMilli: -3_000, state: "A_COMMANDER", missingMilli: 3_000 });
    await t.server.close();
  });

  it("salarié : 403 sur chaque route", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const field = await newField(t, admin);
    const id = (await req(t, "POST", "/catalog", admin, radiateur)).json().id as string;
    const calls: [("GET" | "POST" | "PUT"), string, object?][] = [
      ["GET", "/catalog"],
      ["GET", "/catalog/vat-categories"],
      ["POST", "/catalog", radiateur],
      ["PUT", `/catalog/${id}`, radiateur],
      ["POST", `/catalog/${id}/archive`],
      ["POST", `/catalog/${id}/restore`],
      ["POST", `/catalog/${id}/reception`, { quantity: "1" }],
      ["POST", `/catalog/${id}/recount`, { counted: "1" }],
      ["GET", `/catalog/${id}/movements`],
    ];
    for (const [m, u, p] of calls) expect({ u, s: (await req(t, m, u, field, p)).statusCode }).toEqual({ u, s: 403 });
    await t.server.close();
  });

  it("article d'une autre entreprise : 404 partout", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const idB = (await req(t, "POST", "/catalog", b, radiateur)).json().id as string;
    for (const [m, u, p] of [
      ["PUT", `/catalog/${idB}`, radiateur],
      ["POST", `/catalog/${idB}/archive`],
      ["POST", `/catalog/${idB}/reception`, { quantity: "1" }],
      ["POST", `/catalog/${idB}/recount`, { counted: "1" }],
      ["GET", `/catalog/${idB}/movements`],
      ["GET", `/catalog/pas-un-uuid/movements`],
    ] as const) {
      expect({ u, s: (await req(t, m, u, a, p as object | undefined)).statusCode }).toEqual({ u, s: 404 });
    }
    expect((await req(t, "GET", "/catalog", a)).json().items).toEqual([]);
    await t.server.close();
  });

  it("erreurs de saisie : 400, 409", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const id = (await req(t, "POST", "/catalog", admin, radiateur)).json().id as string;
    expect((await req(t, "POST", `/catalog/${id}/reception`, admin, { quantity: "1,5" })).json()).toEqual({ error: "UNITE_ENTIERE" });
    expect((await req(t, "POST", `/catalog/${id}/reception`, admin, { quantity: "0" })).statusCode).toBe(400);
    expect((await req(t, "POST", `/catalog/${id}/reception`, admin, { quantity: "abc" })).statusCode).toBe(400);
    expect((await req(t, "POST", `/catalog/${id}/recount`, admin, { counted: "-1" })).statusCode).toBe(400);
    expect((await req(t, "POST", "/catalog", admin, { ...radiateur, unitPriceCents: 14.9 })).statusCode).toBe(400);
    expect((await req(t, "POST", "/catalog", admin, { ...radiateur, label: "radiateur 1500 w" })).statusCode).toBe(409);
    const pose = (await req(t, "POST", "/catalog", admin, { ...radiateur, kind: "PRESTATION", label: "Pose", unit: "HEURE" })).json().id as string;
    expect((await req(t, "POST", `/catalog/${pose}/reception`, admin, { quantity: "1" })).json()).toEqual({ error: "PAS_UN_ARTICLE" });
    await req(t, "POST", `/catalog/${id}/reception`, admin, { quantity: "3" });
    const changed = await req(t, "PUT", `/catalog/${id}`, admin, { ...radiateur, unit: "M2" });
    expect([changed.statusCode, changed.json()]).toEqual([409, { error: "TYPE_FIGE" }]);
    await t.server.close();
  });

  it("retirer puis restaurer ; liste des retirés", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const id = (await req(t, "POST", "/catalog", admin, radiateur)).json().id as string;
    expect((await req(t, "POST", `/catalog/${id}/archive`, admin)).json()).toMatchObject({ archived: true });
    expect((await req(t, "GET", "/catalog", admin)).json().items).toEqual([]);
    expect((await req(t, "GET", "/catalog?archived=1", admin)).json().items.map((i: { id: string }) => i.id)).toEqual([id]);
    expect((await req(t, "POST", `/catalog/${id}/restore`, admin)).json()).toMatchObject({ archived: false });
    await t.server.close();
  });

  it("catégorie de TVA absente du territoire : refusée (400 TVA_INDISPONIBLE)", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const r = await req(t, "POST", "/catalog", admin, { ...radiateur, vatCategory: "DOM_1_05" });
    expect([r.statusCode, r.json()]).toEqual([400, { error: "TVA_INDISPONIBLE" }]);
    const id = (await req(t, "POST", "/catalog", admin, radiateur)).json().id as string;
    expect((await req(t, "PUT", `/catalog/${id}`, admin, { ...radiateur, vatCategory: "DOM_1_75" })).json()).toEqual({ error: "TVA_INDISPONIBLE" });
    await t.server.close();
  });

  it("500 fiches actives au plus : la 501e est refusée avec un message, jamais coupée en silence", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const me = (await req(t, "GET", "/me", admin)).json();
    await owner.db.execute(sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      select ${me.organization.id}::uuid, 'PRESTATION', 'Fiche ' || g, 'FORFAIT', 100, 'NORMAL', ${me.user.id}::uuid from generate_series(1, 500) g`);
    const r = await req(t, "POST", "/catalog", admin, radiateur);
    expect([r.statusCode, r.json()]).toEqual([409, { error: "CATALOGUE_PLEIN" }]);
    const first = (await req(t, "GET", "/catalog", admin)).json().items[0].id as string;
    await req(t, "POST", `/catalog/${first}/archive`, admin);
    expect((await req(t, "POST", "/catalog", admin, radiateur)).statusCode).toBe(201);
    expect((await req(t, "POST", `/catalog/${first}/restore`, admin)).json()).toEqual({ error: "CATALOGUE_PLEIN" });
    await t.server.close();
  });

  it("aucun mouvement sur un article retiré", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const id = (await req(t, "POST", "/catalog", admin, radiateur)).json().id as string;
    await req(t, "POST", `/catalog/${id}/archive`, admin);
    expect((await req(t, "POST", `/catalog/${id}/reception`, admin, { quantity: "2" })).json()).toEqual({ error: "ARTICLE_RETIRE" });
    await t.server.close();
  });

  it("catégories de TVA : métropole par défaut tant que les taux ne sont pas confirmés", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const r = (await req(t, "GET", "/catalog/vat-categories", admin)).json();
    expect(r.confirmed).toBe(false);
    expect(r.options.map((o: { category: string; rateBp: number }) => [o.category, o.rateBp])).toEqual([["NORMAL", 2000], ["INTERMEDIAIRE", 1000], ["REDUIT", 550], ["PARTICULIER", 210]]);
    await t.server.close();
  });
});
