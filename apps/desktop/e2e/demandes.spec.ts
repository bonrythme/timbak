import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, randomSiret, signupViaApi, watchErrors } from "./support.js";

/*
 * T4.1 étape 2a — dirigeant : lien de demande activé (raison sociale + SIRET exigés), un client remplit la page publique,
 * la demande arrive « Prête », coordonnées vérifiées, devis préparé ; un email collé est lu par l'assistant (simulé).
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.1-2a";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const randomIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

async function ok(p: Promise<{ ok(): boolean; status(): number }>, what: string) {
  const r = await p;
  if (!r.ok()) throw new Error(`${what} : ${r.status()}`);
}

async function catalogViaApi(request: APIRequestContext, headers: Record<string, string>) {
  await ok(
    request.put(`${API}/planning/settings`, {
      headers,
      data: {
        rules: { bufferMinutes: 0, noticeDays: 0, parallelJobs: 1, defaultDurationMinutes: 60, breakStart: null, breakEnd: null },
        workDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"],
        workHours: { start: "07:00", end: "21:00" },
      },
    }),
    "horaires",
  );
  await ok(
    request.post(`${API}/catalog`, {
      headers,
      data: { kind: "PRESTATION", label: "Pose de parquet", reference: null, unit: "M2", unitPriceCents: 3_500, vatCategory: "NORMAL", purchasePriceCents: null, onRequestLink: true, durationMinutes: 15 },
    }),
    "prestation",
  );
  // Article non proposé sur la page : il ne doit pas y apparaître.
  await ok(
    request.post(`${API}/catalog`, { headers, data: { kind: "ARTICLE", label: "Colle secrète", reference: null, unit: "PIECE", unitPriceCents: 900, vatCategory: "NORMAL", purchasePriceCents: null } }),
    "article caché",
  );
}

test("lien activé, demande du client par la page publique → « Prête », coordonnées vérifiées, devis préparé ; email collé lu", async ({ page, request, browser }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await catalogViaApi(request, headers);
  await page.reload();

  // Accueil → Demandes (vide) → Mon lien de demande : sans SIRET, le lien n'est pas activé.
  await page.getByRole("button", { name: "Demandes" }).click();
  await expect(page.getByRole("heading", { name: "Demandes" })).toBeVisible();
  await expect(page.getByText("Aucune demande pour l'instant.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Mon lien de demande" }).click();
  await expect(page.getByRole("heading", { name: "Mon lien de demande" })).toBeVisible();
  await page.getByRole("button", { name: "Activer mon lien" }).click();
  await expect(page.getByText(/Complétez d'abord la raison sociale et le SIRET/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Compléter mon entreprise" })).toBeVisible();

  // SIRET complété (par l'API, l'écran d'entreprise est déjà couvert ailleurs) → lien activé.
  await ok(
    request.put(`${API}/company/identity`, {
      headers,
      data: { siret: randomSiret(), legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
    }),
    "identité",
  );
  await page.reload();
  await page.getByRole("button", { name: "Demandes" }).click();
  await page.getByRole("button", { name: "Mon lien de demande" }).click();
  await page.getByRole("button", { name: "Activer mon lien" }).click();
  const linkBox = page.getByLabel("Votre lien");
  await expect(linkBox).toHaveText(/\/demande#[A-Za-z0-9_-]{20,}$/);
  const url = (await linkBox.innerText()).trim();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await page.locator("main").innerText()).not.toMatch(/\bURL\b/);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-01-lien");

  // Le client ouvre la page (autre navigateur, autre adresse IP) et envoie sa demande.
  const client = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const pub = await client.newPage();
  const pubErrors = watchErrors(pub);
  await pub.goto(url);
  await expect(pub.getByRole("heading", { name: "Votre demande" })).toBeVisible();
  await expect(pub.getByText("Menuiserie Paul", { exact: false }).first()).toBeVisible();
  await expect(pub.getByText(/Vos coordonnées sont transmises à Menuiserie Paul pour répondre à votre demande ; vos précisions peuvent être lues par un outil automatique hébergé en Europe et sont gardées 12 mois au plus sans suite\./)).toBeVisible();
  await expect(pub.getByText("Colle secrète")).toHaveCount(0);
  await pub.getByRole("checkbox", { name: "Pose de parquet" }).check();
  await pub.getByLabel(/^Quantité pour Pose de parquet/).fill("12");
  await pub.getByLabel("Nom").fill("Claire Martin");
  await pub.getByLabel("Téléphone").fill("06 12 34 56 78");
  await pub.getByLabel("Email").fill("claire.martin@exemple.fr");
  await pub.getByLabel("Adresse (facultatif)").fill("4 rue des Lilas 69003 Lyon");
  await shot(pub, "client-01-page");
  await pub.waitForTimeout(3_200); // un humain met plus de 3 s à remplir la page
  await pub.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(pub.getByText("Merci, votre demande est bien arrivée chez Menuiserie Paul.")).toBeVisible();
  await shot(pub, "client-02-merci");
  expect(pubErrors).toEqual([]);
  await client.close();

  // Côté dirigeant : la demande est « Prête », avec un créneau proposé.
  await page.getByRole("button", { name: "Retour" }).click();
  await expect(page.getByRole("heading", { name: "Demandes" })).toBeVisible();
  const row = page.getByRole("button", { name: /Claire Martin/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Prête");
  await shot(page, "desktop-02-liste");
  await row.click();
  await expect(page.getByRole("heading", { name: "Claire Martin" })).toBeVisible();
  await expect(page.getByText("Par votre lien de demande")).toBeVisible();
  await expect(page.getByText(/Pose de parquet : 12/)).toBeVisible();
  await expect(page.getByText(/Devis prêt à préparer · créneau proposé /)).toBeVisible();
  await expect(page.getByText("(à vérifier)")).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-03-fiche");

  // Coordonnées vérifiées, puis devis préparé ; « Retour » depuis le devis ramène à la demande.
  await page.getByRole("button", { name: "Vérifier les coordonnées" }).click();
  await page.getByRole("button", { name: "Enregistrer les coordonnées" }).click();
  await expect(page.getByText("(à vérifier)")).toHaveCount(0);
  await page.getByRole("button", { name: "Préparer le devis" }).click();
  await expect(page.getByText("Pose de parquet").first()).toBeVisible();
  // 12 m² à 15 min le m² : 3 h proposées, pas toute la journée.
  await expect(page.getByLabel("Note pour le client (facultatif)")).toHaveValue(/^Créneau possible : .+, de (\d+) h 00 à \d+ h 00\.$/);
  await shot(page, "desktop-04-devis");
  await page.getByRole("button", { name: "Retour à la demande" }).click();
  await expect(page.getByRole("heading", { name: "Claire Martin" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ouvrir le devis" })).toBeVisible();

  // Email collé : lu par l'assistant (simulé), coordonnées proposées à vérifier.
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Coller un email" }).click();
  await page.getByLabel("Texte de l'email reçu").fill("Bonjour, je voudrais faire poser du parquet dans mon salon (20 m2) le mois prochain. Merci, Jean Dupont, 06 98 76 54 32");
  await shot(page, "desktop-05-coller");
  await page.getByRole("button", { name: "Lire ce texte" }).click();
  await expect(page.getByText("Email collé")).toBeVisible();
  await expect(page.getByText("Timbak lit la demande…")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole("region", { name: "Ce que Timbak a compris" })).toBeVisible();
  // « À préciser » : le devis reste possible (bouton secondaire), jamais bloqué.
  await expect(page.getByText("À préciser").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Préparer le devis" })).toBeVisible();
  await shot(page, "desktop-06-colle-lu");
  await page.getByRole("button", { name: "Préparer le devis" }).click();
  await expect(page.getByRole("heading", { name: "Nouveau devis" })).toBeVisible();
  await page.getByRole("button", { name: "Retour à la demande" }).click();
  await expect(page.getByRole("button", { name: "Ouvrir le devis" })).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  // Seule erreur attendue : le 412 du premier essai d'activation sans SIRET.
  expect(errors.filter((e) => !e.includes("status of 412"))).toEqual([]);
  expect(errors.filter((e) => e.includes("status of 412"))).toHaveLength(1);
});
