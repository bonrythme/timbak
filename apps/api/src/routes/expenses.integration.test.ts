import { commitImport, createAccount, organizationTaxSettings, withOrgContext } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { expenseRegisterDtoSchema, INSIGHTS_FORBIDDEN } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";
import { pdfTexts } from "../pdf/pdf-text.test-helper.js";

/* T2.6 étape 2 (ADR-037) — routes « Mes frais » : dirigeant seul, isolation, taux lus dans la table, tableur des frais. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function setup(chargesVat: "YES" | "NO" = "YES") {
  const t = outgoingServer(app.db);
  const a = await readyOrg(t, owner, { connect: false });
  if (chargesVat === "YES") {
    await owner.db.insert(organizationTaxSettings).values({
      organizationId: a.orgId, territory: "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null,
      chargesVat: "YES", declarationPeriod: null, secondMicroActivity: null, confirmedRates: [], confirmedBy: a.userId, confirmedAt: new Date(Date.now() + 5_000),
    });
  }
  t.clock.now = new Date("2027-01-10T08:00:00Z");
  return { t, token: a.token, orgId: a.orgId, userId: a.userId };
}
async function field(t: OutT, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const Q = "?from=2026-12-01&to=2026-12-31";
const FICHE = { category: "VEHICULE", notReason: null, vat: { mode: "TAUX", rateBp: 2000 }, amounts: null, suggestedBy: "AUCUN" };
const entry = (o: Record<string, unknown> = {}) => ({ spentOn: "2026-12-04", supplier: "Station Total", label: "Gasoil", amountTtcCents: 6_000, classification: FICHE, ...o });
const forbidden = (t: string) => INSIGHTS_FORBIDDEN.filter((w) => new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, "iu").test(t.replace("ni un bilan comptable, ni un conseil fiscal", "")));

describe("Mes frais : routes", () => {
  it("dirigeant : saisie, registre, classement, suppression ; taux absent de la table : 400 ; salarié : 403 partout", async () => {
    const { t, token } = await setup();
    const bad = await req(t, "POST", "/expenses/entries", token, entry({ classification: { ...FICHE, vat: { mode: "TAUX", rateBp: 850 } } }));
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("TAUX_INCONNU");
    expect((await req(t, "POST", "/expenses/entries", token, { ...entry(), amountTtcCents: -5 })).statusCode).toBe(400);

    const c = await req(t, "POST", "/expenses/entries", token, entry());
    expect(c.statusCode).toBe(201);
    const id = c.json().id as string;
    const reg = expenseRegisterDtoSchema.parse((await req(t, "GET", `/expenses${Q}`, token)).json());
    expect(reg.summary.totalCents).toBe(5_000);
    expect(reg.rows.find((r) => r.id === id)?.vatRates).toEqual([2000, 1000, 550, 210]);

    const put = await req(t, "PUT", `/expenses/SAISIE/${id}/classification`, token, { ...FICHE, category: "PAS_UN_FRAIS", notReason: "REMUNERATION_PERSO", vat: null });
    expect(put.statusCode).toBe(200);
    expect(expenseRegisterDtoSchema.parse((await req(t, "GET", `/expenses${Q}`, token)).json()).summary.totalCents).toBe(0);
    expect((await req(t, "GET", "/expenses?from=2026-12-02&to=2026-12-31", token)).statusCode).toBe(400);

    const f = await field(t, token);
    const calls: [string, string, unknown?][] = [
      ["GET", `/expenses${Q}`],
      ["POST", "/expenses/entries", entry()],
      ["DELETE", `/expenses/entries/${id}`],
      ["PUT", `/expenses/SAISIE/${id}/classification`, FICHE],
      ["POST", "/expenses/links", { bankLineId: id, doc: { source: "SAISIE", id } }],
      ["DELETE", `/expenses/links/${id}`],
      ["GET", `/analytics/export-frais.csv${Q}`],
    ];
    for (const [m, url, body] of calls) expect((await req(t, m as "GET", url, f, body as object | undefined)).statusCode).toBe(403);

    expect((await req(t, "DELETE", `/expenses/entries/${id}`, token)).statusCode).toBe(204);
    expect(expenseRegisterDtoSchema.parse((await req(t, "GET", `/expenses${Q}`, token)).json()).rows).toEqual([]);
  });

  it("isolation : une autre entreprise reçoit 404 sur un frais, une sortie ou un lien de A", async () => {
    const A = await setup();
    const B = await setup();
    const id = (await req(A.t, "POST", "/expenses/entries", A.token, entry())).json().id as string;
    const acc = await withOrgContext(app.db, { orgId: A.orgId, userId: A.userId, role: "ADMIN" }, (tx) => createAccount(tx, { name: "Compte", last4: "1234" }, A.userId));
    await withOrgContext(app.db, { orgId: A.orgId, userId: A.userId, role: "ADMIN" }, (tx) =>
      commitImport(tx, acc.id, { format: "CSV", lines: [{ operationOn: "2026-12-04", label: "CB STATION TOTAL", amountCents: -6_000, bankRef: null }], period: { start: "2026-12-04", end: "2026-12-04" }, balance: null }, A.userId),
    );
    // Sortie de même montant : proposée en lien sous la saisie.
    const proposal = expenseRegisterDtoSchema.parse((await req(A.t, "GET", `/expenses${Q}`, A.token)).json()).rows.find((r) => r.id === id)!.linkProposal!;
    const line = { id: proposal.bankLineId };
    expect((await req(B.t, "PUT", `/expenses/SAISIE/${id}/classification`, B.token, FICHE)).statusCode).toBe(404);
    expect((await req(B.t, "PUT", `/expenses/BANQUE/${line.id}/classification`, B.token, FICHE)).statusCode).toBe(404);
    expect((await req(B.t, "DELETE", `/expenses/entries/${id}`, B.token)).statusCode).toBe(404);
    expect((await req(B.t, "POST", "/expenses/links", B.token, { bankLineId: line.id, doc: { source: "SAISIE", id } })).statusCode).toBe(404);
    expect((await req(B.t, "DELETE", `/expenses/links/${line.id}`, B.token)).statusCode).toBe(404);
    expect(expenseRegisterDtoSchema.parse((await req(B.t, "GET", `/expenses${Q}`, B.token)).json()).rows).toEqual([]);

    // A relie sa sortie à sa saisie, puis délie.
    expect((await req(A.t, "POST", "/expenses/links", A.token, { bankLineId: line.id, doc: { source: "SAISIE", id } })).statusCode).toBe(200);
    expect((await req(A.t, "DELETE", `/expenses/entries/${id}`, A.token)).statusCode).toBe(409);
    expect((await req(A.t, "DELETE", `/expenses/links/${line.id}`, A.token)).statusCode).toBe(204);
  });

  it("tableur « Mes frais » : frais comptés seulement, sans « pas un frais » ; PDF avec la section des frais, sans mot interdit", async () => {
    const { t, token } = await setup();
    await req(t, "POST", "/expenses/entries", token, entry());
    await req(t, "POST", "/expenses/entries", token, entry({ supplier: "Mon compte perso", label: "Virement perso", classification: { ...FICHE, category: "PAS_UN_FRAIS", notReason: "REMUNERATION_PERSO", vat: null } }));
    await req(t, "POST", "/expenses/entries", token, entry({ supplier: "Quincaillerie", label: "Vis", amountTtcCents: 1_200, classification: { ...FICHE, category: "MATERIAUX", vat: { mode: "INCONNUE" } } }));
    const csv = await req(t, "GET", `/analytics/export-frais.csv${Q}`, token);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("mes-frais-2026-12.csv");
    expect(csv.body).toContain("Date;Fournisseur;Libellé;Catégorie;HT;TVA;TTC;Origine;N° de facture;TVA à préciser");
    expect(csv.body).toContain("04/12/2026;Station Total;Gasoil;Véhicule et déplacements;50,00;10,00;60,00;Saisi;;");
    expect(csv.body).toContain("04/12/2026;Quincaillerie;Vis;Matériaux et marchandises;;;12,00;Saisi;;oui");
    expect(csv.body).not.toContain("Mon compte perso");
    expect(forbidden(csv.body)).toEqual([]);

    const pdf = await req(t, "GET", `/analytics/export.pdf${Q}`, token);
    const text = pdfTexts(pdf.rawPayload).join(" ");
    expect(text).toContain("Vos frais par catégorie");
    expect(text).toContain("Après tous vos frais");
    expect(forbidden(text)).toEqual([]);
  });
});
