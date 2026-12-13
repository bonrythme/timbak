import { expect, test } from "@playwright/test";
import { checkReadable, drawSignature, FAKE_SIRETS, FORBIDDEN_WORDS, signupAndLogin, watchErrors } from "./support.js";

test("parcours sur mobile : boutique en métropole, société sans TVA", async ({ page }) => {
  const errors = watchErrors(page);
  await signupAndLogin(page, "Claire");
  await page.getByLabel("Numéro SIRET (14 chiffres)").fill(FAKE_SIRETS.boutiqueMetropole);
  await page.getByRole("button", { name: "Rechercher" }).click();
  await expect(page.getByText("LA BOUTIQUE DE CLAIRE")).toBeVisible();
  await expect(page.getByText("SARL")).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await page.getByRole("button", { name: "C'est bien mon entreprise" }).click();

  await expect(page.getByRole("radio", { name: "Commandes" })).toBeChecked();
  await page.getByRole("button", { name: "Continuer" }).click();

  await expect(page.getByRole("heading", { name: "Vos taux" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Métropole" })).toBeChecked();
  await page.getByRole("radiogroup", { name: "Êtes-vous micro-entrepreneur ?" }).getByRole("radio", { name: "Non" }).click();
  await page.getByRole("radiogroup", { name: "Facturez-vous la TVA à vos clients ?" }).getByRole("radio", { name: "Non" }).click();
  await page.getByRole("button", { name: "Voir mes taux" }).click();
  await expect(page.getByText("Aucun taux à appliquer pour l'instant")).toBeVisible();
  await page.getByRole("button", { name: "Je confirme ces taux" }).click();

  await expect(page.getByRole("heading", { name: "Votre comptable" })).toBeVisible();
  await page.getByRole("radio", { name: "Oui" }).click();
  await page.getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByRole("heading", { name: "Votre façon de travailler" })).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(FORBIDDEN_WORDS);
  await page.getByRole("button", { name: "Plus tard" }).click();

  // Signature au doigt : boutons en bas, cibles ≥ 48 px, aucun mot technique.
  await expect(page.getByRole("heading", { name: "Votre signature" })).toBeVisible();
  await drawSignature(page);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(FORBIDDEN_WORDS);
  await page.getByRole("button", { name: "Enregistrer ma signature" }).click();

  await expect(page.getByRole("heading", { name: "Bonjour Claire" })).toBeVisible();
  await expect(page.getByText("Confirmer vos taux")).toHaveCount(0);
  await expect(page.getByText("Enregistrer votre signature")).toHaveCount(0);
  expect(errors).toEqual([]);
});
