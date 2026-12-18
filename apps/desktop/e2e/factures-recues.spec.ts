import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4-etape3a";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/desktop-${name}.png`, fullPage: true });
/** Mots qu'on n'écrit jamais au dirigeant pour la facture électronique. */
const EINVOICE_WORDS = /\b(PDP|PPF|OAuth|KYC|Factur-X)\b/;

/** SIRET au hasard dont la clé est juste : un SIREN ne s'active qu'une fois dans tout Timbak. */
function randomSiret(): string {
  for (;;) {
    const siren = String(100_000_000 + Math.floor(Math.random() * 899_999_999));
    for (let n = 0; n < 100; n++) {
      const s = siren + String(n).padStart(5, "0");
      const sum = [...s].reverse().reduce((acc, c, i) => {
        let d = Number(c) * (i % 2 ? 2 : 1);
        if (d > 9) d -= 9;
        return acc + d;
      }, 0);
      if (sum % 10 === 0) return s;
    }
  }
}

async function setSiretViaApi(page: Page, request: APIRequestContext): Promise<void> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const identity = { siret: randomSiret(), legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" };
  const r = await request.put(`${API}/company/identity`, { headers, data: identity });
  if (!r.ok()) throw new Error(`identité : ${r.status()}`);
}

test("Factures reçues : activer, actualiser, C'est bon puis Je l'ai payée", async ({ page, request, context }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);

  // Accueil → Factures reçues : pas encore activé.
  await page.getByRole("button", { name: "Factures reçues" }).click();
  await expect(page.getByText("Activez vos factures électroniques pour recevoir ici les factures de vos fournisseurs.")).toBeVisible();
  await page.getByRole("button", { name: "Activer mes factures électroniques" }).click();

  // SIRET manquant : l'activation est bloquée, avec le moyen de le vérifier.
  await expect(page.getByText("Vérifiez d'abord le SIRET de votre entreprise.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Vérifier mon SIRET" })).toBeVisible();
  await setSiretViaApi(page, request);
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Activer mes factures électroniques" }).click();
  await expect(page.getByText("Depuis le 1er septembre 2026, vos fournisseurs peuvent vous envoyer leurs factures par voie électronique. Timbak les reçoit pour vous.")).toBeVisible();
  await expect(page.getByText("Vous allez créer votre accès chez SuperPDP, la plateforme officielle utilisée par Timbak (2 minutes, pièce d'identité demandée).")).toBeVisible();
  await shot(page, "01-activer");

  // Inscription (plateforme simulée) dans une nouvelle page, puis retour dans Timbak.
  const popupP = context.waitForEvent("page");
  await page.getByRole("button", { name: "Activer mes factures électroniques" }).click();
  const popup = await popupP;
  await expect(popup.getByRole("heading", { name: "C'est fait" })).toBeVisible();
  await shot(popup, "02-retour-inscription");
  await popup.close();
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Factures reçues" }).click();

  // [Actualiser] : les factures fournisseurs arrivent.
  await page.getByRole("button", { name: "Actualiser" }).click();
  await expect(page.getByRole("heading", { name: "À regarder (2)" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("1 254,00 €")).toBeVisible();
  await shot(page, "03-liste");

  // C'est bon → bandeau [Annuler] → envoyé → « Validée ».
  await page.getByRole("button", { name: /Matériaux du Sud/ }).click();
  await expect(page.getByRole("heading", { name: "Facture MS-2026-0412" })).toBeVisible();
  await expect(page.getByTitle("La facture")).toBeVisible();
  await expect(page.getByText("Total TTC")).toBeVisible();
  await shot(page, "04-fiche");
  await page.getByRole("button", { name: "C'est bon" }).click();
  await expect(page.getByText("Validation envoyée dans 5 secondes")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refuser" })).toHaveCount(0);
  await expect(page.getByText("Validée", { exact: true })).toBeVisible({ timeout: 20_000 });

  // Je l'ai payée (date du jour proposée) → « Payée ».
  await page.getByRole("button", { name: "Je l'ai payée" }).click();
  await expect(page.getByLabel("Date du paiement")).not.toHaveValue("");
  await page.getByRole("button", { name: "Je l'ai payée" }).click();
  await expect(page.getByText("Paiement envoyé dans 5 secondes")).toBeVisible();
  await expect(page.getByText("Payée", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Je l'ai payée" })).toHaveCount(0);
  await shot(page, "05-payee");

  // Liste : une seule à regarder ; l'accueil le dit en une carte.
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByRole("heading", { name: "À regarder (1)" })).toBeVisible();
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByText("1 facture fournisseur à regarder")).toBeVisible();
  await shot(page, "06-accueil");

  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  expect(body).not.toMatch(EINVOICE_WORDS);
  expect((await checkReadable(page)).smallText).toEqual([]);
  expect(errors).toEqual([]);
});
