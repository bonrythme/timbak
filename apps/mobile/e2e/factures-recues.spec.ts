import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.4-etape3a";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/mobile-${name}.png`, fullPage: true });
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

/** SIRET posé et activation faite par l'API (plateforme simulée) : l'écran d'activation est vérifié sur Desktop. */
async function activateViaApi(page: Page, request: APIRequestContext): Promise<void> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const identity = { siret: randomSiret(), legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" };
  if (!(await request.put(`${API}/company/identity`, { headers, data: identity })).ok()) throw new Error("identité");
  const act = await request.post(`${API}/einvoice/activation`, { headers, data: {} });
  if (!act.ok()) throw new Error(`activation : ${act.status()} ${await act.text()}`);
  const back = await request.get((await act.json()).url as string);
  if (!back.ok()) throw new Error(`retour d'inscription : ${back.status()}`);
}

test("Factures reçues (mobile) : refuser avec un motif, [Annuler] une fois, puis envoyer", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  await activateViaApi(page, request);
  await page.reload();

  await page.getByRole("button", { name: "Factures reçues" }).click();
  await page.getByRole("button", { name: "Actualiser" }).click();
  await expect(page.getByRole("heading", { name: "À regarder (2)" })).toBeVisible({ timeout: 15_000 });
  await shot(page, "01-liste");

  await page.getByRole("button", { name: /Électricité Pro Distribution/ }).click();
  await expect(page.getByRole("heading", { name: "Facture EL-88213" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Voir la facture" })).toBeVisible();
  await page.getByRole("button", { name: "Refuser" }).click();

  // Motif obligatoire : 4 motifs en mots simples, pas d'« Autre ».
  const refuse = page.getByRole("button", { name: "Refuser la facture" });
  await expect(refuse).toBeDisabled();
  await expect(page.getByRole("radio")).toHaveCount(4);
  await page.getByRole("radio", { name: "Le taux de TVA est faux" }).check();
  await page.getByLabel("Un mot pour le fournisseur (facultatif)").fill("Taux réduit attendu");
  await shot(page, "02-motif");
  await refuse.click();

  // [Annuler] dans les 5 secondes : rien ne part.
  await expect(page.getByText("Refus envoyé dans 5 secondes")).toBeVisible();
  await shot(page, "03-bandeau");
  await page.getByRole("button", { name: /Annuler/ }).click();
  await expect(page.getByText("Annulé : rien n'est parti.")).toBeVisible();
  await expect(page.getByText("À regarder", { exact: true })).toBeVisible();

  // Deuxième fois : envoyé → « Refusée », plus aucun bouton d'action.
  await page.getByRole("button", { name: "Refuser" }).click();
  await page.getByRole("radio", { name: "Le taux de TVA est faux" }).check();
  await page.getByRole("button", { name: "Refuser la facture" }).click();
  await expect(page.getByText("Refus envoyé dans 5 secondes")).toBeVisible();
  await expect(page.getByText("Refusée", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "C'est bon" })).toHaveCount(0);
  await shot(page, "04-refusee");

  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  expect(body).not.toMatch(EINVOICE_WORDS);
  const readable = await checkReadable(page);
  expect(readable.smallButtons).toEqual([]);
  expect(readable.smallText).toEqual([]);
  expect(errors).toEqual([]);
});
