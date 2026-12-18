import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, readyToSendViaApi, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4-etape3c";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/mobile-${name}.png`, fullPage: true });
/** Mots qu'on n'écrit jamais au dirigeant pour les déclarations. */
const REPORT_WORDS = /\b(PDP|PPF|OAuth|KYC|Factur-X|Peppol|XML|B2C|flux)\b|e-reporting/i;

/** Entreprise branchée à la plateforme, micro qui facture la TVA (taux confirmés, numéro de TVA vérifié). */
async function vatSetup(page: Page, request: APIRequestContext) {
  const { headers } = await readyToSendViaApi(page, request, []);
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "YES", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  if (!(await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } })).ok()) throw new Error("taux non confirmés");
  const siren = Number(((await (await request.get(`${API}/onboarding`, { headers })).json()).identity.siret as string).slice(0, 9));
  const vatNumber = `FR${String((12 + 3 * (siren % 97)) % 97).padStart(2, "0")}${String(siren).padStart(9, "0")}`;
  const settings = { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber, vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false };
  if (!(await request.put(`${API}/invoice-settings`, { headers, data: settings })).ok()) throw new Error("réglages");
  // Client en Belgique et brouillon de facture : la ligne ambre de l'aperçu.
  const client = await (await request.post(`${API}/clients`, { headers, data: { name: "Jan Peeters", email: null, phone: null, addressLine1: "Rue Neuve 1", addressLine2: null, postalCode: "1000", city: "Bruxelles", kind: "PARTICULIER", siren: null, country: "BE" } })).json();
  const today = new Date().toISOString().slice(0, 10);
  const draft = await request.post(`${API}/invoices`, {
    headers,
    data: { clientId: client.id, site: null, operationDate: today, purchaseOrder: null, paymentDays: 30, note: null, lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 1_000, unitPriceCents: 6_000, vatCategory: "NORMAL", nature: "SERVICE" }] },
  });
  if (!draft.ok()) throw new Error(`brouillon : ${draft.status()}`);
  await page.reload();
}

/** État « à jour » simulé côté écran : l'horloge réelle est avant le 1er septembre 2027 (rien ne part encore). */
const upToDate = {
  state: "A_JOUR",
  blockedBy: null,
  startsOn: "2027-09-01",
  periods: [
    { start: "2027-11-01", end: "2027-12-31", salesCents: 124_000, paymentsCents: 86_000, status: "EN_COURS", sendWindow: { from: "2028-01-25", to: "2028-01-31" }, transmittedOn: null },
    { start: "2027-09-01", end: "2027-10-31", salesCents: 98_000, paymentsCents: 61_000, status: "TRANSMISE", sendWindow: null, transmittedOn: "2027-11-27" },
  ],
  toReview: [{ invoiceId: "8f0f8d2e-5a8b-4f43-9a1d-5d5f0f5a0b11", number: "F-2027-0042", reason: "ETRANGER" }],
  refusedReports: [],
};

test("Mode terrain : Mes déclarations, rythme de TVA, client à l'étranger, recette avec son taux", async ({ page, request }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await vatSetup(page, request);

  // Accueil : une seule carte demande le rythme de TVA ; « Mes déclarations » le demande, puis attend le départ.
  await expect(page.getByText("Précisez votre rythme de TVA")).toBeVisible({ timeout: 10_000 });
  await shot(page, "01-accueil-rythme");
  await page.getByRole("button", { name: "Préciser" }).click();
  await expect(page.getByRole("heading", { name: "Mes déclarations" })).toBeVisible();
  await page.getByLabel("Chaque trimestre").check();
  await shot(page, "02-rythme");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Les déclarations commencent le 1er septembre 2027. Rien à faire.")).toBeVisible({ timeout: 10_000 });
  await shot(page, "03-avant-depart");
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByText("Précisez votre rythme de TVA")).toHaveCount(0);

  // Client à l'étranger : la facture s'émet comme d'habitude, avec une ligne ambre.
  await page.getByRole("button", { name: "Mes factures" }).click();
  await page.getByRole("button", { name: /Brouillon · Jan Peeters/ }).click();
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByText("Client à l'étranger : à déclarer à part pour l'instant.")).toBeVisible();
  await shot(page, "04-apercu-etranger");
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // Recette sans facture : le taux de TVA est demandé.
  await page.getByRole("button", { name: "Mes chiffres" }).click();
  await page.getByRole("button", { name: "Ajouter une recette sans facture" }).click();
  await page.getByLabel("Montant reçu (€)").fill("120");
  await page.getByLabel("Taux de TVA compris dans ce montant").selectOption({ label: "20 %" });
  await page.getByLabel("Client (facultatif)").fill("Mme Payet");
  await shot(page, "05-recette-taux");
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(page.getByText("Recette ajoutée.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Mme Payet")).toBeVisible();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // État « à jour » (réponse simulée) : périodes, fenêtre d'envoi, transmission, à regarder.
  await page.route("**/einvoice/reports", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(upToDate) }));
  await page.getByRole("button", { name: "Factures reçues" }).click();
  await page.getByRole("button", { name: "Réglages des factures électroniques" }).click();
  await page.getByRole("button", { name: "Mes déclarations" }).click();
  await expect(page.getByText("Tout est à jour")).toBeVisible();
  await expect(page.getByText("Novembre – décembre 2027")).toBeVisible();
  await expect(page.getByText("Partira entre le 25/01 et le 31/01")).toBeVisible();
  await expect(page.getByText(/Transmise le 27\/11/)).toBeVisible();
  await expect(page.getByText("Client à l'étranger : à déclarer à part pour l'instant.")).toBeVisible();
  await shot(page, "06-a-jour");

  const body = (await page.locator("body").innerText()) ?? "";
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  expect(body).not.toMatch(REPORT_WORDS);
  const readable = await checkReadable(page);
  expect(readable.smallButtons).toEqual([]);
  expect(readable.smallText).toEqual([]);
  expect(errors).toEqual([]);
});
