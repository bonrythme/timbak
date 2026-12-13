import { expect, test } from "@playwright/test";
import { API, checkReadable, fakeInvoicePdf, FORBIDDEN_WORDS, reachMemoryStepViaApi, signupAndLogin, watchErrors } from "./support.js";

// Captures pour le dirigeant du projet (CAPTURE_DIR) : écran net.
if (process.env["CAPTURE_DIR"]) test.use({ deviceScaleFactor: 2 });

const facture1 = fakeInvoicePdf("facture-2025-031.pdf", {
  kind: "FACTURE",
  lines: [
    { label: "Pose carrelage", unitPriceText: "40,00 € HT" },
    { label: "Ragréage", unitPriceText: "12,00 €" },
  ],
  clientAddress: "VOUS",
});
const facture2 = fakeInvoicePdf("devis-2025-044.pdf", { kind: "DEVIS", lines: [{ label: "pose carrelage", unitPriceText: "45,00" }], clientAddress: "INCONNU" });
const pasUneFacture = fakeInvoicePdf("photo.pdf", { kind: "AUTRE", lines: [], clientAddress: "INCONNU" });

async function memoryOf(page: import("@playwright/test").Page, request: import("@playwright/test").APIRequestContext) {
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  return (await (await request.get(`${API}/onboarding`, { headers: { authorization: `Bearer ${token}` } })).json()).memory;
}

test("import de 2 factures : formulaire pré-rempli, corrigé, enregistré seulement au clic", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupAndLogin(page, "Marie");
  await reachMemoryStepViaApi(page, request);
  await expect(page.getByRole("heading", { name: "Votre façon de travailler" })).toBeVisible();

  await page.getByLabel("Remplir à partir de 2 anciennes factures").setInputFiles([facture1, facture2]);
  await expect(page.getByText("Proposé d'après vos factures. Vérifiez et corrigez avant de terminer.")).toBeVisible();
  const labels = page.getByLabel("Prestation ou produit");
  const prices = page.getByLabel("Prix habituel (€)");
  await expect(labels.nth(0)).toHaveValue("Pose carrelage");
  await expect(prices.nth(0)).toHaveValue("42,50");
  await expect(labels.nth(1)).toHaveValue("Ragréage");
  await expect(page.getByRole("radio", { name: "Je les vouvoie" })).toBeChecked();
  expect(await memoryOf(page, request)).toBeNull(); // rien d'enregistré sans clic
  if (process.env["CAPTURE_DIR"]) await page.screenshot({ path: `${process.env["CAPTURE_DIR"]}/${test.info().project.name || "desktop"}-proposition.png`, fullPage: true });

  await prices.nth(1).fill("15");
  await page.getByRole("button", { name: "Terminer" }).click();
  await expect(page.getByRole("heading", { name: "Votre façon de travailler" })).toHaveCount(0);
  expect(await memoryOf(page, request)).toMatchObject({
    offers: [
      { label: "Pose carrelage", usualPriceCents: 4250 },
      { label: "Ragréage", usualPriceCents: 1500 },
    ],
    clientAddress: "VOUS",
  });
  expect(errors).toEqual([]);
});

test("un document refusé : message clair, proposition faite avec l'autre ; « Plus tard » n'enregistre rien", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupAndLogin(page, "Hugo");
  await reachMemoryStepViaApi(page, request);
  await page.getByLabel("Remplir à partir de 2 anciennes factures").setInputFiles([pasUneFacture, facture2]);
  await expect(page.getByText("« photo.pdf » ne ressemble pas à une facture ou à un devis.")).toBeVisible();
  await expect(page.getByLabel("Prestation ou produit").nth(0)).toHaveValue("pose carrelage");
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect((await checkReadable(page)).smallText).toEqual([]);
  await page.getByRole("button", { name: "Plus tard" }).click();
  await expect(page.getByRole("heading", { name: "Votre façon de travailler" })).toHaveCount(0);
  expect(await memoryOf(page, request)).toBeNull();
  expect(errors).toEqual([]);
});

test("import indisponible : pas de bouton, les 3 questions restent", async ({ page, request }) => {
  await page.route(`${API}/onboarding`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), memoryImport: false } });
  });
  await signupAndLogin(page, "Zoe");
  await reachMemoryStepViaApi(page, request);
  await expect(page.getByRole("heading", { name: "Votre façon de travailler" })).toBeVisible();
  await expect(page.getByLabel("Remplir à partir de 2 anciennes factures")).toHaveCount(0);
  await expect(page.getByText("Que vendez-vous le plus souvent ?")).toBeVisible();
});

test("saisie du dirigeant jamais effacée par l'import (même incomplète)", async ({ page, request }) => {
  await signupAndLogin(page, "Nora");
  await reachMemoryStepViaApi(page, request);
  await page.getByLabel("Prestation ou produit").nth(0).fill("Dépannage");
  await page.getByLabel("Prix habituel (€)").nth(0).fill("90");
  await page.getByLabel("De", { exact: true }).fill("08:00"); // horaire incomplet : le formulaire n'est pas encore valide
  await page.getByRole("radio", { name: "Je les tutoie" }).click();
  await page.getByLabel("Remplir à partir de 2 anciennes factures").setInputFiles([facture2]);
  await expect(page.getByText("Proposé d'après vos factures. Vérifiez et corrigez avant de terminer.")).toBeVisible();
  await expect(page.getByLabel("Prestation ou produit").nth(0)).toHaveValue("Dépannage");
  await expect(page.getByLabel("Prix habituel (€)").nth(0)).toHaveValue("90");
  await expect(page.getByLabel("Prestation ou produit").nth(1)).toHaveValue("pose carrelage");
  await expect(page.getByRole("radio", { name: "Je les tutoie" })).toBeChecked();
});

test("pendant la lecture : formulaire et boutons bloqués ; une saisie faite avant reste", async ({ page, request }) => {
  await page.route(`${API}/company/memory/proposal`, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await signupAndLogin(page, "Paul");
  await reachMemoryStepViaApi(page, request);
  await page.getByLabel("Remplir à partir de 2 anciennes factures").setInputFiles([facture1]);
  await expect(page.getByText("Lecture de vos factures…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Terminer" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Plus tard" })).toBeDisabled();
  await expect(page.getByLabel("Prestation ou produit").nth(0)).toBeDisabled();
  await expect(page.getByLabel("Prestation ou produit").nth(0)).toHaveValue("Pose carrelage");
  await expect(page.getByRole("button", { name: "Terminer" })).toBeEnabled();
});
