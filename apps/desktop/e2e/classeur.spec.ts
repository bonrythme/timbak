import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, randomSiret, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/Classeur";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/desktop-${name}.png`, fullPage: true });

/** Micro-entreprise sans TVA : 2 clients, 3 factures émises aujourd'hui (une payée), un devis signé. */
async function classeurViaApi(page: Page, request: APIRequestContext): Promise<{ numbers: string[] }> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const ok = async <T>(what: string, r: Promise<{ ok(): boolean; status(): number; json(): Promise<T> }>): Promise<T> => {
    const res = await r;
    if (!res.ok()) throw new Error(`${what} : ${res.status()}`);
    return res.json().catch(() => undefined as T);
  };
  await ok("identité", request.put(`${API}/company/identity`, { headers, data: { siret: randomSiret(), legalName: "Plomberie du Lagon", addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" } }));
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  await ok("taux", request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } }));
  const png = (await photoPng(page, true)).toString("base64");
  await ok("signature", request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } }));
  await ok("réglages", request.put(`${API}/invoice-settings`, { headers, data: { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: null, vatNumberConfirmed: false, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false } }));
  const today = new Date().toISOString().slice(0, 10);
  const numbers: string[] = [];
  const clientIds: Record<string, string> = {};
  for (const [name, cents, paid] of [
    ["Hélène Grondin", 45_000, false],
    ["Hélène Grondin", 12_000, true],
    ["Garage Rivière", 5_000, false],
  ] as const) {
    clientIds[name] ??= (await ok<{ id: string }>("client", request.post(`${API}/clients`, { headers, data: { name, email: null, phone: "06 12 34 56 78", addressLine1: "3 rue du Port", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PARTICULIER", siren: null } }))).id;
    const line = { catalogItemId: null, label: "Dépannage", unit: "FORFAIT", qtyMilli: 1_000, unitPriceCents: cents, vatCategory: "NORMAL", nature: "SERVICE" };
    const d = await ok<{ id: string; updatedAt: string; totalTtcCents: number }>("brouillon", request.post(`${API}/invoices`, { headers, data: { clientId: clientIds[name], site: null, operationDate: today, purchaseOrder: null, paymentDays: 30, note: null, lines: [line] } }));
    const issued = await ok<{ number: string }>("émission", request.post(`${API}/invoices/${d.id}/issue`, { headers, data: { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents } }));
    numbers.push(issued.number);
    if (paid) await ok("paiement", request.post(`${API}/invoices/${d.id}/payments`, { headers, data: { paidOn: today, method: "VIREMENT", amountCents: d.totalTtcCents } }));
  }
  await page.reload();
  return { numbers };
}

test("Classeur : recherche (nom sans accent, numéro, montant), fiche client, archiver puis ressortir, export du mois", async ({ page, request }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Maelle");
  await finishOnboardingViaApi(page, request);
  const { numbers } = await classeurViaApi(page, request);

  await shot(page, "00-accueil");
  // Recherche par nom, sans accent ni majuscule : palette Ctrl+K (T4.4), puis « Voir tous les résultats ».
  await page.getByRole("button", { name: /^Aller à un écran ou chercher/ }).click();
  await page.getByRole("combobox", { name: "Rechercher ou aller à" }).pressSequentially("helene");
  await page.getByRole("option", { name: "Voir tous les résultats" }).click();
  await expect(page.getByRole("heading", { name: "Chercher" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Chercher" })).toHaveAttribute("placeholder", "Client, numéro ou montant");
  const clients = page.getByRole("region", { name: "Clients" });
  await expect(clients.getByRole("button", { name: /Hélène Grondin/ })).toBeVisible();
  await shot(page, "01-accueil-recherche");
  // Par numéro, puis par montant (50 € = 50,00 €), puis rien.
  const box = page.getByRole("searchbox", { name: "Chercher" });
  await box.fill(numbers[0]!);
  await expect(page.getByRole("region", { name: "Factures" }).getByRole("button", { name: new RegExp(numbers[0]!) })).toBeVisible();
  await box.fill("50");
  await expect(page.getByRole("region", { name: "Factures" }).getByRole("button", { name: new RegExp(numbers[2]!) })).toBeVisible();
  await expect(page.getByRole("region", { name: "Factures" }).getByRole("button")).toHaveCount(1);
  await box.fill("xyzw");
  await expect(page.getByText("Rien trouvé pour « xyzw ».")).toBeVisible();
  // Résultat → facture → Retour ramène à la recherche.
  await box.fill(numbers[2]!);
  await page.getByRole("region", { name: "Factures" }).getByRole("button", { name: new RegExp(numbers[2]!) }).click();
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await expect(page.getByRole("heading", { name: "Chercher" })).toBeVisible();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // Mes clients : résumé en une ligne ; fiche regroupée.
  await page.getByRole("button", { name: "Mes clients" }).click();
  const list = page.getByRole("list", { name: "Mes clients" });
  await expect(list.getByRole("button", { name: /Hélène Grondin\s*1 facture à payer · 450,00\s€/ })).toBeVisible();
  await expect(list.getByRole("button", { name: /Garage Rivière\s*1 facture à payer · 50,00\s€/ })).toBeVisible();
  await list.getByRole("button", { name: /Hélène Grondin/ }).click();
  await expect(page.getByRole("heading", { name: "Hélène Grondin" })).toBeVisible();
  await expect(page.getByText(/^570,00\s€$/)).toBeVisible();
  await expect(page.getByText(/^450,00\s€$/)).toBeVisible();
  const factures = page.getByRole("region", { name: "Factures (2)" });
  await expect(factures.getByRole("button")).toHaveCount(2);
  await expect(factures.getByRole("button", { name: new RegExp(`${numbers[1]}.*Payée`) })).toBeVisible();
  await shot(page, "02-fiche-client");
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  // Fiche → facture → Retour ramène à la fiche.
  await factures.getByRole("button", { name: new RegExp(numbers[0]!) }).click();
  await expect(page.getByRole("heading", { name: new RegExp(numbers[0]!) })).toBeVisible();
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await expect(page.getByRole("heading", { name: "Hélène Grondin" })).toBeVisible();

  // Archiver : la confirmation liste ce qui reste ; puis ressortir.
  await page.getByRole("button", { name: "Archiver ce client" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Archiver ce client ?" });
  await expect(confirm).toContainText("Il reste : 1 facture à payer. Les relances et les dossiers continuent.");
  await confirm.getByRole("button", { name: "Archiver", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Client archivé$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Nouveau devis" })).toHaveCount(0);
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByRole("list", { name: "Mes clients" }).getByRole("button", { name: /Hélène Grondin/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Clients archivés" }).click();
  await page.getByRole("list", { name: "Clients archivés" }).getByRole("button", { name: /Hélène Grondin/ }).click();
  await page.getByRole("button", { name: "Ressortir ce client" }).click();
  await expect(page.getByRole("button", { name: "Nouveau devis" })).toBeVisible();
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // Pour mon comptable : mois en cours, case des dossiers décochée, fichier téléchargé et relu.
  await page.getByRole("button", { name: "Pour mon comptable" }).click();
  await expect(page.getByRole("heading", { name: "Pour mon comptable" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Joindre les dossiers administratifs" })).not.toBeChecked();
  const month = new Date().toISOString().slice(0, 7);
  await page.getByLabel("Mois").selectOption(month);
  await shot(page, "03-pour-mon-comptable");
  expect(await page.locator("main").innerText()).not.toMatch(/zip/i);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Télécharger" }).click()]);
  expect(dl.suggestedFilename()).toBe(`Timbak - Plomberie du Lagon - ${month}.zip`);
  const path = `${CAPTURES}/../classeur-export.zip`;
  await dl.saveAs(path);
  const names = execFileSync("unzip", ["-Z1", path]).toString().trim().split("\n");
  expect(names).toEqual(expect.arrayContaining(["Lisez-moi.pdf", "Ventes/Ventes.csv", ...numbers.map((n) => `Ventes/${n}.pdf`)]));
  await expect(page.getByText("Fichier téléchargé.")).toBeVisible();
  expect(errors).toEqual([]);
});
