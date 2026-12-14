import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

async function seed(page: Page, request: import("@playwright/test").APIRequestContext) {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const base = { reference: null, purchasePriceCents: null, vatCategory: "NORMAL" };
  expect((await request.post(`${API}/catalog`, { headers, data: { ...base, kind: "PRESTATION", label: "Pose de carrelage", unit: "M2", unitPriceCents: 3_500 } })).status()).toBe(201);
  expect((await request.post(`${API}/catalog`, { headers, data: { ...base, kind: "ARTICLE", label: "Sac de colle", unit: "PIECE", unitPriceCents: 1_890 } })).status()).toBe(201);
  await request.post(`${API}/clients`, { headers, data: { name: "Mme Payet", email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null } });
}

test("dicter un devis au clavier : brouillon aux prix du catalogue, client reconnu, rappel ambre", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Marie");
  await finishOnboardingViaApi(page, request);
  await seed(page, request);
  await page.reload();
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: "Dicter un devis" }).click();
  await expect(page.getByRole("heading", { name: "Dicter un devis" })).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "dictee-01-ecran");

  // Rien dit ni écrit : message clair.
  await page.getByRole("button", { name: "Préparer le brouillon" }).click();
  await expect(page.getByText("Dites ou écrivez ce que vous voulez facturer.")).toBeVisible();

  await page.getByLabel("Ou écrivez-le").fill("12 m2 de pose de carrelage et 3 sac de colle chez Mme Payet");
  await page.getByRole("button", { name: "Préparer le brouillon" }).click();
  await expect(page.getByRole("heading", { name: "Nouveau devis" })).toBeVisible();
  await expect(page.getByText("Brouillon préparé depuis votre dictée.", { exact: false })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Client", exact: true })).toHaveValue(/.+/);
  const lines = page.getByRole("listitem", { name: /^Ligne \d+$/ });
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0).getByLabel("Désignation")).toHaveValue("Pose de carrelage");
  await expect(lines.nth(0).getByLabel("Quantité")).toHaveValue("12");
  await expect(lines.nth(0).getByLabel("Prix HT (€)")).toHaveValue("35");
  await expect(lines.nth(1).getByLabel("Quantité")).toHaveValue("3");
  await expect(page.getByText("0 € — à vérifier")).toHaveCount(0);
  await page.getByText("Ce que Timbak a entendu").click();
  await expect(page.getByText("12 m2 de pose de carrelage et 3 sac de colle chez Mme Payet")).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "dictee-02-brouillon");
  expect(errors).toEqual([]);
});

test("dicter un devis à la voix (micro simulé) : ligne non trouvée à 0 €, en ambre", async ({ page, request, context }) => {
  const errors = watchErrors(page);
  await context.grantPermissions(["microphone"]);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await seed(page, request);
  await page.reload();
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: "Dicter un devis" }).click();
  await page.getByRole("button", { name: "Appuyer pour parler" }).click();
  await expect(page.getByRole("button", { name: /^Arrêter · 0:0\d \/ 5:00$/ })).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, "dictee-03-micro");
  await page.getByRole("button", { name: /^Arrêter/ }).click();
  await expect(page.getByText(/^Enregistrement prêt \(\d:\d{2}\)\./)).toBeVisible();
  await page.getByRole("button", { name: "Préparer le brouillon" }).click();
  await expect(page.getByText("1 ligne n'a pas été trouvée dans votre catalogue", { exact: false })).toBeVisible();
  await expect(page.getByText("0 € — à vérifier")).toBeVisible();
  await shot(page, "dictee-04-brouillon-voix");
  expect(errors).toEqual([]);
});
