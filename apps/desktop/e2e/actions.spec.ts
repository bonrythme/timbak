import { expect, test, type Page } from "@playwright/test";
import { API, FORBIDDEN_WORDS, checkReadable, finishOnboardingViaApi, seedAction, sentEmails, signupAndLogin, watchErrors } from "./support.js";

async function readyAdmin(page: Page, request: Parameters<typeof finishOnboardingViaApi>[1], name: string): Promise<string> {
  const email = await signupAndLogin(page, name);
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  return email;
}
const mark = () => `repere-${crypto.randomUUID().slice(0, 8)}`;

test("valider puis annuler : l'action revient dans « À valider », rien ne part", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Annie");
  const text = `Bonjour, ${mark()}`;
  seedAction(email, text);
  await page.reload();
  await expect(page.getByText("1 action à valider", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Voir" }).click();
  await page.getByRole("button", { name: /Email à Garage Hoarau/ }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant envoi" })).toBeVisible();
  await expect(page.getByText("client@exemple.invalid")).toBeVisible();
  await expect(page.getByText(text)).toBeVisible();
  await page.screenshot({ path: "test-results/actions-verifier.png" });
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect(page.getByText("Envoi programmé")).toBeVisible();
  await page.screenshot({ path: "test-results/actions-bandeau.png" });
  await page.getByRole("button", { name: /^Annuler/ }).click();
  await expect(page.getByText("Envoi annulé.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Email à Garage Hoarau/ })).toBeVisible();
  await page.waitForTimeout(6000);
  expect((await sentEmails()).filter((m) => m.text === text)).toHaveLength(0);
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(errors).toEqual([]);
});

test("valider : « Envoyé. » après 5 secondes et un seul email part", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Bruno");
  const text = `Bonjour, ${mark()}`;
  seedAction(email, text);
  await page.reload();
  await page.getByRole("button", { name: "Voir" }).click();
  await page.getByRole("button", { name: /Email à Garage Hoarau/ }).click();
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect(page.getByText("Envoyé.")).toBeVisible({ timeout: 9000 });
  await expect.poll(async () => (await sentEmails()).filter((m) => m.text === text).length, { timeout: 5000 }).toBe(1);
  await expect(page.getByText("Rien à valider pour l'instant.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("ajuster le texte puis valider : c'est le nouveau texte qui part ; les chevrons restent du texte", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Carla");
  seedAction(email, "<b>gras</b> ancien texte");
  await page.reload();
  await page.getByRole("button", { name: "Voir" }).click();
  await page.getByRole("button", { name: /Email à Garage Hoarau/ }).click();
  await expect(page.getByText("<b>gras</b> ancien texte")).toBeVisible();
  await page.getByRole("button", { name: "Ajuster" }).click();
  const nouveau = `Nouveau texte ${mark()}`;
  await page.getByLabel("Texte").fill(nouveau);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText(nouveau)).toBeVisible();
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect.poll(async () => (await sentEmails()).filter((m) => m.text === nouveau).length, { timeout: 10_000 }).toBe(1);
  expect(errors).toEqual([]);
});

test("ignorer : l'action quitte la liste sans partir ; lisibilité", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Denis");
  seedAction(email);
  await page.reload();
  await page.getByRole("button", { name: "Voir" }).click();
  await page.screenshot({ path: "test-results/actions-liste.png" });
  await page.getByRole("button", { name: /Email à Garage Hoarau/ }).click();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await page.getByRole("button", { name: "Ignorer" }).click();
  await expect(page.getByText("Rien à valider pour l'instant.")).toBeVisible();
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const list = await (await request.get(`${API}/actions`, { headers: { authorization: `Bearer ${token}` } })).json();
  expect(list.toApprove).toEqual([]);
  expect(errors).toEqual([]);
});
