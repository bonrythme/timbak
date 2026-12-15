import { expect, test } from "@playwright/test";
import { checkReadable, finishOnboardingViaApi, lastCodeFor, ownAddress, uniqueEmail, watchErrors } from "./support.js";

test("le dirigeant crée son compte, se connecte et ajoute un salarié", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = uniqueEmail("paul");

  await ownAddress(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Me connecter" })).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });

  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await page.getByLabel("Nom de votre entreprise").fill("Menuiserie Paul");
  await page.getByLabel("Votre prénom").fill("Paul");
  await page.getByLabel("Votre email").fill(email);
  await page.getByRole("button", { name: "Créer mon compte" }).click();

  await expect(page.getByText("Si un compte existe pour cet email, un code vient d'être envoyé.")).toBeVisible();
  await page.getByLabel("Code reçu par email").fill("000000");
  await page.getByRole("button", { name: "Me connecter" }).click();
  const code = await lastCodeFor(email);
  if (code !== "000000") {
    await expect(page.getByText("Le code n'est pas bon ou a expiré. Demandez-en un nouveau.")).toBeVisible();
  }
  await page.getByLabel("Code reçu par email").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();

  // Premier passage : le parcours d'inscription (vérifié dans parcours.spec.ts), terminé ici par l'API.
  await expect(page.getByRole("heading", { name: "Votre entreprise" })).toBeVisible();
  await finishOnboardingViaApi(page, request);
  await expect(page.getByRole("heading", { name: "Bonjour Paul" })).toBeVisible();
  await page.getByRole("button", { name: "Mon équipe" }).click();
  await page.getByRole("button", { name: "Ajouter un salarié" }).click();
  await page.getByLabel("Prénom du salarié").fill("Léa");
  await page.getByRole("button", { name: "Ajouter" }).click();

  await expect(page.getByText("Donnez ce code à Léa. Il marche une seule fois, pendant 24 heures.")).toBeVisible();
  await expect(page.getByTestId("code-acces")).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  await expect(page.getByText("Léa · en attente du code")).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });

  // Le jeton survit au rechargement, puis la déconnexion ramène à l'écran de connexion.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Bonjour Paul" })).toBeVisible();
  await page.getByRole("button", { name: "Me déconnecter" }).click();
  await expect(page.getByRole("heading", { name: "Me connecter" })).toBeVisible();
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});
