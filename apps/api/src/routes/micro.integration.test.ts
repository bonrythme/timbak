import { organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { declarationDtoSchema, ledgerDtoSchema, thresholdsDtoSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { pdfTexts } from "../pdf/pdf-text.test-helper.js";
import { testServer } from "../test-support.js";

/* T2.4 étape 1 (ADR-030) — routes « Mes chiffres » : dirigeant d'une micro-entreprise seulement. */

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

async function newAdmin(t: T, micro = true, chargesVat: "YES" | "NO" = "NO") {
  const email = `chiffres-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  await owner.db.update(organizations).set({ legalName: "BOUTIQUE DU LAGON", siret: "73282932000074" }).where(eq(organizations.id, orgId));
  await owner.db.insert(organizationTaxSettings).values({
    organizationId: orgId,
    territory: "FR_METRO",
    isMicro: micro,
    microActivity: micro ? "VENTE" : null,
    cfpCategory: micro ? "COMMERCANT" : null,
    vlOption: micro ? false : null,
    activityStart: micro ? "2020-01-01" : null,
    chargesVat,
    declarationPeriod: micro ? "TRIMESTRIELLE" : null,
    confirmedRates:
      chargesVat === "YES"
        ? [{ tax: "TVA", activityType: "NORMAL", period: "ALL", rateBp: 2_000, effectiveFrom: "2014-01-01", verifiedOn: "2026-12-13", label: "TVA normale", sourceUrl: "https://www.impots.gouv.fr" }]
        : [],
    confirmedBy: me.user.id,
  });
  return token;
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const recette = (over: object = {}) => ({ kind: "RECETTE", receivedOn: "2026-07-15", amountCents: 12_345, method: "ESPECES", nature: "BIEN", clientLabel: "Client de passage", invoiceId: null, reference: null, ...over });

describe("Mes chiffres : routes", () => {
  it("parcours : recette, annulation, livre, exports, déclaration, seuils", async () => {
    const t = testServer(app.db, new Date("2026-12-14T10:00:00Z"));
    const token = await newAdmin(t);
    const added = await req(t, "POST", "/micro/receipts", token, recette());
    expect(added.statusCode).toBe(201);
    const id = added.json().id as string;
    await req(t, "POST", "/micro/receipts", token, recette({ receivedOn: "2026-11-02", amountCents: 5_000 }));
    expect((await req(t, "POST", `/micro/receipts/${id}/cancel`, token)).statusCode).toBe(204);
    expect((await req(t, "POST", `/micro/receipts/${id}/cancel`, token)).json()).toEqual({ error: "DEJA_ANNULEE" });

    const l = ledgerDtoSchema.parse((await req(t, "GET", "/micro/receipts?year=2026", token)).json());
    expect(l.rows.map((r) => r.amountCents)).toEqual([12_345, -12_345, 5_000]);
    expect(l.total.amountCents).toBe(5_000);

    const csv = await req(t, "GET", "/micro/receipts/export.csv?year=2026", token);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("livre-des-recettes-2026.csv");
    expect(csv.body).toContain("-123,45");
    expect(csv.body).toContain("Total 3e trimestre;;;;0,00;0,00");
    expect(csv.body).toContain("Total 4e trimestre;;;;50,00;50,00");
    const pdf = await req(t, "GET", "/micro/receipts/export.pdf?year=2026", token);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    const texts = pdfTexts(pdf.rawPayload).join("\n");
    expect(texts).toContain("BOUTIQUE DU LAGON");
    expect(texts).toContain("Total 4e trimestre");

    const d = declarationDtoSchema.parse((await req(t, "GET", "/micro/declaration", token)).json());
    expect(d.period).toEqual({ start: "2026-10-01", end: "2026-12-31", dueOn: "2027-01-31" });
    expect(d.ended).toBe(false);
    expect((await req(t, "POST", "/micro/declarations", token, { periodStart: "2026-10-01" })).json()).toEqual({ error: "PERIODE_NON_TERMINEE" });
    // Le 3e trimestre est terminé : on le note, chiffres recalculés par le serveur (les montants envoyés sont refusés).
    expect((await req(t, "POST", "/micro/declarations", token, { periodStart: "2026-07-01", totalCents: 1 })).statusCode).toBe(400);
    const rec = await req(t, "POST", "/micro/declarations", token, { periodStart: "2026-07-01" });
    expect(rec.statusCode).toBe(201);
    expect(declarationDtoSchema.parse(rec.json()).declared?.declaredOn).toBe("2026-12-14");
    expect((await req(t, "POST", "/micro/declarations", token, { periodStart: "2026-07-01" })).json()).toEqual({ error: "DEJA_DECLAREE" });

    const s = thresholdsDtoSchema.parse((await req(t, "GET", "/micro/thresholds", token)).json());
    expect(s.gauges.find((g) => g.family === "TVA" && g.scope === "GLOBAL")?.cumulCents).toBe(5_000);
    expect((await req(t, "GET", "/micro/thresholds?year=2027", token)).json()).toEqual({ error: "ANNEE_FUTURE" });
    expect(thresholdsDtoSchema.parse((await req(t, "GET", "/micro/thresholds?year=2025", token)).json()).year).toBe(2025);
  });

  it("salarié : 403 partout, aucune donnée ; entreprise non micro : 403", async () => {
    const t = testServer(app.db, new Date("2026-12-14T10:00:00Z"));
    const admin = await newAdmin(t);
    const field = await newField(t, admin);
    const urls: ["GET" | "POST", string, object?][] = [
      ["GET", "/micro/receipts"],
      ["POST", "/micro/receipts", recette()],
      ["POST", `/micro/receipts/${crypto.randomUUID()}/cancel`],
      ["GET", "/micro/receipts/export.pdf"],
      ["GET", "/micro/receipts/export.csv"],
      ["GET", "/micro/declaration"],
      ["POST", "/micro/declarations", { periodStart: "2026-07-01" }],
      ["GET", "/micro/thresholds"],
    ];
    for (const [m, u, b] of urls) {
      const r = await req(t, m, u, field, b);
      expect(r.statusCode, u).toBe(403);
      expect(r.body).not.toContain("Client de passage");
    }
    const company = await newAdmin(t, false);
    for (const [m, u, b] of urls.filter(([, u]) => !u.includes("/cancel"))) expect((await req(t, m, u, company, b)).json(), u).toEqual({ error: "PAS_MICRO" });
  });

  it("recette sans facture avec TVA (3c) : taux obligatoire (400 TAUX_REQUIS), confirmé, livre en HT", async () => {
    const t = testServer(app.db, new Date("2026-12-14T10:00:00Z"));
    const token = await newAdmin(t, true, "YES");
    expect((await req(t, "POST", "/micro/receipts", token, recette({ amountCents: 12_000 }))).json()).toEqual({ error: "TAUX_REQUIS" });
    const bad = await req(t, "POST", "/micro/receipts", token, recette({ amountCents: 12_000, vatBp: 550 }));
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: "TAUX_NON_CONFIRME" }]);
    expect((await req(t, "POST", "/micro/receipts", token, recette({ amountCents: 12_000, vatBp: 2_000 }))).statusCode).toBe(201);
    const l = ledgerDtoSchema.parse((await req(t, "GET", "/micro/receipts?year=2026", token)).json());
    expect(l.rows.map((r) => [r.amountCents, r.baseCents])).toEqual([[12_000, 10_000]]);
    const franchise = await newAdmin(t);
    const f = await req(t, "POST", "/micro/receipts", franchise, recette({ vatBp: 2_000 }));
    expect([f.statusCode, f.json()]).toEqual([400, { error: "TAUX_INTERDIT" }]);
  });

  it("corps et paramètres invalides : 400, jamais 500", async () => {
    const t = testServer(app.db, new Date("2026-12-14T10:00:00Z"));
    const token = await newAdmin(t);
    const cases: ["GET" | "POST", string, object?][] = [
      ["POST", "/micro/receipts", recette({ amountCents: 0 })],
      ["POST", "/micro/receipts", recette({ amountCents: 12.5 })],
      ["POST", "/micro/receipts", recette({ receivedOn: "2026-02-30" })],
      ["POST", "/micro/receipts", recette({ kind: "AUTRE" })],
      ["POST", "/micro/receipts", recette({ clientLabel: "x".repeat(121) })],
      ["POST", "/micro/receipts", { ...recette(), extra: 1 }],
      ["POST", "/micro/receipts", recette({ receivedOn: "2026-12-15" })],
      ["POST", "/micro/declarations", { periodStart: "2026-07-02" }],
      ["GET", "/micro/receipts?year=abc"],
      ["GET", "/micro/declaration?period=demain"],
      ["GET", "/micro/thresholds?year=1999"],
    ];
    for (const [m, u, b] of cases) expect((await req(t, m, u, token, b)).statusCode, `${u} ${JSON.stringify(b)}`).toBe(400);
    expect((await req(t, "POST", "/micro/receipts/pas-un-id/cancel", token)).statusCode).toBe(404);
  });
});
