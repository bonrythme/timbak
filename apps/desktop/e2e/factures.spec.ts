import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, FAKE_SIRETS, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.3";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

/** Devis accepté par l'API : taux confirmés (TVA facturée), signature, client sans type, 2 radiateurs pour 1 en stock. */
async function acceptedQuote(page: Page, request: APIRequestContext) {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const answers = { territory: "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", declarationPeriod: null, secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  if (!(await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } })).ok()) throw new Error("taux non confirmés");
  const png = (await photoPng(page, true)).toString("base64");
  if (!(await request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } })).ok()) throw new Error("signature");
  const client = await (await request.post(`${API}/clients`, { headers, data: { name: "M. Hoarau", email: "hoarau@exemple.fr", phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "69002", city: "Lyon", kind: null, siren: null } })).json();
  const item = await (await request.post(`${API}/catalog`, { headers, data: { kind: "ARTICLE", label: "Radiateur 1500 W", reference: null, unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null } })).json();
  if (!(await request.post(`${API}/catalog/${item.id}/reception`, { headers, data: { quantity: "1" } })).ok()) throw new Error("réception");
  const draft = await (
    await request.post(`${API}/quotes`, {
      headers,
      data: { clientId: client.id, site: null, note: null, validityDays: 30, depositBp: null, lines: [{ catalogItemId: item.id, label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2000, unitPriceCents: 18_900, vatCategory: "NORMAL" }] },
    })
  ).json();
  const signed = await request.post(`${API}/quotes/${draft.id}/sign`, { headers, data: { updatedAt: draft.updatedAt, totalTtcCents: draft.totalTtcCents } });
  if (!signed.ok()) throw new Error(`signature du devis : ${signed.status()}`);
  if (!(await request.post(`${API}/quotes/${draft.id}/accept`, { headers, data: {} })).ok()) throw new Error("accord");
  const physical = async () => ((await (await request.get(`${API}/catalog`, { headers })).json()).items.find((i: { id: string }) => i.id === item.id).stock.physicalMilli as number);
  return { number: (await signed.json()).number as string, physical };
}

