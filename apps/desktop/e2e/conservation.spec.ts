import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, seedConservationNotice, signupViaApi, watchErrors } from "./support.js";

/* T4.3 1b (ADR-048) : anonymiser un client depuis sa fiche ; avis « ce qui sera effacé » sur l'accueil. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/Conservation";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/conservation-${name}.png`, fullPage: true });

async function headersOf(page: Page) {
  return { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
}
async function newClient(page: Page, request: APIRequestContext, name: string): Promise<string> {
  const r = await request.post(`${API}/clients`, { headers: await headersOf(page), data: { name, email: "grondin@exemple.fr", phone: "06 12 34 56 78", addressLine1: "3 rue du Port", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PARTICULIER", siren: null } });
  if (!r.ok()) throw new Error(`client : ${r.status()}`);
  return ((await r.json()) as { id: string }).id;
}
async function openClient(page: Page, name: string) {
  await page.reload();
  await page.getByRole("button", { name: "Mes clients" }).click();
  await page.getByRole("list", { name: "Mes clients" }).getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

test("anonymiser un client depuis sa fiche : confirmation, bandeau, plus de Modifier, recherche vide", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Anouk");
  await finishOnboardingViaApi(page, request);
  await newClient(page, request, "Hélène Grondin");
  await openClient(page, "Hélène Grondin");

  await page.getByRole("button", { name: "Anonymiser ce client" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Anonymiser ce client ?" });
  await expect(confirm).toContainText("Son nom, ses coordonnées et ses demandes seront effacés. Ses factures et devis signés restent tels quels. Ce geste est définitif.");
  await shot(page, "01-confirmation");
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await confirm.getByRole("button", { name: "Anonymiser", exact: true }).click();

  await expect(page.getByRole("heading", { name: /^Client anonymisé #/ })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^Client anonymisé le \d\d\/\d\d\/\d{4}$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Modifier" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Anonymiser ce client" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ressortir ce client" })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("grondin@exemple.fr");
  await shot(page, "02-client-anonymise");
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);

  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: /^Aller à un écran ou chercher/ }).click();
  await page.getByRole("combobox", { name: "Rechercher ou aller à" }).pressSequentially("grondin");
  await expect(page.getByText("Rien trouvé pour « grondin ».")).toBeVisible();
  expect(errors).toEqual([]);
});

test("refus affiché en clair quand une commande est en cours, rien n'est effacé", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Basile");
  await finishOnboardingViaApi(page, request);
  const id = await newClient(page, request, "Garage Rivière");
  const m = await request.post(`${API}/missions`, { headers: await headersOf(page), data: { title: "Livraison", clientId: id, steps: [], scheduledOn: null, assignees: [] } });
  expect(m.status()).toBe(201);
  await openClient(page, "Garage Rivière");
  await page.getByRole("button", { name: "Anonymiser ce client" }).click();
  await page.getByRole("alertdialog", { name: "Anonymiser ce client ?" }).getByRole("button", { name: "Anonymiser", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Terminez ou annulez d'abord ses commandes en cours.");
  await expect(page.getByRole("heading", { name: "Garage Rivière" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Modifier" })).toBeVisible();
  await shot(page, "03-refus-commande-en-cours");
  // Le refus attendu (409) est la seule ligne de la console.
  expect(errors.filter((e) => !e.includes("status of 409"))).toEqual([]);
});

test("carte d'accueil et écran « Ce qui sera effacé »", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await signupViaApi(page, request, "Coline");
  await finishOnboardingViaApi(page, request);
  seedConservationNotice(email, "Livraison Payet");
  await page.reload();

  const card = page.locator("div").filter({ has: page.getByText(/^2 éléments anciens seront effacés le/) }).last();
  await expect(card).toBeVisible();
  await expect(card).toContainText("Pour les garder, enregistrez-les sur votre ordinateur avant cette date.");
  await shot(page, "04-accueil-carte");
  await card.getByRole("button", { name: "Voir" }).click();

  await expect(page.getByRole("heading", { name: "Ce qui sera effacé" })).toBeVisible();
  await expect(page.getByRole("button", { name: /3 photos de la commande « Livraison Payet »\s*Effacement le / })).toBeVisible();
  await expect(page.getByRole("button", { name: /1 vocal de la commande « Livraison Payet »/ })).toBeVisible();
  await expect(page.getByText("Pour les garder, enregistrez-les sur votre ordinateur avant cette date, ou rouvrez la commande concernée.")).toBeVisible();
  await shot(page, "05-ce-qui-sera-efface");
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);

  await page.getByRole("button", { name: /3 photos de la commande/ }).click();
  await expect(page.getByRole("heading", { name: "Livraison Payet" })).toBeVisible();
  // Les remontées semées n'ont pas d'octets : le serveur répond 410 et la fiche le dit (attendu avant de compter les
  // erreurs, sinon le résultat dépend de la vitesse de la machine).
  await expect(page.getByText("Fichier effacé")).toHaveCount(4);
  expect(errors.filter((e) => !e.includes("status of 410"))).toEqual([]);
});
