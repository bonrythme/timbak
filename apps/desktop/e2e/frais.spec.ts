import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.6-etape2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/desktop-${name}.png`, fullPage: true });

/** Jour de l'appareil, « JJ/MM/AAAA » comme dans un export de banque. */
function frToday(): string {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
}

/** Entreprise au régime réel qui facture la TVA (métropole). */
async function setup(page: Page, request: APIRequestContext): Promise<Record<string, string>> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const answers = { territory: "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", declarationPeriod: null, secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  const r = await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } });
  if (!r.ok()) throw new Error(`taux : ${r.status()} ${await r.text()}`);
  await page.reload();
  return headers;
}

test("Mes frais : relevé importé, sortie classée avec TVA 20 %, frais ajouté, même paiement relié ; salarié sans accès", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Nadia");
  await finishOnboardingViaApi(page, request);
  const headers = await setup(page, request);

  // Relevé : deux sorties d'aujourd'hui.
  await page.getByRole("button", { name: "Ma banque" }).click();
  await page.getByRole("button", { name: "Importer un relevé" }).click();
  await page.getByRole("button", { name: "Ajouter ce compte" }).click();
  const csv = ["Date;Libellé;Montant", `${frToday()};CB STATION TOTAL;-62,40`, `${frToday()};PRLV ORANGE;-39,99`, ""].join("\r\n");
  await page.locator("input[type=file]").setInputFiles({ name: "releve.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
  await expect(page.getByRole("button", { name: "Importer 2 opérations" })).toBeVisible();
  await page.getByLabel("Solde affiché par votre banque aujourd'hui (€)").fill("1 000,00");
  await page.getByRole("button", { name: "Importer 2 opérations" }).click();
  await expect(page.getByText("Relevé importé.")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // Mes frais : 2 sorties à classer.
  await page.getByRole("button", { name: "Mes frais" }).click();
  await expect(page.getByRole("heading", { name: "Mes frais" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /À classer \(2 · 102,39\s€\)/ })).toBeVisible();
  await shot(page, "01-a-classer");

  const station = page.getByTestId("frais-a-classer").filter({ hasText: "CB STATION TOTAL" });
  await station.getByRole("combobox", { name: "Catégorie" }).selectOption({ label: "Véhicule et déplacements" });
  await station.getByRole("button", { name: "Valider" }).click();
  await expect(station.getByText("Choisissez la TVA (ou « je ne sais pas »).")).toBeVisible();
  await station.getByRole("combobox", { name: "TVA" }).selectOption({ label: "TVA 20 %" });
  await station.getByRole("button", { name: "Valider" }).click();
  await expect(page.getByRole("tab", { name: /À classer \(1 · 39,99\s€\)/ })).toBeVisible();

  // Frais ajouté à la main, du même montant que le prélèvement.
  await page.getByRole("button", { name: "+ Ajouter un frais" }).click();
  await expect(page.getByRole("heading", { name: "Ajouter un frais" })).toBeVisible();
  await page.getByLabel("À qui").fill("Orange");
  await page.getByLabel("Montant payé (€)").fill("39,99");
  await page.getByRole("combobox", { name: "Catégorie" }).selectOption({ label: "Téléphone et internet" });
  await page.getByRole("combobox", { name: "TVA" }).selectOption({ label: "TVA 20 %" });
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "02-ajouter");
  await page.getByRole("button", { name: "Ajouter le frais" }).click();

  // Le frais est classé : le prélèvement du même montant reste à classer, avec le lien proposé.
  const prlv = page.getByTestId("frais-a-classer").filter({ hasText: "PRLV ORANGE" });
  await expect(prlv.getByText(/Ressemble à : Ajouté à la main · Orange du/)).toBeVisible();
  await shot(page, "03-lien-propose");
  await prlv.getByRole("button", { name: "C'est le même paiement" }).click();
  await expect(page.getByText("Tout est classé.")).toBeVisible();
  await page.getByRole("tab", { name: /Classés/ }).click();
  const orange = page.getByTestId("frais-classe").filter({ hasText: "Orange" });
  await expect(page.getByText(/Véhicule et déplacements · TVA 20 %/)).toBeVisible();
  await expect(page.getByText(/compté 52,00\s€/)).toBeVisible();
  await expect(orange.getByRole("button", { name: "Délier" })).toBeVisible();
  await shot(page, "03-classes");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Télécharger le tableur" }).click();
  expect((await download).suggestedFilename()).toMatch(/^mes-frais-\d{4}-\d{2}\.csv$/);

  // Analyse d'activité : les frais classés arrivent dans la carte « Après vos frais » et le tableau par catégorie.
  await page.getByRole("button", { name: "Retour" }).click();
  await page.getByRole("button", { name: "Analyse d'activité" }).click();
  await expect(page.getByText("Après tous vos frais").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vos frais par catégorie" })).toBeVisible();
  await expect(page.getByText("Véhicule et déplacements")).toBeVisible();
  await expect(page.getByText(/^-85,33\s€$/).first()).toBeVisible();
  await shot(page, "04-analyse");
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(errors).toEqual([]);

  // Salarié : ni bouton, ni données.
  const code = ((await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Léo" } })).json()) as { code: string }).code;
  await page.evaluate(() => window.localStorage.clear());
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByRole("heading", { name: /^Mes (missions|chantiers|interventions|commandes|dossiers)$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mes frais" })).toHaveCount(0);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const month = new Date().toISOString().slice(0, 7);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  expect((await request.get(`${API}/expenses?from=${month}-01&to=${last}`, { headers: { authorization: `Bearer ${token}` } })).status()).toBe(403);
});
