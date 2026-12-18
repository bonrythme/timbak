import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, FORBIDDEN_WORDS, checkReadable, finishOnboardingViaApi, seedAction, seedRequest, signupAndLogin, watchErrors } from "./support.js";

/*
 * T4.2 (ADR-046) : accueil unifié. Les cartes d'avant et celles du radar passent par la même règle : 3 cartes au plus,
 * une par famille, « Et N autres points », « Masquer jusqu'à demain » gardé au rechargement, ligne du briefing après
 * 07 h 30 (heure de l'entreprise, jour travaillé). L'heure est réelle : la ligne n'est vérifiée que si la route la donne.
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

async function homeFlags(page: Page, request: Parameters<typeof finishOnboardingViaApi>[1]): Promise<{ briefing: boolean }> {
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const r = await request.get(`${API}/home`, { headers: { authorization: `Bearer ${token}` } });
  expect(r.status()).toBe(200);
  return (await r.json()) as { briefing: boolean };
}

test("accueil : 3 cartes sans doublon, « Et 1 autre point », mes points du jour, masquer jusqu'à demain", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await signupAndLogin(page, "Ines");
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  seedAction(email);
  seedRequest(email, "Claire Martin");
  await page.reload();

  await expect(page.getByText("1 action à valider", { exact: true })).toBeVisible();
  await expect(page.getByText("1 nouvelle demande", { exact: true })).toBeVisible();
  await expect(page.getByText("Confirmer vos taux")).toBeVisible();
  await expect(page.getByText("Enregistrer votre signature")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Et 1 autre point" })).toBeVisible();
  const { briefing } = await homeFlags(page, request);
  const line = page.getByText("Aujourd'hui : 1 action à valider, 1 demande à traiter, 2 autres points à regarder.", { exact: true });
  if (briefing) await expect(line).toBeVisible();
  else await expect(page.getByText(/^Aujourd'hui :|^Rien à signaler/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Masquer jusqu'à demain" })).toHaveCount(3);
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "briefing-desktop-01-accueil");

  // Tous les points du jour, mêmes gestes.
  await page.getByRole("button", { name: "Et 1 autre point" }).click();
  await expect(page.getByRole("heading", { name: "Mes points du jour" })).toBeVisible();
  await expect(page.getByText("Enregistrer votre signature")).toBeVisible();
  await expect(page.getByRole("button", { name: "Masquer jusqu'à demain" })).toHaveCount(4);
  await shot(page, "briefing-desktop-02-mes-points");
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Bonjour / })).toBeVisible();

  // Masquer la carte des actions : la signature remonte, la ligne du briefing ne change pas.
  await page.getByRole("button", { name: "Masquer jusqu'à demain" }).first().click();
  await expect(page.getByText("1 action à valider", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Enregistrer votre signature")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Et \d+ autres? points?$/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("1 nouvelle demande", { exact: true })).toBeVisible();
  await expect(page.getByText("1 action à valider", { exact: true })).toHaveCount(0);
  if (briefing) await expect(line).toBeVisible();
  await shot(page, "briefing-desktop-03-masque");

  // Une carte garde son geste : la demande s'ouvre.
  await page.getByText("1 nouvelle demande", { exact: true }).locator("..").getByRole("button", { name: "Voir" }).click();
  await expect(page.getByText("Claire Martin").first()).toBeVisible();
  expect(errors).toEqual([]);
});
