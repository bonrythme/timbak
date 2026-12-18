import { expect, test, type Page } from "@playwright/test";
import { API, FORBIDDEN_WORDS, checkReadable, finishOnboardingViaApi, seedReservation, signupAndLogin, watchErrors } from "./support.js";

async function readyAdmin(page: Page, request: Parameters<typeof finishOnboardingViaApi>[1], name: string): Promise<string> {
  const email = await signupAndLogin(page, name);
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  await expect(page.getByRole("button", { name: "Mon catalogue" })).toBeVisible();
  return email;
}

async function addArticle(page: Page, label: string, price: string, opts: { prestation?: boolean; unit?: string } = {}) {
  await page.getByRole("button", { name: "Ajouter" }).click();
  if (opts.prestation) await page.getByRole("radio", { name: /Une prestation/ }).click();
  await page.getByLabel("Nom").fill(label);
  if (opts.unit) await page.getByLabel("Unité").selectOption(opts.unit);
  await page.getByLabel(/Prix de vente HT/).fill(price);
  await page.getByRole("button", { name: "Enregistrer" }).click();
}

test("catalogue : ajouter, réception, recompte annulé puis confirmé, à commander, retirer et remettre", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await readyAdmin(page, request, "Hugo");
  await page.getByRole("button", { name: "Mon catalogue" }).click();
  await expect(page.getByRole("heading", { name: "Mon catalogue" })).toBeVisible();
  await expect(page.getByText("Votre catalogue est vide.")).toBeVisible();

  // Article : la fiche reste ouverte pour saisir le stock.
  await addArticle(page, "Radiateur 1500 W", "189");
  await expect(page.getByRole("heading", { name: "Radiateur 1500 W" })).toBeVisible();
  await expect(page.getByText("Épuisé")).toBeVisible();
  // TVA : métropole tant que les taux ne sont pas confirmés.
  await expect(page.getByText("Taux de la métropole, en attendant que vous confirmiez vos taux.")).toBeVisible();

  // Réception de 10 : enregistrée au bout de 5 s.
  await page.getByRole("button", { name: "Réception" }).click();
  await page.getByLabel(/Combien en avez-vous reçu/).fill("10");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Enregistrement programmé")).toBeVisible();
  await expect(page.getByText("Disponible : 10 pièces")).toBeVisible({ timeout: 8_000 });

  // Recompte à 8, annulé dans les 5 s : rien ne change.
  await page.getByRole("button", { name: "J'ai recompté" }).click();
  await page.getByLabel(/Combien en avez-vous vraiment/).fill("8");
  await expect(page.getByText("Écart : -2 pièces")).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await page.getByRole("button", { name: /Annuler \(\d s\)/ }).click();
  await expect(page.getByText("Annulé : rien n'a été enregistré.")).toBeVisible();
  await page.waitForTimeout(5_500);
  await expect(page.getByText("Disponible : 10 pièces")).toBeVisible();

  // Recompte confirmé.
  await page.getByRole("button", { name: "J'ai recompté" }).click();
  await page.getByLabel(/Combien en avez-vous vraiment/).fill("8");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Disponible : 8 pièces")).toBeVisible({ timeout: 8_000 });
  await page.getByRole("button", { name: "Historique" }).click();
  await expect(page.getByText(/Recompte : -2 pièces — Hugo/)).toBeVisible();
  await expect(page.getByText(/Réception : \+10 pièces — Hugo/)).toBeVisible();
  await page.getByRole("button", { name: "Retour", exact: true }).click();

  // Prestation, puis liste.
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await addArticle(page, "Pose de radiateur", "65", { prestation: true, unit: "HEURE" });
  await expect(page.getByText("Prestation · heure")).toBeVisible();
  await expect(page.getByText("189,00 € HT")).toBeVisible();

  // Un devis (T2.2) réserve 11 pour 8 en stock : « À commander : 3 pièces », en ambre.
  seedReservation(email, "Radiateur 1500 W", 11_000);
  await page.reload();
  await page.getByRole("button", { name: "Mon catalogue" }).click();
  const manque = page.getByText("À commander : 3 pièces");
  await expect(manque).toBeVisible();
  expect(await manque.evaluate((el) => el.className)).toContain("text-status-pending");
  await page.screenshot({ path: "test-results/catalogue-liste.png" });
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  const amounts = await page.locator(".amount").count();
  expect(amounts).toBeGreaterThan(0);

  // Retirer puis remettre.
  await page.getByRole("button", { name: /Pose de radiateur/ }).click();
  await page.getByRole("button", { name: "Retirer du catalogue" }).click();
  await expect(page.getByText("Pose de radiateur")).toHaveCount(0);
  await page.getByRole("button", { name: "Voir les articles retirés" }).click();
  await page.getByRole("button", { name: /Pose de radiateur/ }).click();
  await page.getByRole("button", { name: "Remettre dans le catalogue" }).click();
  await expect(page.getByRole("heading", { name: "Mon catalogue" })).toBeVisible();
  await expect(page.getByText("Pose de radiateur")).toBeVisible();

  // La fiche d'un article avec du stock ne laisse plus changer le type ni l'unité.
  await page.getByRole("button", { name: /Radiateur 1500 W/ }).click();
  await expect(page.getByLabel("Unité")).toBeDisabled();
  await expect(page.getByText("En stock 8 pièces · Réservé 11 pièces")).toBeVisible();
  await page.screenshot({ path: "test-results/catalogue-fiche.png" });
  expect(errors).toEqual([]);
});

test("catalogue vide : reprendre les prestations de la Mémoire", async ({ page, request }) => {
  const errors = watchErrors(page);
  await readyAdmin(page, request, "Ines");
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  await request.put(`${API}/company/memory`, {
    headers: { authorization: `Bearer ${token}` },
    data: { offers: [{ label: "Dépannage", usualPriceCents: 9_000 }, { label: "Forfait déplacement", usualPriceCents: 3_500 }], workDays: [], workHours: null, clientAddress: null, tone: null },
  });
  await page.reload();
  await page.getByRole("button", { name: "Mon catalogue" }).click();
  await page.getByRole("button", { name: "Reprendre mes 2 prestations" }).click();
  await page.getByRole("checkbox", { name: /Forfait déplacement/ }).click();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Prestations ajoutées.")).toBeVisible();
  await expect(page.getByText("Dépannage")).toBeVisible();
  await expect(page.getByText("90,00 € HT")).toBeVisible();
  await expect(page.getByText("Forfait déplacement")).toHaveCount(0);
  expect(errors).toEqual([]);
});
