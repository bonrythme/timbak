import { aiUsage } from "@timbak/db";
import { appDb, ownerDb, seedIssuedInvoice, type SeededOrg } from "@timbak/db/testing";
import { CURRENT_PRICE_VERSION } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { readyOrg, req, START, type OutT } from "../einvoice/outgoing-test-support.js";
import { createFakeLlm, type Llm, type LlmResult } from "../providers/llm.js";
import { testServer } from "../test-support.js";

/*
 * T2.6 étape 1 (ADR-036) — « Analyser mon mois » : au clic, tâche facultative, garde des nombres, au plus 2 appels
 * payés par jeu de chiffres, protégé contre le double clic, salarié refusé, aucun nom de client envoyé.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const final = (f: object) => ({ step: { kind: "final", final: f } });
const OK = { insights: [{ title: "Vos ventes", observation: "Vous avez vendu 90,00 € ce mois-ci.", severity: "ok" }] };
const INVENTED = { insights: [{ title: "Vos ventes", observation: "Vous avez vendu 4 900,00 € ce mois-ci.", severity: "ok" }] };

async function setup(script: unknown[] = []) {
  const llm = createFakeLlm(script.map(final));
  const t = Object.assign(testServer(app.db, START, { llm }), { queue: null, platform: null }) as unknown as OutT;
  const a = await readyOrg(t, owner, { connect: false });
  const org: SeededOrg = { orgId: a.orgId, adminId: a.userId, fieldId: "" };
  t.clock.now = new Date("2027-01-10T08:00:00Z");
  return { t, llm, token: a.token, org };
}
const BODY = { from: "2026-12-01", to: "2026-12-31" };
const Q = "?from=2026-12-01&to=2026-12-31";

describe("Analyser mon mois", () => {
  it("réponse valide gardée ; 2e clic sur les mêmes chiffres : aucun appel ; chiffres changés : « à relancer »", async () => {
    const { t, llm, token, org } = await setup([OK, OK]);
    const inv = await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    expect((await req(t, "GET", `/analytics/insights${Q}`, token)).json()).toEqual({ insights: null, stale: false });
    const r = await req(t, "POST", "/analytics/insights", token, BODY);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: "OK", insights: OK.insights });
    expect(llm.calls).toHaveLength(1);
    const sent = JSON.stringify(llm.calls[0]!.messages);
    expect(sent).toContain("90,00 €");
    expect(sent).not.toContain("Mme Payet");
    expect((await req(t, "POST", "/analytics/insights", token, BODY)).json()).toEqual({ status: "OK", insights: OK.insights });
    expect(llm.calls).toHaveLength(1);
    expect((await owner.db.select().from(aiUsage).where(eq(aiUsage.organizationId, org.orgId))).map((u) => u.task)).toEqual(["analyse_activite"]);
    // Un paiement change les chiffres.
    expect((await req(t, "POST", `/invoices/${inv.invoiceId}/payments`, token, { paidOn: "2026-12-20", method: "VIREMENT", amountCents: 9_000 })).statusCode).toBe(201);
    expect((await req(t, "GET", `/analytics/insights${Q}`, token)).json()).toMatchObject({ insights: OK.insights, stale: true });
    expect((await req(t, "POST", "/analytics/insights", token, BODY)).json().status).toBe("OK");
    expect(llm.calls).toHaveLength(2);
  });

  it("nombre inventé : refus, puis 2e refus → plus d'appel pour ces chiffres", async () => {
    const { t, llm, token, org } = await setup([INVENTED, INVENTED, OK]);
    await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    expect((await req(t, "POST", "/analytics/insights", token, BODY)).json()).toEqual({ status: "INDISPONIBLE" });
    expect((await req(t, "POST", "/analytics/insights", token, BODY)).json()).toEqual({ status: "PAS_DE_CONSTAT" });
    expect((await req(t, "POST", "/analytics/insights", token, BODY)).json()).toEqual({ status: "PAS_DE_CONSTAT" });
    expect(llm.calls).toHaveLength(2);
  });

  it("double clic : un seul appel payé, l'autre « en cours »", async () => {
    const { t, llm, token, org } = await setup();
    await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (llm as unknown as { complete: Llm["complete"] }).complete = async (r): Promise<LlmResult> => {
      llm.calls.push(r);
      await gate;
      return { ok: true, json: final(OK), usage: { inputTokens: 10, outputTokens: 10 } };
    };
    const first = req(t, "POST", "/analytics/insights", token, BODY);
    await new Promise((r) => setTimeout(r, 150));
    const second = await req(t, "POST", "/analytics/insights", token, BODY);
    expect(second.json()).toEqual({ status: "EN_COURS" });
    release();
    expect((await first).json().status).toBe("OK");
    expect(llm.calls).toHaveLength(1);
  });

  it("plafond atteint : aucun appel, chiffres et export toujours là ; mois vide : aucun appel ; trimestre → dernier mois", async () => {
    const { t, llm, token, org } = await setup([OK]);
    expect((await req(t, "POST", "/analytics/insights", token, BODY)).json()).toEqual({ status: "VIDE" });
    await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    await owner.db.insert(aiUsage).values({ organizationId: org.orgId, task: "autre", provider: "MISTRAL", model: "mistral-small-latest", inputTokens: 0, outputTokens: 900_000_000, audioSeconds: 0, priceVersion: CURRENT_PRICE_VERSION, createdAt: t.clock.now });
    expect((await req(t, "POST", "/analytics/insights", token, { from: "2026-10-01", to: "2026-12-31" })).json()).toEqual({ status: "BUDGET" });
    expect(llm.calls).toHaveLength(0);
    expect((await req(t, "GET", `/analytics${Q}`, token)).statusCode).toBe(200);
    expect((await req(t, "GET", `/analytics/export.csv${Q}`, token)).statusCode).toBe(200);
  });

  it("salarié : 403 ; période invalide : 400", async () => {
    const { t, token } = await setup();
    const code = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json().code as string;
    const f = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
    expect((await req(t, "POST", "/analytics/insights", f, BODY)).statusCode).toBe(403);
    expect((await req(t, "GET", `/analytics/insights${Q}`, f)).statusCode).toBe(403);
    expect((await req(t, "POST", "/analytics/insights", token, { from: "2026-12-02", to: "2026-12-31" })).statusCode).toBe(400);
  });
});
