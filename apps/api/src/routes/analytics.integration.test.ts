import { appDb, ownerDb, seedIssuedInvoice, type SeededOrg } from "@timbak/db/testing";
import { analyticsDtoSchema } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";
import { pdfTexts } from "../pdf/pdf-text.test-helper.js";

/* T2.6 étape 1 (ADR-036) — routes de l'analyse d'activité : dirigeant seul, période = mois ou trimestre entier. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function setup() {
  const t = outgoingServer(app.db);
  const a = await readyOrg(t, owner, { connect: false });
  const org: SeededOrg = { orgId: a.orgId, adminId: a.userId, fieldId: "" };
  t.clock.now = new Date("2027-01-10T08:00:00Z");
  return { t, token: a.token, org };
}
async function field(t: OutT, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const Q = "?from=2026-12-01&to=2026-12-31";

describe("analyse d'activité : routes", () => {
  it("dirigeant : chiffres, exports ; salarié : 403 partout ; bornes non alignées : 400", async () => {
    const { t, token, org } = await setup();
    await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    const r = await req(t, "GET", `/analytics${Q}`, token);
    expect(r.statusCode).toBe(200);
    const dto = analyticsDtoSchema.parse(r.json());
    expect(dto.figures.sold.htCents).toBe(9_000);
    expect(dto.profile).toEqual({ territory: "FR_METRO", isMicro: true, chargesVat: false, hasAccountant: false });

    const csv = await req(t, "GET", `/analytics/export.csv${Q}`, token);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("analyse-activite-2026-12.csv");
    expect(csv.body).toContain("Mme Payet");
    const pdf = await req(t, "GET", `/analytics/export.pdf${Q}`, token);
    expect(pdf.statusCode).toBe(200);
    expect(pdfTexts(pdf.rawPayload).join(" ")).toContain("Décembre 2026");

    expect((await req(t, "GET", "/analytics?from=2026-12-02&to=2026-12-31", token)).statusCode).toBe(400);
    expect((await req(t, "GET", "/analytics?from=2026-11-01&to=2027-01-31", token)).statusCode).toBe(400);
    expect((await req(t, "GET", "/analytics", token)).statusCode).toBe(400);

    const f = await field(t, token);
    for (const url of [`/analytics${Q}`, `/analytics/export.csv${Q}`, `/analytics/export.pdf${Q}`]) expect((await req(t, "GET", url, f)).statusCode).toBe(403);
  });

  it("trimestre et mois vide : 200, export valide", async () => {
    const { t, token } = await setup();
    const q = await req(t, "GET", "/analytics?from=2026-10-01&to=2026-12-31", token);
    expect(q.statusCode).toBe(200);
    expect(q.json().figures.period.kind).toBe("TRIMESTRE");
    const csv = await req(t, "GET", `/analytics/export.csv${Q}`, token);
    expect(csv.body).toContain("Aucune pièce sur cette période.");
  });
});
