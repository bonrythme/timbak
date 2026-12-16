import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, finishOnboardingViaApi, signupViaApi, watchErrors } from "./support.js";

/* T3.2 étape 1 — le dirigeant sans réseau : brouillon de devis sur l'appareil, envoyé seul, copie si une version plus récente existait. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

async function headers(page: Page) {
  return { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
}

async function seed(page: Page, request: APIRequestContext) {
  const h = await headers(page);
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "VENTE", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2025-03-01", chargesVat: "YES", declarationPeriod: "TRIMESTRIELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers: h, data: answers })).json();
  expect((await request.post(`${API}/company/tax-settings`, { headers: h, data: { answers, rates: preview.rates } })).ok()).toBe(true);
  expect((await request.post(`${API}/catalog`, { headers: h, data: { kind: "ARTICLE", label: "Radiateur 1500 W", unit: "PIECE", unitPriceCents: 18_900, reference: null, purchasePriceCents: null, vatCategory: "NORMAL" } })).status()).toBe(201);
  expect((await request.post(`${API}/clients`, { headers: h, data: { name: "Mme Payet", email: null, phone: null, addressLine1: "12 chemin des Hauts", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PARTICULIER" } })).status()).toBe(201);
  expect((await request.post(`${API}/missions`, { headers: h, data: { title: "Cuisine Hoarau", place: "3 rue du Port, 69002 Lyon", contactName: null, contactPhone: null, steps: [], instructions: null, assignees: [] } })).status()).toBe(201);
}

type QuoteRow = { id: string; status: string };
const quotes = async (page: Page, request: APIRequestContext) => ((await (await request.get(`${API}/quotes`, { headers: await headers(page) })).json()) as { quotes: QuoteRow[] }).quotes;

test("hors ligne : nouveau devis sur l'appareil, totaux justes, signature impossible ; au retour du réseau, un seul devis", async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await seed(page, request);
  // Rechargement : l'accueil garde sur l'appareil clients, catalogue, taux et chantiers.
  await page.reload();
  await expect(page.getByRole("button", { name: "Mes devis" })).toBeVisible();
  await page.waitForTimeout(1500);

  await context.setOffline(true);
  await page.getByRole("button", { name: "Mes devis" }).click();
  await expect(page.getByRole("heading", { name: "Mes devis" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Dicter un devis" })).toBeDisabled();
  await page.getByRole("button", { name: "Nouveau devis" }).click();
  await expect(page.getByRole("heading", { name: "Nouveau devis" })).toBeVisible();
  await page.getByRole("combobox", { name: "Client", exact: true }).selectOption({ label: "Mme Payet" });
  await page.getByRole("button", { name: "+ Ajouter depuis mon catalogue" }).click();
  await page.getByRole("button", { name: /Radiateur 1500 W/ }).click();
  await page.getByRole("listitem", { name: /^Ligne \d+$/ }).last().getByLabel("Quantité").fill("2");
  const totaux = page.getByRole("region", { name: "Totaux" });
  await expect(totaux).toContainText("Total HT378,00 €");
  await expect(totaux).toContainText("453,60 €");
  await expect(page.getByText("Enregistré sur l'appareil — sera envoyé au retour du réseau.")).toBeVisible({ timeout: 5_000 });
  await expect(page.getByRole("button", { name: "Voir et signer" })).toBeDisabled();
  await expect(page.getByText("Il faut du réseau pour signer.")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Nouveau client" })).toBeDisabled();
  await shot(page, "desktop-01-devis-hors-ligne");
  await page.getByRole("button", { name: "Retour à mes devis" }).click();
  await expect(page.getByText("Brouillon sur cet appareil")).toBeVisible();
  await expect(page.getByText(/Hors connexion — dernières infos du/)).toBeVisible();
  await shot(page, "desktop-02-mes-devis-hors-ligne");
  expect(await quotes(page, request)).toHaveLength(0);

  await context.setOffline(false);
  await expect.poll(async () => (await quotes(page, request)).length, { timeout: 20_000 }).toBe(1);
  await expect(page.getByText(/Hors connexion/)).toHaveCount(0, { timeout: 10_000 });
  // Encore une coupure et un retour : toujours un seul devis (rejeu sans doublon).
  await context.setOffline(true);
  await context.setOffline(false);
  await page.waitForTimeout(2000);
  expect(await quotes(page, request)).toHaveLength(1);
  expect(errors.filter((e) => !/Failed to fetch|ERR_INTERNET_DISCONNECTED|net::/.test(e))).toEqual([]);
});

test("brouillon changé ailleurs pendant la coupure : la version de l'appareil devient une copie, rien n'est perdu", async ({ page, context, request }) => {
  test.setTimeout(120_000);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await seed(page, request);
  await page.reload();
  // Un brouillon fait en ligne.
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: "Nouveau devis" }).click();
  await page.getByLabel("Lieu de l'intervention (facultatif)").fill("Chez Mme Payet");
  await expect(page.getByText("Brouillon enregistré.")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Retour à mes devis" }).click();
  await expect(page.getByRole("heading", { name: "Mes devis" })).toBeVisible();
  const [q] = await quotes(page, request);
  expect(q).toBeDefined();

  await context.setOffline(true);
  // Un autre poste modifie le même brouillon pendant ce temps.
  const h = await headers(page);
  const detail = (await (await request.get(`${API}/quotes/${q!.id}`, { headers: h })).json()) as { validityDays: number; depositBp: number | null };
  expect((await request.put(`${API}/quotes/${q!.id}`, { headers: h, data: { clientId: null, site: "Changé sur l'autre poste", note: null, validityDays: detail.validityDays, depositBp: detail.depositBp, lines: [] } })).status()).toBe(200);

  // Hors ligne, l'appareil change sa version (il n'a jamais vu l'autre).
  await page.getByRole("button", { name: /Brouillon/ }).first().click();
  await expect(page.getByLabel("Lieu de l'intervention (facultatif)")).toHaveValue("Chez Mme Payet");
  await page.getByLabel("Lieu de l'intervention (facultatif)").fill("Changé hors ligne");
  await expect(page.getByText("Enregistré sur l'appareil — sera envoyé au retour du réseau.")).toBeVisible({ timeout: 5_000 });
  await page.getByRole("button", { name: "Retour à mes devis" }).click();

  await context.setOffline(false);
  await expect(page.getByText("Copie faite hors ligne — une version plus récente existait")).toBeVisible({ timeout: 20_000 });
  await shot(page, "desktop-03-copie");
  await expect.poll(async () => (await quotes(page, request)).length, { timeout: 20_000 }).toBe(2);
  // L'autre version n'a pas été écrasée.
  const sites = await Promise.all((await quotes(page, request)).map(async (x) => ((await (await request.get(`${API}/quotes/${x.id}`, { headers: h })).json()) as { site: string | null }).site));
  expect(sites.sort()).toEqual(["Changé hors ligne", "Changé sur l'autre poste"]);
});

test("accueil sans réseau réduit ; chantier gardé sur l'appareil, « Sans date »", async ({ page, context, request }) => {
  test.setTimeout(90_000);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await seed(page, request);
  await page.reload();
  await expect(page.getByRole("button", { name: "Mes devis" })).toBeVisible();
  await page.waitForTimeout(1500);

  await context.setOffline(true);
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await expect(page.getByText(/Hors connexion — dernières infos du \d\d:\d\d/)).toBeVisible();
  await expect(page.getByText("Il faut du réseau pour les autres écrans.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mon équipe" })).toBeDisabled();
  // T4.2 (ADR-039 intact) : hors ligne, ni cartes, ni ligne du briefing, ni « Masquer », ni « Et N autres points ».
  await expect(page.getByRole("button", { name: "Masquer jusqu'à demain" })).toHaveCount(0);
  await expect(page.getByText(/^Aujourd'hui :|^Rien à signaler/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Et \d+ autres? points?$/ })).toHaveCount(0);
  await shot(page, "desktop-04-accueil-hors-ligne");
  await page.getByRole("button", { name: /^Mes (missions|chantiers|interventions|commandes|dossiers)$/ }).click();
  await page.getByRole("button", { name: /Cuisine Hoarau/ }).click();
  await expect(page.getByRole("heading", { name: "Cuisine Hoarau" })).toBeVisible();
  await expect(page.getByText("Sans date")).toBeVisible();
  await expect(page.getByText("Il faut du réseau pour voir les envois.")).toBeVisible();
  await shot(page, "desktop-05-fiche-hors-ligne");
  await context.setOffline(false);
  await expect(page.getByText(/Hors connexion/)).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByText("Il faut du réseau pour voir les envois.")).toHaveCount(0);
  await page.getByRole("button", { name: /^Retour à mes/ }).click();
  await expect(page.getByText(/Hors connexion/)).toHaveCount(0);
});
