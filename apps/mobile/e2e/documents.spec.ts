import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, createFieldUserViaApi, finishOnboardingViaApi, FORBIDDEN_WORDS, ownAddress, photoPng, signupViaApi, testPdf, watchErrors } from "./support.js";

/*
 * T3.3 étape 1 sur téléphone — signer un PDF : import, le doigt pose le bloc, [Signer] en bas, bandeau de 5 s,
 * document signé. Le salarié n'a pas d'entrée et le serveur lui répond 403.
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.3-etape1";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

test("téléphone : importer, toucher la page, signer", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const hosts = new Set<string>();
  page.on("request", (r) => hosts.add(new URL(r.url()).host));

  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const headers = { authorization: `Bearer ${token}` };
  const png = (await photoPng(page, true)).toString("base64");
  expect((await request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } })).ok()).toBe(true);
  await page.reload();

  await page.getByRole("button", { name: "Signer un document" }).click();
  await page.getByTestId("choisir-pdf").setInputFiles({ name: "Attestation.pdf", mimeType: "application/pdf", buffer: testPdf([{ text: "Attestation" }]) });
  await page.getByRole("button", { name: "Continuer" }).click();

  const sheet = page.getByRole("button", { name: "Page 1 sur 1" });
  await expect(sheet).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("canvas")?.width ?? 0) > 0);
  const box = (await sheet.boundingBox())!;
  await sheet.tap({ position: { x: box.width * 0.6, y: box.height * 0.85 } });
  await expect(page.getByTestId("bloc-signature")).toBeVisible();
  await expect(page.getByText(/1 bloc posé \(page 1\)/)).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  // [Signer] est l'unique bouton principal, en bas de l'écran.
  const sign = page.getByRole("button", { name: "Signer", exact: true });
  await expect(sign).toHaveAttribute("data-variant", "primary");
  const viewport = page.viewportSize()!;
  await sign.scrollIntoViewIfNeeded();
  expect((await sign.boundingBox())!.y).toBeGreaterThan(viewport.height / 2);
  await shot(page, "mobile-05-pose");

  await sign.tap();
  await expect(page.getByText("Signature programmée")).toBeVisible();
  await expect(page.getByText("Document signé. L'original est gardé tel quel.")).toBeVisible({ timeout: 15_000 });
  expect([...hosts].every((h) => h === "localhost:5174" || h === "localhost:3000")).toBe(true);
  expect(errors).toEqual([]);
});

test("téléphone : le salarié n'a pas d'entrée « Signer un document » et le serveur refuse", async ({ page, request }) => {
  const code = await createFieldUserViaApi(request, "Karim");
  await ownAddress(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  // Le salarié arrive sur « Mes <chantiers|interventions…> » : la connexion est faite.
  await expect(page.getByRole("heading", { name: /^Mes / })).toBeVisible();
  await expect(page.getByRole("button", { name: "Signer un document" })).toHaveCount(0);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  expect((await request.get(`${API}/documents`, { headers: { authorization: `Bearer ${token}` } })).status()).toBe(403);
});
