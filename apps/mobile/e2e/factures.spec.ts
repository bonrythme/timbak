import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.3";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

test("facture sur mobile sans devis : entreprise sans TVA, émission et paiement avec [Annuler] en bas, pas de téléchargement", async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Jade");
  await finishOnboardingViaApi(page, request);
  const h = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2025-03-01", chargesVat: "NO", declarationPeriod: "TRIMESTRIELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers: h, data: answers })).json();
  expect((await request.post(`${API}/company/tax-settings`, { headers: h, data: { answers, rates: preview.rates } })).ok()).toBe(true);
  // Une facture exige le numéro SIRET du vendeur.
  const identity = { siret: "73282932000074", legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" };
  expect((await request.put(`${API}/company/identity`, { headers: h, data: identity })).ok()).toBe(true);
  await page.reload();

  await page.getByRole("button", { name: "Mes factures" }).click();
  const viewport = page.viewportSize()!;
  const create = page.getByRole("button", { name: "Nouvelle facture" });
  const box = await create.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThan(viewport.height * 0.5);
  expect(box!.height).toBeGreaterThanOrEqual(48);
  await create.click();
  await expect(page.getByRole("heading", { name: "Facture en brouillon" })).toBeVisible();

  await page.getByRole("button", { name: "+ Nouveau client" }).click();
  const form = page.getByRole("region", { name: "Nouveau client" });
  await form.getByLabel("Nom").fill("Mme Payet");
  await form.getByLabel("Particulier ou professionnel").selectOption("PARTICULIER");
  await form.getByLabel("Adresse (facultatif)").fill("3 rue du Port");
  await form.getByLabel("Code postal").fill("69003");
  await form.getByLabel("Ville").fill("Lyon");
  await page.getByRole("button", { name: "Ajouter ce client" }).click();
  await page.getByRole("button", { name: "+ Ligne libre" }).click();
  const line = page.getByRole("listitem", { name: "Ligne 1" });
  await line.getByLabel("Désignation").fill("Réparation fuite");
  await line.getByLabel("Prix HT (€)").fill("85");
  await expect(page.getByRole("region", { name: "Totaux" })).toContainText("Total HT85,00 €");
  await expect(page.getByText("Brouillon enregistré.")).toBeVisible();
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "mobile-1-brouillon");

  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  const banner = page.getByRole("status").filter({ hasText: "Émission programmée" });
  await expect(banner).toBeVisible();
  const b = await banner.boundingBox();
  expect(b!.y + b!.height).toBeGreaterThan(viewport.height - 120);
  await expect(page.getByRole("heading", { name: /^Facture F-\d{4}-0001$/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Télécharger le PDF" })).toHaveCount(0);
  const send = page.getByRole("button", { name: "Envoyer au client" });
  expect((await send.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await shot(page, "mobile-2-emise");

  // [Annuler] sur le paiement : rien n'est enregistré.
  await page.getByRole("button", { name: "Le client a payé" }).click();
  await page.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await page.getByRole("button", { name: "Annuler" }).click();
  await expect(page.getByText("Annulé : rien n'a été enregistré.")).toBeVisible();
  await page.waitForTimeout(5500);
  await expect(page.getByText(/^À payer avant le/)).toBeVisible();
  // Réponse du serveur lente : l'état « en cours » reste jusqu'à la réponse (pas de double paiement possible).
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/invoices/*/payments", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Le client a payé" }).click();
  await page.getByLabel("Moyen de paiement").selectOption("ESPECES");
  await page.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await page.waitForRequest((r) => r.url().includes("/payments") && r.method() === "POST", { timeout: 10_000 });
  await page.waitForTimeout(500);
  await expect(page.getByText("Paiement en cours d'enregistrement…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Le client a payé" })).toHaveCount(0);
  release();
  await expect(page.getByText(/^Payée le \d{2}\/\d{2}$/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Espèces · 85,00 €/)).toBeVisible();
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "mobile-3-payee");
  expect(errors).toEqual([]);
});
