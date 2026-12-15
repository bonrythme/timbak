import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, sentInvoicesViaApi, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/Classeur";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/mobile-${name}.png`, fullPage: true });

test("Classeur sur téléphone : recherche et fiche client en lecture, pas d'export pour le comptable", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Maelle");
  await finishOnboardingViaApi(page, request);
  const { invoices } = await sentInvoicesViaApi(page, request, [{ name: "Hélène Grondin", email: "helene@exemple.fr" }]);
  await page.reload();

  await expect(page.getByRole("button", { name: "Mes clients" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pour mon comptable" })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Chercher" }).pressSequentially("grondin");
  await page.getByRole("region", { name: "Clients" }).getByRole("button", { name: /Hélène Grondin/ }).click();
  await expect(page.getByRole("heading", { name: "Hélène Grondin" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Factures (1)" }).getByRole("button", { name: new RegExp(invoices[0]!.number) })).toBeVisible();
  await expect(page.getByText(/^90,00\s€$/).first()).toBeVisible();
  await shot(page, "01-fiche-client");
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(errors).toEqual([]);
});
