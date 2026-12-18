import { expect, test } from "@playwright/test";
import { API, FORBIDDEN_WORDS, checkReadable, createFieldUserViaApi, finishOnboardingViaApi, signupAndLogin, watchErrors } from "./support.js";

test("dirigeant sur mobile : ajouter un article, réception, bouton principal en bas, cibles ≥ 48 px", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupAndLogin(page, "Jade");
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  await page.getByRole("button", { name: "Mon catalogue" }).click();
  const add = page.getByRole("button", { name: "Ajouter" });
  const viewport = page.viewportSize()!;
  const box = await add.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThan(viewport.height * 0.5);
  expect(box!.height).toBeGreaterThanOrEqual(48);
  await add.click();
  await page.getByLabel("Nom").fill("Carrelage 60x60");
  await page.getByLabel("Unité").selectOption("M2");
  await page.getByLabel(/Prix de vente HT/).fill("32,50");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await page.getByRole("button", { name: "Réception" }).click();
  await page.getByLabel(/Combien en avez-vous reçu/).fill("12,5");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  const banner = page.getByRole("status").filter({ hasText: "Enregistrement programmé" });
  await expect(banner).toBeVisible();
  const b = await banner.boundingBox();
  expect(b!.y + b!.height).toBeGreaterThan(viewport.height - 120);
  await expect(page.getByText("Disponible : 12,5 m²")).toBeVisible({ timeout: 8_000 });
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByText("32,50 € HT")).toBeVisible();
  await page.screenshot({ path: "test-results/catalogue-mobile.png" });
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(errors).toEqual([]);
});

test("salarié : pas de « Mon catalogue », et le serveur refuse le catalogue", async ({ page, request }) => {
  const errors = watchErrors(page);
  const code = await createFieldUserViaApi(request, "Noé");
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByRole("heading", { name: /^Mes (missions|chantiers|interventions|commandes|dossiers)$/ })).toBeVisible();
  await expect(page.getByText("Mon catalogue")).toHaveCount(0);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const res = await request.get(`${API}/catalog`, { headers: { authorization: `Bearer ${token}` } });
  expect(res.status()).toBe(403);
  expect(errors).toEqual([]);
});
