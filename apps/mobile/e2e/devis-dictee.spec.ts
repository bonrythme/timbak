import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

test("dicter un devis sur mobile : gros bouton micro, brouillon aux prix du catalogue", async ({ page, request, context }) => {
  const errors = watchErrors(page);
  await context.grantPermissions(["microphone"]);
  await signupViaApi(page, request, "Lea");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  expect((await request.post(`${API}/catalog`, { headers, data: { kind: "PRESTATION", label: "Pose de carrelage", unit: "M2", unitPriceCents: 3_500, reference: null, purchasePriceCents: null, vatCategory: "NORMAL" } })).status()).toBe(201);
  await page.reload();
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: "Dicter un devis" }).click();

  const mic = page.getByRole("button", { name: "Appuyer pour parler" });
  const box = (await mic.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(48);
  expect(box.width).toBeGreaterThanOrEqual(48);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "dictee-mobile-01-ecran");

  await page.getByLabel("Ou écrivez-le").fill("8 m2 de pose de carrelage");
  await page.getByRole("button", { name: "Préparer le brouillon" }).click();
  await expect(page.getByRole("heading", { name: "Nouveau devis" })).toBeVisible();
  const line = page.getByRole("listitem", { name: "Ligne 1" });
  await expect(line.getByLabel("Quantité")).toHaveValue("8");
  await expect(line.getByLabel("Prix HT (€)")).toHaveValue("35");
  await shot(page, "dictee-mobile-02-brouillon");
  expect(errors).toEqual([]);
});
