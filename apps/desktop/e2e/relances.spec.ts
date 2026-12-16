import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, reminderPassAfter, sentEmails, sentInvoicesViaApi, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.5";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/desktop-${name}.png`, fullPage: true });

test("Relances d'impayés : préparée, ajustée, annulée puis envoyée ; arrêt depuis la fiche ; email du client à compléter", async ({ page, request }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  const admin = await signupViaApi(page, request, "Lucie");
  await finishOnboardingViaApi(page, request);
  const riviere = `riviere-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const { invoices, headers } = await sentInvoicesViaApi(page, request, [
    { name: "Garage Rivière", email: riviere },
    { name: "Atelier Grondin", email: "grondin@exemple.fr" },
  ]);
  const [a, b] = invoices as [(typeof invoices)[0], (typeof invoices)[0]];
  // Le client de la 2e facture n'a plus d'adresse email : sa relance attend, une carte le dit.
  const put = await request.put(`${API}/clients/${b.clientId}`, { headers, data: { name: "Atelier Grondin", email: null, phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PROFESSIONNEL", siren: null, country: "FR" } });
  expect(put.ok()).toBe(true);
  // Échéance passée depuis 4 jours, passage du jour : 1re relance préparée pour la 1re facture seulement.
  expect(reminderPassAfter(admin, [a.number, b.number], 4).prepared).toBe(1);

  await page.goto("/");
  await expect(page.getByText("1 action à valider", { exact: true })).toBeVisible();
  await expect(page.getByText("1 relance attend l'email du client")).toBeVisible();
  await shot(page, "01-accueil");

  // « À valider » : rang, facture, client, reste à payer.
  await page.getByRole("button", { name: "Voir" }).first().click();
  const label = new RegExp(`^Relance 1/3 · Facture ${a.number} à Garage Rivière — 90,00\\s€ restant$`);
  await expect(page.getByRole("button", { name: label })).toBeVisible();
  await shot(page, "02-a-valider");
  await page.getByRole("button", { name: label }).click();
  await expect(page.getByText(`Relance — Facture ${a.number}`)).toBeVisible();
  await expect(page.getByText(`Facture-${a.number}.pdf`)).toBeVisible();
  await expect(page.getByText("Reste à payer :")).toBeVisible();
  await expect(page.getByText(/^90,00\s€$/)).toBeVisible();
  await expect(page.getByText(/Petit rappel/)).toBeVisible();
  await shot(page, "03-verifier");

  // [Ajuster] : le texte change, le destinataire non.
  await page.getByRole("button", { name: "Ajuster" }).click();
  const box = page.getByLabel("Texte");
  await box.fill(`${await box.inputValue()}\n\nJe passe jeudi si besoin.`);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText(/Je passe jeudi si besoin\./)).toBeVisible();

  // Valider → bandeau 5 s → [Annuler] : rien n'est parti, la relance attend toujours.
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect(page.getByText("Envoi programmé")).toBeVisible();
  await shot(page, "04-bandeau");
  await page.getByRole("button", { name: /^Annuler/ }).click();
  await expect(page.getByText("Envoi programmé")).toHaveCount(0);
  await expect(page.getByRole("button", { name: label })).toBeVisible();
  expect((await sentEmails()).filter((m) => m.to === riviere && m.subject.startsWith("Relance"))).toHaveLength(0);

  // Valider pour de bon : la relance part après les 5 s, avec le texte ajusté.
  await page.getByRole("button", { name: label }).click();
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect(page.getByText("Envoi programmé")).toHaveCount(0, { timeout: 10_000 });
  await expect(async () => {
    const sent = (await sentEmails()).filter((m) => m.to === riviere && m.subject.startsWith("Relance"));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("Je passe jeudi si besoin.");
  }).toPass({ timeout: 15_000 });

  // Fiche de la facture : historique, puis « Ne plus relancer » et « Reprendre ».
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: "Mes factures" }).click();
  await page.getByRole("button", { name: new RegExp(a.number) }).click();
  await expect(page.getByText(/^1re relance envoyée le \d\d\/\d\d$/)).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Ne plus relancer cette facture" }).click();
  await expect(page.getByText("Relances arrêtées pour cette facture.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reprendre les relances" })).toBeVisible();
  await shot(page, "05-fiche-arretee");
  const detail = await (await request.get(`${API}/invoices/${a.id}`, { headers })).json();
  expect(detail.remindersStopped).toBe(true);
  await page.getByRole("button", { name: "Reprendre les relances" }).click();
  await expect(page.getByRole("button", { name: "Ne plus relancer cette facture" })).toBeVisible();
  await page.getByRole("button", { name: "Retour à mes factures" }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();

  // Carte « attend l'email » → [Compléter] → fiche du client → au passage suivant, la relance est prête.
  await page.getByRole("button", { name: "Compléter" }).click();
  await expect(page.getByRole("heading", { name: "Atelier Grondin" })).toBeVisible();
  await page.getByLabel("Email (facultatif)").fill("grondin@exemple.fr");
  await shot(page, "06-fiche-client");
  await page.getByRole("button", { name: "Enregistrer la fiche" }).click();
  await expect(page.getByText("1 relance attend l'email du client")).toHaveCount(0);
  expect(reminderPassAfter(admin, [], 0).prepared).toBe(1);
  await page.reload();
  await expect(page.getByText("1 action à valider", { exact: true })).toBeVisible();

  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  const { smallButtons, smallText } = await checkReadable(page);
  expect(smallButtons).toEqual([]);
  expect(smallText).toEqual([]);
  expect(errors).toEqual([]);
});
