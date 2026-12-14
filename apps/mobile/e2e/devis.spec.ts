import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

test("devis sur mobile : entreprise sans TVA, ligne libre, signer, accord avec [Annuler] en bas, pas de téléchargement", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Jade");
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  // Taux (sans TVA) et signature par l'API : ce test porte sur les écrans de devis.
  const h = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2025-03-01", chargesVat: "NO", declarationPeriod: "TRIMESTRIELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers: h, data: answers })).json();
  expect((await request.post(`${API}/company/tax-settings`, { headers: h, data: { answers, rates: preview.rates } })).ok()).toBe(true);
  const png = (await photoPng(page, true)).toString("base64");
  expect((await request.put(`${API}/company/signature`, { headers: h, data: { imagePngBase64: png, source: "PHOTO" } })).ok()).toBe(true);
  await page.reload();

  await page.getByRole("button", { name: "Mes devis" }).click();
  const viewport = page.viewportSize()!;
  const create = page.getByRole("button", { name: "Nouveau devis" });
  const box = await create.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThan(viewport.height * 0.5);
  expect(box!.height).toBeGreaterThanOrEqual(48);
  await create.click();

  await page.getByRole("button", { name: "+ Nouveau client" }).click();
  await page.getByRole("region", { name: "Nouveau client" }).getByLabel("Nom").fill("M. Hoarau");
  await page.getByRole("button", { name: "Ajouter ce client" }).click();
  await page.getByRole("button", { name: "+ Ligne libre" }).click();
  const line = page.getByRole("listitem", { name: "Ligne 1" });
  await line.getByLabel("Désignation").fill("Réparation fuite");
  await line.getByLabel("Quantité").fill("1,5");
  await expect(line.getByText("Cette unité se compte en nombres entiers.")).toBeVisible();
  await line.getByLabel("Unité").selectOption("HEURE");
  await line.getByLabel("Prix HT (€)").fill("60");
  const totaux = page.getByRole("region", { name: "Totaux" });
  await expect(totaux).toContainText("Total HT90,00 €");
  await expect(totaux).toContainText("TVA non applicable, article 293 B du CGI.");
  await expect(line.getByLabel("TVA")).toHaveCount(0);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "mobile-1-brouillon");

  await page.getByRole("button", { name: "Voir et signer" }).click();
  await expect(page.getByRole("img", { name: "Votre signature" })).toBeVisible();
  await page.getByRole("button", { name: "Signer et tamponner" }).click();
  const year = new Date().getFullYear();
  await expect(page.getByRole("heading", { name: `Devis D-${year}-0001` })).toBeVisible();
  // Pas de téléchargement en vue mobile (étape 1) : le bouton principal est l'accord du client.
  await expect(page.getByRole("button", { name: "Télécharger le PDF" })).toHaveCount(0);
  const accept = page.getByRole("button", { name: "Le client a accepté" });
  const a = await accept.boundingBox();
  expect(a!.height).toBeGreaterThanOrEqual(48);
  await shot(page, "mobile-2-signe");
  await accept.click();
  const banner = page.getByRole("status").filter({ hasText: "Accord programmé" });
  await expect(banner).toBeVisible();
  const b = await banner.boundingBox();
  expect(b!.y + b!.height).toBeGreaterThan(viewport.height - 120);
  await expect(page.getByText("Accepté", { exact: true })).toBeVisible({ timeout: 8_000 });
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "mobile-3-accepte");
  expect(errors).toEqual([]);
});
