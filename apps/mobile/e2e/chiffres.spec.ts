import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/mobile-${name}.png`, fullPage: true });

/** Jour du mois précédent (une période mensuelle terminée), au format AAAA-MM-JJ. */
function lastMonth(day: number): string {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Micro-entrepreneur en vente, sans TVA, déclaration mensuelle ; une grosse recette le mois dernier (près du seuil de TVA). */
async function microSetup(page: Page, request: APIRequestContext) {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "VENTE", cfpCategory: "COMMERCANT", vlOption: false, activityStart: "2025-03-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  if (!(await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } })).ok()) throw new Error("taux non confirmés");
  const r = await request.post(`${API}/micro/receipts`, {
    headers,
    data: { kind: "RECETTE", receivedOn: lastMonth(10), amountCents: 7_000_000, method: "VIREMENT", nature: "BIEN", clientLabel: "Grossiste du Rhône", invoiceId: null, reference: "Lot de meubles" },
  });
  if (!r.ok()) throw new Error(`recette : ${r.status()}`);
}

test("Mes chiffres : cartes d'accueil, ajouter une recette, déclarer le mois dernier, voir les seuils", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await microSetup(page, request);
  await page.reload();

  // Accueil : déclaration du mois dernier à faire, seuil de TVA proche (ambre).
  await expect(page.getByText(/Déclaration URSSAF : 70 000 € à déclarer avant le/)).toBeVisible();
  await expect(page.getByText(/Seuil de TVA/)).toBeVisible();
  await shot(page, "01-accueil");
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);

  await page.getByRole("button", { name: "Mes chiffres" }).click();
  await expect(page.getByRole("heading", { name: "Mes recettes" })).toBeVisible();
  await expect(page.getByText("Grossiste du Rhône")).toBeVisible();
  await page.getByRole("button", { name: "Ajouter une recette sans facture" }).click();
  await page.getByLabel("Montant reçu (€)").fill("25,50");
  await page.getByLabel("Client (facultatif)").fill("Mme Payet");
  await shot(page, "02-ajouter");
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(page.getByText("Recette programmée")).toBeVisible();
  await expect(page.getByText("Recette ajoutée.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Mme Payet")).toBeVisible();
  await expect(page.getByText("Télécharger (tableur)")).toHaveCount(0);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "03-recettes");

  // Annuler une écriture : ligne négative, jamais effacée.
  await page.getByRole("listitem").filter({ hasText: "Mme Payet" }).getByRole("button", { name: "Annuler cette écriture" }).click();
  await expect(page.getByText("Écriture annulée.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("-25,50 €")).toBeVisible();

  await page.getByRole("navigation", { name: "Mes chiffres" }).getByRole("button", { name: "À déclarer" }).click();
  await expect(page.getByText("Vous pourrez déclarer cette période une fois qu'elle sera terminée.")).toBeVisible();
  await page.getByRole("button", { name: /avant le/ }).click();
  await expect(page.getByText("70 000 €", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "J'ai déclaré" }).click();
  await expect(page.getByText("Noté comme déclaré.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/Noté comme déclaré le/)).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "04-declare");

  await page.getByRole("navigation", { name: "Mes chiffres" }).getByRole("button", { name: "Mes seuils" }).click();
  await expect(page.getByText("Franchise de TVA")).toBeVisible();
  await expect(page.getByText(/Au-delà de 85 000 €/)).toBeVisible();
  await expect(page.getByText(/le seuil compte légalement à la livraison/)).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "05-seuils");
  expect(errors).toEqual([]);
});
