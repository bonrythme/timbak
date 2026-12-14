import { organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { onboardingStateSchema, taxPreviewResponseSchema, type TaxAnswers } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { FAKE_SIRETS } from "../providers/sirene-fake.js";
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
  const email = `parcours-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  return (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const state = async (t: T, token: string) => onboardingStateSchema.parse((await req(t, "GET", "/onboarding", token)).json());

const identity = {
  siret: FAKE_SIRETS.plombierReunion,
  legalName: "PLOMBERIE DU LAGON",
  addressLine1: "12 RUE DES LILAS",
  addressLine2: null,
  postalCode: "97400",
  city: "SAINT-DENIS",
  legalFormCode: "1000",
  nafCode: "43.22A",
  nafNomenclature: "NAFRev2",
  source: "SIRENE",
};
const answers: TaxAnswers = {
  territory: "REUNION",
  isMicro: true,
  microActivity: "VENTE",
  cfpCategory: "ARTISAN",
  vlOption: false,
  activityStart: "2025-03-01",
  chargesVat: "YES",
  declarationPeriod: "TRIMESTRIELLE",
  secondMicroActivity: null,
};
const memory = { offers: [{ label: "Réparation fuite", usualPriceCents: 9000 }], workDays: ["MON"], workHours: null, clientAddress: "VOUS", tone: null };

async function preview(t: T, token: string, a: TaxAnswers = answers) {
  return taxPreviewResponseSchema.parse((await req(t, "POST", "/company/tax-settings/preview", token, a)).json());
}

describe("parcours d'inscription", () => {
  it("de bout en bout : chaque étape fait avancer, et la raison sociale remplace le nom provisoire", async () => {
    const t = testServer(app.db, new Date("2026-12-13T08:00:00Z"));
    const admin = await newAdmin(t);
    expect((await state(t, admin)).nextStep).toBe("IDENTITY");

    expect((await req(t, "PUT", "/company/identity", admin, identity)).statusCode).toBe(204);
    expect((await state(t, admin)).nextStep).toBe("TRADE_PACK");

    expect((await req(t, "PUT", "/company/trade-pack", admin, { tradePack: "CHANTIER" })).statusCode).toBe(204);
    expect((await state(t, admin)).nextStep).toBe("TAXES");

    const p = await preview(t, admin);
    if (p.status !== "OK") throw new Error("aperçu attendu");
    expect(p.isCorsica).toBe(false);
    expect(p.rates.find((r) => r.tax === "URSSAF_MICRO")?.period).toBe("DOM_P1");
    expect((await req(t, "POST", "/company/tax-settings", admin, { answers, rates: p.rates })).statusCode).toBe(201);
    expect((await state(t, admin)).nextStep).toBe("ACCOUNTANT");

    expect((await req(t, "PUT", "/company/accountant", admin, { hasAccountant: false })).statusCode).toBe(204);
    expect((await state(t, admin)).nextStep).toBe("MEMORY");

    expect((await req(t, "PUT", "/company/memory", admin, memory)).statusCode).toBe(204);
    expect(await state(t, admin)).toMatchObject({ completed: false, nextStep: "SIGNATURE", signature: null });

    expect((await req(t, "POST", "/onboarding/signature/later", admin, {})).statusCode).toBe(204);
    const s = await state(t, admin);
    expect(s).toMatchObject({ completed: true, nextStep: null, signature: null, tradePack: "CHANTIER", hasAccountant: false, taxesStale: false, memory });
    expect(s.identity?.legalName).toBe("PLOMBERIE DU LAGON");
    expect(s.taxes?.answers).toEqual(answers);
    expect((await req(t, "GET", "/me", admin)).json().organization.name).toBe("PLOMBERIE DU LAGON");
  });

  it("recherche dans l'annuaire : suggestions, SIRET invalide, limite de recherches", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const r = (await req(t, "GET", `/company/lookup?siret=${FAKE_SIRETS.plombierReunion}`, admin)).json();
    expect(r).toMatchObject({ status: "FOUND", suggestedTerritory: "REUNION", suggestedTradePack: "CHANTIER", suggestedActivityStart: "2025-03-01" });
    expect((await req(t, "GET", `/company/lookup?siret=${FAKE_SIRETS.masque}`, admin)).json()).toMatchObject({ status: "MASKED", suggestedTerritory: "FR_METRO" });
    // Entreprise créée avant 2000 : trouvée normalement, jamais une erreur.
    const old = await req(t, "GET", `/company/lookup?siret=${FAKE_SIRETS.ancienne}`, admin);
    expect(old.statusCode).toBe(200);
    expect(old.json()).toMatchObject({ status: "FOUND", suggestedActivityStart: "1987-06-01" });
    expect((await req(t, "GET", "/company/lookup?siret=73282932000075", admin)).statusCode).toBe(400);
    for (let i = 0; i < 7; i++) await req(t, "GET", `/company/lookup?siret=${FAKE_SIRETS.ferme}`, admin);
    expect((await req(t, "GET", `/company/lookup?siret=${FAKE_SIRETS.ferme}`, admin)).statusCode).toBe(429);
  });

  it("confirmation : refusée si le client a changé un taux, impossible si TVA inconnue, « plus tard » possible", async () => {
    const t = testServer(app.db, new Date("2026-12-13T08:00:00Z"));
    const admin = await newAdmin(t);
    await req(t, "PUT", "/company/identity", admin, identity);
    await req(t, "PUT", "/company/trade-pack", admin, { tradePack: "CHANTIER" });
    const p = await preview(t, admin);
    if (p.status !== "OK") throw new Error("aperçu attendu");
    const forged = p.rates.map((r, i) => (i === 0 ? { ...r, rateBp: 0 } : r));
    expect((await req(t, "POST", "/company/tax-settings", admin, { answers, rates: forged })).statusCode).toBe(409);
    expect((await req(t, "POST", "/company/tax-settings", admin, { answers, rates: p.rates.slice(1) })).statusCode).toBe(409);
    const unknown = { ...answers, chargesVat: "UNKNOWN" as const };
    expect(await preview(t, admin, unknown)).toEqual({ status: "CANNOT_CONFIRM", reason: "VAT_UNKNOWN", isCorsica: false });
    expect((await req(t, "POST", "/company/tax-settings", admin, { answers: unknown, rates: [] })).statusCode).toBe(422);
    expect((await state(t, admin)).taxes).toBeNull();
    expect((await req(t, "POST", "/onboarding/taxes/later", admin, {})).statusCode).toBe(204);
    expect((await state(t, admin)).nextStep).toBe("ACCOUNTANT");
  });

  it("taux qui changent au 1er janvier : la confirmation devient à revoir", async () => {
    const t = testServer(app.db, new Date("2026-12-13T08:00:00Z"));
    const admin = await newAdmin(t);
    await req(t, "PUT", "/company/identity", admin, identity);
    const company: TaxAnswers = { territory: "REUNION", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", declarationPeriod: null, secondMicroActivity: null };
    const p = await preview(t, admin, company);
    if (p.status !== "OK") throw new Error("aperçu attendu");
    await req(t, "POST", "/company/tax-settings", admin, { answers: company, rates: p.rates });
    expect((await state(t, admin)).taxesStale).toBe(false);
    t.clock.now = new Date("2027-01-02T08:00:00Z");
    expect((await state(t, admin)).taxesStale).toBe(true);
  });

  it("Corse : signalée à l'aperçu ; données invalides refusées", async () => {
    const t = testServer(app.db, new Date("2026-12-13T08:00:00Z"));
    const admin = await newAdmin(t);
    expect((await req(t, "PUT", "/company/identity", admin, { ...identity, legalName: "x".repeat(201) })).statusCode).toBe(400);
    expect((await req(t, "PUT", "/company/identity", admin, { ...identity, siret: null, source: "MANUAL", postalCode: "20000", city: "AJACCIO" })).statusCode).toBe(204);
    expect((await preview(t, admin, { ...answers, territory: "FR_METRO" })).isCorsica).toBe(true);
    expect((await req(t, "PUT", "/company/trade-pack", admin, { tradePack: "USINE" })).statusCode).toBe(400);
    expect((await req(t, "PUT", "/company/memory", admin, { ...memory, consigne: "x" })).statusCode).toBe(400);
  });

  it("le salarié est refusé partout", async () => {
    const t = testServer(app.db);
    const field = await newField(t, await newAdmin(t));
    const calls: [method: "GET" | "POST" | "PUT", url: string, payload?: object][] = [
      ["GET", "/onboarding"],
      ["GET", `/company/lookup?siret=${FAKE_SIRETS.plombierReunion}`],
      ["PUT", "/company/identity", identity],
      ["PUT", "/company/trade-pack", { tradePack: "CHANTIER" }],
      ["POST", "/company/tax-settings/preview", answers],
      ["POST", "/company/tax-settings", { answers, rates: [] }],
      ["POST", "/onboarding/taxes/later", {}],
      ["PUT", "/company/accountant", { hasAccountant: true }],
      ["PUT", "/company/memory", memory],
      ["POST", "/onboarding/memory/later", {}],
      ["POST", "/onboarding/signature/later", {}],
    ];
    for (const [m, url, payload] of calls) expect({ url, status: (await req(t, m, url, field, payload)).statusCode }).toEqual({ url, status: 403 });
  });

  it("deux entreprises : aucune ne voit le parcours de l'autre", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    await req(t, "PUT", "/company/identity", a, identity);
    await req(t, "PUT", "/company/memory", a, memory);
    const sb = await state(t, b);
    expect(sb.identity).toBeNull();
    expect(sb.memory).toBeNull();
  });
});

describe("rythme de déclaration et 2e activité (T2.4)", () => {
  it("micro sans rythme refusé ; activité mixte confirmée avec les taux des deux activités", async () => {
    const t = testServer(app.db, new Date("2026-12-13T08:00:00Z"));
    const admin = await newAdmin(t);
    await req(t, "PUT", "/company/identity", admin, identity);
    expect((await req(t, "POST", "/company/tax-settings/preview", admin, { ...answers, declarationPeriod: null })).statusCode).toBe(400);
    const mixed: TaxAnswers = { ...answers, microActivity: "SERVICES_BIC", secondMicroActivity: "VENTE", declarationPeriod: "MENSUELLE" };
    const p = await preview(t, admin, mixed);
    if (p.status !== "OK") throw new Error("aperçu attendu");
    expect(p.rates.filter((r) => r.tax === "URSSAF_MICRO").map((r) => r.activityType).sort()).toEqual(["SERVICES_BIC", "VENTE"]);
    expect((await req(t, "POST", "/company/tax-settings", admin, { answers: mixed, rates: p.rates })).statusCode).toBe(201);
    const s = await state(t, admin);
    expect(s.taxes?.answers).toEqual(mixed);
    expect(s.taxesIncomplete).toBe(false);
  });

  it("confirmation d'avant T2.4 (micro sans rythme) : à compléter", async () => {
    const t = testServer(app.db, new Date("2026-12-13T08:00:00Z"));
    const admin = await newAdmin(t);
    const me = (await req(t, "GET", "/me", admin)).json();
    await owner.db.insert(organizationTaxSettings).values({
      organizationId: me.organization.id,
      territory: "FR_METRO",
      isMicro: true,
      microActivity: "VENTE",
      cfpCategory: "COMMERCANT",
      vlOption: false,
      activityStart: "2025-03-01",
      chargesVat: "NO",
      confirmedRates: [],
      confirmedBy: me.user.id,
    });
    const s = await state(t, admin);
    expect(s.taxesIncomplete).toBe(true);
    expect(s.taxes?.answers.declarationPeriod).toBeNull();
  });
});

describe("rythme de TVA (T2.4 étape 3c)", () => {
  it("demandé quand l'entreprise facture la TVA, enregistré, gardé à la reconfirmation ; refusé en franchise ; salarié 403", async () => {
    const t = testServer(app.db, new Date("2026-12-13T08:00:00Z"));
    const admin = await newAdmin(t);
    await req(t, "PUT", "/company/identity", admin, identity);
    expect((await req(t, "PUT", "/settings/vat-period", admin, { vatPeriod: "MENSUELLE" })).json()).toEqual({ error: "TAUX_A_CONFIRMER" });
    const p = await preview(t, admin);
    if (p.status !== "OK") throw new Error("aperçu attendu");
    await req(t, "POST", "/company/tax-settings", admin, { answers, rates: p.rates });
    expect(await state(t, admin)).toMatchObject({ vatPeriod: null, vatPeriodMissing: true });

    expect((await req(t, "PUT", "/settings/vat-period", admin, { vatPeriod: "CHAQUE_JOUR" })).statusCode).toBe(400);
    expect((await req(t, "PUT", "/settings/vat-period", admin, { vatPeriod: "MENSUELLE", extra: 1 })).statusCode).toBe(400);
    const field = await newField(t, admin);
    expect((await req(t, "PUT", "/settings/vat-period", field, { vatPeriod: "MENSUELLE" })).statusCode).toBe(403);
    expect((await req(t, "PUT", "/settings/vat-period", admin, { vatPeriod: "MENSUELLE" })).statusCode).toBe(204);
    const s = await state(t, admin);
    expect(s).toMatchObject({ vatPeriod: "MENSUELLE", vatPeriodMissing: false });
    expect(s.taxes?.answers).toEqual(answers);

    // Une nouvelle confirmation des taux garde le rythme de TVA déjà donné.
    await req(t, "POST", "/company/tax-settings", admin, { answers, rates: p.rates });
    expect(await state(t, admin)).toMatchObject({ vatPeriod: "MENSUELLE", vatPeriodMissing: false });

    // Passage en franchise : plus de rythme, et le réglage est refusé.
    const franchise: TaxAnswers = { ...answers, chargesVat: "NO" };
    const pf = await preview(t, admin, franchise);
    if (pf.status !== "OK") throw new Error("aperçu attendu");
    await req(t, "POST", "/company/tax-settings", admin, { answers: franchise, rates: pf.rates });
    expect(await state(t, admin)).toMatchObject({ vatPeriod: null, vatPeriodMissing: false });
    const refused = await req(t, "PUT", "/settings/vat-period", admin, { vatPeriod: "TRIMESTRIELLE" });
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: "FRANCHISE_TVA" }]);
  });
});
