import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, DEMO_CLIENT_SIRENS, finishOnboardingViaApi, FORBIDDEN_WORDS, readyToSendViaApi, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4-etape3b";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/desktop-${name}.png`, fullPage: true });
/** Mots qu'on n'écrit jamais au dirigeant pour la facture électronique. */
const EINVOICE_WORDS = /\b(PDP|PPF|OAuth|KYC|Factur-X|Peppol|XML)\b/;

test("Envoi par la plateforme : un seul bandeau, déposée, pas envoyée puis envoyée, refus du client corrigé", async ({ page, request }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const { drafts, headers } = await readyToSendViaApi(page, request, [DEMO_CLIENT_SIRENS.inscrit, DEMO_CLIENT_SIRENS.refuses, DEMO_CLIENT_SIRENS.offline, DEMO_CLIENT_SIRENS.outside]);
  const [normal, refuses, offline, outside] = drafts as [(typeof drafts)[0], (typeof drafts)[0], (typeof drafts)[0], (typeof drafts)[0]];
  // Deux factures émises par l'API : celle que le client refusera, et celle émise pendant une panne de l'annuaire.
  for (const d of [refuses, offline]) {
    const r = await request.post(`${API}/invoices/${d.id}/issue`, { headers, data: { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents } });
    if (!r.ok()) throw new Error(`émission : ${r.status()}`);
  }

  // Client absent de l'annuaire : l'aperçu le dit.
  await page.goto("/");
  await page.getByRole("button", { name: "Mes factures" }).click();
  await page.getByRole("button", { name: /Brouillon · Garage 910/ }).click();
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByText("Ce client ne reçoit pas encore par la plateforme : envoyez-la par email.")).toBeVisible();
  await page.getByRole("button", { name: "Retour à mes factures" }).click();

  // Client inscrit : la ligne de l'aperçu, puis UN seul bandeau dont [Annuler] n'enregistre rien.
  await page.getByRole("button", { name: /Brouillon · Garage 404/ }).click();
  await page.getByRole("button", { name: "Voir et émettre" }).click();
  await expect(page.getByText("Elle partira par la plateforme officielle à Garage 404.")).toBeVisible();
  await shot(page, "01-apercu");
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByText("Émission et envoi par la plateforme dans 5 s")).toBeVisible();
  // Suivi 3b : « Annuler (5 s) » tient sur une ligne.
  const undo = page.getByRole("button", { name: /^Annuler \(\d s\)$/ });
  const box = await undo.boundingBox();
  expect(box!.height).toBeLessThan(60);
  await shot(page, "02-bandeau");
  await page.getByRole("button", { name: "Annuler" }).click();
  await expect(page.getByText("Émission et envoi par la plateforme dans 5 s")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Vérifier avant d'émettre" })).toBeVisible();
  const still = await (await request.get(`${API}/invoices/${normal.id}`, { headers })).json();
  expect(still.status).toBe("BROUILLON");

  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByRole("heading", { name: /^Facture F-/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Émission et envoi par la plateforme dans 5 s")).toHaveCount(0);
  // [Actualiser] : lecture de la plateforme → « Déposée » (le refus de l'autre facture est lu dans le même passage).
  await expect(async () => {
    await page.getByRole("button", { name: "Actualiser" }).click();
    await expect(page.getByText("Déposée", { exact: true })).toBeVisible({ timeout: 4_000 });
  }).toPass({ timeout: 40_000 });
  // Suivi 3b : partie par la plateforme, l'email n'est plus qu'une copie (bouton secondaire).
  await expect(page.getByText("Aucune copie envoyée par email.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Envoyer une copie par email" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Envoyer au client" })).toHaveCount(0);
  await shot(page, "03-deposee");
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await expect(page.getByText("Plateforme : Déposée").first()).toBeVisible();
  await expect(page.getByText("Plateforme : Pas envoyée")).toBeVisible();
  await shot(page, "04-liste");

  // Annuaire en panne à l'émission → « Pas envoyée » → [Envoyer par la plateforme].
  await page.getByRole("button", { name: /Garage 900/ }).click();
  await expect(page.getByText("Pas envoyée", { exact: true })).toBeVisible();
  await expect(page.getByText("La plateforme n'a pas répondu au moment de l'émission.")).toBeVisible();
  await shot(page, "05-pas-envoyee");
  await page.getByRole("button", { name: "Envoyer par la plateforme" }).click();
  await expect(page.getByText("Envoi par la plateforme lancé.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Envoyer par la plateforme" })).toHaveCount(0);
  await page.getByRole("button", { name: "Retour à mes factures" }).click();

  // Refus du client → carte d'accueil → la facture, son motif et la note → Corrigez-la (avoir + copie).
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await expect(page.getByText("1 facture refusée par un client")).toBeVisible({ timeout: 10_000 });
  await shot(page, "06-accueil");
  await page.getByRole("button", { name: "Voir" }).first().click();
  await expect(page.getByText("Refusée par le client")).toBeVisible();
  await expect(page.getByText("Le client dit : le taux de TVA est faux.")).toBeVisible();
  await expect(page.getByText("Note : « Le taux devait être de 10 %. »")).toBeVisible();
  // Suivi 3b : « Corrigez-la » est l'action principale (premier bouton du bas), une seule fois.
  await expect(page.getByRole("button", { name: "Corrigez-la" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Corriger cette facture" })).toHaveCount(0);
  await shot(page, "07-refusee");
  await page.getByRole("button", { name: "Corrigez-la" }).click();
  await page.getByRole("button", { name: "Oui, corriger" }).click();
  await expect(page.getByRole("heading", { name: "Correction de F-2026-0001" })).toBeVisible({ timeout: 15_000 });
  await shot(page, "08-copie-a-corriger");

  const body = (await page.locator("body").innerText()) ?? "";
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  expect(body).not.toMatch(EINVOICE_WORDS);
  const readable = await checkReadable(page);
  expect(readable.smallButtons).toEqual([]);
  expect(readable.smallText).toEqual([]);
  expect(errors).toEqual([]);
});
