import { expect, test } from "@playwright/test";
import { checkReadable, createFieldUserViaApi, watchErrors } from "./support.js";

test("le salarié se connecte avec son code d'accès et ne voit que ses missions (T3.1)", async ({ page, request }) => {
  const errors = watchErrors(page);
  const code = await createFieldUserViaApi(request, "Léa");

  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await expect(page.getByRole("heading", { name: "J'ai un code d'accès" })).toBeVisible();

  await page.getByLabel("Code d'accès").fill("AAAA-AAAA");
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByText("Ce code d'accès n'est pas bon ou a expiré. Demandez-en un nouveau à votre responsable.")).toBeVisible();

  await page.getByLabel("Code d'accès").fill(code.toLowerCase().replace("-", " "));
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByRole("heading", { name: "Mes missions" })).toBeVisible();
  await expect(page.getByText("Aucune mission pour vous en ce moment.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mon équipe" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Votre entreprise" })).toHaveCount(0);
  await expect(page.getByText("Enregistrer votre signature")).toHaveCount(0);
  await expect(page.getByText("Confirmer vos taux")).toHaveCount(0);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});
