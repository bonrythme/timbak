import { mkdirSync, readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, drawSignature, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

async function headers(page: Page) {
  return { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
}

/** Catalogue de départ par l'API : un article sans stock et une prestation à l'heure. */
async function seedCatalog(page: Page, request: APIRequestContext) {
  const h = await headers(page);
  const base = { reference: null, purchasePriceCents: null, vatCategory: "NORMAL" };
  for (const item of [
    { ...base, kind: "ARTICLE", label: "Radiateur 1500 W", unit: "PIECE", unitPriceCents: 18_900 },
    { ...base, kind: "PRESTATION", label: "Pose de radiateur", unit: "HEURE", unitPriceCents: 4_500 },
  ]) {
    const r = await request.post(`${API}/catalog`, { headers: h, data: item });
    expect(r.status()).toBe(201);
  }
}

/** Taux confirmés par l'API (métropole, micro-entrepreneur qui facture la TVA). */
async function confirmTaxesViaApi(page: Page, request: APIRequestContext) {
  const h = await headers(page);
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "VENTE", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2025-03-01", chargesVat: "YES", declarationPeriod: "TRIMESTRIELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers: h, data: answers })).json();
  expect(preview.status).toBe("OK");
  expect((await request.post(`${API}/company/tax-settings`, { headers: h, data: { answers, rates: preview.rates } })).ok()).toBe(true);
}

async function addFromCatalog(page: Page, label: string, qty: string) {
  await page.getByRole("button", { name: "+ Ajouter depuis mon catalogue" }).click();
  await page.getByRole("button", { name: new RegExp(label) }).click();
  const line = page.getByRole("listitem", { name: /^Ligne \d+$/ }).last();
  await line.getByLabel("Quantité").fill(qty);
}

