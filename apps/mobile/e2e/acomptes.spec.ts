import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.3-etape2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

/**
 * Entreprise prête à facturer (taux confirmés avec TVA, identité avec SIRET, signature, numéro de TVA) et devis accepté :
 * 2 radiateurs à 189 € HT (453,60 € TTC), sans acompte prévu, 5 radiateurs en stock.
 */
async function readyQuote(page: Page, request: APIRequestContext) {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const ok = async (r: Promise<{ ok(): boolean; status(): number }>, what: string) => {
    const res = await r;
    if (!res.ok()) throw new Error(`${what} : ${res.status()}`);
  };
  const answers = { territory: "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", declarationPeriod: null, secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  await ok(request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } }), "taux");
  const identity = { siret: "73282932000074", legalName: "Plomberie Paul", addressLine1: "1 rue du Port", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" };
  await ok(request.put(`${API}/company/identity`, { headers, data: identity }), "identité");
  const png = (await photoPng(page, true)).toString("base64");
  await ok(request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } }), "signature");
  const settings = { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83732829320", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false };
  await ok(request.put(`${API}/invoice-settings`, { headers, data: settings }), "réglages des factures");
  const client = await (await request.post(`${API}/clients`, { headers, data: { name: "M. Hoarau", email: "hoarau@exemple.fr", phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PARTICULIER", siren: null } })).json();
  const item = await (await request.post(`${API}/catalog`, { headers, data: { kind: "ARTICLE", label: "Radiateur 1500 W", reference: null, unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null } })).json();
  await ok(request.post(`${API}/catalog/${item.id}/reception`, { headers, data: { quantity: "5" } }), "réception");
  const draft = await (
    await request.post(`${API}/quotes`, {
      headers,
      data: { clientId: client.id, site: null, note: null, validityDays: 30, depositBp: null, lines: [{ catalogItemId: item.id, label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2000, unitPriceCents: 18_900, vatCategory: "NORMAL" }] },
    })
  ).json();
  const signed = await request.post(`${API}/quotes/${draft.id}/sign`, { headers, data: { updatedAt: draft.updatedAt, totalTtcCents: draft.totalTtcCents } });
  if (!signed.ok()) throw new Error(`signature du devis : ${signed.status()}`);
  await ok(request.post(`${API}/quotes/${draft.id}/accept`, { headers, data: {} }), "accord");
  const stock = async () => (await (await request.get(`${API}/catalog`, { headers })).json()).items.find((i: { id: string }) => i.id === item.id).stock as { physicalMilli: number; reservedMilli: number };
  return { number: (await signed.json()).number as string, stock };
}

test("acompte en pourcentage sur mobile : bandeau [Annuler] en bas, paiement noté", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Jade");
  await finishOnboardingViaApi(page, request);
  const q = await readyQuote(page, request);
  await page.reload();
  const viewport = page.viewportSize()!;

  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();
  // Pas d'acompte prévu au devis : « Facturer ce devis » reste l'action principale, l'acompte en lien.
  await expect(page.getByRole("button", { name: "Facturer ce devis" })).toBeVisible();
  const ask = page.getByRole("button", { name: "Demander un acompte" });
  expect((await ask.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await ask.click();
  await expect(page.getByRole("heading", { name: `Acompte sur le devis ${q.number}` })).toBeVisible();
  await expect(page.getByText("L'acompte prévu au devis")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Pourcentage" }).fill("40");
  await expect(page.getByText("Acompte demandé : 181,44 € TTC")).toBeVisible();
  const main = page.getByRole("button", { name: "Voir et émettre" });
  const box = (await main.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(48);
  expect(box.y + box.height).toBeGreaterThan(viewport.height * 0.5);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "mobile-1-acompte");

  await main.click();
  await expect(page.getByText(`Acompte de 40 % sur le devis ${q.number}`)).toBeVisible();
  await page.getByRole("button", { name: "Émettre la facture d'acompte" }).click();
  const banner = page.getByRole("status").filter({ hasText: "Émission programmée" });
  await expect(banner).toBeVisible();
  const b = (await banner.boundingBox())!;
  expect(b.y + b.height).toBeGreaterThan(viewport.height - 120);
  await shot(page, "mobile-2-bandeau");
  await expect(page.getByRole("heading", { name: /^Facture d'acompte F-\d{4}-0001$/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Télécharger le PDF" })).toHaveCount(0);

  await page.getByRole("button", { name: "Le client a payé" }).click();
  await expect(page.getByLabel("Montant reçu (€)")).toHaveValue("181,44");
  await page.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByText(/^Payée le \d{2}\/\d{2}$/)).toBeVisible({ timeout: 15_000 });
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "mobile-3-acompte-paye");
  expect(errors).toEqual([]);
});
