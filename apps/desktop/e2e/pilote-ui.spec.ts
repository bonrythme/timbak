import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { finishOnboardingViaApi, sentEmails, sentInvoicesViaApi, signupViaApi, watchErrors } from "./support.js";

/* Finition grand écran avant les pilotes (18/12) : contenu centré, accueil calme, demandes en 3 cartes, analyse en
   grille, boutons compacts, et « Faire un retour » (email à l'équipe, rien en base). */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/pilote-ui";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/pilote-${name}.png`, fullPage: true });
const nav = (page: Page) => page.getByRole("navigation", { name: "Navigation principale" });

/** Le contenu est centré dans la place laissée à droite de la barre latérale (écart ≤ 2 px). */
async function expectCentered(page: Page, selector: string) {
  const sidebar = await page.locator("aside").first().boundingBox();
  const box = await page.locator(selector).first().boundingBox();
  const width = page.viewportSize()!.width;
  const left = box!.x - (sidebar!.x + sidebar!.width);
  const right = width - (box!.x + box!.width);
  expect(Math.abs(left - right)).toBeLessThanOrEqual(2);
  expect(box!.width).toBeLessThanOrEqual(1080);
}

test("grand écran : accueil calme, demandes en 3 cartes, retour pilote envoyé", async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Nora");
  await finishOnboardingViaApi(page, request);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Bonjour Nora" })).toBeVisible();
  await expectCentered(page, "main");
  // Points du jour masqués jusqu'à demain : l'accueil ne dit PAS « tout est à jour », il dit qu'ils sont masqués.
  while ((await page.getByRole("button", { name: "Masquer jusqu'à demain" }).count()) > 0) {
    const before = await page.getByRole("button", { name: "Masquer jusqu'à demain" }).count();
    await page.getByRole("button", { name: "Masquer jusqu'à demain" }).first().click();
    await expect(page.getByRole("button", { name: "Masquer jusqu'à demain" })).toHaveCount(before - 1);
  }
  await expect(page.getByText("Vos points du jour sont masqués jusqu'à demain.")).toBeVisible();
  await expect(page.locator("[data-calm-home]")).toHaveCount(0);
  await shot(page, "01-accueil-masque");

  // Demandes vides : les 3 façons d'en recevoir, côte à côte ; plus de « Retour à l'accueil » (la barre est là).
  await nav(page).getByRole("button", { name: "Demandes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Demandes/ })).toBeVisible();
  const cards = page.locator("[data-start-cards] > button");
  await expect(cards).toHaveCount(3);
  const boxes = await Promise.all([0, 1, 2].map((i) => cards.nth(i).boundingBox()));
  expect(new Set(boxes.map((x) => Math.round(x!.y))).size).toBe(1);
  await expect(page.getByRole("button", { name: "Retour à l'accueil" })).toHaveCount(0);
  await expectCentered(page, "[data-page-main]");
  await shot(page, "02-demandes-vides");
  await cards.nth(0).click();
  await expect(page.getByLabel("Texte de l'email reçu")).toBeVisible();
  await page.getByRole("button", { name: "Annuler" }).click();
  await expect(cards).toHaveCount(3);

  // « Faire un retour » : en bas de la barre, juste au-dessus de Réglages.
  const account = page.getByRole("list", { name: "Compte" });
  const labels = await account.getByRole("button").allInnerTexts();
  expect(labels.indexOf("Faire un retour")).toBe(labels.indexOf("Réglages") - 1);
  await account.getByRole("button", { name: "Faire un retour" }).click();
  const dialog = page.getByRole("dialog", { name: "Faire un retour" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Envoyer" })).toBeDisabled();
  await expect(dialog.getByText("Votre nom, votre adresse email, l'écran ouvert et votre appareil sont joints")).toBeVisible();
  // Ctrl+K ne superpose pas la palette à la fenêtre.
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await dialog.getByRole("radio", { name: "Proposer une amélioration" }).click();
  const message = `Pouvoir trier mes demandes par date ${crypto.randomUUID().slice(0, 6)}`;
  await dialog.getByLabel("Votre message").fill(message);
  await shot(page, "03-retour-fenetre");
  await dialog.getByRole("button", { name: "Envoyer" }).click();
  await expect(dialog.getByText("Merci, votre retour a bien été envoyé.")).toBeVisible();
  await shot(page, "04-retour-merci");
  await dialog.getByRole("button", { name: "Fermer" }).click();
  await expect(dialog).toHaveCount(0);
  // Le focus revient sur l'entrée de la barre.
  await expect(account.getByRole("button", { name: "Faire un retour" })).toBeFocused();
  // L'écran d'en dessous n'a pas bougé.
  await expect(page.getByRole("heading", { level: 1, name: /Demandes/ })).toBeVisible();
  const mail = (await sentEmails()).find((m) => m.text.includes(message));
  expect(mail?.to).toBe("retours@timbak.test");
  expect(mail?.subject).toMatch(/^\[Timbak pilote\] Amélioration · /);
  expect(mail?.text).toContain("Type : Proposer une amélioration");
  expect(mail?.text).toContain("Compte : Nora <");
  expect(mail?.text).toContain("Écran : demandes");
  expect(mail?.text).toContain("Version : dev");
  expect(mail?.text).toContain("Appareil : Web");
  expect(errors).toEqual([]);
});

test("grand écran : analyse d'activité en grille, liens alignés", async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Hugo");
  await finishOnboardingViaApi(page, request);
  await sentInvoicesViaApi(page, request, [{ name: "Garage Rivière", email: `riviere-${crypto.randomUUID().slice(0, 8)}@exemple.fr` }]);
  await page.reload();
  // Taux, signature et identité faits, rien en attente : l'accueil calme, avec un résumé vrai et 3 raccourcis compacts.
  const calm = page.locator("[data-calm-home]");
  await expect(calm.getByText("Tout est à jour.")).toBeVisible();
  await expect(calm.getByText("Aucune nouvelle demande de client.")).toBeVisible();
  await expect(calm.getByText("Aucune facture à reprendre.")).toBeVisible();
  await expect(calm.getByText("Rien n'attend votre accord.")).toBeVisible();
  const quick = calm.locator("[data-actions] button");
  await expect(quick).toHaveText(["Nouveau devis", "Dicter un devis", "Nouveau client"]);
  const [a, b] = [await quick.nth(0).boundingBox(), await quick.nth(1).boundingBox()];
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
  expect(a!.width).toBeLessThan(300);
  await expectCentered(page, "main");
  await shot(page, "01-accueil-calme");
  await nav(page).getByRole("button", { name: /Analyse/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Analyse/ })).toBeVisible();
  const summary = page.locator("[data-summary] > *");
  await expect(summary).toHaveCount(3);
  const [s1, s2, s3] = await Promise.all([0, 1, 2].map((i) => summary.nth(i).boundingBox()));
  // Deux colonnes : les deux premiers blocs côte à côte, le troisième dessous sur toute la largeur.
  expect(Math.abs(s1!.y - s2!.y)).toBeLessThan(2);
  expect(s3!.y).toBeGreaterThan(s1!.y + s1!.height);
  const months = await page.getByRole("region", { name: "Mois par mois" }).boundingBox();
  const main = await page.locator("main").boundingBox();
  // Le tableau prend toute la largeur du contenu (moins les marges intérieures de 40 px).
  expect(months!.width).toBeGreaterThanOrEqual(main!.width - 80 - 2);
  // Liens d'export sur une seule ligne.
  const links = page.locator("[data-links] button");
  const ys = await Promise.all((await links.all()).map(async (l) => Math.round((await l.boundingBox())!.y)));
  expect(new Set(ys).size).toBe(1);
  // « Voir par trimestre » à côté du choix de la période, pas en pleine largeur.
  const period = await page.getByLabel("Période").boundingBox();
  const quarter = await page.getByRole("button", { name: "Voir par trimestre" }).boundingBox();
  expect(Math.abs(period!.y + period!.height / 2 - (quarter!.y + quarter!.height / 2))).toBeLessThan(4);
  await expect(page.getByRole("button", { name: "Retour à l'accueil" })).toHaveCount(0);
  await expectCentered(page, "main");
  await shot(page, "05-analyse");
  await nav(page).getByRole("button", { name: "Mes factures" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Mes factures" })).toBeVisible();
  await expectCentered(page, "[data-page-main]");
  await shot(page, "06-factures");
  expect(errors).toEqual([]);
});
