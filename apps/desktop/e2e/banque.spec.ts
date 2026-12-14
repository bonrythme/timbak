import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4-etape2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/desktop-${name}.png`, fullPage: true });

/** Jour de l'appareil décalé de n jours, « JJ/MM/AAAA » comme dans un export de banque. */
function frDay(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
}

/** Micro-entrepreneur en vente sans TVA, prêt à facturer, avec une facture émise de 450 € à M. Hoarau. */
async function setup(page: Page, request: APIRequestContext): Promise<string> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const ok = async <T,>(r: Promise<{ ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }>, what: string): Promise<T> => {
    const res = await r;
    if (!res.ok()) throw new Error(`${what} : ${res.status()} ${await res.text()}`);
    return res.json().catch(() => null as T);
  };
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "VENTE", cfpCategory: "COMMERCANT", vlOption: false, activityStart: "2025-03-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  await ok(request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } }), "taux");
  const identity = { siret: "73282932000074", legalName: "Meubles Paul", addressLine1: "1 rue du Port", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" };
  await ok(request.put(`${API}/company/identity`, { headers, data: identity }), "identité");
  const png = (await photoPng(page, true)).toString("base64");
  await ok(request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } }), "signature");
  const settings = { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: null, vatNumberConfirmed: false, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false };
  await ok(request.put(`${API}/invoice-settings`, { headers, data: settings }), "réglages des factures");
  const client = await ok<{ id: string }>(
    request.post(`${API}/clients`, { headers, data: { name: "M. Hoarau", email: null, phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PARTICULIER", siren: null } }),
    "client",
  );
  const draft = await ok<{ id: string; updatedAt: string; totalTtcCents: number }>(
    request.post(`${API}/invoices`, {
      headers,
      data: { clientId: client.id, site: null, operationDate: new Date().toISOString().slice(0, 10), purchaseOrder: null, paymentDays: 30, note: null, lines: [{ catalogItemId: null, label: "Buffet en chêne", unit: "PIECE", qtyMilli: 1000, unitPriceCents: 45_000, vatCategory: "NORMAL", nature: "BIEN" }] },
    }),
    "brouillon",
  );
  const issued = await ok<{ number: string }>(request.post(`${API}/invoices/${draft.id}/issue`, { headers, data: { updatedAt: draft.updatedAt, totalTtcCents: draft.totalTtcCents } }), "émission");
  return issued.number;
}

test("Ma banque : importer un CSV (colonnes, solde), réimport sans doublon, pointer un virement, voir le disponible", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const number = await setup(page, request);
  await page.reload();

  // Accueil → Ma banque : pas encore de relevé.
  await page.getByRole("button", { name: "Ma banque" }).click();
  await expect(page.getByText("Importez un relevé de votre banque pour voir ce dont vous disposez vraiment.")).toBeVisible();
  await page.getByRole("button", { name: "Importer un relevé" }).click();

  // Premier compte.
  await expect(page.getByLabel("Nom du compte")).toHaveValue("Compte pro");
  await page.getByRole("button", { name: "Ajouter ce compte" }).click();
  await expect(page.getByRole("combobox", { name: "Compte" })).toBeVisible();

  // CSV aux titres inconnus : le dirigeant règle les colonnes ; deux achats identiques le même jour.
  const csv = ["Texte;Jour;Valeur", `VIR M HOARAU FACTURE ${number};${frDay(0)};450,00`, `CB BOULANGERIE;${frDay(1)};-12,40`, `CB BOULANGERIE;${frDay(1)};-12,40`, ""].join("\r\n");
  const file = { name: "releve.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") };
  await page.locator("input[type=file]").setInputFiles(file);
  await expect(page.getByText("Timbak retient ces réglages pour ce compte.")).toBeVisible();
  await page.getByRole("combobox", { name: "Date" }).selectOption({ label: "Colonne 2 (Jour)" });
  await page.getByRole("combobox", { name: "Libellé" }).selectOption({ label: "Colonne 1 (Texte)" });
  await shot(page, "01-colonnes");
  await page.getByRole("button", { name: "Appliquer ces colonnes" }).click();

  // Aperçu : 3 opérations, solde absent du fichier à saisir.
  const importer = page.getByRole("button", { name: "Importer 3 opérations" });
  await expect(importer).toBeDisabled();
  await page.getByLabel("Solde affiché par votre banque aujourd'hui (€)").fill("1 234,56");
  await expect(importer).toBeEnabled();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "02-apercu");
  await importer.click();
  await expect(page.getByText("Import programmé")).toBeVisible();
  await expect(page.getByText("Relevé importé.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/3 opérations/)).toBeVisible();

  // Même fichier : réglages retenus, rien de nouveau.
  await page.locator("input[type=file]").setInputFiles(file);
  await expect(page.getByText("3 déjà importées")).toBeVisible();
  await expect(page.getByText("Timbak retient ces réglages pour ce compte.")).toBeHidden();
  await shot(page, "03-reimport");

  // À pointer : le virement reconnu par le numéro de facture, un clic.
  await page.getByRole("navigation", { name: "Ma banque" }).getByRole("button", { name: "À pointer" }).click();
  await expect(page.getByRole("heading", { name: "À pointer (1)" })).toBeVisible();
  await expect(page.getByText(`→ Facture ${number} · M. Hoarau · reste 450,00 €`)).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "04-a-pointer");
  await page.getByRole("button", { name: "Noter le paiement" }).click();
  await expect(page.getByText("Pointage programmé")).toBeVisible();
  await expect(page.getByText("Pointé.", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("heading", { name: "À pointer (0)" })).toBeVisible();
  await expect(page.getByText(`Paiement noté sur ${number}`)).toBeVisible();
  await shot(page, "05-pointe");

  // Le paiement est dans le livre des recettes.
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: "Mes chiffres" }).click();
  await expect(page.getByText(number).first()).toBeVisible();

  // Mon disponible : solde du relevé, cotisations (environ), aucune TVA (franchise).
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: "Ma banque" }).click();
  await expect(page.getByText(/En banque \(relevé du/)).toBeVisible();
  await expect(page.getByText("1 234,56 €", { exact: true })).toBeVisible();
  await expect(page.getByText("Cotisations URSSAF à payer (environ)")).toBeVisible();
  await expect(page.getByText("TVA à reverser (au plus)")).toBeHidden();
  await expect(page.getByText("Disponible", { exact: true })).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "06-disponible");
  expect(errors).toEqual([]);
});
