import { expect, test } from "@playwright/test";
import { API, checkReadable, drawSignature, FAKE_SIRETS, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, signupAndLogin, uniqueEmail, watchErrors } from "./support.js";

test("parcours complet : plombier à La Réunion trouvé dans l'annuaire", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupAndLogin(page, "Paul");

  // 1. Entreprise
  await expect(page.getByRole("heading", { name: "Votre entreprise" })).toBeVisible();
  await expect(page.getByText("Étape 1 sur 6")).toBeVisible();
  await page.getByLabel("Numéro SIRET (14 chiffres)").fill("999 000 001 00019");
  await page.getByRole("button", { name: "Rechercher" }).click();
  await expect(page.getByText("PLOMBERIE DU LAGON")).toBeVisible();
  await expect(page.getByText("97400 SAINT-DENIS")).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await page.getByRole("button", { name: "C'est bien mon entreprise" }).click();

  // 2. Métier, suggéré d'après l'activité
  await expect(page.getByRole("heading", { name: "Votre métier" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Chantiers" })).toBeChecked();
  await page.getByRole("button", { name: "Continuer" }).click();

  // Rechargement au milieu : reprise à la bonne étape.
  await expect(page.getByRole("heading", { name: "Vos taux" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Vos taux" })).toBeVisible();
  await expect(page.getByText("Étape 3 sur 6")).toBeVisible();

  // 3. Taux : La Réunion pré-cochée d'après l'adresse
  await expect(page.getByRole("radio", { name: "La Réunion" })).toBeChecked();
  await page.getByRole("radiogroup", { name: "Êtes-vous micro-entrepreneur ?" }).getByRole("radio", { name: "Oui" }).click();
  await page.getByRole("radio", { name: "Vente de marchandises" }).click();
  await page.getByRole("radio", { name: "Non, seulement de la vente" }).click();
  await page.getByRole("radiogroup", { name: "Rythme de déclaration" }).getByRole("radio", { name: "Chaque trimestre" }).click();
  await page.getByRole("radio", { name: "Artisan", exact: true }).click();
  await page.getByRole("radiogroup", { name: "Impôt payé avec les cotisations" }).getByRole("radio", { name: "Non" }).click();
  await page.getByLabel("Date de début d'activité").fill("2025-03-01");
  await page.getByRole("radiogroup", { name: "Facturez-vous la TVA à vos clients ?" }).getByRole("radio", { name: "Oui" }).click();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await page.getByRole("button", { name: "Voir mes taux" }).click();
  const list = page.getByRole("list", { name: "Vos taux" });
  await expect(list).toContainText("Cotisations sociales : 2,10 %");
  await expect(list).toContainText("TVA : 8,50 %");
  await expect(list.getByText("Vérifié le 13/12/2026").first()).toBeVisible();
  await page.getByRole("button", { name: "Je confirme ces taux" }).click();

  // 4. Comptable
  await expect(page.getByRole("heading", { name: "Votre comptable" })).toBeVisible();
  await page.getByRole("radio", { name: "Non" }).click();
  await page.getByRole("button", { name: "Continuer" }).click();

  // 5. Mémoire d'entreprise
  await expect(page.getByRole("heading", { name: "Votre façon de travailler" })).toBeVisible();
  await page.getByLabel("Prestation ou produit").fill("Réparation fuite");
  await page.getByLabel("Prix habituel (€)").fill("90");
  await page.getByRole("checkbox", { name: "Lundi" }).click();
  await page.getByRole("radio", { name: "Je les vouvoie" }).click();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(FORBIDDEN_WORDS);
  await page.getByRole("button", { name: "Terminer" }).click();

  // 6. Signature dessinée à la souris, tampon affiché à côté.
  await expect(page.getByRole("heading", { name: "Votre signature" })).toBeVisible();
  await expect(page.getByText("Étape 6 sur 6")).toBeVisible();
  await expect(page.getByText("Seul vous pouvez voir et utiliser votre signature. Timbak ne l'appose jamais sans votre clic.")).toBeVisible();
  const stamp = page.getByRole("img", { name: "Tampon de votre entreprise" });
  await expect(stamp).toBeVisible();
  expect(await stamp.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(360);
  const save = page.getByRole("button", { name: "Enregistrer ma signature" });
  await expect(save).toBeDisabled();
  await drawSignature(page);
  await expect(save).toBeEnabled();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(FORBIDDEN_WORDS);
  await save.click();

  // Accueil : nom officiel, ni carte de taux ni carte de signature.
  await expect(page.getByRole("heading", { name: "Bonjour Paul" })).toBeVisible();
  await expect(page.getByText("PLOMBERIE DU LAGON")).toBeVisible();
  await expect(page.getByText("Confirmer vos taux")).toHaveCount(0);
  await expect(page.getByText("Enregistrer votre signature")).toHaveCount(0);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const sig = await request.get(`${API}/company/signature`, { headers: { authorization: `Bearer ${token}` } });
  expect(sig.status()).toBe(200);
  expect(sig.headers()["content-type"]).toBe("image/png");
  expect(errors).toEqual([]);
});

test("informations masquées : saisie manuelle, taux confirmés plus tard", async ({ page }) => {
  const errors = watchErrors(page);
  await signupAndLogin(page, "Inès", uniqueEmail("ines"));
  await page.getByLabel("Numéro SIRET (14 chiffres)").fill(FAKE_SIRETS.masque);
  await page.getByRole("button", { name: "Rechercher" }).click();
  await expect(page.getByText("Nous n'avons pas pu tout retrouver. Complétez ces informations.")).toBeVisible();
  await expect(page.getByLabel("Code postal")).toHaveValue("33000");
  await expect(page.getByRole("radio", { name: "Entrepreneur individuel" })).toBeChecked();
  await page.getByLabel("Nom de l'entreprise").fill("Inès Couture");
  await page.getByLabel("Adresse", { exact: true }).fill("5 cours Victor Hugo");
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(FORBIDDEN_WORDS);
  await page.getByRole("button", { name: "Continuer" }).click();

  await expect(page.getByRole("heading", { name: "Votre métier" })).toBeVisible();
  await page.getByRole("radio", { name: "Commandes" }).click();
  await page.getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByRole("heading", { name: "Vos taux" })).toBeVisible();
  await page.getByRole("button", { name: "Je confirmerai plus tard" }).click();
  await expect(page.getByRole("heading", { name: "Votre comptable" })).toBeVisible();
  await page.getByRole("radio", { name: "Oui" }).click();
  await page.getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByRole("heading", { name: "Votre façon de travailler" })).toBeVisible();
  await page.getByRole("button", { name: "Plus tard" }).click();
  await expect(page.getByRole("heading", { name: "Votre signature" })).toBeVisible();
  await page.getByRole("button", { name: "Plus tard" }).click();

  await expect(page.getByRole("heading", { name: "Bonjour Inès" })).toBeVisible();
  await expect(page.getByText("Confirmer vos taux")).toBeVisible();

  // Signature en photo, depuis la carte de l'accueil. Une photo blanche est refusée sans rien envoyer.
  await expect(page.getByText("Enregistrer votre signature")).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Votre signature" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Plus tard" })).toHaveCount(0);
  // Changer d'avis : « Retour » ramène à l'accueil sans rien envoyer.
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByText("Enregistrer votre signature")).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Votre signature" })).toBeVisible();
  const input = page.getByLabel("Photo de votre signature");
  await input.setInputFiles({ name: "blanche.png", mimeType: "image/png", buffer: await photoPng(page, false) });
  await expect(page.getByText("Nous n'avons pas trouvé de signature sur cette photo.", { exact: false })).toBeVisible();
  await input.setInputFiles({ name: "signature.png", mimeType: "image/png", buffer: await photoPng(page, true) });
  await expect(page.getByRole("img", { name: "Votre signature" })).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().endsWith("/company/signature") && r.request().method() === "PUT");
  await page.getByRole("button", { name: "Enregistrer ma signature" }).click();
  expect(await (await saved).json()).toMatchObject({ source: "PHOTO" });
  await expect(page.getByRole("heading", { name: "Bonjour Inès" })).toBeVisible();
  await expect(page.getByText("Enregistrer votre signature")).toHaveCount(0);
  await page.getByRole("button", { name: "Confirmer mes taux" }).click();
  await expect(page.getByRole("heading", { name: "Vos taux" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Métropole" })).toBeChecked();
  expect(errors).toEqual([]);
});

test("trop de recherches d'affilée : la saisie manuelle s'ouvre au lieu d'une erreur", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupAndLogin(page, "Lea");
  await expect(page.getByRole("heading", { name: "Votre entreprise" })).toBeVisible();
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  for (let i = 0; i < 10; i++) {
    await request.get(`${API}/company/lookup?siret=${FAKE_SIRETS.masque}`, { headers: { authorization: `Bearer ${token}` } });
  }
  await page.getByLabel("Numéro SIRET (14 chiffres)").fill(FAKE_SIRETS.plombierReunion);
  await page.getByRole("button", { name: "Rechercher" }).click();
  await expect(page.getByText("Nous n'avons pas pu tout retrouver. Complétez ces informations.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Revenir au numéro SIRET" })).toBeVisible();
  // Seule la réponse 429 attendue apparaît dans la console du navigateur.
  expect(errors.filter((e) => !e.includes("429"))).toEqual([]);
});

test("photo impossible à traiter sur l'appareil : message, et l'écran reste utilisable", async ({ page }) => {
  await signupAndLogin(page, "Hugo");
  await expect(page.getByRole("heading", { name: "Votre entreprise" })).toBeVisible();
  await finishOnboardingViaApi(page, page.request);
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Votre signature" })).toBeVisible();
  const png = await photoPng(page, true);
  // Mémoire saturée simulée : la conversion en image échoue.
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) {
      cb(null);
    };
  });
  await page.getByLabel("Photo de votre signature").setInputFiles({ name: "signature.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("Une erreur est survenue. Réessayez.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Effacer" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Retour", exact: true })).toBeEnabled();
});
