import { expect, test } from "@playwright/test";
import { finishOnboardingViaApi, sentEmails, signupViaApi, watchErrors } from "./support.js";

/* « Faire un retour » des pilotes (18/12) sur téléphone : depuis l'accueil, fenêtre en bas d'écran, email envoyé. */
test("téléphone : faire un retour depuis l'accueil", async ({ page, request }) => {
  test.setTimeout(60_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Ines");
  await finishOnboardingViaApi(page, request);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Bonjour Ines" })).toBeVisible();
  await page.getByRole("button", { name: "Faire un retour" }).click();
  const dialog = page.getByRole("dialog", { name: "Faire un retour" });
  await expect(dialog).toBeVisible();
  // Cibles de 48 px au moins.
  for (const name of ["Signaler un souci", "Proposer une amélioration"]) expect((await dialog.getByRole("radio", { name }).boundingBox())!.height).toBeGreaterThanOrEqual(48);
  const message = `L'appareil photo met du temps ${crypto.randomUUID().slice(0, 6)}`;
  await dialog.getByLabel("Votre message").fill(message);
  await dialog.getByRole("button", { name: "Envoyer" }).click();
  await expect(dialog.getByText("Merci, votre retour a bien été envoyé.")).toBeVisible();
  if (process.env["CAPTURES_DIR"]) await page.screenshot({ path: `${process.env["CAPTURES_DIR"]}/pilote-07-retour-telephone.png` });
  await dialog.getByRole("button", { name: "Fermer" }).click();
  const mail = (await sentEmails()).find((m) => m.text.includes(message));
  expect(mail?.to).toBe("retours@timbak.test");
  expect(mail?.text).toContain("Type : Signaler un souci");
  expect(mail?.text).toContain("Écran : accueil");
  expect(errors).toEqual([]);
});
