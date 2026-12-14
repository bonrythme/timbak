import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.3-etape2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

/**
 * Entreprise prête à facturer (taux confirmés avec TVA, identité avec SIRET, signature, numéro de TVA) et devis accepté :
 * 2 radiateurs à 189 € HT (453,60 € TTC), acompte prévu 30 %, 5 radiateurs en stock.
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
      data: { clientId: client.id, site: null, note: null, validityDays: 30, depositBp: 3000, lines: [{ catalogItemId: item.id, label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2000, unitPriceCents: 18_900, vatCategory: "NORMAL" }] },
    })
  ).json();
  const signed = await request.post(`${API}/quotes/${draft.id}/sign`, { headers, data: { updatedAt: draft.updatedAt, totalTtcCents: draft.totalTtcCents } });
  if (!signed.ok()) throw new Error(`signature du devis : ${signed.status()}`);
  await ok(request.post(`${API}/quotes/${draft.id}/accept`, { headers, data: {} }), "accord");
  const stock = async () => (await (await request.get(`${API}/catalog`, { headers })).json()).items.find((i: { id: string }) => i.id === item.id).stock as { physicalMilli: number; reservedMilli: number };
  return { number: (await signed.json()).number as string, stock };
}

test("acompte de 30 % puis facture de solde qui le déduit ; l'acompte déduit ne s'annule plus", async ({ page, request }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const q = await readyQuote(page, request);
  await page.reload();
  const openQuote = async () => {
    await page.getByRole("button", { name: "Mes devis" }).click();
    await page.getByRole("button", { name: new RegExp(q.number) }).click();
  };

  // Devis accepté avec acompte prévu : « Demander l'acompte de 30 % » est l'action principale.
  await openQuote();
  await expect(page.getByRole("button", { name: "Facturer ce devis" })).toBeVisible();
  await page.getByRole("button", { name: "Demander l'acompte de 30 %" }).click();
  await expect(page.getByRole("heading", { name: `Acompte sur le devis ${q.number}` })).toBeVisible();
  await expect(page.getByText("Total du devis : 453,60 € TTC · Déjà demandé : 0,00 €")).toBeVisible();
  await expect(page.getByText("Acompte demandé : 136,08 € TTC")).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "01-acompte-brouillon");

  // Aperçu : une ligne par taux, TVA tirée du montant.
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  await expect(page.getByText(`Acompte de 30 % sur le devis ${q.number}`)).toBeVisible();
  await expect(page.getByText("136,08 €").first()).toBeVisible();
  await shot(page, "02-acompte-apercu");
  await page.getByRole("button", { name: "Émettre la facture d'acompte" }).click();
  await expect(page.getByText("Émission programmée")).toBeVisible();
  const depHeading = page.getByRole("heading", { name: /^Facture d'acompte F-\d{4}-0001$/ });
  await expect(depHeading).toBeVisible({ timeout: 15_000 });
  const depNumber = (await depHeading.innerText()).replace("Facture d'acompte ", "");
  expect((await q.stock()).physicalMilli).toBe(5000);
  await shot(page, "03-acompte-emis");

  // Payé.
  await page.getByRole("button", { name: "Le client a payé" }).click();
  await expect(page.getByLabel("Montant reçu (€)")).toHaveValue("136,08");
  await page.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByText(/^Payée le \d{2}\/\d{2}$/)).toBeVisible({ timeout: 15_000 });

  // Mes factures : « Acompte » devant le numéro.
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`Acompte ${depNumber}`) })).toBeVisible();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // Le devis liste l'acompte ; l'action principale devient « Facturer le solde ».
  await openQuote();
  await expect(page.getByRole("button", { name: new RegExp(`Acompte ${depNumber} · 136,08 € · Payé`) })).toBeVisible();
  await expect(page.getByRole("button", { name: "Annuler ce devis" })).toHaveCount(0);
  await shot(page, "04-devis-avec-acompte");
  await page.getByRole("button", { name: "Facturer le solde" }).click();
  await expect(page.getByRole("heading", { name: "Facture en brouillon" })).toBeVisible();
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  const table = page.getByRole("region", { name: "Acomptes déduits" });
  await expect(table).toContainText("Total des travaux");
  await expect(table).toContainText("TTC 453,60 €");
  await expect(table).toContainText(`Acompte ${depNumber}`);
  await expect(table).toContainText("TTC -136,08 €");
  await expect(page.getByText("Reste à payer TTC")).toBeVisible();
  await expect(page.getByText("317,52 €").first()).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "05-solde-apercu");
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByRole("heading", { name: /^Facture de solde F-\d{4}-0002$/ })).toBeVisible({ timeout: 15_000 });
  // Le stock sort une seule fois, au solde ; la réservation du devis tombe à zéro.
  expect(await q.stock()).toMatchObject({ physicalMilli: 3000, reservedMilli: 0 });
  await shot(page, "06-solde-emis");

  // Avoir sur l'acompte déjà déduit : refusé avec un message clair, rien n'est émis.
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await expect(page.getByRole("button", { name: /Solde F-\d{4}-0002/ })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`Acompte ${depNumber}`) }).click();
  await page.getByRole("button", { name: "Faire un avoir" }).click();
  await expect(page.getByText("Certaines lignes")).toHaveCount(0);
  await page.getByRole("button", { name: "Émettre l'avoir" }).click();
  await expect(page.getByText("Cet acompte est déjà déduit d'une facture de solde. Faites d'abord un avoir sur la facture de solde.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: `Facture d'acompte ${depNumber}` })).toBeVisible();
  await shot(page, "07-avoir-acompte-refuse");
  // La seule erreur de console admise est la réponse 409 de ce refus.
  expect(errors.filter((e) => !e.includes("409"))).toEqual([]);
});
