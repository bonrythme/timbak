import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, randomSiret, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.6";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/desktop-${name}.png`, fullPage: true });

/** Micro-entreprise sans TVA, une prestation du catalogue avec prix d'achat, 2 factures émises aujourd'hui (une payée). */
async function soldViaApi(page: Page, request: APIRequestContext): Promise<Record<string, string>> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const ok = async <T>(what: string, r: Promise<{ ok(): boolean; status(): number; json(): Promise<T> }>): Promise<T> => {
    const res = await r;
    if (!res.ok()) throw new Error(`${what} : ${res.status()}`);
    return res.json().catch(() => undefined as T);
  };
  await ok("identité", request.put(`${API}/company/identity`, { headers, data: { siret: randomSiret(), legalName: "Plomberie du Lagon", addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" } }));
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  await ok("taux", request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } }));
  const png = (await photoPng(page, true)).toString("base64");
  await ok("signature", request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } }));
  await ok("réglages", request.put(`${API}/invoice-settings`, { headers, data: { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: null, vatNumberConfirmed: false, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false } }));
  const item = await ok<{ id: string }>("article", request.post(`${API}/catalog`, { headers, data: { kind: "PRESTATION", label: "Pose de radiateur", reference: null, unit: "HEURE", unitPriceCents: 4_500, vatCategory: "NORMAL", purchasePriceCents: 1_500 } }));
  const today = new Date().toISOString().slice(0, 10);
  const sales = [
    { client: "Garage Rivière", line: { catalogItemId: item.id, label: "Pose de radiateur", unit: "HEURE", qtyMilli: 2_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" }, paid: true },
    { client: "Atelier Grondin", line: { catalogItemId: null, label: "Déplacement", unit: "FORFAIT", qtyMilli: 1_000, unitPriceCents: 5_000, vatCategory: "NORMAL", nature: "SERVICE" }, paid: false },
  ];
  for (const s of sales) {
    const client = await ok<{ id: string }>("client", request.post(`${API}/clients`, { headers, data: { name: s.client, email: null, phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PROFESSIONNEL", siren: null } }));
    const d = await ok<{ id: string; updatedAt: string; totalTtcCents: number }>("brouillon", request.post(`${API}/invoices`, { headers, data: { clientId: client.id, site: null, operationDate: today, purchaseOrder: null, paymentDays: 30, note: null, lines: [s.line] } }));
    await ok("émission", request.post(`${API}/invoices/${d.id}/issue`, { headers, data: { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents } }));
    if (s.paid) await ok("paiement", request.post(`${API}/invoices/${d.id}/payments`, { headers, data: { paidOn: today, method: "VIREMENT", amountCents: d.totalTtcCents } }));
  }
  await page.reload();
  return headers;
}

test("Analyse d'activité : chiffres du mois, marge connue, constats au clic, export ; salarié sans accès", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Maelle");
  await finishOnboardingViaApi(page, request);
  const headers = await soldViaApi(page, request);
  const calls: string[] = [];
  page.on("request", (r) => r.method() === "POST" && r.url().startsWith(`${API}/analytics/insights`) && calls.push(r.url()));

  await page.getByRole("button", { name: "Analyse d'activité" }).click();
  await expect(page.getByRole("heading", { name: "Analyse d'activité" })).toBeVisible();
  await expect(page.getByText("Vos recettes", { exact: true })).toBeVisible();
  await expect(page.getByText(/^140,00\s€$/).first()).toBeVisible();
  await expect(page.getByText(/Encaissé : 90,00\s€/)).toBeVisible();
  await expect(page.getByText("Garage Rivière")).toBeVisible();
  await expect(page.getByText(/60,00\s€ de marge/)).toBeVisible();
  await expect(page.getByText("prix d'achat non renseigné")).toBeVisible();
  await expect(page.getByText("marge calculée sur 64 % de vos ventes")).toBeVisible();
  await expect(page.getByText("Ajoutez vos prix d'achat pour voir la marge de vos prochaines factures.")).toBeVisible();
  await expect(page.getByText("Gardez vos justificatifs 10 ans.")).toBeVisible();
  // Étape 2 : carte « Après vos frais » (aucun frais encore), devis et délai sur une ligne, délai « le jour même ».
  await expect(page.getByText("Après vos frais")).toBeVisible();
  await expect(page.getByText(/Ajoutez vos frais pour voir ce qu'il vous reste/)).toBeVisible();
  await expect(page.getByText(/Payé le jour même \(sur 1 facture\)/)).toBeVisible();
  await expect(page.getByText(/Analyse établie à partir des factures émises et des frais enregistrés dans Timbak/)).toBeVisible();
  await expect(page.getByText("quelques clients", { exact: false })).toHaveCount(0);
  expect(calls).toEqual([]); // Rien n'est demandé à l'assistant au chargement.
  await shot(page, "01-analyse");

  await page.getByRole("button", { name: "Analyser mon mois" }).click();
  await expect(page.getByText(/Vous avez vendu 140,00\s€ en décembre|Vous avez vendu 140,00\s€ en/)).toBeVisible();
  await expect(page.getByText(/Vous avez encaissé 90,00\s€/)).toBeVisible();
  await expect(page.getByText("Relancez les devis en attente.")).toBeVisible();
  await expect(page.getByText("Constats préparés par l'assistant à partir de vos chiffres. Ce n'est ni un bilan comptable, ni un conseil fiscal.")).toBeVisible();
  expect(calls).toHaveLength(1);
  await shot(page, "02-constats");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Tableur" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^analyse-activite-\d{4}-\d{2}\.csv$/);

  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(errors).toEqual([]);

  // Salarié : ni bouton, ni données.
  const code = ((await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Léo" } })).json()) as { code: string }).code;
  await page.evaluate(() => window.localStorage.clear());
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByRole("heading", { name: /^Mes (missions|chantiers|interventions|commandes|dossiers)$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Analyse d'activité" })).toHaveCount(0);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const month = new Date().toISOString().slice(0, 7);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  expect((await request.get(`${API}/analytics?from=${month}-01&to=${last}`, { headers: { authorization: `Bearer ${token}` } })).status()).toBe(403);
});
