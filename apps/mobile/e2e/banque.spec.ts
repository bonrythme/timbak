import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, fakeStatementPdf, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4-etape2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/mobile-${name}.png`, fullPage: true });

const pad = (n: number) => String(n).padStart(2, "0");
const fr = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
const euros = (cents: number) => `${Math.floor(cents / 100)},${pad(cents % 100)}`;

/** Micro-entrepreneur en vente sans TVA, déclaration mensuelle ; le mois dernier est déclaré (cotisations à payer). */
async function setup(page: Page, request: APIRequestContext): Promise<number> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "VENTE", cfpCategory: "COMMERCANT", vlOption: false, activityStart: "2025-03-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  if (!(await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } })).ok()) throw new Error("taux non confirmés");
  const last = new Date();
  last.setDate(1);
  last.setMonth(last.getMonth() - 1);
  const start = `${last.getFullYear()}-${pad(last.getMonth() + 1)}-01`;
  const r = await request.post(`${API}/micro/receipts`, {
    headers,
    data: { kind: "RECETTE", receivedOn: `${start.slice(0, 8)}10`, amountCents: 100_000, method: "VIREMENT", nature: "BIEN", clientLabel: "Grossiste du Rhône", invoiceId: null, reference: null },
  });
  if (!r.ok()) throw new Error(`recette : ${r.status()}`);
  const d = await request.post(`${API}/micro/declarations`, { headers, data: { periodStart: start } });
  if (!d.ok()) throw new Error(`déclaration : ${d.status()} ${await d.text()}`);
  return ((await d.json()).declared.figures.totalEuros as number) * 100;
}

test("Ma banque : relevé PDF qui ne tombe pas juste, ligne corrigée, import, cotisations URSSAF pointées", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const urssafCents = await setup(page, request);
  await page.reload();

  await page.getByRole("button", { name: "Ma banque" }).click();
  await page.getByRole("button", { name: "Importer un relevé" }).click();
  await page.getByRole("button", { name: "Ajouter ce compte" }).click();
  await expect(page.getByRole("combobox", { name: "Compte" })).toBeVisible();

  // Le lecteur a lu « 20,00 » au lieu de « 200,00 » : le contrôle des soldes le voit.
  const today = new Date();
  const first = new Date(today.getFullYear(), today.getMonth(), 1);
  const opening = 100_000;
  const closing = opening + 20_000 - urssafCents;
  const pdf = fakeStatementPdf("releve.pdf", {
    isBankStatement: true,
    openingBalanceText: euros(opening),
    closingBalanceText: euros(closing),
    periodStartText: fr(first),
    periodEndText: fr(today),
    accountEndText: "1234",
    lines: [
      { dateText: fr(today), label: "PRLV URSSAF", amountText: euros(urssafCents), direction: "SORTIE" },
      { dateText: fr(today), label: "VIR CLIENT COMPTANT", amountText: "20,00", direction: "ENTREE" },
    ],
  });
  await page.locator("input[type=file]").setInputFiles(pdf);
  await expect(page.getByText(/Le relevé lu ne tombe pas juste : écart de 180,00 €/)).toBeVisible({ timeout: 10_000 });
  const importer = page.getByRole("button", { name: "Importer 2 opérations" });
  await expect(importer).toBeDisabled();
  await shot(page, "01-pdf-ecart");

  await page.getByRole("listitem").filter({ has: page.locator('input[value="VIR CLIENT COMPTANT"]') }).getByLabel("Montant (€)").fill("200,00");
  await expect(page.getByText("✓ Le relevé tombe juste.")).toBeVisible();
  await expect(importer).toBeEnabled();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "02-pdf-juste");
  await importer.click();
  await expect(page.getByText("Import programmé")).toBeVisible();
  await expect(page.getByText("Relevé importé.")).toBeVisible({ timeout: 10_000 });

  // À pointer : le prélèvement URSSAF reconnu (période déclarée, même total) ; un clic.
  await page.getByRole("navigation", { name: "Ma banque" }).getByRole("button", { name: "À pointer" }).click();
  const urssaf = page.getByRole("listitem").filter({ hasText: "PRLV URSSAF" });
  await expect(urssaf.getByText(/→ Cotisations de/)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "VIR CLIENT COMPTANT" }).getByRole("button", { name: "Ajouter comme recette sans facture" })).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "03-a-pointer");
  await urssaf.getByRole("button", { name: "C'est payé" }).click();
  await expect(page.getByText("Pointage programmé")).toBeVisible();
  await expect(page.getByText("Pointé.", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Cotisations URSSAF payées")).toBeVisible();

  // Mon disponible : la période payée ne compte plus.
  await page.getByRole("navigation", { name: "Ma banque" }).getByRole("button", { name: "Mon disponible" }).click();
  await expect(page.getByText(/En banque \(relevé du/)).toBeVisible();
  await expect(page.getByText(/déclaré, non payé/)).toBeHidden();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "04-disponible");
  expect(errors).toEqual([]);
});
