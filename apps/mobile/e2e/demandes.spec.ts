import { mkdirSync } from "node:fs";
import { devices, expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, randomSiret, sentEmails, signupViaApi, watchErrors } from "./support.js";

/*
 * T4.1 étape 2a — téléphone : le client remplit la page publique sur son téléphone (lien reçu par SMS, WhatsApp, QR) ;
 * le dirigeant voit la demande « Prête » sur le sien, cibles de 48 px, rien de technique.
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

test("page publique sur téléphone, demande « Prête » lue par le dirigeant sur son téléphone", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await ok(
    request.put(`${API}/company/identity`, {
      headers,
      data: { siret: randomSiret(), legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
    }),
    "identité",
  );
  await catalogViaApi(request, headers);
  await page.reload();

  await page.getByRole("button", { name: "Demandes" }).click();
  await page.getByRole("button", { name: "Mon lien de demande" }).click();
  await page.getByRole("button", { name: "Activer mon lien" }).click();
  const linkBox = page.getByLabel("Votre lien");
  await expect(linkBox).toHaveText(/\/demande#[A-Za-z0-9_-]{20,}$/);
  const url = (await linkBox.innerText()).trim();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "mobile-01-lien");

  // Le client, sur son téléphone : cases et boutons d'au moins 48 px, texte d'au moins 16 px.
  const client = await browser.newContext({ ...devices["Pixel 7"], extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const pub = await client.newPage();
  const pubErrors = watchErrors(pub);
  await pub.goto(url);
  await expect(pub.getByRole("heading", { name: "Votre demande" })).toBeVisible();
  await pub.getByRole("checkbox", { name: "Pose de parquet" }).check();
  await pub.getByLabel(/^Quantité pour Pose de parquet/).fill("8");
  await pub.getByLabel("Ce mois-ci").check();
  await pub.getByLabel("Nom").fill("Claire Martin");
  await pub.getByLabel("Téléphone").fill("06 12 34 56 78");
  const small = await pub.evaluate(() =>
    [...document.querySelectorAll("button, label.choice, label.item")]
      .filter((e) => (e as HTMLElement).offsetParent !== null && e.getBoundingClientRect().height < 48)
      .map((e) => e.textContent?.trim() ?? ""),
  );
  expect(small).toEqual([]);
  await shot(pub, "mobile-client-01-page");
  // Email mal tapé : signalé sur la page, rien n'est envoyé (aucun des envois permis par heure n'est consommé).
  await pub.getByLabel("Email").fill("claire@exemple");
  await pub.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(pub.getByText("Vérifiez votre email.")).toBeVisible();
  await pub.getByLabel("Email").fill("");
  await pub.waitForTimeout(3_200);
  await pub.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(pub.getByText("Merci, votre demande est bien arrivée chez Menuiserie Paul.")).toBeVisible();
  await shot(pub, "mobile-client-02-merci");
  expect(pubErrors).toEqual([]);
  await client.close();

  await page.getByRole("button", { name: "Retour", exact: true }).click();
  const row = page.getByRole("button", { name: /Claire Martin/ });
  await expect(row).toContainText("Prête");
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "mobile-02-liste");
  await row.click();
  await expect(page.getByRole("heading", { name: "Claire Martin" })).toBeVisible();
  await expect(page.getByText("Pour quand : Ce mois-ci")).toBeVisible();
  await expect(page.getByRole("button", { name: "Préparer le devis" })).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "mobile-03-fiche");

  // PR 2b : réponse au client depuis le téléphone (créneau proposé, texte retouchable), puis l'adresse de transfert.
  // Téléphone seul : « Appeler » ; l'email donné ensuite au téléphone est saisi par le dirigeant.
  await expect(page.getByRole("link", { name: "Appeler 06 12 34 56 78" })).toHaveAttribute("href", "tel:0612345678");
  await page.getByRole("button", { name: "Vérifier les coordonnées" }).click();
  await page.getByLabel("Email").fill("claire.martin@exemple.fr");
  await page.getByRole("button", { name: "Enregistrer les coordonnées" }).click();
  await expect(page.getByText("(à vérifier)")).toHaveCount(0);
  await page.getByRole("button", { name: "Répondre au client" }).click();
  await expect(page.getByRole("heading", { name: "Réponse au client" })).toBeVisible();
  await expect(page.getByText(/^Créneau proposé : /)).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "mobile-04-reponse");
  await page.getByRole("button", { name: "Mettre à valider" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant envoi" })).toBeVisible();
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect.poll(async () => (await sentEmails()).filter((m) => m.to === "claire.martin@exemple.fr" && m.text.startsWith("Bonjour Claire Martin,")).length, { timeout: 30_000 }).toBeGreaterThan(0);

  await page.goto("/");
  await page.getByRole("button", { name: "Demandes" }).click();
  await page.getByRole("button", { name: "Mon adresse de transfert" }).click();
  await page.getByRole("button", { name: "Créer mon adresse" }).click();
  await expect(page.getByLabel("Votre adresse de transfert")).toHaveText(/@demandes\.timbak\.test$/);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "mobile-05-adresse");
  expect(errors).toEqual([]);
});