test("devis : client, 2 lignes, blocages, signature, PDF, accord (à commander), annulation, correction, refus", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await expect(page.getByText("Étape 1 sur")).toBeVisible();
  await finishOnboardingViaApi(page, request);
  await seedCatalog(page, request);

  // Mes devis, vide ; nouveau devis.
  await page.getByRole("button", { name: "Mes devis" }).click();
  await expect(page.getByText("Aucun devis pour l'instant.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Nouveau devis" }).click();
  await expect(page.getByRole("heading", { name: "Nouveau devis" })).toBeVisible();

  // Nouveau client rapide.
  await page.getByRole("button", { name: "+ Nouveau client" }).click();
  const client = page.getByRole("region", { name: "Nouveau client" });
  await client.getByLabel("Nom").fill("Mme Payet");
  await client.getByLabel("Adresse (facultatif)").fill("12 chemin des Hauts");
  await client.getByLabel("Code postal").fill("69002");
  await client.getByLabel("Ville").fill("Lyon");
  await client.getByRole("button", { name: "Ajouter ce client" }).click();
  await expect(page.getByRole("combobox", { name: "Client", exact: true })).toHaveValue(/[0-9a-f-]{36}/);

  // Deux lignes depuis le catalogue : totaux HT calculés à l'écran ; TVA en attente des taux.
  await addFromCatalog(page, "Radiateur 1500 W", "2");
  await addFromCatalog(page, "Pose de radiateur", "3");
  const totaux = page.getByRole("region", { name: "Totaux" });
  await expect(totaux).toContainText("Total HT513,00 €");
  await expect(totaux).toContainText("La TVA s'affichera quand vos taux seront confirmés.");
  await expect(page.getByText("Brouillon enregistré.")).toBeVisible({ timeout: 5_000 });
  await shot(page, "desktop-1-brouillon");

  // Aperçu : signature et taux manquants, « Signer et tamponner » inactif.
  await page.getByRole("button", { name: "Voir et signer" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant de signer" })).toBeVisible();
  await expect(page.getByText("Enregistrez d'abord votre signature.")).toBeVisible();
  await expect(page.getByText("Confirmez d'abord vos taux.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Signer et tamponner" })).toBeDisabled();
  await shot(page, "desktop-2-blocages");

  // Le lien mène à la signature ; taux confirmés par l'API.
  await page.getByRole("button", { name: "Enregistrer ma signature" }).click();
  await expect(page.getByRole("heading", { name: "Votre signature" })).toBeVisible();
  await drawSignature(page);
  await page.getByRole("button", { name: "Enregistrer ma signature" }).click();
  await expect(page.getByRole("heading", { name: "Bonjour Paul" })).toBeVisible();
  await confirmTaxesViaApi(page, request);
  await page.reload();

  // Le brouillon a gardé ses lignes ; TVA 20 % sur la somme HT.
  await page.getByRole("button", { name: "Mes devis" }).click();
  const row = page.getByRole("button", { name: /Brouillon · Mme Payet/ });
  await expect(row).toContainText("615,60 € TTC");
  await row.click();
  await expect(totaux).toContainText("TVA 20 %102,60 €");
  await expect(totaux).toContainText("Total TTC615,60 €");
  await page.getByRole("button", { name: "Voir et signer" }).click();
  const devis = page.getByRole("article", { name: "Devis" });
  await expect(devis).toContainText("Mme Payet");
  await expect(devis).toContainText("Total TTC615,60 €");
  await expect(page.getByRole("img", { name: "Votre signature" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Votre tampon" })).toBeVisible();
  await shot(page, "desktop-3-apercu");

  // Signer : numéro attribué par le serveur.
  await page.getByRole("button", { name: "Signer et tamponner" }).click();
  const year = new Date().getFullYear();
  await expect(page.getByRole("heading", { name: `Devis D-${year}-0001` })).toBeVisible();
  await expect(page.getByText(/^Signé le \d{2}\/\d{2}\/\d{4} · valable jusqu'au \d{2}\/\d{2}\/\d{4}$/)).toBeVisible();
  const enAttente = page.getByText("Signé, en attente du client");
  expect(await enAttente.evaluate((el) => el.className)).toContain("text-status-pending");

  // PDF téléchargé.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Télécharger le PDF" }).click()]);
  expect(download.suggestedFilename()).toBe(`D-${year}-0001.pdf`);
  expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe("%PDF-");
  await shot(page, "desktop-4-signe");

  // Accord du client : rien avant 5 s (bandeau), puis réservation ; 2 radiateurs manquent → ambre.
  await page.getByRole("button", { name: "Le client a accepté" }).click();
  await expect(page.getByText("Accord programmé")).toBeVisible();
  const manque = page.getByText("À commander : Radiateur 1500 W × 2 pièces");
  await expect(manque).toBeVisible({ timeout: 8_000 });
  expect(await manque.evaluate((el) => el.className)).toContain("text-status-pending");
  await expect(page.getByText("Accepté", { exact: true })).toBeVisible();
  await shot(page, "desktop-5-accepte");

  // Le catalogue le montre aussi.
  await page.getByRole("button", { name: "Retour à mes devis" }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: "Mon catalogue" }).click();
  await expect(page.getByText("À commander : 2 pièces")).toBeVisible();

  // Annuler le devis accepté : la réservation est rendue.
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(`D-${year}-0001`) }).click();
  await page.getByRole("button", { name: "Annuler ce devis" }).click();
  await page.getByRole("button", { name: "Oui, annuler le devis" }).click();
  await expect(page.getByText("Annulé", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retour à mes devis" }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: "Mon catalogue" }).click();
  await expect(page.getByText("Épuisé")).toBeVisible();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // Deuxième devis, ligne libre ; signé puis corrigé.
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: "Nouveau devis" }).click();
  await page.getByRole("combobox", { name: "Client", exact: true }).selectOption({ label: "Mme Payet" });
  await page.getByRole("button", { name: "+ Ligne libre" }).click();
  const libre = page.getByRole("listitem", { name: "Ligne 1" });
  await libre.getByLabel("Désignation").fill("Dépannage urgent");
  await libre.getByLabel("Prix HT (€)").fill("90");
  await expect(totaux).toContainText("Total TTC108,00 €");
  await page.getByRole("button", { name: "Voir et signer" }).click();
  await page.getByRole("button", { name: "Signer et tamponner" }).click();
  await expect(page.getByRole("heading", { name: `Devis D-${year}-0002` })).toBeVisible();
  await page.getByRole("button", { name: "Corriger ce devis" }).click();
  await page.getByRole("button", { name: "Oui, corriger" }).click();
  await expect(page.getByText("Copie prête à corriger.", { exact: false })).toBeVisible();
  await page.getByRole("listitem", { name: "Ligne 1" }).getByLabel("Prix HT (€)").fill("95");
  await expect(totaux).toContainText("Total TTC114,00 €");
  await page.getByRole("button", { name: "Voir et signer" }).click();
  await page.getByRole("button", { name: "Signer et tamponner" }).click();
  await expect(page.getByRole("heading", { name: `Devis D-${year}-0003` })).toBeVisible();

  // Refus du client.
  await page.getByRole("button", { name: "Le client a refusé" }).click();
  await page.getByRole("button", { name: "Oui, il a refusé" }).click();
  await expect(page.getByText("Refusé", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retour à mes devis" }).click();

  // Liste : états en mots, montants alignés, aucun mot interdit, cibles ≥ 48 px.
  const liste = page.getByRole("list", { name: "Devis" });
  await expect(liste.getByRole("button", { name: new RegExp(`D-${year}-0003`) })).toContainText("Refusé");
  await expect(liste.getByRole("button", { name: new RegExp(`D-${year}-0002`) })).toContainText("Remplacé");
  await expect(liste.getByRole("button", { name: new RegExp(`D-${year}-0001`) })).toContainText("Annulé");
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect((await checkReadable(page)).smallButtons).toEqual([]);
  await shot(page, "desktop-6-liste");

  // Réglages des devis.
  await page.getByRole("button", { name: "Réglages des devis" }).click();
  await page.getByLabel("Assureur").fill("Mutuelle des Artisans");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Réglages enregistrés.")).toBeVisible();
  expect(errors).toEqual([]);
});
