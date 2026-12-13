import { expect, test } from "@playwright/test";

test("l'écran d'accueil mobile s'affiche sans erreur", async ({ page }) => {
  const erreurs: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") erreurs.push(msg.text());
  });
  page.on("pageerror", (err) => erreurs.push(err.message));

  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Timbak" })).toBeVisible();
  const fond = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(fond).toBe("rgb(19, 19, 20)");
  const taille = await page.evaluate(() => getComputedStyle(document.body).fontSize);
  expect(taille).toBe("16px");
  expect(erreurs).toEqual([]);
});
