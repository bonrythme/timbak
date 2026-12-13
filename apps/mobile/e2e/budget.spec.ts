import { expect, test } from "@playwright/test";
import { checkReadable, finishOnboardingViaApi, seedAiSpend, signupAndLogin, watchErrors } from "./support.js";

test("dirigeant sur mobile : carte du budget de l'assistant lisible, « Compris » assez grand", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await signupAndLogin(page, "Gael");
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  seedAiSpend(email, 320);
  await page.reload();
  await expect(page.getByText("Assistant : budget du mois atteint")).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  const ok = await page.getByRole("button", { name: "Compris" }).boundingBox();
  expect(ok!.height).toBeGreaterThanOrEqual(48);
  expect(ok!.width).toBeGreaterThanOrEqual(48);
  await page.screenshot({ path: "test-results/budget-mobile.png" });
  await page.getByRole("button", { name: "Compris" }).click();
  await expect(page.getByText("Assistant : budget du mois atteint")).toHaveCount(0);
  expect(errors).toEqual([]);
});