test("facturer un devis accepté : émettre, payé, avoir partiel avec retour en stock, corriger", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const q = await acceptedQuote(page, request);
  await page.reload();

  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();
  await page.getByRole("button", { name: "Facturer ce devis" }).click();
  await expect(page.getByRole("heading", { name: "Facture en brouillon" })).toBeVisible();
  await expect(page.getByText(`D'après le devis ${q.number}.`)).toBeVisible();
  await expect(page.getByText("Particulier ou professionnel : à préciser")).toBeVisible();
  await shot(page, "01-brouillon");

  // Fiche client à compléter (particulier ou professionnel) depuis le brouillon.
  await page.getByRole("button", { name: "Compléter la fiche du client" }).click();
  await page.getByLabel("Particulier ou professionnel").selectOption("PARTICULIER");
  await page.getByRole("button", { name: "Enregistrer la fiche" }).click();
  await expect(page.getByText("Particulier", { exact: true })).toBeVisible();
  await expect(page.getByText("Brouillon enregistré.")).toBeVisible();

  // Aperçu : numéro de TVA manquant → lien vers les réglages → retour à l'aperçu.
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  await expect(page.getByText("Votre numéro de TVA doit figurer sur la facture.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeDisabled();
  await page.getByRole("button", { name: "Ajouter mon numéro de TVA" }).click();
  await page.getByLabel("Numéro de TVA intracommunautaire").fill("FR83 732829320");
  await page.getByRole("checkbox", { name: "Je confirme ce numéro de TVA" }).click();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "02-reglages");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  // Entreprise sans numéro SIRET → « Compléter mon entreprise » → retour à l'aperçu.
  await expect(page.getByText("Complétez d'abord les informations de votre entreprise (nom, adresse, numéro SIRET).")).toBeVisible();
  await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeDisabled();
  await page.getByRole("button", { name: "Compléter mon entreprise" }).click();
  await page.getByLabel("Numéro SIRET (14 chiffres)").fill(FAKE_SIRETS.boutiqueMetropole);
  await page.getByRole("button", { name: "Rechercher" }).click();
  await page.getByRole("button", { name: "C'est bien mon entreprise" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  // La boutique de l'annuaire est une société : son capital doit aussi figurer.
  await page.getByRole("button", { name: "Ajouter mon capital" }).click();
  await page.getByLabel("Capital (sociétés seulement, en euros)").fill("1 000");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeEnabled();
  await expect(page.getByText("453,60 €").first()).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "03-apercu");

  // Émission : bandeau de 5 s, puis numéro donné par le serveur.
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByText("Émission programmée")).toBeVisible();
  await shot(page, "04-bandeau");
  await expect(page.getByRole("heading", { name: /^Facture F-\d{4}-0001$/ })).toBeVisible({ timeout: 15_000 });
  const number = (await page.getByRole("heading", { name: /^Facture F-/ }).innerText()).replace("Facture ", "");
  await expect(page.getByText(/^À payer avant le \d{2}\/\d{2}$/)).toBeVisible();
  // Sortie de stock à l'émission : 1 en stock, 2 facturés.
  expect(await q.physical()).toBe(-1000);
  await shot(page, "05-emise");

  // Le client a payé (montant proposé = reste à payer) → « Payée » en vert.
  await page.getByRole("button", { name: "Le client a payé" }).click();
  await expect(page.getByLabel("Montant reçu (€)")).toHaveValue("453,60");
  await page.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByText("Paiement programmé")).toBeVisible();
  const paid = page.getByText(/^Payée le \d{2}\/\d{2}$/);
  await expect(paid).toBeVisible({ timeout: 15_000 });
  await expect(paid).toHaveClass(/text-status-success/);

  // Avoir partiel : 1 radiateur, qui revient en stock.
  await page.getByRole("button", { name: "Faire un avoir" }).click();
  await page.getByText("Certaines lignes").click();
  await page.getByLabel("Quantité à reprendre").fill("1");
  await page.getByRole("checkbox", { name: "Revient en stock" }).click();
  await page.getByLabel("Motif (facultatif, imprimé sur l'avoir)").fill("Un radiateur rendu");
  await shot(page, "06-avoir");
  await page.getByRole("button", { name: "Émettre l'avoir" }).click();
  await expect(page.getByText("Avoir programmé")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Avoir A-\d{4}-0001$/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Motif : Un radiateur rendu")).toBeVisible();
  expect(await q.physical()).toBe(0);
  await shot(page, "07-avoir-emis");

  // Corriger la facture : avoir du reste, puis copie en brouillon.
  await page.getByRole("button", { name: `Se rapporte à la facture ${number}` }).click();
  await expect(page.getByRole("heading", { name: `Facture ${number}` })).toBeVisible();
  await page.getByRole("button", { name: "Corriger cette facture" }).click();
  await page.getByRole("button", { name: "Oui, corriger" }).click();
  await expect(page.getByText("Correction programmée")).toBeVisible();
  await expect(page.getByRole("heading", { name: `Correction de ${number}` })).toBeVisible({ timeout: 15_000 });
  await shot(page, "08-correction");

  // La copie reprend le reste (1 radiateur) ; à son émission, le paiement passe sur elle.
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByText("226,80 €").first()).toBeVisible();
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByRole("heading", { name: /^Facture F-\d{4}-0002$/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(`Remplace la facture ${number}.`)).toBeVisible();
  await expect(page.getByText("Trop payé : 226,80 €")).toBeVisible();
  await expect(page.getByText(new RegExp(`Reporté de ${number}`))).toBeVisible();

  // Liste : l'ancienne facture est annulée par l'avoir, les avoirs en négatif.
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await expect(page.getByText(/^Annulée par l'avoir A-\d{4}-0002$/)).toBeVisible();
  await expect(page.getByText("-226,80 € TTC").first()).toBeVisible();
  await shot(page, "09-liste");
  expect(errors).toEqual([]);
});
