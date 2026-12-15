import { expect, test } from "@playwright/test";
import { API, checkReadable, createFieldUserViaApi, finishOnboardingViaApi, seedAction, sentEmails, signupAndLogin, watchErrors } from "./support.js";

test("dirigeant sur mobile : vérifier, valider, bandeau en bas d'écran, un seul email", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await signupAndLogin(page, "Elsa");
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  const text = `Bonjour, repere-${crypto.randomUUID().slice(0, 8)}`;
  seedAction(email, text);
  await page.reload();
  await page.getByRole("button", { name: "Voir" }).click();
  await page.getByRole("button", { name: /Email à Garage Hoarau/ }).click();
  await expect(page.getByText(text)).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  const banner = page.getByRole("status").filter({ hasText: "Envoi programmé" });
  await expect(banner).toBeVisible();
  const box = await banner.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.y + box!.height).toBeGreaterThan(viewport.height - 120);
  const cancel = await page.getByRole("button", { name: /^Annuler/ }).boundingBox();
  expect(cancel!.height).toBeGreaterThanOrEqual(48);
  expect(cancel!.width).toBeGreaterThanOrEqual(48);
  await page.screenshot({ path: "test-results/actions-mobile-bandeau.png" });
  await expect(page.getByText("Envoyé.")).toBeVisible({ timeout: 9000 });
  await expect.poll(async () => (await sentEmails()).filter((m) => m.text === text).length, { timeout: 5000 }).toBe(1);
  expect(errors).toEqual([]);
});

test("salarié : aucune action visible, et le serveur refuse la liste", async ({ page, request }) => {
  const errors = watchErrors(page);
  const code = await createFieldUserViaApi(request, "Léo");
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByRole("heading", { name: /^Mes (missions|chantiers|interventions|commandes|dossiers)$/ })).toBeVisible();
  await expect(page.getByText(/à valider/)).toHaveCount(0);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  expect((await request.get(`${API}/actions`, { headers: { authorization: `Bearer ${token}` } })).status()).toBe(403);
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});
