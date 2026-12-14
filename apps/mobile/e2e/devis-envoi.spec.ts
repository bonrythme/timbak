import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, sentQuoteEmails, signedQuoteViaApi, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

test("envoyer un devis sur mobile : adresse de la fiche, bouton en bas, envoyé avec la pièce jointe", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Jade");
  await finishOnboardingViaApi(page, request);
  const q = await signedQuoteViaApi(page, request, { clientEmail: "payet@exemple.fr" });
  await page.reload();
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();

  await page.getByRole("button", { name: "Envoyer au client" }).click();
  await expect(page.getByLabel(/^Pour/)).toHaveValue("payet@exemple.fr");
  // Adresse inchangée : pas de case « Enregistrer sur la fiche ».
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  const send = page.getByRole("button", { name: "Envoyer", exact: true });
  const box = (await send.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(48);
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "envoi-mobile-01-ecran");

  await send.click();
  await expect(page.getByText("Envoi du devis programmé")).toBeVisible();
  await expect(page.getByText(/^Envoyé le .* à payet@exemple\.fr$/)).toBeVisible({ timeout: 15_000 });
  const sent = (await sentQuoteEmails()).filter((m) => m.to === "payet@exemple.fr" && m.subject.startsWith(`Devis ${q.number}`));
  expect(sent.at(-1)!.attachments![0]!.name).toBe(`Devis-${q.number}.pdf`);
  await shot(page, "envoi-mobile-02-envoye");
  expect(errors).toEqual([]);
});
