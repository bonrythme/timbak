import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { checkReadable, DEMO_CLIENT_SIRENS, finishOnboardingViaApi, FORBIDDEN_WORDS, readyToSendViaApi, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4-etape3b";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/mobile-${name}.png`, fullPage: true });
const EINVOICE_WORDS = /\b(PDP|PPF|OAuth|KYC|Factur-X|Peppol|XML)\b/;

test("Mode terrain : émettre une facture qui part par la plateforme, étiquette lisible", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await readyToSendViaApi(page, request, [DEMO_CLIENT_SIRENS.inscrit]);

  await page.getByRole("button", { name: "Mes factures" }).click();
  await page.getByRole("button", { name: /Brouillon · Garage 404/ }).click();
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByText("Elle partira par la plateforme officielle à Garage 404.")).toBeVisible();
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByText("Émission et envoi par la plateforme dans 5 s")).toBeVisible();
  await shot(page, "01-bandeau");
  await expect(page.getByRole("heading", { name: /^Facture F-/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^(Envoi en cours|Déposée)$/)).toBeVisible();
  await expect(async () => {
    await page.getByRole("button", { name: "Actualiser" }).click();
    await expect(page.getByText("Déposée", { exact: true })).toBeVisible({ timeout: 4_000 });
  }).toPass({ timeout: 40_000 });
  await shot(page, "02-deposee");

  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  expect(body).not.toMatch(EINVOICE_WORDS);
  const readable = await checkReadable(page);
  expect(readable.smallButtons).toEqual([]);
  expect(readable.smallText).toEqual([]);
  expect(errors).toEqual([]);
});
