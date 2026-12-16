import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { checkReadable, finishOnboardingViaApi, seedAction, seedRequest, signupAndLogin, watchErrors } from "./support.js";

/* T4.2 (ADR-046) : accueil unifié sur téléphone, cibles ≥ 48 px, « Masquer jusqu'à demain » gardé au rechargement. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.2";
mkdirSync(CAPTURES, { recursive: true });

test("dirigeant sur mobile : 3 cartes, « Et 1 autre point », masquer lisible et gardé", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await signupAndLogin(page, "Hugo");
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  seedAction(email);
  seedRequest(email, "Claire Martin");
  await page.reload();
  await expect(page.getByText("1 action à valider", { exact: true })).toBeVisible();
  await expect(page.getByText("1 nouvelle demande", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Et 1 autre point" })).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  const hide = page.getByRole("button", { name: "Masquer jusqu'à demain" }).first();
  const box = await hide.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(48);
  await page.screenshot({ path: `${CAPTURES}/mobile-01-accueil.png`, fullPage: true });
  await hide.click();
  await expect(page.getByText("1 action à valider", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("1 nouvelle demande", { exact: true })).toBeVisible();
  await expect(page.getByText("1 action à valider", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `${CAPTURES}/mobile-02-masque.png`, fullPage: true });
  expect(errors).toEqual([]);
});
