import { expect, test, type Page } from "@playwright/test";
import { API, FORBIDDEN_WORDS, checkReadable, finishOnboardingViaApi, seedAction, seedAiSpend, signupAndLogin, watchErrors } from "./support.js";

const ALERT = "Assistant : 80 % du budget du mois utilisé";
const CAP = "Assistant : budget du mois atteint";
const ASSISTANT_WORDS = /\b(IA|jetons?|LLM|Mistral|Gladia)\b/;

async function readyAdmin(page: Page, request: Parameters<typeof finishOnboardingViaApi>[1], name: string): Promise<string> {
  const email = await signupAndLogin(page, name);
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  return email;
}

test("carte à 80 %, « Compris » la masque, elle revient à 100 % avec son propre texte", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Denis");
  await expect(page.getByText(ALERT)).toHaveCount(0);
  seedAiSpend(email, 245);
  await page.reload();
  await expect(page.getByText(ALERT)).toBeVisible();
  await expect(page.getByText("Factures, planning et remontées terrain continuent toujours.")).toBeVisible();
  await page.screenshot({ path: "test-results/budget-alerte.png" });
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await page.locator("body").innerText()).not.toMatch(ASSISTANT_WORDS);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await page.getByRole("button", { name: "Compris" }).click();
  await expect(page.getByText(ALERT)).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Mon équipe")).toBeVisible();
  await expect(page.getByText(ALERT)).toHaveCount(0);
  seedAiSpend(email, 60);
  await page.reload();
  await expect(page.getByText(CAP)).toBeVisible();
  await expect(page.getByText(/Les briefings automatiques reprendront le 1er\./)).toBeVisible();
  await page.screenshot({ path: "test-results/budget-depasse.png" });
  expect(errors).toEqual([]);
});

test("4 cartes possibles → 3 affichées, la signature passe après le budget", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Emma");
  seedAction(email);
  seedAiSpend(email, 250);
  await page.reload();
  await expect(page.getByText("1 action à valider")).toBeVisible();
  await expect(page.getByText("Confirmer vos taux")).toBeVisible();
  await expect(page.getByText(ALERT)).toBeVisible();
  await expect(page.getByText("Enregistrer votre signature")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("salarié : aucune carte budget et aucun appel au budget", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Fanny");
  seedAiSpend(email, 290);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const code = ((await (await request.post(`${API}/team/field-users`, { headers: { authorization: `Bearer ${token}` }, data: { displayName: "Léo" } })).json()) as { code: string }).code;
  await page.evaluate(() => window.localStorage.clear());
  const budgetCalls: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith(`${API}/ai/budget`)) budgetCalls.push(r.url());
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByRole("heading", { name: /^Mes (missions|chantiers|interventions|commandes|dossiers)$/ })).toBeVisible();
  await expect(page.getByText(ALERT)).toHaveCount(0);
  expect(budgetCalls).toEqual([]);
  expect(errors).toEqual([]);
});
